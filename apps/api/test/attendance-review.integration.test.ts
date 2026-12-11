import { getWorkDate, type AuthUser } from '@gnomon/shared';
import mongoose, { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * Attendance details review against MongoDB: date ranges, the people list,
 * HR corrections (present / half day / LOP) that survive re-calculation, the
 * day panel and reminders.
 * Runs only with GNOMON_IMPORT_TEST_MONGODB_URI set to an isolated *_test database.
 */
const baseUri = process.env.GNOMON_IMPORT_TEST_MONGODB_URI;

function lifecycleUri(uri: string): string {
  const url = new URL(uri);
  const database = url.pathname.slice(1);
  if (!/^gnomon_import_changes_[a-z0-9_]*test$/.test(database)) {
    throw new Error('Use an isolated gnomon_import_changes_*test database');
  }
  url.pathname = `/${database.replace(/_test$/, '')}_review_test`;
  return url.toString();
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

describe.skipIf(!baseUri)('attendance review with MongoDB', () => {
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
  let review: typeof import('../src/modules/reporting/attendance-review.service.js');
  let Notification: typeof import('../src/modules/notifications/notification.model.js').Notification;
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
    review = await import('../src/modules/reporting/attendance-review.service.js');
    ({ Notification } = await import('../src/modules/notifications/notification.model.js'));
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
      'attendance:override',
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

  async function person(code: string) {
    return Employee.create({
      employeeCode: code,
      firstName: code,
      lastName: 'Person',
      email: `${code.toLowerCase()}@example.test`,
      timezone: 'Asia/Kolkata',
      profileSource: 'users_csv',
      status: 'active',
      employmentType: 'contract',
      hrProfile: {
        userId: code.toLowerCase(),
        fullName: `${code} Person`,
        mailId: `${code.toLowerCase()}@example.test`,
        departmentName: 'Studio',
        designation: 'Artist',
        source: 'users_csv',
        importedAt: new Date(),
      },
      attendanceCounting: { counted: true, from: addDays(today, -40) },
    });
  }

  it('loads a date range with the people list and person details', async () => {
    const lead = await person('LEAD01');
    const worker = await person('WORK01');
    await Employee.updateOne({ _id: worker._id }, { reportingManagerId: lead._id });
    const day = lastWorkingDayBefore(today);
    await reconcile(String(worker._id), day);

    const details = await reporting.buildAttendanceDetails(hr, {
      dateFrom: addDays(day, -2),
      dateTo: day,
    });
    expect(details.dateFrom).toBe(addDays(day, -2));
    expect(details.dateTo).toBe(day);
    expect(details.canOverride).toBe(true);
    expect(details.people?.map((entry) => entry.employeeCode).sort()).toEqual([
      'HR01',
      'LEAD01',
      'WORK01',
    ]);
    const row = details.rows.find(
      (entry) => entry.employeeCode === 'WORK01' && entry.workDate === day,
    );
    expect(row).toMatchObject({
      status: 'absent',
      designation: 'Artist',
      employmentType: 'contract',
      reportingManagerName: 'LEAD01 Person',
      finalSource: 'calculated',
      override: null,
    });
    expect(details.rows.every((entry) => entry.workDate >= addDays(day, -2))).toBe(true);
  });

  it('keeps an HR correction through re-calculation, records history and can undo it', async () => {
    const worker = await person('WORK02');
    const day = lastWorkingDayBefore(today);
    await reconcile(String(worker._id), day);

    const marked = await review.overrideAttendanceDay(hr, {
      employeeId: String(worker._id),
      workDate: day,
      status: 'half_day',
      reason: 'Was at a client site in the morning',
    });
    expect(marked.override).toMatchObject({ status: 'half_day', byName: 'Hr Admin' });
    expect(marked.row).toMatchObject({ status: 'partial', finalSource: 'hr_override' });

    // A fresh calculation (e.g. new punches) keeps the correction.
    await reconcile(String(worker._id), day);
    const card = await DailyTimecard.findOne({ employeeId: worker._id, workDate: day }).lean();
    expect(card?.finalisation?.finalSource).toBe('hr_override');
    expect(card?.calculated?.status).toBe('partial');
    expect(card?.calculated?.payableMinutes).toBe(
      Math.round((card?.calculated?.requiredMinutes ?? 0) / 2),
    );

    // Not a Catch-up item any more.
    const items = await listActionItems(String(worker._id));
    expect(items.items.some((item) => item.workDate === day)).toBe(false);

    const present = await review.overrideAttendanceDay(hr, {
      employeeId: String(worker._id),
      workDate: day,
      status: 'present',
      reason: 'Biometric was down all day',
    });
    expect(present.row?.status).toBe('present');

    const cleared = await review.overrideAttendanceDay(hr, {
      employeeId: String(worker._id),
      workDate: day,
      status: 'clear',
      reason: 'Corrected by mistake',
    });
    expect(cleared.override).toBeNull();
    expect(cleared.row).toMatchObject({ status: 'absent', finalSource: 'calculated' });
    expect(cleared.overrideHistory.map((entry) => entry.status)).toEqual([
      'cleared',
      'present',
      'cleared',
      'half_day',
    ]);
  });

  it('refuses corrections without permission, of future days and of oneself', async () => {
    const worker = await person('WORK03');
    const day = lastWorkingDayBefore(today);
    const viewer = {
      ...hr,
      permissions: hr.permissions.filter((code) => code !== 'attendance:override'),
    };
    await expect(
      review.overrideAttendanceDay(viewer, {
        employeeId: String(worker._id),
        workDate: day,
        status: 'present',
        reason: 'No permission',
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      review.overrideAttendanceDay(hr, {
        employeeId: String(worker._id),
        workDate: addDays(today, 2),
        status: 'present',
        reason: 'Too early',
      }),
    ).rejects.toMatchObject({ code: 'FUTURE_WORK_DATE' });
    await expect(
      review.overrideAttendanceDay(hr, {
        employeeId: hr.employeeId!,
        workDate: day,
        status: 'present',
        reason: 'Myself',
      }),
    ).rejects.toMatchObject({ code: 'SELF_OVERRIDE' });
  });

  it('reminds each person once a day, listing their days', async () => {
    const worker = await person('WORK04');
    const day = lastWorkingDayBefore(today);
    const earlier = lastWorkingDayBefore(day);
    const items = [
      { employeeId: String(worker._id), workDate: day },
      { employeeId: String(worker._id), workDate: earlier },
      { employeeId: String(worker._id), workDate: addDays(today, 1) },
    ];
    const first = await review.sendAttendanceReminders(hr, { items });
    expect(first).toMatchObject({ people: 1, days: 2, skipped: 1 });
    const notices = await Notification.find({ recipientEmployeeId: worker._id }).lean();
    expect(notices).toHaveLength(2);
    expect(notices.filter((notice) => notice.readAt === null)).toHaveLength(1);
    expect(notices[0]?.title).toContain('2 days');

    const again = await review.sendAttendanceReminders(hr, { items });
    expect(again).toMatchObject({ people: 0, days: 0, skipped: 3 });

    const panel = await review.getAttendanceDay(hr, String(worker._id), day);
    expect(panel.lastReminderAt).not.toBeNull();
    expect(panel.canOverride).toBe(true);
  });
});
