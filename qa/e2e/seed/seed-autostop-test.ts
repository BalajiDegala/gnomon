/**
 * Puts one "forgot to stop" day on one person in the MAIN database, to try the
 * "Timecard stopped automatically" card in Catch-up, and takes it out again.
 *   17 Dec 2026: started 10:00, left running, stopped automatically at 07:00 on 18 Dec.
 *
 * Run from apps/api (the API's environment variables must be set):
 *   MONGODB_URI=... npx tsx ../../qa/e2e/seed/seed-autostop-test.ts add
 *   MONGODB_URI=... npx tsx ../../qa/e2e/seed/seed-autostop-test.ts remove
 *
 * "add" stops if the person already has a timecard on 17 or 18 Dec, a running
 * timecard, or anything real on 17 Dec. "remove" deletes the session and
 * everything that came from answering it: the timecard continued from 07:00,
 * the exit-time correction, the comp off and carry-forward, their credits and
 * notifications.
 */
import mongoose, { type Types } from 'mongoose';

import { AttendanceEvent } from '../../../apps/api/src/modules/attendance/attendance-event.model.js';
import { Employee } from '../../../apps/api/src/modules/employees/employee.model.js';
import { LeaveLedgerEntry } from '../../../apps/api/src/modules/leave-policy/leave-ledger.model.js';
import { Notification } from '../../../apps/api/src/modules/notifications/notification.model.js';
import { OvertimeDay } from '../../../apps/api/src/modules/overtime/overtime-day.model.js';
import { reconcileDailyTimecard } from '../../../apps/api/src/modules/reconciliation/reconciliation.service.js';
import { RegularisationRequest } from '../../../apps/api/src/modules/regularisations/regularisation.model.js';
import { autoStopSession } from '../../../apps/api/src/modules/timecard/auto-stop.service.js';
import { WorkSession } from '../../../apps/api/src/modules/timecard/work-session.model.js';

const uri = process.env.MONGODB_URI ?? '';
const mode = process.argv[2];
const login = process.env.TEST_LOGIN ?? 'balajid';
const AGENT = 'overtime-test-seed';
const BACKUP = 'autostop_test_backup';
const DAY = '2026-12-17';
const NEXT = '2026-12-18';
const metadata = { ipAddress: '127.0.0.1', userAgent: AGENT };

async function main() {
  if (mode !== 'add' && mode !== 'remove') {
    throw new Error('Usage: seed-autostop-test.ts add|remove');
  }
  if (!uri) throw new Error('Set MONGODB_URI');
  await mongoose.connect(uri, { autoIndex: false });
  const now = new Date();
  const person = await Employee.findOne({ 'hrProfile.userId': login, status: 'active' }).orFail();
  const employeeId = person._id;
  const backup = mongoose.connection.collection(BACKUP);
  const saved = await backup.findOne({ employeeId });

  if (mode === 'remove') {
    if (!saved) throw new Error('Nothing to remove: the test day is not in this database');
    // The test session and every session continued from it (confirming moves work on to 07:00).
    const chain: Array<{ _id: Types.ObjectId; workDate: string; startMetadata?: unknown }> = [];
    let ids: Types.ObjectId[] = [saved.sessionId];
    const first = await WorkSession.findById(saved.sessionId).lean();
    if (first) chain.push(first);
    while (ids.length) {
      const next = await WorkSession.find({ continuedFromSessionId: { $in: ids } }).lean();
      chain.push(...next);
      ids = next.map((row) => row._id);
    }
    const ours = chain.filter(
      (row) =>
        (row.startMetadata as { ipAddress?: string } | undefined)?.ipAddress === 'system' ||
        (row.startMetadata as { userAgent?: string } | undefined)?.userAgent === AGENT,
    );
    const kept = chain.filter((row) => !ours.includes(row));
    const dates = [...new Set([DAY, NEXT, ...chain.map((row) => row.workDate)])].sort();

    const regs = await RegularisationRequest.find({
      employeeId,
      $or: [
        { workDate: DAY, createdAt: { $gte: saved.createdAt } },
        { kind: 'carry_forward', carriedFromDate: { $in: dates } },
      ],
    }).lean();
    const days = await OvertimeDay.find({ employeeId, workDate: { $in: dates } }).lean();
    const keys = dates.map((date) => `compoff:${String(employeeId)}:${date}`);
    await Notification.collection.deleteMany({
      $or: [
        { entityId: { $in: [...days, ...regs].map((row) => row._id) } },
        { dedupeKey: { $in: keys.map((key) => `leave-credit:${key}`) } },
      ],
    });
    const credits = await LeaveLedgerEntry.collection.deleteMany({
      employeeId,
      dedupeKey: { $regex: `^(${keys.join('|')})` },
    });
    await RegularisationRequest.collection.deleteMany({ _id: { $in: regs.map((row) => row._id) } });
    await OvertimeDay.collection.deleteMany({ _id: { $in: days.map((row) => row._id) } });
    await WorkSession.collection.deleteMany({ _id: { $in: ours.map((row) => row._id) } });
    if (kept.length) {
      await WorkSession.collection.updateMany(
        { _id: { $in: kept.map((row) => row._id) } },
        { $set: { continuedFromSessionId: null } },
      );
    }
    for (const date of dates) await reconcileDailyTimecard(String(employeeId), date, now);
    await backup.deleteOne({ _id: saved._id });
    process.stdout.write(
      `Removed the test day for ${login}: ${ours.length} sessions, ${regs.length} requests, ` +
        `${days.length} extra-hours days, ${credits.deletedCount} comp off entries` +
        (kept.length ? `; ${kept.length} of your own sessions kept (start may have moved to 07:00)` : '') +
        '\n',
    );
    return;
  }

  if (saved) throw new Error('The test day is already there: run "remove" first');
  const blockers =
    (await WorkSession.countDocuments({ employeeId, workDate: { $in: [DAY, NEXT] } })) +
    (await WorkSession.countDocuments({ employeeId, status: { $in: ['running', 'auto_stopped'] } })) +
    (await RegularisationRequest.countDocuments({ employeeId, workDate: DAY })) +
    (await OvertimeDay.countDocuments({ employeeId, workDate: DAY })) +
    (await AttendanceEvent.countDocuments({ employeeId, workDate: DAY }));
  if (blockers) throw new Error(`Stopped: ${blockers} records already on ${DAY}/${NEXT} or running`);

  const session = await WorkSession.create({
    employeeId,
    workDate: DAY,
    startedAt: new Date(`${DAY}T10:00:00+05:30`),
    stoppedAt: null,
    durationMinutes: null,
    status: 'running',
    startMetadata: metadata,
    shiftName: 'General',
    shiftStartTime: '09:00',
    shiftEndTime: '18:00',
    workMode: 'office',
  });
  await backup.insertOne({ employeeId, sessionId: session._id, createdAt: now });
  if (!(await autoStopSession(session))) throw new Error('The session could not be stopped');
  await reconcileDailyTimecard(String(employeeId), DAY, now);
  const stopped = await WorkSession.findById(session._id).lean().orFail();
  process.stdout.write(
    `${DAY}: ${stopped.status}, ${stopped.startedAt.toISOString()} → ${stopped.stoppedAt?.toISOString()} ` +
      `(${(stopped.durationMinutes ?? 0) / 60} h)\n`,
  );
}

main()
  .catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
