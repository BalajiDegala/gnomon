/**
 * Adds DUMMY attendance (biometric / access-card punches and a few
 * work-from-home sessions) for every active person, from the first day of
 * last month up to now (today only gets punches whose time has passed), then runs the real attendance calculation, so
 * the Attendance details page has something to show while testing.
 *
 * Everything it adds is marked (rawPayload.dummy, fingerprint "dummy:…",
 * session user agent "dummy-seed") and can be taken out again:
 *   MONGODB_URI=mongodb://127.0.0.1:27017/gnomon npx tsx qa/e2e/seed/seed-dummy-attendance.ts add
 *   MONGODB_URI=mongodb://127.0.0.1:27017/gnomon npx tsx qa/e2e/seed/seed-dummy-attendance.ts remove
 * (run from apps/api). "add" first removes earlier dummy data, so it can be re-run.
 * So the dummy absences show as LOP, "add" also moves counted people's
 * "count attendance from" date back to the first dummy day; "remove" puts the
 * original dates back.
 * Real punches are never touched.
 */
import { getWorkDate } from '@gnomon/shared';
import mongoose, { Types } from 'mongoose';

import { AttendanceEvent } from '../../../apps/api/src/modules/attendance/attendance-event.model.js';
import { Employee } from '../../../apps/api/src/modules/employees/employee.model.js';
import { reconcileDailyTimecard } from '../../../apps/api/src/modules/reconciliation/reconciliation.service.js';
import { WorkSession } from '../../../apps/api/src/modules/timecard/work-session.model.js';

const uri = process.env.MONGODB_URI ?? '';
const mode = process.argv[2];
const AGENT = 'dummy-seed';
/** Original "count attendance from" dates, kept while dummy data is in. */
const BACKUP = 'dummy_seed_counting_backup';

/** Puts back the counting start dates the dummy data moved earlier. */
async function restoreCounting() {
  const backup = mongoose.connection.collection<{ _id: Types.ObjectId; from: string }>(BACKUP);
  const saved = await backup.find().toArray();
  for (const row of saved) {
    await Employee.collection.updateOne(
      { _id: row._id },
      { $set: { 'attendanceCounting.from': row.from } },
    );
  }
  if (saved.length) {
    await backup.drop();
    process.stdout.write(`Restored the counting start date of ${saved.length} people\n`);
  }
}

/**
 * Days before a person's counting start never show as LOP, so counted people
 * start counting on the first dummy day (originals kept in BACKUP).
 */
async function countFrom(first: string) {
  const people = await Employee.find({
    status: 'active',
    'attendanceCounting.counted': true,
    'attendanceCounting.from': { $gt: first },
  })
    .select({ attendanceCounting: 1 })
    .lean();
  if (!people.length) return;
  await mongoose.connection
    .collection(BACKUP)
    .insertMany(
      people.map((person) => ({ _id: person._id, from: person.attendanceCounting!.from })),
    );
  await Employee.collection.updateMany(
    { _id: { $in: people.map((person) => person._id) } },
    { $set: { 'attendanceCounting.from': first } },
  );
  process.stdout.write(`${people.length} people now count attendance from ${first} (was later)\n`);
}

function shiftDate(workDate: string, days: number): string {
  const date = new Date(`${workDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
function indiaAt(workDate: string, minutes: number): Date {
  return new Date(new Date(`${workDate}T00:00:00+05:30`).getTime() + minutes * 60_000);
}
function random(seed: number) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4_294_967_296;
  };
}
function hash(text: string): number {
  let value = 2166136261;
  for (const char of text) value = Math.imul(value ^ char.charCodeAt(0), 16777619);
  return value >>> 0;
}
async function pool<T>(items: T[], size: number, work: (item: T) => Promise<unknown>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (next < items.length) await work(items[next++]!);
    }),
  );
}

/** Deletes earlier dummy data; returns the person/day pairs it touched. */
async function removeDummy(): Promise<Array<{ id: string; date: string }>> {
  const touched = new Map<string, { id: string; date: string }>();
  const note = (rows: Array<{ employeeId: unknown; workDate: string }>) =>
    rows.forEach((row) =>
      touched.set(`${String(row.employeeId)}:${row.workDate}`, {
        id: String(row.employeeId),
        date: row.workDate,
      }),
    );
  const eventFilter = { 'rawPayload.dummy': 'true' };
  const sessionFilter = { 'startMetadata.userAgent': AGENT };
  note(await AttendanceEvent.find(eventFilter).select({ employeeId: 1, workDate: 1 }).lean());
  note(await WorkSession.find(sessionFilter).select({ employeeId: 1, workDate: 1 }).lean());
  const events = await AttendanceEvent.collection.deleteMany(eventFilter);
  const sessions = await WorkSession.collection.deleteMany(sessionFilter);
  process.stdout.write(
    `Removed ${events.deletedCount} dummy punches and ${sessions.deletedCount} dummy WFH sessions\n`,
  );
  return [...touched.values()];
}

async function recalculate(jobs: Array<{ id: string; date: string }>, now: Date) {
  let done = 0;
  let failed = 0;
  await pool(jobs, 12, async (job) => {
    try {
      await reconcileDailyTimecard(job.id, job.date, now);
    } catch (error) {
      failed += 1;
      if (failed <= 5) process.stderr.write(`  ${job.id} ${job.date}: ${String(error)}\n`);
    }
    done += 1;
    if (done % 2_000 === 0) process.stdout.write(`  calculated ${done}/${jobs.length} days\n`);
  });
  process.stdout.write(
    `Recalculated ${done - failed} person-days${failed ? `, ${failed} failed` : ''}\n`,
  );
}

async function main() {
  if (mode !== 'add' && mode !== 'remove')
    throw new Error('Usage: seed-dummy-attendance.ts add|remove');
  if (!uri) throw new Error('Set MONGODB_URI');
  const now = new Date();
  const today = getWorkDate(now);
  await mongoose.connect(uri);
  const removed = await removeDummy();
  await restoreCounting();
  if (mode === 'remove') {
    await recalculate(removed, now);
    return mongoose.disconnect();
  }

  const first = `${shiftDate(`${today.slice(0, 7)}-01`, -1).slice(0, 7)}-01`; // 1st of last month
  const dates: string[] = [];
  for (let date = first; date <= today; date = shiftDate(date, 1)) dates.push(date);
  const nowMinutes = Math.floor((now.getTime() - indiaAt(today, 0).getTime()) / 60_000);
  await countFrom(first);
  const people = await Employee.find({ status: 'active' })
    .select({ employeeCode: 1 })
    .lean<Array<{ _id: Types.ObjectId; employeeCode: string }>>();

  const batchId = new Types.ObjectId();
  const metadata = { ipAddress: '10.0.0.50', userAgent: AGENT };
  const events: Array<Record<string, unknown>> = [];
  const sessions: Array<Record<string, unknown>> = [];
  for (const person of people) {
    const next = random(hash(`${person.employeeCode}:dummy`));
    const lateness = next() * 0.25;
    const earliness = next() * 0.12;
    const usesCard = next() < 0.6;
    const wfhRate = next() < 0.3 ? 0.15 : 0.02;
    for (const date of dates) {
      const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
      if ((weekday === 0 || weekday === 6) && next() > 0.03) continue;
      const roll = next();
      if (roll < 0.05) continue; // absent
      let start = 9 * 60 - 20 + Math.floor(next() * 35); // 08:40–09:15
      if (next() < lateness) start = 9 * 60 + 20 + Math.floor(next() * 100); // 09:20–11:00
      let end = start + 9 * 60 + Math.floor(next() * 75) - 15;
      if (next() < earliness) end = start + 5 * 60 + Math.floor(next() * 150);
      // Today: nothing before arrival, and no "out" until the leaving time has passed.
      const isToday = date === today;
      if (isToday && start > nowMinutes) continue;
      const finished = !isToday || end <= nowMinutes;
      if (roll < 0.05 + wfhRate) {
        sessions.push({
          employeeId: person._id,
          workDate: date,
          startedAt: indiaAt(date, start),
          stoppedAt: finished ? indiaAt(date, end) : null,
          durationMinutes: finished ? end - start : null,
          status: finished ? 'completed' : 'running',
          startMetadata: metadata,
          stopMetadata: metadata,
          shiftName: 'General',
          shiftStartTime: '09:00',
          shiftEndTime: '18:00',
          workMode: 'home',
        });
        continue;
      }
      const missingOut = next() < 0.03 || !finished;
      const punch = (source: 'biometric' | 'access_card', type: string, minutes: number) => {
        const occurredAt = indiaAt(date, minutes);
        events.push({
          employeeId: person._id,
          source,
          eventType: type,
          occurredAt,
          workDate: getWorkDate(occurredAt),
          sourceEmployeeCode: person.employeeCode,
          sourceEventId: null,
          importBatchId: batchId,
          device: { deviceId: 'DUMMY-1', deviceName: 'Dummy door', locationId: null },
          rawPayload: { dummy: 'true' },
          fingerprint: `dummy:${person.employeeCode}:${source}:${type}:${occurredAt.toISOString()}`,
          isSynthetic: false,
          removedAt: null,
          createdAt: now,
          updatedAt: now,
        });
      };
      punch('biometric', 'in', start);
      if (!missingOut) punch('biometric', 'out', end);
      if (usesCard) {
        punch('access_card', 'entry', start - 2);
        if (finished) punch('access_card', 'exit', end + 2);
      }
    }
  }
  for (let index = 0; index < events.length; index += 5_000) {
    await AttendanceEvent.collection.insertMany(events.slice(index, index + 5_000), {
      ordered: false,
    });
  }
  if (sessions.length) await WorkSession.insertMany(sessions, { ordered: false });
  process.stdout.write(
    `Added ${events.length} dummy punches and ${sessions.length} dummy WFH sessions for ${people.length} people, ${first} to ${today} (today up to now)\n`,
  );
  await recalculate(
    people.flatMap((person) => dates.map((date) => ({ id: String(person._id), date }))),
    now,
  );
  await mongoose.disconnect();
}

main().catch(async (error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
