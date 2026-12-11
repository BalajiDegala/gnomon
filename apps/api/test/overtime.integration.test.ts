import type { AuthUser } from '@gnomon/shared';
import mongoose, { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * Overtime & comp off against MongoDB: comp off steps, carry-forward for work
 * continued through the cutoff, the one-click Catch-up request, approval by
 * the leave approver, and the admin grant / adjust / reject controls.
 * Runs only with GNOMON_IMPORT_TEST_MONGODB_URI set to an isolated *_test database.
 */
const baseUri = process.env.GNOMON_IMPORT_TEST_MONGODB_URI;

function overtimeUri(uri: string): string {
  const url = new URL(uri);
  const database = url.pathname.slice(1);
  if (!/^gnomon_import_changes_[a-z0-9_]*test$/.test(database)) {
    throw new Error('Use an isolated gnomon_import_changes_*test database');
  }
  url.pathname = `/${database.replace(/_test$/, '')}_overtime_test`;
  return url.toString();
}

const ist = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`);
const metadata = { ipAddress: '127.0.0.1', userAgent: 'test' };

describe.skipIf(!baseUri)('overtime & comp off with MongoDB', () => {
  let Employee: typeof import('../src/modules/employees/employee.model.js').Employee;
  let WorkSession: typeof import('../src/modules/timecard/work-session.model.js').WorkSession;
  let RegularisationRequest: typeof import('../src/modules/regularisations/regularisation.model.js').RegularisationRequest;
  let LeaveLedgerEntry: typeof import('../src/modules/leave-policy/leave-ledger.model.js').LeaveLedgerEntry;
  let reconcile: typeof import('../src/modules/reconciliation/reconciliation.service.js').reconcileDailyTimecard;
  let decideRegularisation: typeof import('../src/modules/regularisations/regularisation.service.js').decideRegularisation;
  let overtime: typeof import('../src/modules/overtime/overtime.service.js');

  const now = ist('2026-12-10', '10:00');
  let employee: InstanceType<typeof Employee>;
  let manager: InstanceType<typeof Employee>;
  let employeeUser: AuthUser;
  let managerUser: AuthUser;
  let adminUser: AuthUser;

  beforeAll(async () => {
    ({ Employee } = await import('../src/modules/employees/employee.model.js'));
    ({ WorkSession } = await import('../src/modules/timecard/work-session.model.js'));
    ({ RegularisationRequest } =
      await import('../src/modules/regularisations/regularisation.model.js'));
    ({ LeaveLedgerEntry } = await import('../src/modules/leave-policy/leave-ledger.model.js'));
    ({ reconcileDailyTimecard: reconcile } =
      await import('../src/modules/reconciliation/reconciliation.service.js'));
    ({ decideRegularisation } =
      await import('../src/modules/regularisations/regularisation.service.js'));
    overtime = await import('../src/modules/overtime/overtime.service.js');
    await mongoose.connect(overtimeUri(baseUri!));
    await mongoose.connection.dropDatabase();
    await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).createIndexes()));
  }, 120_000);

  beforeEach(async () => {
    await Promise.all(
      Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({})),
    );
    const make = (code: string, extra: Record<string, unknown> = {}) =>
      Employee.create({
        employeeCode: code,
        firstName: code,
        lastName: 'Test',
        email: `${code.toLowerCase()}@example.test`,
        timezone: 'Asia/Kolkata',
        status: 'active',
        profileSource: 'manual',
        ...extra,
      });
    manager = await make('MGR');
    employee = await make('EMP', {
      reportingManagerId: manager._id,
      approverSetup: {
        source: 'manual',
        approver1EmployeeId: manager._id,
        approver2EmployeeIds: [],
        locked: false,
        updatedAt: new Date(),
        updatedByUserId: null,
      },
    });
    const user = (
      person: InstanceType<typeof Employee>,
      permissions: string[],
      roleCode: string,
      scope: 'self' | 'company' | 'direct_reports',
    ): AuthUser => ({
      id: String(new Types.ObjectId()),
      employeeId: String(person._id),
      employeeCode: person.employeeCode,
      displayName: person.employeeCode,
      email: person.email,
      permissions: permissions as AuthUser['permissions'],
      scopes: [{ type: scope, ids: [] }],
      grants: [
        {
          roleCode,
          permissions: permissions as AuthUser['permissions'],
          scope: { type: scope, ids: [] },
        },
      ],
    });
    employeeUser = user(employee, ['attendance:self:read', 'leave:create'], 'EMPLOYEE', 'self');
    managerUser = user(
      manager,
      ['leave:approve', 'regularisation:approve'],
      'REPORTING_MANAGER',
      'direct_reports',
    );
    adminUser = {
      ...user(manager, ['overtime:read', 'overtime:manage'], 'HR', 'company'),
      employeeId: String(new Types.ObjectId()),
    };
  });

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  async function session(
    workDate: string,
    startedAt: Date,
    stoppedAt: Date,
    extra: Record<string, unknown> = {},
  ) {
    return WorkSession.create({
      employeeId: employee._id,
      workDate,
      startedAt,
      stoppedAt,
      durationMinutes: Math.round((stoppedAt.getTime() - startedAt.getTime()) / 60_000),
      status: 'completed',
      startMetadata: metadata,
      stopMetadata: metadata,
      ...extra,
    });
  }

  const ledgerTotal = async () =>
    (
      await LeaveLedgerEntry.find({ employeeId: employee._id, leaveType: 'comp_off' }).lean()
    ).reduce((total, entry) => total + entry.days, 0);

  it('earns comp off, carries leftover hours to a short next day, and routes both for approval', async () => {
    // Monday 13:00 through the 07:00 cutoff (18 h), then Tuesday 07:00 to 12:00 (5 h).
    const monday = await session(
      '2026-12-07',
      ist('2026-12-07', '13:00'),
      ist('2026-12-08', '07:00'),
      {
        stopConfirmedAt: ist('2026-12-08', '09:00'),
      },
    );
    await session('2026-12-08', ist('2026-12-08', '07:00'), ist('2026-12-08', '12:00'), {
      continuedFromSessionId: monday._id,
    });
    // Thursday 08:00 to 23:00 (15 h) and stopped: comp off only.
    await session('2026-12-03', ist('2026-12-03', '08:00'), ist('2026-12-03', '23:00'));
    for (const date of ['2026-12-03', '2026-12-07', '2026-12-08']) {
      await reconcile(String(employee._id), date, now);
    }

    const mine = await overtime.listMyOvertime(employeeUser, now);
    const long = mine.items.find((item) => item.workDate === '2026-12-07')!;
    expect(long).toMatchObject({
      workedMinutes: 18 * 60,
      earnedDays: 1,
      continuous: true,
      carryMinutes: 120,
      carryStatus: 'available',
      carryUseMinutes: 120,
      nextDayMinutes: 300,
      status: 'not_requested',
    });
    const thursday = mine.items.find((item) => item.workDate === '2026-12-03')!;
    expect(thursday).toMatchObject({ earnedDays: 0.5, continuous: false, carryStatus: 'none' });

    // One click from Catch-up sends both.
    const sent = await overtime.requestCompOff(employeeUser, { workDate: '2026-12-07' }, now);
    expect(sent.carrySent).toBe(true);
    expect(sent.day).toMatchObject({
      status: 'applied',
      requestedDays: 1,
      carryStatus: 'requested',
    });
    const carry = await RegularisationRequest.findOne({ kind: 'carry_forward' }).orFail().lean();
    expect(carry).toMatchObject({
      workDate: '2026-12-08',
      requestedMinutes: 420,
      carriedMinutes: 120,
    });

    // The leave approver sees and approves the comp off; the manager approves the carry.
    const queue = await overtime.listCompOffApprovals(managerUser);
    expect(queue.map((item) => item.workDate)).toEqual(['2026-12-07']);
    const decided = await overtime.decideCompOff(
      managerUser,
      queue[0]!.id,
      { decision: 'approved', comment: '' },
      now,
    );
    expect(decided).toMatchObject({ status: 'approved', grantedDays: 1 });
    expect(await ledgerTotal()).toBe(1);
    await decideRegularisation(
      managerUser,
      String(carry._id),
      { decision: 'approved', comment: '' },
      now,
    );
    const after = await overtime.listMyOvertime(employeeUser, now);
    expect(after.items.find((item) => item.workDate === '2026-12-07')!.carryStatus).toBe(
      'requested',
    );

    // Admin page: every long day, including the one not requested.
    const list = await overtime.listOvertime(
      adminUser,
      { from: '2026-12-01', to: '2026-12-09' },
      now,
    );
    expect(list.items.map((item) => [item.workDate, item.status])).toEqual([
      ['2026-12-07', 'approved'],
      ['2026-12-03', 'not_requested'],
    ]);

    // Grant Thursday with a changed amount, then adjust it down.
    const thursdayId = list.items[1]!.id;
    expect(
      await overtime.overtimeAdminAction(
        adminUser,
        { ids: [thursdayId], action: 'grant', days: 1 },
        now,
      ),
    ).toEqual({ updated: 1, skipped: [] });
    expect(await ledgerTotal()).toBe(2);
    await overtime.overtimeAdminAction(
      adminUser,
      { ids: [thursdayId], action: 'adjust', days: 0.5, reason: 'Half day agreed' },
      now,
    );
    expect(await ledgerTotal()).toBe(1.5);
    const granted = await overtime.listOvertime(
      adminUser,
      { from: '2026-12-03', to: '2026-12-03' },
      now,
    );
    expect(granted.items[0]).toMatchObject({ status: 'granted_by_admin', grantedDays: 0.5 });
  });

  it('drops carry-forward when the next day is full and honours the admin checkboxes', async () => {
    const monday = await session(
      '2026-12-07',
      ist('2026-12-07', '13:00'),
      ist('2026-12-08', '07:00'),
    );
    await session('2026-12-08', ist('2026-12-08', '07:00'), ist('2026-12-08', '17:00'), {
      continuedFromSessionId: monday._id,
    });
    await reconcile(String(employee._id), '2026-12-07', now);
    await reconcile(String(employee._id), '2026-12-08', now);

    await overtime.updateOvertimeSettings(
      {
        ...(await overtime.readOvertimeSettings()),
        adminCanGrantWithoutRequest: false,
        adminCanChangeAmount: false,
      },
      { id: adminUser.id, displayName: 'Admin' },
    );
    const list = await overtime.listOvertime(
      adminUser,
      { from: '2026-12-01', to: '2026-12-09' },
      now,
    );
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ carryMinutes: 120, carryStatus: 'dropped' });
    const result = await overtime.overtimeAdminAction(
      adminUser,
      { ids: [list.items[0]!.id], action: 'grant' },
      now,
    );
    expect(result.updated).toBe(0);
    expect(result.skipped[0]!.reason).toMatch(/without a request/);

    // Automatic grant: no request and no approval.
    await overtime.updateOvertimeSettings(
      { ...(await overtime.readOvertimeSettings()), autoGrant: true },
      { id: adminUser.id, displayName: 'Admin' },
    );
    const auto = await overtime.listOvertime(
      adminUser,
      { from: '2026-12-01', to: '2026-12-09' },
      now,
    );
    expect(auto.items[0]).toMatchObject({ status: 'approved', autoGranted: true, grantedDays: 1 });
    expect(await ledgerTotal()).toBe(1);
  });
});
