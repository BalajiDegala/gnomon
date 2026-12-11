import type { AuthUser } from '@gnomon/shared';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * Roles & permissions against MongoDB: automatic rules, custom roles limited by
 * attributes, editable system roles and the last-administrator guard. Runs only
 * with GNOMON_IMPORT_TEST_MONGODB_URI set to an isolated *_test database.
 */
const baseUri = process.env.GNOMON_IMPORT_TEST_MONGODB_URI;

function rolesUri(uri: string): string {
  const url = new URL(uri);
  const database = url.pathname.slice(1);
  if (!/^gnomon_import_changes_[a-z0-9_]*test$/.test(database)) {
    throw new Error('Use an isolated gnomon_import_changes_*test database');
  }
  url.pathname = `/${database.replace(/_test$/, '')}_roles_test`;
  return url.toString();
}

describe.skipIf(!baseUri)('roles & permissions with MongoDB', () => {
  let Employee: typeof import('../src/modules/employees/employee.model.js').Employee;
  let User: typeof import('../src/modules/auth/user.model.js').User;
  let Role: typeof import('../src/modules/roles/role.model.js').Role;
  let RoleAssignment: typeof import('../src/modules/roles/role.model.js').RoleAssignment;
  let DepartmentApprovalPolicy: typeof import('../src/modules/policies/department-approval-policy.model.js').DepartmentApprovalPolicy;
  let buildAuthUser: typeof import('../src/modules/auth/auth.service.js').buildAuthUser;
  let ensureSystemRoles: typeof import('../src/modules/roles/system-roles.js').ensureSystemRoles;
  let access: typeof import('../src/modules/roles/access.service.js');
  let security: typeof import('../src/modules/roles/security.service.js');
  let clearAccessRuleCache: typeof import('../src/modules/roles/access-rules.service.js').clearAccessRuleCache;
  let buildEmployeeScopeFilter: typeof import('../src/modules/employees/employee-scope.service.js').buildEmployeeScopeFilter;
  let canApproveLeave: typeof import('../src/modules/leaves/leave.service.js').canApproveLeave;

  beforeAll(async () => {
    ({ Employee } = await import('../src/modules/employees/employee.model.js'));
    ({ User } = await import('../src/modules/auth/user.model.js'));
    ({ Role, RoleAssignment } = await import('../src/modules/roles/role.model.js'));
    ({ DepartmentApprovalPolicy } =
      await import('../src/modules/policies/department-approval-policy.model.js'));
    ({ buildAuthUser } = await import('../src/modules/auth/auth.service.js'));
    ({ ensureSystemRoles } = await import('../src/modules/roles/system-roles.js'));
    access = await import('../src/modules/roles/access.service.js');
    security = await import('../src/modules/roles/security.service.js');
    ({ clearAccessRuleCache } = await import('../src/modules/roles/access-rules.service.js'));
    ({ buildEmployeeScopeFilter } =
      await import('../src/modules/employees/employee-scope.service.js'));
    ({ canApproveLeave } = await import('../src/modules/leaves/leave.service.js'));
    await mongoose.connect(rolesUri(baseUri!));
    await mongoose.connection.dropDatabase();
    await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).createIndexes()));
  }, 120_000);

  beforeEach(async () => {
    await Promise.all(
      Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({})),
    );
    clearAccessRuleCache();
    await ensureSystemRoles();
  });

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  async function person(code: string, department: string, extra: Record<string, unknown> = {}) {
    const employee = await Employee.create({
      employeeCode: code,
      firstName: code,
      lastName: 'Test',
      email: `${code.toLowerCase()}@example.test`,
      timezone: 'Asia/Kolkata',
      status: 'active',
      profileSource: 'users_csv',
      hrProfile: {
        source: 'users_csv',
        userId: code.toLowerCase(),
        mailId: `${code.toLowerCase()}@example.test`,
        fullName: `${code} Test`,
        designation: (extra.designation as string) ?? 'Artist',
        departmentName: department,
        emailTriggers: [],
        importedAt: new Date(),
      },
      ...Object.fromEntries(Object.entries(extra).filter(([key]) => key !== 'designation')),
    });
    const account = await User.create({
      employeeId: employee._id,
      email: `${code.toLowerCase()}@example.test`,
      passwordHash: await bcrypt.hash('correct-horse-battery', 4),
      status: 'active',
    });
    return { employee, account };
  }

  const authOf = async (account: { _id: unknown }) =>
    buildAuthUser((await User.findById(account._id).orFail().exec()) as never);

  async function admin(): Promise<AuthUser> {
    const { account } = await person('ADMIN', 'IT');
    const role = await Role.findOne({ code: 'SYSTEM_ADMIN' }).orFail().lean().exec();
    await RoleAssignment.create({ userId: account._id, roleId: role._id, scopeType: 'company' });
    return authOf(account);
  }

  it('gives everyone Employee, reporting managers their team, and the Approver 2 pool leave approval', async () => {
    const manager = await person('MGR', 'Roto');
    const artist = await person('ART', 'Roto', { reportingManagerId: manager.employee._id });
    const pool = await person('POOL', 'Prep');
    const other = await person('OTH', 'Comp');
    await DepartmentApprovalPolicy.create({
      departmentName: 'Roto',
      approvalSteps: 2,
      approver1EmployeeId: manager.employee._id,
      approver2EmployeeIds: [pool.employee._id],
    });

    const artistAuth = await authOf(artist.account);
    expect(artistAuth.grants.map((grant) => grant.roleCode)).toEqual(['EMPLOYEE']);
    expect(artistAuth.permissions).toContain('leave:create');

    const managerAuth = await authOf(manager.account);
    expect(managerAuth.grants.map((grant) => grant.roleCode)).toContain('REPORTING_MANAGER');
    expect(canApproveLeave(managerAuth, artist.employee.toObject())).toBe(true);
    expect(canApproveLeave(managerAuth, other.employee.toObject())).toBe(false);

    const poolAuth = await authOf(pool.account);
    const leaveGrant = poolAuth.grants.find((grant) => grant.roleCode === 'LEAVE_APPROVER');
    expect(leaveGrant?.scope).toMatchObject({
      type: 'attributes',
      conditions: [{ attribute: 'department', values: ['Roto'] }],
    });

    // Switching a built-in rule off takes the role away.
    const actor = await admin();
    const catalog = await access.getAccessCatalog(actor);
    const rule = catalog.rules.find((item) => item.builtIn === 'approver2_leave')!;
    expect(rule.matchedCount).toBe(1);
    await access.setAccessRuleEnabled(actor, rule.id, false);
    const after = await authOf(pool.account);
    expect(after.grants.some((grant) => grant.roleCode === 'LEAVE_APPROVER')).toBe(false);
  });

  it('limits a custom role to people matching attributes', async () => {
    const actor = await admin();
    const lead = await person('LEAD', 'Roto');
    const rotoArtist = await person('R1', 'Roto');
    const compArtist = await person('C1', 'Comp');

    await access.createAccessRole(actor, {
      code: 'TEAM_VIEWER',
      name: 'Team viewer',
      description: '',
      permissions: ['employee:read', 'attendance:all:read'],
    });
    await security.assignSecurityRole(actor, String(lead.account._id), {
      roleCode: 'TEAM_VIEWER',
      scopeType: 'attributes',
      scopeIds: [],
      conditions: [{ attribute: 'department', values: ['Roto'] }],
    });

    const leadAuth = await authOf(lead.account);
    const filter = await buildEmployeeScopeFilter(leadAuth, ['employee:read']);
    const visible = (await Employee.find(filter).lean().exec()).map((row) => row.employeeCode);
    expect(visible).toContain('R1');
    expect(visible).toContain('LEAD');
    expect(visible).not.toContain('C1');
    expect(rotoArtist && compArtist).toBeTruthy();

    const explained = await access.explainPersonAccess(actor, String(lead.employee._id));
    const custom = explained.grants.find((grant) => grant.roleCode === 'TEAM_VIEWER')!;
    expect(custom.scopeLabel).toBe('Department is Roto');
    expect(custom.source).toBe('assigned');

    const who = await access.whoCan(actor, 'attendance:all:read');
    expect(who.people.map((row) => row.employeeCode).sort()).toEqual(['ADMIN', 'LEAD']);
  });

  it('applies custom rules by attribute, with a preview', async () => {
    const actor = await admin();
    const supervisor = await person('SUP', 'Roto', { designation: 'Supervisor' });
    await person('R2', 'Roto');
    await person('C2', 'Comp');

    const preview = await access.previewAccessRule(actor, [
      { attribute: 'designation', values: ['Supervisor'] },
    ]);
    expect(preview.matchedCount).toBe(1);

    await access.createAccessRule(actor, {
      name: 'Supervisors approve their department',
      description: '',
      enabled: true,
      roleCode: 'REPORTING_MANAGER',
      appliesTo: [{ attribute: 'designation', values: ['Supervisor'] }],
      scope: 'own_department',
      scopeConditions: [],
    });
    const auth = await authOf(supervisor.account);
    const filter = await buildEmployeeScopeFilter(auth, ['employee:read']);
    const visible = (await Employee.find(filter).lean().exec()).map((row) => row.employeeCode);
    expect(visible.sort()).toEqual(['R2', 'SUP']);
    const explained = await access.explainPersonAccess(actor, String(supervisor.employee._id));
    expect(explained.grants.map((grant) => grant.reason)).toContain(
      'Rule: Supervisors approve their department',
    );
  });

  it('keeps changes to a system role, can reset it, and never removes the last administrator', async () => {
    const actor = await admin();
    const hr = await Role.findOne({ code: 'HR' }).orFail().lean().exec();
    await access.updateAccessRole(actor, String(hr._id), {
      name: 'HR team',
      description: 'Changed',
      permissions: ['employee:read'],
    });
    await ensureSystemRoles();
    let stored = await Role.findById(hr._id).orFail().lean().exec();
    expect(stored.permissions).toEqual(['employee:read']);
    expect(stored.customised).toBe(true);

    await access.resetAccessRole(actor, String(hr._id));
    stored = await Role.findById(hr._id).orFail().lean().exec();
    expect(stored.permissions).toContain('overtime:manage');
    expect(stored.customised).toBe(false);

    const systemAdmin = await Role.findOne({ code: 'SYSTEM_ADMIN' }).orFail().lean().exec();
    await expect(
      access.updateAccessRole(actor, String(systemAdmin._id), {
        name: 'System Administrator',
        description: '',
        permissions: ['audit:read'],
      }),
    ).rejects.toMatchObject({ code: 'LAST_ADMIN' });

    // The only administrator cannot be disabled by someone else either.
    const other = await person('OPS', 'IT');
    const custom = await access.createAccessRole(actor, {
      code: 'ROLE_ADMIN',
      name: 'Role admin',
      description: '',
      permissions: ['roles:manage'],
    });
    const roleAdmin = custom.roles.find((role) => role.code === 'ROLE_ADMIN')!;
    await security.assignSecurityRole(actor, String(other.account._id), {
      roleCode: 'ROLE_ADMIN',
      scopeType: 'company',
      scopeIds: [],
      conditions: [],
    });
    const opsAuth = await authOf(other.account);
    await expect(
      security.updateEmployeeAccount(opsAuth, actor.id, { status: 'inactive' }),
    ).resolves.toBeTruthy();
    // Now OPS is the only one left: emptying its role is refused.
    await expect(
      access.updateAccessRole(opsAuth, roleAdmin.id, {
        name: 'Role admin',
        description: '',
        permissions: [],
      }),
    ).rejects.toMatchObject({ code: 'LAST_ADMIN' });
  });
});
