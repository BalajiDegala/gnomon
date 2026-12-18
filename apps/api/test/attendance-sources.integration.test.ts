import mongoose, { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * Administration → Attendance sources: turning biometric / access card off
 * changes how days are worked out from the day of the change, never before.
 * Runs only with GNOMON_IMPORT_TEST_MONGODB_URI set to an isolated *_test database.
 */
const baseUri = process.env.GNOMON_IMPORT_TEST_MONGODB_URI;

function sourcesUri(uri: string): string {
  const url = new URL(uri);
  const database = url.pathname.slice(1);
  if (!/^gnomon_import_changes_[a-z0-9_]*test$/.test(database)) {
    throw new Error('Use an isolated gnomon_import_changes_*test database');
  }
  url.pathname = `/${database.replace(/_test$/, '')}_sources_test`;
  return url.toString();
}

/** Wednesday and Thursday: the change is made on Thursday. */
const BEFORE = '2026-11-11';
const CHANGE_DAY = '2026-11-12';
const at = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`);
const changedAt = at(CHANGE_DAY, '10:00');
const later = at('2026-11-14', '10:00');
const admin = { id: String(new Types.ObjectId()), displayName: 'Admin' };

describe.skipIf(!baseUri)('attendance sources with MongoDB', () => {
  let Employee: typeof import('../src/modules/employees/employee.model.js').Employee;
  let AttendanceEvent: typeof import('../src/modules/attendance/attendance-event.model.js').AttendanceEvent;
  let reconcile: typeof import('../src/modules/reconciliation/reconciliation.service.js').reconcileDailyTimecard;
  let sources: typeof import('../src/modules/reconciliation/attendance-sources.service.js');
  let health: typeof import('../src/modules/monitoring/system-health.service.js');

  beforeAll(async () => {
    ({ Employee } = await import('../src/modules/employees/employee.model.js'));
    ({ AttendanceEvent } = await import('../src/modules/attendance/attendance-event.model.js'));
    ({ reconcileDailyTimecard: reconcile } =
      await import('../src/modules/reconciliation/reconciliation.service.js'));
    sources = await import('../src/modules/reconciliation/attendance-sources.service.js');
    health = await import('../src/modules/monitoring/system-health.service.js');
    await mongoose.connect(sourcesUri(baseUri!));
    await mongoose.connection.dropDatabase();
    await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).createIndexes()));
  }, 120_000);

  beforeEach(async () => {
    await Promise.all(
      Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({})),
    );
    sources.clearAttendanceSourcesCache();
  });

  afterAll(async () => {
    await mongoose.connection.dropDatabase().catch(() => undefined);
    await mongoose.disconnect();
  });

  const cardDay = async (employeeId: Types.ObjectId, date: string) => {
    const punch = (type: string, when: Date) => ({
      employeeId,
      source: 'access_card',
      eventType: type,
      occurredAt: when,
      workDate: date,
      sourceEmployeeCode: 'SRC1',
      sourceEventId: null,
      importBatchId: new Types.ObjectId(),
      device: { deviceId: 'D1', deviceName: 'Door', locationId: null },
      rawPayload: {},
      fingerprint: `src:${type}:${when.toISOString()}`,
      isSynthetic: false,
      removedAt: null,
    });
    await AttendanceEvent.collection.insertMany([
      punch('entry', at(date, '09:00')),
      punch('exit', at(date, '18:30')),
    ]);
  };

  it('lets the access card decide from the day biometric is turned off, not before', async () => {
    const person = await Employee.create({
      employeeCode: 'SRC1',
      firstName: 'Source',
      lastName: 'Test',
      email: 'src1@example.test',
      timezone: 'Asia/Kolkata',
      status: 'active',
    });
    await cardDay(person._id, BEFORE);
    await cardDay(person._id, CHANGE_DAY);

    const result = await sources.updateAttendanceSources(
      { biometric: false, accessCard: true },
      admin,
      changedAt,
    );
    expect(result).toEqual({ changed: true, today: CHANGE_DAY });

    const before = await reconcile(String(person._id), BEFORE, later);
    expect(before.calculated.status).toBe('partial');
    expect(before.calculated.anomalies).toContain('missing_biometric_in');

    const after = await reconcile(String(person._id), CHANGE_DAY, later);
    expect(after.calculated).toMatchObject({
      status: 'present',
      primarySource: 'access_card',
      anomalies: [],
    });

    const dto = await sources.getAttendanceSources(later);
    expect(dto.current).toEqual({ biometric: false, accessCard: true });
    expect(dto.periods).toHaveLength(1);
    expect(dto.periods[0]).toMatchObject({ from: CHANGE_DAY, changedByName: 'Admin' });
  });

  it('ignores a save that changes nothing and forgets a same-day change that is undone', async () => {
    expect(
      (
        await sources.updateAttendanceSources(
          { biometric: true, accessCard: true },
          admin,
          changedAt,
        )
      ).changed,
    ).toBe(false);
    await sources.updateAttendanceSources(
      { biometric: false, accessCard: false },
      admin,
      changedAt,
    );
    await sources.updateAttendanceSources({ biometric: true, accessCard: true }, admin, changedAt);
    expect((await sources.getAttendanceSources(changedAt)).periods).toEqual([]);
  });

  it('stops expecting imports in System health when both sources are off', async () => {
    await sources.updateAttendanceSources(
      { biometric: false, accessCard: false },
      admin,
      changedAt,
    );
    const check = (await health.buildSystemHealth(changedAt)).checks.find(
      (item) => item.id === 'attendance-imports',
    );
    expect(check).toMatchObject({ level: 'off', summary: expect.stringContaining('Not used') });
  });
});
