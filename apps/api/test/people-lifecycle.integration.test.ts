import { getWorkDate, type AuthUser } from '@gnomon/shared';
import mongoose, { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * People lifecycle against MongoDB: "Count attendance (LOP)", deactivation and
 * what Attendance details shows, bulk status / attendance / location changes,
 * and adding, renaming, merging and removing departments.
 * Runs only with GNOMON_IMPORT_TEST_MONGODB_URI set to an isolated *_test database.
 */
const baseUri = process.env.GNOMON_IMPORT_TEST_MONGODB_URI;

function lifecycleUri(uri: string): string {
  const url = new URL(uri);
  const database = url.pathname.slice(1);
  if (!/^gnomon_import_changes_[a-z0-9_]*test$/.test(database)) {
    throw new Error('Use an isolated gnomon_import_changes_*test database');
  }
  url.pathname = `/${database.replace(/_test$/, '')}_people_test`;
  return url.toString();
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

describe.skipIf(!baseUri)('people lifecycle with MongoDB', () => {
  let Employee: typeof import('../src/modules/employees/employee.model.js').Employee;
  let User: typeof import('../src/modules/auth/user.model.js').User;
  let DailyTimecard: typeof import('../src/modules/reconciliation/daily-timecard.model.js').DailyTimecard;
  let Location: typeof import('../src/modules/employees/location.model.js').Location;
  let DepartmentApprovalPolicy: typeof import('../src/modules/policies/department-approval-policy.model.js').DepartmentApprovalPolicy;
  let AccessRule: typeof import('../src/modules/roles/access-rule.model.js').AccessRule;
  let employees: typeof import('../src/modules/employees/employee.service.js');
  let bulk: typeof import('../src/modules/employees/employee-bulk.service.js');
  let departments: typeof import('../src/modules/policies/approval-policy.service.js');
  let reporting: typeof import('../src/modules/reporting/reporting.service.js');
  let ensureDaily: typeof import('../src/modules/reconciliation/daily-attendance.job.js').ensureDailyAttendanceRecords;
  let isWorkingDay: typeof import('../src/modules/reconciliation/reconciliation.service.js').isWorkingDay;
  let reconcile: typeof import('../src/modules/reconciliation/reconciliation.service.js').reconcileDailyTimecard;
  let listActionItems: typeof import('../src/modules/timecard/action-items.service.js').listAttendanceActionItems;

  let hr: AuthUser;
  const today = getWorkDate(new Date());

  beforeAll(async () => {
    ({ Employee } = await import('../src/modules/employees/employee.model.js'));
    ({ User } = await import('../src/modules/auth/user.model.js'));
    ({ DailyTimecard } = await import('../src/modules/reconciliation/daily-timecard.model.js'));
    ({ Location } = await import('../src/modules/employees/location.model.js'));
    ({ DepartmentApprovalPolicy } =
      await import('../src/modules/policies/department-approval-policy.model.js'));
    ({ AccessRule } = await import('../src/modules/roles/access-rule.model.js'));
    employees = await import('../src/modules/employees/employee.service.js');
    bulk = await import('../src/modules/employees/employee-bulk.service.js');
    departments = await import('../src/modules/policies/approval-policy.service.js');
    reporting = await import('../src/modules/reporting/reporting.service.js');
    ({ ensureDailyAttendanceRecords: ensureDaily } =
      await import('../src/modules/reconciliation/daily-attendance.job.js'));
    ({ isWorkingDay, reconcileDailyTimecard: reconcile } =
      await import('../src/modules/reconciliation/reconciliation.service.js'));
    ({ listAttendanceActionItems: listActionItems } =
      await import('../src/modules/timecard/action-items.service.js'));
    await mongoose.connect(lifecycleUri(baseUri!));
    await mongoose.connection.dropDatabase();
    await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).createIndexes()));
  }, 120_000);

  beforeEach(async () => {
    await Promise.all(
      Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({})),
    );
    const admin = await Employee.create({
      employeeCode: 'HR01',
      firstName: 'Hr',
      lastName: 'Admin',
      email: 'hr01@example.test',
      timezone: 'Asia/Kolkata',
      profileSource: 'users_csv',
      status: 'active',
    });
    const permissions = [
      'employee:read',
      'employee:update',
      'employee:delete',
      'attendance:all:read',
      'approvers:manage',
    ] as AuthUser['permissions'];
    hr = {
      id: String(new Types.ObjectId()),
      employeeId: String(admin._id),
      employeeCode: 'HR01',
      displayName: 'Hr Admin',
      email: 'hr01@example.test',
      permissions,
      scopes: [{ type: 'company', ids: [] }],
      grants: [{ roleCode: 'HR', permissions, scope: { type: 'company', ids: [] } }],
    };
  });

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  const lastWorkingDayBefore = (date: string) => {
    let day = addDays(date, -1);
    while (!isWorkingDay(day)) day = addDays(day, -1);
    return day;
  };

  it('counts attendance (LOP) only once ticked, back-fills from the chosen day and removes it when stopped', async () => {
    const off = await employees.createEmployee(hr, {
      employeeCode: 'NEW01',
      firstName: 'New',
      lastName: 'Person',
      email: 'new01@example.test',
      timezone: 'Asia/Kolkata',
      countsAttendance: false,
    });
    expect(off.attendance).toEqual({ counted: false, from: null });
    const on = await employees.createEmployee(hr, {
      employeeCode: 'NEW02',
      firstName: 'Counted',
      lastName: 'Person',
      email: 'new02@example.test',
      timezone: 'Asia/Kolkata',
      countsAttendance: true,
    });
    expect(on.attendance).toEqual({ counted: true, from: today });

    await ensureDaily(today);
    const rowsFor = (id: string) => DailyTimecard.find({ employeeId: id }).lean();
    expect(await rowsFor(off.id)).toHaveLength(0);
    expect((await rowsFor(on.id)).length).toBe(isWorkingDay(today) ? 1 : 0);

    // Tick it, counted from ten days ago: the working days since are filled in.
    const from = addDays(today, -10);
    const expected: string[] = [];
    for (let day = from; day <= today; day = addDays(day, 1)) {
      if (isWorkingDay(day)) expected.push(day);
    }
    const counted = await employees.updateEmployee(hr, off.id, {
      countsAttendance: true,
      countsAttendanceFrom: from,
    });
    expect(counted.attendance).toEqual({ counted: true, from });
    expect((await rowsFor(off.id)).map((row) => row.workDate).sort()).toEqual(expected);

    // A day with real attendance survives stopping; automatic LOP days do not.
    const evidenceDay = expected[0]!;
    await DailyTimecard.updateOne(
      { employeeId: off.id, workDate: evidenceDay },
      { $set: { 'sourceSummary.website.sessionCount': 1, 'calculated.status': 'partial' } },
    );
    await expect(
      employees.updateEmployee(hr, off.id, {
        countsAttendance: true,
        countsAttendanceFrom: addDays(today, 1),
      }),
    ).rejects.toMatchObject({ code: 'COUNT_FROM_FUTURE' });
    await expect(
      employees.updateEmployee(hr, off.id, {
        countsAttendance: true,
        countsAttendanceFrom: addDays(today, -200),
      }),
    ).rejects.toMatchObject({ code: 'COUNT_FROM_TOO_OLD' });
    const stopped = await employees.updateEmployee(hr, off.id, { countsAttendance: false });
    expect(stopped.attendance.counted).toBe(false);
    expect((await rowsFor(off.id)).map((row) => row.workDate)).toEqual([evidenceDay]);
  });

  it('hides automatic LOP that does not count: from Catch-up, and inactive people from Attendance details', async () => {
    const person = await employees.createEmployee(hr, {
      employeeCode: 'LOP01',
      firstName: 'Lop',
      lastName: 'Person',
      email: 'lop01@example.test',
      timezone: 'Asia/Kolkata',
      countsAttendance: false,
    });
    const day = lastWorkingDayBefore(today);
    // A row made on demand (e.g. by viewing the day) for someone not counted.
    await reconcile(person.id, day);
    expect((await listActionItems(person.id)).items).toHaveLength(0);
    let details = await reporting.buildAttendanceDetails(hr, { month: day.slice(0, 7) });
    expect(details.rows.some((row) => row.employeeId === person.id)).toBe(false);

    // Counted from that day: the LOP day needs an answer and is reported.
    await employees.updateEmployee(hr, person.id, {
      countsAttendance: true,
      countsAttendanceFrom: day,
    });
    expect((await listActionItems(person.id)).items.map((item) => item.workDate)).toContain(day);
    details = await reporting.buildAttendanceDetails(hr, { month: day.slice(0, 7) });
    expect(details.rows.some((row) => row.employeeId === person.id && row.workDate === day)).toBe(
      true,
    );

    // Deactivated: hidden from Attendance details unless asked for; reactivated with the login.
    await User.create({
      employeeId: person.id,
      email: 'lop01@example.test',
      passwordHash: 'x',
      authSource: 'local',
    });
    const inactive = await employees.updateEmployee(hr, person.id, { status: 'inactive' });
    expect(inactive.deactivatedOn).toBe(today);
    expect((await User.findOne({ employeeId: person.id }).lean())?.status).toBe('inactive');
    expect(await DailyTimecard.exists({ employeeId: person.id, workDate: today })).toBeNull();
    details = await reporting.buildAttendanceDetails(hr, { month: day.slice(0, 7) });
    expect(details.rows.some((row) => row.employeeId === person.id)).toBe(false);
    details = await reporting.buildAttendanceDetails(hr, {
      month: day.slice(0, 7),
      includeInactive: true,
    });
    expect(details.rows.some((row) => row.employeeId === person.id && row.workDate === day)).toBe(
      true,
    );
    const active = await employees.updateEmployee(hr, person.id, { status: 'active' });
    expect(active.deactivatedOn).toBeNull();
    expect((await User.findOne({ employeeId: person.id }).lean())?.status).toBe('active');
  });

  it('changes many people at once: activate, count attendance, set location; deactivate needs a password', async () => {
    const make = (code: string) =>
      employees.createEmployee(hr, {
        employeeCode: code,
        firstName: code,
        lastName: 'Bulk',
        email: `${code.toLowerCase()}@example.test`,
        timezone: 'Asia/Kolkata',
        countsAttendance: false,
      });
    const people = [await make('BLK01'), await make('BLK02')];
    const ids = people.map((person) => person.id);
    await Employee.updateMany({ _id: { $in: ids } }, { $set: { status: 'inactive' } });

    await expect(
      bulk.bulkEmployeeAction(hr, { action: 'deactivate', employeeIds: ids }, null),
    ).rejects.toThrow();

    const activated = await bulk.bulkEmployeeAction(
      hr,
      { action: 'activate', employeeIds: ids },
      null,
    );
    expect(activated.done).toHaveLength(2);
    expect(await Employee.countDocuments({ _id: { $in: ids }, status: 'active' })).toBe(2);

    const counted = await bulk.bulkEmployeeAction(
      hr,
      { action: 'count_attendance', employeeIds: ids, countFrom: today },
      null,
    );
    expect(counted.done).toHaveLength(2);
    expect(
      await Employee.countDocuments({
        _id: { $in: ids },
        'attendanceCounting.counted': true,
        'attendanceCounting.from': today,
      }),
    ).toBe(2);

    const studio = await Location.create({
      code: 'CHN',
      name: 'Chennai',
      status: 'active',
      createdByUserId: new Types.ObjectId(),
      updatedByUserId: new Types.ObjectId(),
    });
    const located = await bulk.bulkEmployeeAction(
      hr,
      { action: 'set_location', employeeIds: ids, locationId: String(studio._id) },
      null,
    );
    expect(located.done).toHaveLength(2);
    expect(await Employee.countDocuments({ _id: { $in: ids }, locationId: studio._id })).toBe(2);

    // One person's location straight from the edit form.
    const cleared = await employees.updateEmployee(hr, ids[0]!, { locationId: null });
    expect(cleared.location).toBeNull();

    const stopped = await bulk.bulkEmployeeAction(
      hr,
      { action: 'stop_attendance', employeeIds: ids },
      null,
    );
    expect(stopped.done).toHaveLength(2);
    expect(
      await Employee.countDocuments({ _id: { $in: ids }, 'attendanceCounting.counted': false }),
    ).toBe(2);
  });

  it('adds, renames, merges and removes departments, and people can only join existing ones', async () => {
    const person = await employees.createEmployee(hr, {
      employeeCode: 'DEP01',
      firstName: 'Dept',
      lastName: 'Person',
      email: 'dep01@example.test',
      timezone: 'Asia/Kolkata',
      countsAttendance: false,
    });
    let preferences = await departments.createDepartment(hr, { departmentName: 'Compositing' });
    expect(preferences.policies.map((policy) => policy.departmentName)).toEqual(['Compositing']);
    await expect(
      departments.createDepartment(hr, { departmentName: 'compositing' }),
    ).rejects.toMatchObject({ code: 'DEPARTMENT_EXISTS' });

    await expect(
      employees.updateEmployee(hr, person.id, { departmentName: 'Nowhere' }),
    ).rejects.toMatchObject({ code: 'DEPARTMENT_NOT_FOUND' });
    // Matching ignores case and stores the department's own spelling.
    const placed = await employees.updateEmployee(hr, person.id, { departmentName: 'compositing' });
    expect(placed.hrProfile?.departmentName).toBe('Compositing');

    await AccessRule.create({
      name: 'Comp leads',
      roleId: new Types.ObjectId(),
      appliesTo: [{ attribute: 'department', values: ['Compositing'] }],
      scope: 'attributes',
      scopeConditions: [{ attribute: 'department', values: ['Compositing', 'Paint'] }],
      enabled: true,
    });

    const comp = preferences.policies[0]!;
    preferences = await departments.renameDepartment(hr, comp.id, 'Comp');
    expect(preferences.policies.map((policy) => policy.departmentName)).toEqual(['Comp']);
    expect((await Employee.findById(person.id).lean())?.hrProfile?.departmentName).toBe('Comp');
    const rule = await AccessRule.findOne().lean();
    expect(rule?.appliesTo[0]!.values).toEqual(['Comp']);
    expect(rule?.scopeConditions[0]!.values).toEqual(['Comp', 'Paint']);

    preferences = await departments.createDepartment(hr, { departmentName: 'Compositing Dept' });
    const target = preferences.policies.find(
      (policy) => policy.departmentName === 'Compositing Dept',
    )!;
    await expect(departments.deleteDepartment(hr, comp.id)).rejects.toMatchObject({
      code: 'DEPARTMENT_NOT_EMPTY',
    });
    preferences = await departments.mergeDepartment(hr, comp.id, target.id);
    expect(preferences.policies.map((policy) => policy.departmentName)).toEqual([
      'Compositing Dept',
    ]);
    expect((await Employee.findById(person.id).lean())?.hrProfile?.departmentName).toBe(
      'Compositing Dept',
    );
    expect(await departments.listDepartmentNames()).toEqual(['Compositing Dept']);

    preferences = await departments.createDepartment(hr, { departmentName: 'Empty' });
    const empty = preferences.policies.find((policy) => policy.departmentName === 'Empty')!;
    preferences = await departments.deleteDepartment(hr, empty.id);
    expect(await DepartmentApprovalPolicy.countDocuments()).toBe(1);
  });
});
