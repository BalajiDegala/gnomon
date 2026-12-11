import type { AuthUser } from '@gnomon/shared';
import mongoose, { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * Approver sources against MongoDB: department by default, users.csv and manual
 * overrides, "Keep as it is", and reporting manager = effective Approver 1.
 * Runs only with GNOMON_IMPORT_TEST_MONGODB_URI set to an isolated *_test database.
 */
const baseUri = process.env.GNOMON_IMPORT_TEST_MONGODB_URI;

function approversUri(uri: string): string {
  const url = new URL(uri);
  const database = url.pathname.slice(1);
  if (!/^gnomon_import_changes_[a-z0-9_]*test$/.test(database)) {
    throw new Error('Use an isolated gnomon_import_changes_*test database');
  }
  url.pathname = `/${database.replace(/_test$/, '')}_approvers_test`;
  return url.toString();
}

const header =
  'Emp ID,User ID,Mail ID,Emp name,New Designation,Dept,Leave Approver 1,Leave Approver 2,Email Triggers';
function csv(rows: Array<[code: string, name: string, approver1?: string]>): string {
  return [
    header,
    ...rows.map(
      ([code, name, approver1 = '']) =>
        `${code},${code.toLowerCase()},${code.toLowerCase()}@example.invalid,${name},Artist,Roto,${approver1},,`,
    ),
  ].join('\n');
}

describe.skipIf(!baseUri)('approver sources with MongoDB', () => {
  let Employee: typeof import('../src/modules/employees/employee.model.js').Employee;
  let DepartmentApprovalPolicy: typeof import('../src/modules/policies/department-approval-policy.model.js').DepartmentApprovalPolicy;
  let importUserDirectoryCsv: typeof import('../src/modules/imports/user-directory-import.service.js').importUserDirectoryCsv;
  let approvers: typeof import('../src/modules/employees/approvers.service.js');
  let updateDepartmentApprovalPolicy: typeof import('../src/modules/policies/approval-policy.service.js').updateDepartmentApprovalPolicy;
  let listEmployees: typeof import('../src/modules/employees/employee.service.js').listEmployees;

  const actorId = String(new Types.ObjectId());
  const admin: AuthUser = {
    id: actorId,
    employeeId: String(new Types.ObjectId()),
    employeeCode: 'ADMIN',
    displayName: 'Admin',
    email: 'admin@example.test',
    permissions: ['approvers:manage', 'employee:read'],
    scopes: [{ type: 'company', ids: [] }],
    grants: [
      {
        roleCode: 'SYSTEM_ADMIN',
        permissions: ['approvers:manage', 'employee:read'],
        scope: { type: 'company', ids: [] },
      },
    ],
  };

  beforeAll(async () => {
    ({ Employee } = await import('../src/modules/employees/employee.model.js'));
    ({ DepartmentApprovalPolicy } =
      await import('../src/modules/policies/department-approval-policy.model.js'));
    ({ importUserDirectoryCsv } =
      await import('../src/modules/imports/user-directory-import.service.js'));
    approvers = await import('../src/modules/employees/approvers.service.js');
    ({ updateDepartmentApprovalPolicy } =
      await import('../src/modules/policies/approval-policy.service.js'));
    ({ listEmployees } = await import('../src/modules/employees/employee.service.js'));
    await mongoose.connect(approversUri(baseUri!));
    await mongoose.connection.dropDatabase();
    await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).createIndexes()));
  }, 120_000);

  beforeEach(async () => {
    await Promise.all(
      Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({})),
    );
  });

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  const byCode = async (code: string) => Employee.findOne({ employeeCode: code }).orFail().exec();
  const managerOf = async (code: string) => {
    const employee = await byCode(code);
    if (!employee.reportingManagerId) return null;
    return (await Employee.findById(employee.reportingManagerId).orFail().exec()).employeeCode;
  };

  it('follows the department by default, keeps overrides, and honours Keep as it is', async () => {
    const first = csv([
      ['APR01', 'Alpha Ann'],
      ['APR02', 'Bravo Ben'],
      ['APR03', 'Charlie Cid'],
      ['EMP01', 'Pat Ash', 'Alpha Ann'],
      ['EMP02', 'Pat Bea', 'Alpha Ann'],
      ['EMP03', 'Pat Cy', 'Bravo Ben'],
      ['EMP04', 'Pat Dee'],
    ]);
    await importUserDirectoryCsv({ fileName: 'users.csv', importedBy: actorId, csvText: first });

    // Most rows say Alpha Ann, so she is the department's Approver 1.
    const roto = await DepartmentApprovalPolicy.findOne({ departmentName: 'Roto' }).orFail().lean();
    expect(String(roto.approver1EmployeeId)).toBe(String((await byCode('APR01'))._id));
    expect((await byCode('EMP01')).approverSetup?.source).toBe('department');
    expect((await byCode('EMP04')).approverSetup?.source).toBe('department');
    expect((await byCode('EMP03')).approverSetup?.source).toBe('users_csv');
    expect(await managerOf('EMP01')).toBe('APR01');
    expect(await managerOf('EMP04')).toBe('APR01');
    expect(await managerOf('EMP03')).toBe('APR02');

    // Set EMP02 by hand to Bravo Ben.
    const emp02 = await byCode('EMP02');
    const apr02 = await byCode('APR02');
    const apr03 = await byCode('APR03');
    const result = await approvers.updateApprovers(admin, {
      employeeIds: [String(emp02._id)],
      action: 'set',
      approver1EmployeeId: String(apr02._id),
      approver2EmployeeIds: [],
      lock: false,
    });
    expect(result).toEqual({ updated: 1, skipped: [] });
    expect(await managerOf('EMP02')).toBe('APR02');

    // The department changes to Charlie Cid: only people following it move.
    await updateDepartmentApprovalPolicy(admin, String(roto._id), {
      approvalSteps: 1,
      approver1EmployeeId: String(apr03._id),
      approver2EmployeeIds: [],
      emailTriggers: [],
    });
    expect(await managerOf('EMP01')).toBe('APR03');
    expect(await managerOf('EMP04')).toBe('APR03');
    expect(await managerOf('EMP02')).toBe('APR02');
    expect(await managerOf('EMP03')).toBe('APR02');

    // Keep EMP02 as it is, then load a CSV with no approvers for anyone.
    await approvers.updateApprovers(admin, {
      employeeIds: [String(emp02._id)],
      action: 'lock',
      approver1EmployeeId: null,
      approver2EmployeeIds: [],
      lock: false,
    });
    await importUserDirectoryCsv({
      fileName: 'users.csv',
      importedBy: actorId,
      csvText: csv([
        ['APR01', 'Alpha Ann'],
        ['APR02', 'Bravo Ben'],
        ['APR03', 'Charlie Cid'],
        ['EMP01', 'Pat Ash'],
        ['EMP02', 'Pat Bea'],
        ['EMP03', 'Pat Cy'],
        ['EMP04', 'Pat Dee'],
      ]),
    });
    // EMP03 (CSV override, not kept) goes back to the department; EMP02 is kept.
    expect((await byCode('EMP03')).approverSetup?.source).toBe('department');
    expect(await managerOf('EMP03')).toBe('APR03');
    expect((await byCode('EMP02')).approverSetup).toMatchObject({ source: 'manual', locked: true });
    expect(await managerOf('EMP02')).toBe('APR02');

    // The People page shows where each person's approvers come from.
    const directory = await listEmployees(admin, { status: 'active' });
    const row = directory.employees.find((employee) => employee.employeeCode === 'EMP02')!;
    expect(row.approvers).toMatchObject({
      source: 'manual',
      locked: true,
      approver1: { employeeCode: 'APR02' },
    });
    expect(directory.canManageApprovers).toBe(true);

    // Back to the department.
    await approvers.updateApprovers(admin, {
      employeeIds: [String(emp02._id)],
      action: 'reset',
      approver1EmployeeId: null,
      approver2EmployeeIds: [],
      lock: false,
    });
    expect((await byCode('EMP02')).approverSetup).toMatchObject({
      source: 'department',
      locked: false,
    });
    expect(await managerOf('EMP02')).toBe('APR03');
  });

  it('never makes someone their own approver', async () => {
    await importUserDirectoryCsv({
      fileName: 'users.csv',
      importedBy: actorId,
      csvText: csv([
        ['APR01', 'Alpha Ann'],
        ['EMP01', 'Pat Ash', 'Alpha Ann'],
      ]),
    });
    const apr01 = await byCode('APR01');
    const result = await approvers.updateApprovers(admin, {
      employeeIds: [String(apr01._id), String((await byCode('EMP01'))._id)],
      action: 'set',
      approver1EmployeeId: String(apr01._id),
      approver2EmployeeIds: [],
      lock: false,
    });
    expect(result.updated).toBe(1);
    expect(result.skipped).toEqual([
      expect.objectContaining({ reason: 'Cannot be their own Approver 1' }),
    ]);
    expect(await managerOf('APR01')).toBeNull();
  });

  it('turns existing users.csv approvers that differ from the department into CSV overrides once', async () => {
    const policy = await DepartmentApprovalPolicy.create({
      departmentName: 'Roto',
      approvalSteps: 1,
    });
    const make = (code: string, extra: Record<string, unknown> = {}) =>
      Employee.create({
        employeeCode: code,
        firstName: code,
        lastName: 'Test',
        email: `${code.toLowerCase()}@example.test`,
        timezone: 'Asia/Kolkata',
        status: 'active',
        profileSource: 'users_csv',
        approverSetup: null,
        ...extra,
      });
    const lead = await make('LEAD');
    const other = await make('OTHER');
    await DepartmentApprovalPolicy.updateOne(
      { _id: policy._id },
      { $set: { approver1EmployeeId: lead._id } },
    );
    const profile = (approver1: Types.ObjectId) => ({
      hrProfile: {
        source: 'users_csv',
        userId: 'x',
        mailId: 'x@example.test',
        fullName: 'X',
        designation: 'Artist',
        departmentName: 'Roto',
        leaveApprover1Name: null,
        leaveApprover2Name: null,
        approver1EmployeeId: approver1,
        approver2EmployeeId: null,
        emailTriggers: [],
        importedAt: new Date(),
      },
    });
    await make('SAME', profile(lead._id));
    await make('DIFF', profile(other._id));
    await Employee.updateMany({}, { $unset: { approverSetup: 1 } });

    expect(await approvers.ensureApproverSetup()).toBe(4);
    expect((await byCode('SAME')).approverSetup?.source).toBe('department');
    expect((await byCode('DIFF')).approverSetup?.source).toBe('users_csv');
    await approvers.syncReportingManagers();
    expect(await managerOf('SAME')).toBe('LEAD');
    expect(await managerOf('DIFF')).toBe('OTHER');
    expect(await approvers.ensureApproverSetup()).toBe(0);
  });
});
