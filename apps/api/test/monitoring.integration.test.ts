import type { AuthUser } from '@gnomon/shared';
import mongoose, { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * Monitoring: system health checks and who is in on a day.
 * Runs only with GNOMON_IMPORT_TEST_MONGODB_URI set to an isolated *_test database.
 */
const baseUri = process.env.GNOMON_IMPORT_TEST_MONGODB_URI;

function monitoringUri(uri: string): string {
  const url = new URL(uri);
  const database = url.pathname.slice(1);
  if (!/^gnomon_import_changes_[a-z0-9_]*test$/.test(database)) {
    throw new Error('Use an isolated gnomon_import_changes_*test database');
  }
  url.pathname = `/${database.replace(/_test$/, '')}_monitoring_test`;
  return url.toString();
}

/** A Wednesday in the past, so the day is a working day and closed. */
const DAY = '2026-11-11';
const indiaAt = (time: string) => new Date(`${DAY}T${time}:00+05:30`);

const admin: AuthUser = {
  id: String(new Types.ObjectId()),
  employeeId: String(new Types.ObjectId()),
  employeeCode: 'ADMIN',
  displayName: 'Admin',
  email: 'admin@example.invalid',
  permissions: ['attendance:all:read', 'system:events:read'],
  scopes: [{ type: 'company', ids: [] }],
  grants: [
    {
      roleCode: 'SYSTEM_ADMIN',
      permissions: ['attendance:all:read', 'system:events:read'],
      scope: { type: 'company', ids: [] },
    },
  ],
} as AuthUser;

describe.skipIf(!baseUri)('monitoring with MongoDB', () => {
  let Employee: typeof import('../src/modules/employees/employee.model.js').Employee;
  let AttendanceEvent: typeof import('../src/modules/attendance/attendance-event.model.js').AttendanceEvent;
  let WorkSession: typeof import('../src/modules/timecard/work-session.model.js').WorkSession;
  let JobRun: typeof import('../src/modules/jobs/job-run.model.js').JobRun;
  let reconcile: typeof import('../src/modules/reconciliation/reconciliation.service.js').reconcileDailyTimecard;
  let health: typeof import('../src/modules/monitoring/system-health.service.js');
  let workforce: typeof import('../src/modules/monitoring/workforce.service.js');

  beforeAll(async () => {
    ({ Employee } = await import('../src/modules/employees/employee.model.js'));
    ({ AttendanceEvent } = await import('../src/modules/attendance/attendance-event.model.js'));
    ({ WorkSession } = await import('../src/modules/timecard/work-session.model.js'));
    ({ JobRun } = await import('../src/modules/jobs/job-run.model.js'));
    ({ reconcileDailyTimecard: reconcile } =
      await import('../src/modules/reconciliation/reconciliation.service.js'));
    health = await import('../src/modules/monitoring/system-health.service.js');
    workforce = await import('../src/modules/monitoring/workforce.service.js');
    await mongoose.connect(monitoringUri(baseUri!));
    await mongoose.connection.dropDatabase();
    await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).createIndexes()));
  }, 120_000);

  beforeEach(async () => {
    await Promise.all(
      Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({})),
    );
  });

  afterAll(async () => {
    await mongoose.connection.dropDatabase().catch(() => undefined);
    await mongoose.disconnect();
  });

  const person = (code: string, department: string) =>
    Employee.create({
      employeeCode: code,
      firstName: code,
      lastName: 'Test',
      email: `${code.toLowerCase()}@example.test`,
      timezone: 'Asia/Kolkata',
      status: 'active',
      profileSource: 'users_csv',
      attendanceCounting: {
        counted: true,
        from: '2026-01-01',
        changedAt: new Date(),
        changedByUserId: null,
      },
      hrProfile: {
        source: 'users_csv',
        userId: code.toLowerCase(),
        mailId: `${code.toLowerCase()}@example.test`,
        fullName: `${code} Test`,
        designation: 'Artist',
        departmentName: department,
        emailTriggers: [],
        importedAt: new Date(),
      },
    });

  it('sorts people into office, home, leave and not in, with late arrivals and departments', async () => {
    const [late, home, leave, absent] = await Promise.all([
      person('MON1', 'Roto'),
      person('MON2', 'Roto'),
      person('MON3', 'Paint'),
      person('MON4', 'Paint'),
    ]);
    const punch = (type: string, at: Date) => ({
      employeeId: late._id,
      source: 'biometric',
      eventType: type,
      occurredAt: at,
      workDate: DAY,
      sourceEmployeeCode: 'MON1',
      sourceEventId: null,
      importBatchId: new Types.ObjectId(),
      device: { deviceId: 'D1', deviceName: 'Door', locationId: null },
      rawPayload: {},
      fingerprint: `mon:${type}:${at.toISOString()}`,
      isSynthetic: false,
      removedAt: null,
    });
    await AttendanceEvent.collection.insertMany([
      punch('in', indiaAt('09:47')),
      punch('out', indiaAt('18:30')),
    ]);
    await WorkSession.create({
      employeeId: home._id,
      workDate: DAY,
      startedAt: indiaAt('09:05'),
      stoppedAt: indiaAt('18:10'),
      durationMinutes: 545,
      status: 'completed',
      startMetadata: { ipAddress: '10.0.0.1', userAgent: 'test' },
      stopMetadata: { ipAddress: '10.0.0.1', userAgent: 'test' },
      shiftName: 'General',
      shiftStartTime: '09:00',
      shiftEndTime: '18:00',
      workMode: 'home',
    });
    await mongoose.connection.collection('leaverequests').insertOne({
      employeeId: leave._id,
      status: 'approved',
      leaveType: 'casual',
      dayPart: 'full_day',
      workingDates: [DAY],
    });
    for (const employee of [late, home, leave, absent]) await reconcile(String(employee._id), DAY);

    const result = await workforce.buildWorkforceToday(admin, { date: DAY });
    const state = Object.fromEntries(result.people.map((item) => [item.employeeCode, item]));
    expect(state.MON1).toMatchObject({
      state: 'office',
      late: true,
      lateMinutes: 47,
      workModes: ['office'],
    });
    expect(state.MON1!.shiftName).toBeTruthy();
    expect(state.MON2).toMatchObject({ state: 'home', late: false, workModes: ['home'] });
    expect(state.MON3).toMatchObject({ state: 'leave', leaveLabel: 'Casual' });
    expect(state.MON4).toMatchObject({ state: 'not_in' });
    expect(result.counts).toMatchObject({
      expected: 4,
      office: 1,
      home: 1,
      leave: 1,
      notIn: 1,
      late: 1,
    });
    expect(result.departments.find((row) => row.departmentName === 'Paint')).toMatchObject({
      expected: 2,
      leave: 1,
      notIn: 1,
    });
    expect(result.freshness.biometric.latestEventAt).toBe(indiaAt('18:30').toISOString());
  });

  it('follows HR corrections, as Attendance details does', async () => {
    const [punched, missing] = await Promise.all([person('MON5', 'Roto'), person('MON6', 'Roto')]);
    await AttendanceEvent.collection.insertOne({
      employeeId: punched._id,
      source: 'biometric',
      eventType: 'in',
      occurredAt: indiaAt('09:00'),
      workDate: DAY,
      sourceEmployeeCode: 'MON5',
      sourceEventId: null,
      importBatchId: new Types.ObjectId(),
      device: { deviceId: 'D1', deviceName: 'Door', locationId: null },
      rawPayload: {},
      fingerprint: 'mon5:in',
      isSynthetic: false,
      removedAt: null,
    });
    for (const employee of [punched, missing]) await reconcile(String(employee._id), DAY);
    const correct = (employeeId: Types.ObjectId, status: string) =>
      mongoose.connection
        .collection('dailytimecards')
        .updateOne(
          { employeeId, workDate: DAY },
          { $set: { 'calculated.status': status, 'finalisation.finalSource': 'hr_override' } },
        );
    await correct(punched._id, 'absent');
    await correct(missing._id, 'present');

    const result = await workforce.buildWorkforceToday(admin, { date: DAY });
    const state = Object.fromEntries(result.people.map((item) => [item.employeeCode, item.state]));
    expect(state).toEqual({ MON5: 'not_in', MON6: 'office' });
  });

  it('reports jobs that did not run or failed, and what is not set up', async () => {
    const now = new Date('2026-12-14T06:00:00Z'); // 11:30 India
    let result = await health.buildSystemHealth(now);
    const level = (id: string) => result.checks.find((check) => check.id === id)?.level;
    expect(level('server')).toBe('ok');
    expect(level('attendance-run')).toBe('warn'); // never ran
    expect(level('daily-jobs')).toBeUndefined(); // not shown on Monitoring for now
    expect((await health.dailyJobsCheck(now)).level).toBe('error'); // leave (00:30) and overtime (07:30) missed
    expect(level('attendance-imports')).toBe('off');
    expect(level('email')).toBe('off');
    expect(level('directory')).toBe('off');

    await JobRun.create([
      {
        job: 'attendance-15min',
        runKey: 'latest',
        startedAt: now,
        finishedAt: new Date(now.getTime() - 5 * 60_000),
        ok: true,
        summary: { autoStopped: 2 },
      },
      {
        job: 'daily-leave',
        runKey: '2026-12-14',
        startedAt: now,
        finishedAt: now,
        ok: true,
        summary: {},
      },
      {
        job: 'daily-overtime',
        runKey: '2026-12-14',
        startedAt: now,
        finishedAt: now,
        ok: false,
        summary: { error: 'boom' },
      },
    ]);
    result = await health.buildSystemHealth(now);
    expect(level('attendance-run')).toBe('ok');
    const jobs = await health.dailyJobsCheck(now);
    expect(jobs.level).toBe('error');
    expect(jobs.details.join(' ')).toContain('Overtime (long days): failed today — boom');
  });

  it('counts working days an import is behind', () => {
    expect(health.workingDaysSince('2026-12-11', '2026-12-14')).toBe(0); // Fri → Mon
    expect(health.workingDaysSince('2026-12-10', '2026-12-14')).toBe(1);
  });
});
