/**
 * Puts three long days on one person in the MAIN database, to try Overtime &
 * comp off on the real website, and takes them out again.
 *   9 Dec 2026: 24 h (15 h extra); 11 Dec: 15 h; 14-15 Dec: 25 h without stopping.
 *
 * Run from apps/api (the API's environment variables must be set):
 *   MONGODB_URI=... npx tsx ../../qa/e2e/seed/seed-overtime-test.ts add
 *   MONGODB_URI=... npx tsx ../../qa/e2e/seed/seed-overtime-test.ts remove
 *
 * "add" only replaces DUMMY punches (seed-dummy-attendance.ts) and stops if it
 * finds anything real on those days. What it replaces is kept in BACKUP;
 * "remove" puts that back and deletes the requests, carry-forward, comp off
 * credits and notifications that came from these days.
 */
import mongoose from 'mongoose';

import { AttendanceEvent } from '../../../apps/api/src/modules/attendance/attendance-event.model.js';
import { Employee } from '../../../apps/api/src/modules/employees/employee.model.js';
import { LeaveLedgerEntry } from '../../../apps/api/src/modules/leave-policy/leave-ledger.model.js';
import { Notification } from '../../../apps/api/src/modules/notifications/notification.model.js';
import { OvertimeDay } from '../../../apps/api/src/modules/overtime/overtime-day.model.js';
import {
  readOvertimeSettings,
  refreshOvertimeDays,
} from '../../../apps/api/src/modules/overtime/overtime.service.js';
import { DailyTimecard } from '../../../apps/api/src/modules/reconciliation/daily-timecard.model.js';
import { reconcileDailyTimecard } from '../../../apps/api/src/modules/reconciliation/reconciliation.service.js';
import { RegularisationRequest } from '../../../apps/api/src/modules/regularisations/regularisation.model.js';
import { WorkSession } from '../../../apps/api/src/modules/timecard/work-session.model.js';

const uri = process.env.MONGODB_URI ?? '';
const mode = process.argv[2];
const login = process.env.TEST_LOGIN ?? 'balajid';
const AGENT = 'overtime-test-seed';
const BACKUP = 'overtime_test_backup';
const DATES = ['2026-12-09', '2026-12-11', '2026-12-14', '2026-12-15'];
const LONG_DAYS = ['2026-12-09', '2026-12-11', '2026-12-14'];
const metadata = { ipAddress: '127.0.0.1', userAgent: AGENT };
const india = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`);

async function main() {
  if (mode !== 'add' && mode !== 'remove') {
    throw new Error('Usage: seed-overtime-test.ts add|remove');
  }
  if (!uri) throw new Error('Set MONGODB_URI');
  await mongoose.connect(uri, { autoIndex: false });
  const now = new Date();
  const person = await Employee.findOne({ 'hrProfile.userId': login, status: 'active' }).orFail();
  const employeeId = person._id;
  const onDays = { employeeId, workDate: { $in: DATES } };
  const backup = mongoose.connection.collection(BACKUP);
  const saved = await backup.findOne({ employeeId });

  if (mode === 'remove') {
    if (!saved) throw new Error('Nothing to remove: the test days are not in this database');
    const days = await OvertimeDay.find({ employeeId, workDate: { $in: LONG_DAYS } }).lean();
    const carried = await RegularisationRequest.find({
      employeeId,
      kind: 'carry_forward',
      carriedFromDate: { $in: LONG_DAYS },
    }).lean();
    const keys = LONG_DAYS.map((date) => `compoff:${String(employeeId)}:${date}`);
    await Notification.collection.deleteMany({
      $or: [
        { entityId: { $in: [...days, ...carried].map((row) => row._id) } },
        { dedupeKey: { $in: keys.map((key) => `leave-credit:${key}`) } },
      ],
    });
    const credits = await LeaveLedgerEntry.collection.deleteMany({
      employeeId,
      dedupeKey: { $regex: `^(${keys.join('|')})` },
    });
    await RegularisationRequest.collection.deleteMany({
      _id: { $in: carried.map((row) => row._id) },
    });
    await OvertimeDay.collection.deleteMany({ _id: { $in: days.map((row) => row._id) } });
    await WorkSession.collection.deleteMany({ ...onDays, 'startMetadata.userAgent': AGENT });
    for (const event of saved.events) {
      await AttendanceEvent.collection.replaceOne({ _id: event._id }, event, { upsert: true });
    }
    await DailyTimecard.collection.deleteMany(onDays);
    if (saved.timecards.length) await DailyTimecard.collection.insertMany(saved.timecards);
    await backup.deleteOne({ _id: saved._id });
    process.stdout.write(
      `Removed the test days for ${login}; ${saved.events.length} punches put back, ` +
        `${credits.deletedCount} comp off entries deleted\n`,
    );
    return;
  }

  if (saved) throw new Error('The test days are already there: run "remove" first');
  if ((await readOvertimeSettings()).autoGrant) {
    throw new Error('Comp off is granted automatically here: nothing would be left to request');
  }
  const events = await AttendanceEvent.collection.find(onDays).toArray();
  const timecards = await DailyTimecard.collection.find(onDays).toArray();
  const real =
    events.filter((event) => event.rawPayload?.dummy !== 'true').length +
    (await WorkSession.countDocuments(onDays)) +
    (await RegularisationRequest.countDocuments(onDays)) +
    (await OvertimeDay.countDocuments(onDays)) +
    // "calculated" is the default; anything else is a correction, leave, holiday or regularised day.
    timecards.filter((row) => (row.finalisation?.finalSource ?? 'calculated') !== 'calculated')
      .length;
  if (real) throw new Error(`Stopped: ${real} real records found on ${DATES.join(', ')}`);

  await backup.insertOne({ employeeId, createdAt: now, events, timecards });
  await AttendanceEvent.collection.deleteMany({ _id: { $in: events.map((event) => event._id) } });

  const worked = (workDate: string, startedAt: Date, stoppedAt: Date, extra = {}) =>
    WorkSession.create({
      employeeId,
      workDate,
      startedAt,
      stoppedAt,
      durationMinutes: Math.round((stoppedAt.getTime() - startedAt.getTime()) / 60_000),
      status: 'completed',
      startMetadata: metadata,
      stopMetadata: metadata,
      shiftName: 'General',
      shiftStartTime: '09:00',
      shiftEndTime: '18:00',
      workMode: 'office',
      ...extra,
    });
  await worked('2026-12-09', india('2026-12-09', '07:00'), india('2026-12-10', '07:00'), {
    stopConfirmedAt: india('2026-12-10', '09:00'),
  });
  await worked('2026-12-11', india('2026-12-11', '08:00'), india('2026-12-11', '23:00'));
  const first = await worked(
    '2026-12-14',
    india('2026-12-14', '13:00'),
    india('2026-12-15', '07:00'),
    { stopConfirmedAt: india('2026-12-15', '09:00') },
  );
  await worked('2026-12-15', india('2026-12-15', '07:00'), india('2026-12-15', '14:00'), {
    continuedFromSessionId: first._id,
  });
  for (const date of DATES) await reconcileDailyTimecard(String(employeeId), date, now);
  await refreshOvertimeDays({
    from: DATES[0]!,
    to: DATES.at(-1)!,
    employeeIds: [employeeId],
    now,
  });
  for (const day of await OvertimeDay.find(onDays).sort({ workDate: 1 }).lean()) {
    process.stdout.write(
      `${day.workDate}: worked ${day.workedMinutes / 60} h, extra ${day.extraMinutes / 60} h, ` +
        `comp off ${day.earnedDays}, carry ${day.carryMinutes / 60} h (${day.carryStatus}), ${day.status}\n`,
    );
  }
}

main()
  .catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
