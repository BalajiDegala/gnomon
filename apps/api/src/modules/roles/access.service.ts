import {
  accessAttributeLabels,
  roleCodes,
  type AccessCatalogDto,
  type AccessCondition,
  type AccessOption,
  type AccessRoleDto,
  type AccessRuleDto,
  type AccessGrantExplanation,
  type AuthUser,
  type PermissionCode,
  type PersonAccessDto,
  type PreviewAccessRuleResponse,
  type RoleCode,
  type SaveAccessRoleRequest,
  type SaveAccessRuleRequest,
  type WhoCanDto,
} from '@gnomon/shared';
import { Types } from 'mongoose';

import { HttpError } from '../../middleware/errors.js';
import { buildAuthUser } from '../auth/auth.service.js';
import { User } from '../auth/user.model.js';
import { Employee, type EmployeeDocument } from '../employees/employee.model.js';
import { Location } from '../employees/location.model.js';
import { AccessRule, type AccessRuleDocument } from './access-rule.model.js';
import { conditionsFilter } from './access-conditions.js';
import { clearAccessRuleCache, ruleGrantsFor } from './access-rules.service.js';
import { Role, RoleAssignment, type RoleDocument } from './role.model.js';
import { SecurityAuditEvent } from './security-audit.model.js';
import { assertRoleManagerRemains, assertSecurityAdministrator } from './security.service.js';
import { ensureSystemRoles, roleDescriptions, systemRolePermissions } from './system-roles.js';

const isSystemCode = (code: string): code is RoleCode =>
  (roleCodes as readonly string[]).includes(code);

function displayName(employee: Partial<EmployeeDocument>): string {
  return (
    employee.hrProfile?.fullName ??
    employee.biometricProfile?.fullName ??
    `${employee.firstName ?? ''} ${employee.lastName ?? ''}`.trim()
  );
}

type AuditAction =
  | 'role_created'
  | 'role_updated'
  | 'role_reset'
  | 'role_deleted'
  | 'rule_created'
  | 'rule_updated'
  | 'rule_deleted';

function audit(actor: AuthUser, action: AuditAction, details: Record<string, unknown>) {
  return SecurityAuditEvent.create({ actorUserId: actor.id, targetUserId: null, action, details });
}

function activeAssignmentFilter() {
  const now = new Date();
  return { validFrom: { $lte: now }, $or: [{ validUntil: null }, { validUntil: { $gt: now } }] };
}

// ---------------------------------------------------------------------------
// Catalog

async function attributeOptions(): Promise<Record<string, AccessOption[]>> {
  const [departments, designations, locations, managers] = await Promise.all([
    Employee.distinct('hrProfile.departmentName', { status: 'active' }),
    Employee.distinct('hrProfile.designation', { status: 'active' }),
    Location.find({ status: 'active' }).select({ name: 1 }).sort({ name: 1 }).lean().exec(),
    Employee.distinct('reportingManagerId', { status: 'active' }),
  ]);
  const people = await Employee.find({ status: 'active' })
    .select({ employeeCode: 1, firstName: 1, lastName: 1, 'hrProfile.fullName': 1 })
    .sort({ 'hrProfile.fullName': 1, firstName: 1 })
    .limit(3000)
    .lean()
    .exec();
  const managerIds = new Set(managers.filter(Boolean).map(String));
  const person = (employee: (typeof people)[number]) => ({
    value: String(employee._id),
    label: `${displayName(employee)} (${employee.employeeCode})`,
  });
  const names = (values: unknown[]) =>
    values
      .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
      .sort((a, b) => a.localeCompare(b))
      .map((value) => ({ value, label: value }));
  return {
    department: names(departments),
    designation: names(designations),
    location: locations.map((location) => ({ value: String(location._id), label: location.name })),
    employmentType: [
      { value: 'permanent', label: 'Permanent' },
      { value: 'contract', label: 'Contract' },
    ],
    probationStatus: [
      { value: 'on_probation', label: 'On probation' },
      { value: 'confirmed', label: 'Confirmed' },
    ],
    profileSource: [
      { value: 'users_csv', label: 'Users CSV' },
      { value: 'ldap', label: 'Active Directory' },
      { value: 'biometric_csv', label: 'Biometric data' },
      { value: 'manual', label: 'Added by hand' },
    ],
    reportingManager: people.filter((employee) => managerIds.has(String(employee._id))).map(person),
    employee: people.map(person),
  };
}

async function countPeopleWithAccounts(filter: Record<string, unknown>): Promise<number> {
  const employeeIds = await Employee.find({ ...filter, status: 'active' }).distinct('_id');
  return User.countDocuments({ employeeId: { $in: employeeIds }, status: 'active' });
}

async function matchedCount(rule: AccessRuleDocument): Promise<number> {
  switch (rule.builtIn) {
    case 'everyone_employee':
      return countPeopleWithAccounts({});
    case 'approver1_manager': {
      const managers = await Employee.distinct('reportingManagerId', { status: 'active' });
      return countPeopleWithAccounts({ _id: { $in: managers.filter(Boolean) } });
    }
    case 'approver2_leave': {
      const { DepartmentApprovalPolicy } =
        await import('../policies/department-approval-policy.model.js');
      const ids = await DepartmentApprovalPolicy.distinct('approver2EmployeeIds', {
        approvalSteps: 2,
      });
      return countPeopleWithAccounts({ _id: { $in: ids } });
    }
    default:
      return countPeopleWithAccounts(conditionsFilter(rule.appliesTo ?? []));
  }
}

function roleDto(role: RoleDocument, assignedCount: number, ruleCount: number): AccessRoleDto {
  return {
    id: String(role._id),
    code: role.code,
    name: role.name,
    description: role.description ?? '',
    permissions: role.permissions,
    isSystem: role.isSystem,
    customised: Boolean(role.customised),
    assignedCount,
    ruleCount,
  };
}

export async function getAccessCatalog(actor: AuthUser): Promise<AccessCatalogDto> {
  assertSecurityAdministrator(actor);
  await ensureSystemRoles();
  const [roles, rules, assigned, options] = await Promise.all([
    Role.find().sort({ isSystem: -1, name: 1 }).lean().exec(),
    AccessRule.find().sort({ builtIn: -1, name: 1 }).lean().exec(),
    RoleAssignment.aggregate<{ _id: Types.ObjectId; users: Types.ObjectId[] }>([
      { $match: activeAssignmentFilter() },
      { $group: { _id: '$roleId', users: { $addToSet: '$userId' } } },
    ]),
    attributeOptions(),
  ]);
  const assignedByRole = new Map(assigned.map((row) => [String(row._id), row.users.length]));
  const roleById = new Map(roles.map((role) => [String(role._id), role]));
  const ruleDtos: AccessRuleDto[] = await Promise.all(
    rules.map(async (rule) => {
      const role = roleById.get(String(rule.roleId));
      return {
        id: String(rule._id),
        builtIn: rule.builtIn ?? null,
        name: rule.name,
        description: rule.description ?? '',
        enabled: rule.enabled,
        roleCode: role?.code ?? '',
        roleName: role?.name ?? 'Deleted role',
        appliesTo: rule.appliesTo ?? [],
        scope: rule.scope,
        scopeConditions: rule.scopeConditions ?? [],
        matchedCount: rule.enabled ? await matchedCount(rule) : 0,
        updatedAt: rule.updatedAt?.toISOString() ?? null,
      };
    }),
  );
  return {
    roles: roles.map((role) =>
      roleDto(
        role,
        assignedByRole.get(String(role._id)) ?? 0,
        rules.filter((rule) => String(rule.roleId) === String(role._id)).length,
      ),
    ),
    rules: ruleDtos,
    attributeOptions: options,
  };
}

// ---------------------------------------------------------------------------
// Roles

async function assertManagersAfterRoleChange(role: RoleDocument, permissions: PermissionCode[]) {
  if (role.permissions.includes('roles:manage') && !permissions.includes('roles:manage')) {
    await assertRoleManagerRemains({ roleId: String(role._id) });
  }
}

export async function createAccessRole(
  actor: AuthUser,
  input: SaveAccessRoleRequest,
): Promise<AccessCatalogDto> {
  assertSecurityAdministrator(actor);
  if (!input.code) throw new HttpError(400, 'A role code is required', 'ROLE_CODE_REQUIRED');
  if (isSystemCode(input.code) || (await Role.exists({ code: input.code }))) {
    throw new HttpError(409, 'A role with this code already exists', 'ROLE_EXISTS');
  }
  const role = await Role.create({
    code: input.code,
    name: input.name,
    description: input.description,
    permissions: [...new Set(input.permissions)],
    isSystem: false,
    customised: false,
  });
  await audit(actor, 'role_created', {
    roleCode: role.code,
    permissions: role.permissions,
  });
  clearAccessRuleCache();
  return getAccessCatalog(actor);
}

export async function updateAccessRole(
  actor: AuthUser,
  roleId: string,
  input: SaveAccessRoleRequest,
): Promise<AccessCatalogDto> {
  assertSecurityAdministrator(actor);
  const role = await Role.findById(roleId).exec();
  if (!role) throw new HttpError(404, 'Role not found', 'ROLE_NOT_FOUND');
  const permissions = [...new Set(input.permissions)];
  if (role.code === 'SYSTEM_ADMIN' && !permissions.includes('roles:manage')) {
    throw new HttpError(
      409,
      'The System Administrator role always keeps Roles & permissions',
      'LAST_ADMIN',
    );
  }
  await assertManagersAfterRoleChange(role, permissions);
  const before = [...role.permissions];
  role.name = input.name;
  role.description = input.description;
  role.permissions = permissions;
  if (role.isSystem) role.customised = true;
  await role.save();
  await audit(actor, 'role_updated', {
    roleCode: role.code,
    added: permissions.filter((permission) => !before.includes(permission)),
    removed: before.filter((permission) => !permissions.includes(permission)),
  });
  clearAccessRuleCache();
  return getAccessCatalog(actor);
}

export async function resetAccessRole(actor: AuthUser, roleId: string): Promise<AccessCatalogDto> {
  assertSecurityAdministrator(actor);
  const role = await Role.findById(roleId).exec();
  if (!role || !isSystemCode(role.code)) {
    throw new HttpError(404, 'Only built-in roles can be reset', 'ROLE_NOT_FOUND');
  }
  const defaults = systemRolePermissions[role.code];
  await assertManagersAfterRoleChange(role, defaults);
  role.permissions = defaults;
  role.description = roleDescriptions[role.code];
  role.customised = false;
  await role.save();
  await audit(actor, 'role_reset', { roleCode: role.code });
  clearAccessRuleCache();
  return getAccessCatalog(actor);
}

export async function deleteAccessRole(actor: AuthUser, roleId: string): Promise<AccessCatalogDto> {
  assertSecurityAdministrator(actor);
  const role = await Role.findById(roleId).exec();
  if (!role) throw new HttpError(404, 'Role not found', 'ROLE_NOT_FOUND');
  if (role.isSystem) {
    throw new HttpError(409, 'Built-in roles cannot be deleted', 'SYSTEM_ROLE');
  }
  const [assigned, rules] = await Promise.all([
    RoleAssignment.countDocuments({ roleId: role._id, ...activeAssignmentFilter() }),
    AccessRule.countDocuments({ roleId: role._id }),
  ]);
  if (assigned || rules) {
    throw new HttpError(
      409,
      `This role is still in use (${assigned} people, ${rules} rules). Remove it from them first.`,
      'ROLE_IN_USE',
    );
  }
  await role.deleteOne();
  await audit(actor, 'role_deleted', { roleCode: role.code });
  return getAccessCatalog(actor);
}

// ---------------------------------------------------------------------------
// Rules

async function roleByCode(code: string) {
  await ensureSystemRoles();
  const role = await Role.findOne({ code }).lean().exec();
  if (!role) throw new HttpError(404, 'Role not found', 'ROLE_NOT_FOUND');
  return role;
}

export async function createAccessRule(
  actor: AuthUser,
  input: SaveAccessRuleRequest,
): Promise<AccessCatalogDto> {
  assertSecurityAdministrator(actor);
  const role = await roleByCode(input.roleCode);
  const rule = await AccessRule.create({
    builtIn: null,
    name: input.name,
    description: input.description,
    enabled: input.enabled,
    roleId: role._id,
    appliesTo: input.appliesTo,
    scope: input.scope,
    scopeConditions: input.scope === 'attributes' ? input.scopeConditions : [],
    updatedBy: actor.id,
  });
  await audit(actor, 'rule_created', {
    ruleId: String(rule._id),
    name: rule.name,
    roleCode: role.code,
  });
  clearAccessRuleCache();
  return getAccessCatalog(actor);
}

export async function updateAccessRule(
  actor: AuthUser,
  ruleId: string,
  input: SaveAccessRuleRequest,
): Promise<AccessCatalogDto> {
  assertSecurityAdministrator(actor);
  const rule = await AccessRule.findById(ruleId).exec();
  if (!rule) throw new HttpError(404, 'Rule not found', 'RULE_NOT_FOUND');
  if (rule.builtIn) {
    throw new HttpError(409, 'Built-in rules can only be switched on or off', 'BUILT_IN_RULE');
  }
  const role = await roleByCode(input.roleCode);
  rule.set({
    name: input.name,
    description: input.description,
    enabled: input.enabled,
    roleId: role._id,
    appliesTo: input.appliesTo,
    scope: input.scope,
    scopeConditions: input.scope === 'attributes' ? input.scopeConditions : [],
    updatedBy: actor.id,
  });
  await rule.save();
  await audit(actor, 'rule_updated', { ruleId, name: rule.name, roleCode: role.code });
  clearAccessRuleCache();
  return getAccessCatalog(actor);
}

export async function setAccessRuleEnabled(
  actor: AuthUser,
  ruleId: string,
  enabled: boolean,
): Promise<AccessCatalogDto> {
  assertSecurityAdministrator(actor);
  const rule = await AccessRule.findById(ruleId).exec();
  if (!rule) throw new HttpError(404, 'Rule not found', 'RULE_NOT_FOUND');
  rule.enabled = enabled;
  rule.updatedBy = new Types.ObjectId(actor.id);
  await rule.save();
  await audit(actor, 'rule_updated', { ruleId, name: rule.name, enabled });
  clearAccessRuleCache();
  return getAccessCatalog(actor);
}

export async function deleteAccessRule(actor: AuthUser, ruleId: string): Promise<AccessCatalogDto> {
  assertSecurityAdministrator(actor);
  const rule = await AccessRule.findById(ruleId).exec();
  if (!rule) throw new HttpError(404, 'Rule not found', 'RULE_NOT_FOUND');
  if (rule.builtIn) {
    throw new HttpError(409, 'Built-in rules can be switched off but not deleted', 'BUILT_IN_RULE');
  }
  await rule.deleteOne();
  await audit(actor, 'rule_deleted', { ruleId, name: rule.name });
  clearAccessRuleCache();
  return getAccessCatalog(actor);
}

/** Who a rule (being edited) would give the role to, before saving it. */
export async function previewAccessRule(
  actor: AuthUser,
  appliesTo: AccessCondition[],
): Promise<PreviewAccessRuleResponse> {
  assertSecurityAdministrator(actor);
  const people = await Employee.find({ ...conditionsFilter(appliesTo), status: 'active' })
    .select({ employeeCode: 1, firstName: 1, lastName: 1, 'hrProfile.fullName': 1 })
    .sort({ 'hrProfile.fullName': 1 })
    .lean()
    .exec();
  const withAccounts = new Set(
    (
      await User.find({ employeeId: { $in: people.map((person) => person._id) }, status: 'active' })
        .select({ employeeId: 1 })
        .lean()
        .exec()
    ).map((user) => String(user.employeeId)),
  );
  const matched = people.filter((person) => withAccounts.has(String(person._id)));
  return {
    matchedCount: matched.length,
    sample: matched.slice(0, 20).map((person) => ({
      employeeCode: person.employeeCode,
      name: displayName(person),
    })),
  };
}

// ---------------------------------------------------------------------------
// Explanations

async function labelValues(condition: AccessCondition): Promise<string> {
  if (['location', 'reportingManager', 'employee'].includes(condition.attribute)) {
    const ids = condition.values.filter(Types.ObjectId.isValid);
    if (condition.attribute === 'location') {
      const rows = await Location.find({ _id: { $in: ids } })
        .select({ name: 1 })
        .lean()
        .exec();
      return rows.map((row) => row.name).join(', ');
    }
    const rows = await Employee.find({ _id: { $in: ids } })
      .select({ firstName: 1, lastName: 1, 'hrProfile.fullName': 1 })
      .lean()
      .exec();
    return rows.map(displayName).join(', ');
  }
  return condition.values.join(', ');
}

export async function describeScope(scope: {
  type: string;
  ids: string[];
  conditions?: AccessCondition[];
}): Promise<string> {
  switch (scope.type) {
    case 'company':
      return 'Everyone';
    case 'self':
      return 'Only themself';
    case 'direct_reports':
      return scope.ids.length
        ? `${scope.ids.length} of their direct reports`
        : 'Their direct reports';
    case 'show':
      return `${scope.ids.length} show(s)`;
    case 'department':
      return `${scope.ids.length} department(s)`;
    case 'location': {
      const rows = await Location.find({ _id: { $in: scope.ids } })
        .select({ name: 1 })
        .lean()
        .exec();
      return `Location: ${rows.map((row) => row.name).join(', ')}`;
    }
    case 'attributes': {
      const parts = await Promise.all(
        (scope.conditions ?? []).map(
          async (condition) =>
            `${accessAttributeLabels[condition.attribute]} is ${await labelValues(condition)}`,
        ),
      );
      return parts.join(' and ') || 'Nobody';
    }
    default:
      return scope.type;
  }
}

async function explainEmployee(employee: EmployeeDocument): Promise<PersonAccessDto> {
  const account = await User.findOne({ employeeId: employee._id }).lean().exec();
  const base = {
    employeeId: String(employee._id),
    employeeCode: employee.employeeCode,
    name: displayName(employee),
    hasAccount: Boolean(account),
    accountStatus: account?.status ?? null,
  };
  if (!account) return { ...base, permissions: [], grants: [] };

  const [assignments, roles] = await Promise.all([
    RoleAssignment.find({ userId: account._id, ...activeAssignmentFilter() })
      .lean()
      .exec(),
    Role.find().lean().exec(),
  ]);
  const roleById = new Map(roles.map((role) => [String(role._id), role]));
  const grantors = await User.find({
    _id: { $in: assignments.map((assignment) => assignment.grantedBy).filter(Boolean) },
  })
    .select({ employeeId: 1 })
    .lean()
    .exec();
  const grantorEmployees = await Employee.find({
    _id: { $in: grantors.map((user) => user.employeeId) },
  })
    .select({ firstName: 1, lastName: 1, 'hrProfile.fullName': 1 })
    .lean()
    .exec();
  const grantorName = new Map(
    grantors.map((user) => {
      const person = grantorEmployees.find((row) => row._id.equals(user.employeeId));
      return [String(user._id), person ? displayName(person) : 'an administrator'];
    }),
  );

  const grants: AccessGrantExplanation[] = [];
  for (const assignment of assignments) {
    const role = roleById.get(String(assignment.roleId));
    if (!role) continue;
    const scope = {
      type: assignment.scopeType,
      ids: assignment.scopeIds.map(String),
      conditions: assignment.conditions ?? [],
    };
    const by = assignment.grantedBy ? grantorName.get(String(assignment.grantedBy)) : null;
    grants.push({
      roleCode: role.code,
      roleName: role.name,
      scopeType: assignment.scopeType,
      scopeLabel: await describeScope(scope),
      permissions: role.permissions,
      reason: `Given${by ? ` by ${by}` : ''} on ${assignment.validFrom.toISOString().slice(0, 10)}`,
      source: 'assigned',
    });
  }
  for (const ruleGrant of await ruleGrantsFor(employee)) {
    const role = roles.find((row) => row.code === ruleGrant.roleCode);
    grants.push({
      roleCode: ruleGrant.roleCode,
      roleName: role?.name ?? ruleGrant.roleCode,
      scopeType: ruleGrant.scope.type,
      scopeLabel: await describeScope(ruleGrant.scope),
      permissions: ruleGrant.permissions,
      reason: ruleGrant.reason,
      source: 'rule',
    });
  }
  const permissions = [...new Set(grants.flatMap((grant) => grant.permissions))].sort();
  return { ...base, permissions, grants };
}

export async function explainPersonAccess(
  actor: AuthUser,
  employeeId: string,
): Promise<PersonAccessDto> {
  assertSecurityAdministrator(actor);
  const employee = await Employee.findById(employeeId).lean().exec();
  if (!employee) throw new HttpError(404, 'Person not found', 'EMPLOYEE_NOT_FOUND');
  return explainEmployee(employee);
}

/** Everyone with an active account who has a permission, and over whom. */
export async function whoCan(actor: AuthUser, permission: PermissionCode): Promise<WhoCanDto> {
  assertSecurityAdministrator(actor);
  const users = await User.find({ status: 'active' }).lean().exec();
  const employees = await Employee.find({
    _id: { $in: users.map((user) => user.employeeId) },
    status: 'active',
  })
    .lean()
    .exec();
  const userByEmployee = new Map(users.map((user) => [String(user.employeeId), user]));
  const people: WhoCanDto['people'] = [];
  for (const employee of employees) {
    const user = userByEmployee.get(String(employee._id));
    if (!user) continue;
    const auth = await buildAuthUser(user as Parameters<typeof buildAuthUser>[0]).catch(() => null);
    if (!auth?.permissions.includes(permission)) continue;
    const explained = await explainEmployee(employee);
    const matching = explained.grants.filter((grant) => grant.permissions.includes(permission));
    people.push({
      employeeId: explained.employeeId,
      employeeCode: explained.employeeCode,
      name: explained.name,
      scopeLabels: [...new Set(matching.map((grant) => grant.scopeLabel))],
      reasons: [...new Set(matching.map((grant) => `${grant.roleName}: ${grant.reason}`))],
    });
  }
  people.sort((a, b) => a.name.localeCompare(b.name));
  return { permission, people };
}
