import {
  CreateDepartmentRequestSchema,
  type ApprovalEmployeeOption,
  type ApprovalPreferencesDto,
  type AuthUser,
  type CreateDepartmentRequest,
  type DepartmentApprovalPolicyDto,
  type UpdateDepartmentApprovalPolicyRequest,
} from '@gnomon/shared';
import { syncReportingManagers } from '../employees/approvers.service.js';
import { Types } from 'mongoose';

import { HttpError } from '../../middleware/errors.js';
import { User } from '../auth/user.model.js';
import { Employee } from '../employees/employee.model.js';
import { AccessRule } from '../roles/access-rule.model.js';
import { Role, RoleAssignment } from '../roles/role.model.js';
import { recordEvent } from '../system-events/system-event.service.js';
import {
  DepartmentApprovalPolicy,
  type DepartmentApprovalPolicyRecord,
} from './department-approval-policy.model.js';

function employeeName(employee: {
  firstName: string;
  lastName: string;
  hrProfile?: { fullName: string } | null;
}) {
  return employee.hrProfile?.fullName ?? `${employee.firstName} ${employee.lastName}`.trim();
}

function option(
  employee: {
    _id: unknown;
    employeeCode: string;
    firstName: string;
    lastName: string;
    email: string;
    hrProfile?: { fullName: string; mailId: string; departmentName: string } | null;
  },
  readiness: { hasActiveAccount: boolean; canApproveLeave: boolean },
): ApprovalEmployeeOption {
  return {
    id: String(employee._id),
    employeeCode: employee.employeeCode,
    displayName: employeeName(employee),
    email: employee.hrProfile?.mailId ?? employee.email,
    departmentName: employee.hrProfile?.departmentName || null,
    ...readiness,
  };
}

async function directory() {
  return Employee.find({ status: 'active', profileSource: 'users_csv' })
    .sort({ 'hrProfile.fullName': 1, employeeCode: 1 })
    .lean()
    .exec();
}

function toDto(
  policy:
    DepartmentApprovalPolicyRecord | (Record<string, unknown> & DepartmentApprovalPolicyRecord),
  employeesById: Map<string, ApprovalEmployeeOption>,
  employeeCount: number,
): DepartmentApprovalPolicyDto {
  const approver2Ids =
    policy.approver2EmployeeIds?.length > 0
      ? policy.approver2EmployeeIds
      : policy.approver2EmployeeId
        ? [policy.approver2EmployeeId]
        : [];
  const approver2s = approver2Ids.flatMap((employeeId) => {
    const employee = employeesById.get(String(employeeId));
    return employee ? [employee] : [];
  });
  const importedApprover2Names =
    policy.importedApprover2Names?.length > 0
      ? policy.importedApprover2Names
      : policy.importedApprover2Name
        ? [policy.importedApprover2Name]
        : [];
  return {
    id: String(policy._id),
    departmentName: policy.departmentName,
    approvalSteps: policy.approvalSteps,
    approver1: policy.approver1EmployeeId
      ? (employeesById.get(String(policy.approver1EmployeeId)) ?? null)
      : null,
    approver2: approver2s[0] ?? null,
    approver2s,
    importedApprover1Name: policy.importedApprover1Name,
    importedApprover2Name: policy.importedApprover2Name,
    importedApprover2Names,
    emailTriggers: policy.emailTriggers,
    employeeCount,
    version: policy.version,
    updatedAt: policy.updatedAt.toISOString(),
  };
}

export async function listApprovalPreferences(): Promise<ApprovalPreferencesDto> {
  const [employees, policies, approvalRoles] = await Promise.all([
    directory(),
    DepartmentApprovalPolicy.find().sort({ departmentName: 1 }).exec(),
    Role.find({ permissions: 'leave:approve' }).select({ _id: 1 }).lean().exec(),
  ]);
  const users = await User.find({
    employeeId: { $in: employees.map((employee) => employee._id) },
    status: 'active',
  })
    .select({ employeeId: 1 })
    .lean()
    .exec();
  const now = new Date();
  const assignments = await RoleAssignment.find({
    userId: { $in: users.map((user) => user._id) },
    roleId: { $in: approvalRoles.map((role) => role._id) },
    validFrom: { $lte: now },
    $or: [{ validUntil: null }, { validUntil: { $gt: now } }],
  })
    .select({ userId: 1 })
    .lean()
    .exec();
  const employeeByUserId = new Map(
    users.map((user) => [String(user._id), String(user.employeeId)]),
  );
  const activeAccountEmployeeIds = new Set(users.map((user) => String(user.employeeId)));
  const leaveApproverEmployeeIds = new Set(
    assignments.flatMap((assignment) => {
      const employeeId = employeeByUserId.get(String(assignment.userId));
      return employeeId ? [employeeId] : [];
    }),
  );
  const employeeOptions = employees.map((employee) =>
    option(employee, {
      hasActiveAccount: activeAccountEmployeeIds.has(String(employee._id)),
      canApproveLeave: leaveApproverEmployeeIds.has(String(employee._id)),
    }),
  );
  const byId = new Map(employeeOptions.map((employee) => [employee.id, employee]));
  const counts = new Map<string, number>();
  for (const employee of employees) {
    const department = employee.hrProfile?.departmentName;
    if (department) counts.set(department, (counts.get(department) ?? 0) + 1);
  }
  return {
    employeeOptions,
    policies: policies.map((policy) => toDto(policy, byId, counts.get(policy.departmentName) ?? 0)),
  };
}

export async function updateDepartmentApprovalPolicy(
  user: AuthUser,
  policyId: string,
  input: UpdateDepartmentApprovalPolicyRequest,
): Promise<ApprovalPreferencesDto> {
  const requestedApprover2Ids =
    input.approver2EmployeeIds.length > 0
      ? input.approver2EmployeeIds
      : input.approver2EmployeeId
        ? [input.approver2EmployeeId]
        : [];
  const approver2EmployeeIds = input.approvalSteps === 2 ? [...new Set(requestedApprover2Ids)] : [];
  const approverIds = [...new Set([input.approver1EmployeeId, ...approver2EmployeeIds])];
  const count = await Employee.countDocuments({
    _id: { $in: approverIds.map((id) => new Types.ObjectId(id)) },
    status: 'active',
    profileSource: 'users_csv',
  });
  if (count !== approverIds.length) {
    throw new HttpError(400, 'One or more approvers are not active HR users', 'INVALID_APPROVER');
  }
  const updated = await DepartmentApprovalPolicy.findByIdAndUpdate(
    policyId,
    {
      $set: {
        approvalSteps: input.approvalSteps,
        approver1EmployeeId: new Types.ObjectId(input.approver1EmployeeId),
        approver2EmployeeId: approver2EmployeeIds[0]
          ? new Types.ObjectId(approver2EmployeeIds[0])
          : null,
        approver2EmployeeIds: approver2EmployeeIds.map((id) => new Types.ObjectId(id)),
        emailTriggers: [...new Set(input.emailTriggers.map((email) => email.toLowerCase()))],
        updatedByUserId: new Types.ObjectId(user.id),
      },
      $inc: { version: 1 },
    },
    { returnDocument: 'after', runValidators: true },
  ).exec();
  if (!updated) throw new HttpError(404, 'Approval policy not found', 'POLICY_NOT_FOUND');
  // People following the department get its new Approver 1 as reporting manager;
  // people with their own approvers (users.csv / manual) are left alone.
  await syncReportingManagers();
  return listApprovalPreferences();
}

/* ------------------------------------------------------------ departments */

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function assertNameFree(departmentName: string, exceptId?: Types.ObjectId) {
  const clash = await DepartmentApprovalPolicy.findOne({
    departmentName: new RegExp(`^${escapeRegex(departmentName)}$`, 'i'),
    ...(exceptId ? { _id: { $ne: exceptId } } : {}),
  })
    .select({ departmentName: 1 })
    .lean()
    .exec();
  if (clash) {
    throw new HttpError(
      409,
      `A department called "${clash.departmentName}" already exists`,
      'DEPARTMENT_EXISTS',
    );
  }
}

async function assertApprovers(approverIds: string[]) {
  if (approverIds.length === 0) return;
  const count = await Employee.countDocuments({
    _id: { $in: approverIds.map((id) => new Types.ObjectId(id)) },
    status: 'active',
    profileSource: 'users_csv',
  });
  if (count !== approverIds.length) {
    throw new HttpError(400, 'One or more approvers are not active HR users', 'INVALID_APPROVER');
  }
}

/** Access rules and attribute-scoped roles that name a department follow a rename. */
async function renameInAccessConditions(from: string, to: string) {
  const filters = { arrayFilters: [{ 'c.attribute': 'department' }, { v: from }] };
  await Promise.all([
    RoleAssignment.updateMany(
      { conditions: { $elemMatch: { attribute: 'department', values: from } } },
      { $set: { 'conditions.$[c].values.$[v]': to } },
      filters,
    ).exec(),
    AccessRule.updateMany(
      { appliesTo: { $elemMatch: { attribute: 'department', values: from } } },
      { $set: { 'appliesTo.$[c].values.$[v]': to } },
      filters,
    ).exec(),
    AccessRule.updateMany(
      { scopeConditions: { $elemMatch: { attribute: 'department', values: from } } },
      { $set: { 'scopeConditions.$[c].values.$[v]': to } },
      filters,
    ).exec(),
  ]);
}

function departmentEvent(user: AuthUser, action: string, message: string, metadata: object) {
  recordEvent({
    category: 'administration',
    action: `department.${action}`,
    severity: 'info',
    outcome: 'success',
    message: `${user.displayName} ${message}`,
    metadata: metadata as Record<string, unknown>,
  });
}

/** A new department, with approvers now or later. */
export async function createDepartment(
  user: AuthUser,
  input: CreateDepartmentRequest,
): Promise<ApprovalPreferencesDto> {
  const value = CreateDepartmentRequestSchema.parse(input);
  await assertNameFree(value.departmentName);
  const pool = value.approvalSteps === 2 ? [...new Set(value.approver2EmployeeIds)] : [];
  await assertApprovers([
    ...(value.approver1EmployeeId ? [value.approver1EmployeeId] : []),
    ...pool,
  ]);
  await DepartmentApprovalPolicy.create({
    departmentName: value.departmentName,
    approvalSteps: value.approvalSteps,
    approver1EmployeeId: value.approver1EmployeeId
      ? new Types.ObjectId(value.approver1EmployeeId)
      : null,
    approver2EmployeeId: pool[0] ? new Types.ObjectId(pool[0]) : null,
    approver2EmployeeIds: pool.map((id) => new Types.ObjectId(id)),
    importedApprover1Name: null,
    importedApprover2Name: null,
    importedApprover2Names: [],
    emailTriggers: [],
    version: 1,
    updatedByUserId: new Types.ObjectId(user.id),
  });
  departmentEvent(user, 'created', `added the department ${value.departmentName}`, {
    departmentName: value.departmentName,
  });
  return listApprovalPreferences();
}

/** Renames a department; everyone in it, and rules naming it, move to the new name. */
export async function renameDepartment(
  user: AuthUser,
  policyId: string,
  departmentName: string,
): Promise<ApprovalPreferencesDto> {
  const policy = await DepartmentApprovalPolicy.findById(policyId).exec();
  if (!policy) throw new HttpError(404, 'Department not found', 'POLICY_NOT_FOUND');
  const from = policy.departmentName;
  const to = departmentName.trim();
  if (from === to) return listApprovalPreferences();
  await assertNameFree(to, policy._id);
  policy.departmentName = to;
  policy.version += 1;
  policy.updatedByUserId = new Types.ObjectId(user.id);
  await policy.save();
  const moved = await Employee.updateMany(
    { 'hrProfile.departmentName': from },
    { $set: { 'hrProfile.departmentName': to } },
  ).exec();
  await renameInAccessConditions(from, to);
  departmentEvent(user, 'renamed', `renamed the department ${from} to ${to}`, {
    from,
    to,
    people: moved.modifiedCount,
  });
  return listApprovalPreferences();
}

/**
 * Moves everyone from one department into another and removes the first, e.g.
 * to fold a spelling variant from Active Directory into the real department.
 * People following the department get the target's approvers.
 */
export async function mergeDepartment(
  user: AuthUser,
  policyId: string,
  intoPolicyId: string,
): Promise<ApprovalPreferencesDto> {
  if (policyId === intoPolicyId) {
    throw new HttpError(400, 'Choose a different department to merge into', 'MERGE_SAME');
  }
  const [source, target] = await Promise.all([
    DepartmentApprovalPolicy.findById(policyId).exec(),
    DepartmentApprovalPolicy.findById(intoPolicyId).exec(),
  ]);
  if (!source || !target) throw new HttpError(404, 'Department not found', 'POLICY_NOT_FOUND');
  const moved = await Employee.updateMany(
    { 'hrProfile.departmentName': source.departmentName },
    { $set: { 'hrProfile.departmentName': target.departmentName } },
  ).exec();
  await renameInAccessConditions(source.departmentName, target.departmentName);
  await source.deleteOne();
  await syncReportingManagers();
  departmentEvent(
    user,
    'merged',
    `merged the department ${source.departmentName} into ${target.departmentName}`,
    { from: source.departmentName, into: target.departmentName, people: moved.modifiedCount },
  );
  return listApprovalPreferences();
}

/** Removes a department nobody is in (active or inactive). */
export async function deleteDepartment(
  user: AuthUser,
  policyId: string,
): Promise<ApprovalPreferencesDto> {
  const policy = await DepartmentApprovalPolicy.findById(policyId).exec();
  if (!policy) throw new HttpError(404, 'Department not found', 'POLICY_NOT_FOUND');
  const people = await Employee.countDocuments({
    'hrProfile.departmentName': policy.departmentName,
  });
  if (people > 0) {
    throw new HttpError(
      409,
      `${people} ${people === 1 ? 'person is' : 'people are'} still in ${policy.departmentName}. Move them, or merge the department into another one.`,
      'DEPARTMENT_NOT_EMPTY',
    );
  }
  await policy.deleteOne();
  departmentEvent(user, 'deleted', `removed the department ${policy.departmentName}`, {
    departmentName: policy.departmentName,
  });
  return listApprovalPreferences();
}

/** Department names, for choosing a person's department. */
export async function listDepartmentNames(): Promise<string[]> {
  const policies = await DepartmentApprovalPolicy.find()
    .select({ departmentName: 1 })
    .sort({ departmentName: 1 })
    .lean()
    .exec();
  return policies.map((policy) => policy.departmentName);
}
