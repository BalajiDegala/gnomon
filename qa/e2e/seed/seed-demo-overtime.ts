/**
 * Adds long-day situations for one person to the DEMO database, to try
 * Overtime & comp off by hand. Run: qa/e2e/scripts/demo-overtime.sh
 *
 *  A. 25 h without stopping: 13:00 to 14:00 the next day. The 07:00 cutoff
 *     splits it into 18 h + 7 h: 1 day comp off and 2 h carried, which fill
 *     the next day up to 9 h.
 *  B. 15 h in one day: 08:00 to 23:00 (6 h over) = half a day.
 *  C. 15 h OVER the normal day: 07:00 to 07:00 (24 h) = 2 days.
 *
 * Re-running puts all three back to the start. On those days only, the
 * person's demo punches are replaced. MONGODB_URI must end in _demo_e2e.
 */
import { getWorkDate } from '@gnomon/shared';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

import { AttendanceEvent } from '../../../apps/api/src/modules/attendance/attendance-event.model.js';
import { User } from '../../../apps/api/src/modules/auth/user.model.js';
import { Employee } from '../../../apps/api/src/modules/employees/employee.model.js';
import { LeaveLedgerEntry } from '../../../apps/api/src/modules/leave-policy/leave-ledger.model.js';
import { OvertimeDay } from '../../../apps/api/src/modules/overtime/overtime-day.model.js';
import { refreshOvertimeDays } from '../../../apps/api/src/modules/overtime/overtime.service.js';
import { DailyTimecard } from '../../../apps/api/src/modules/reconciliation/daily-timecard.model.js';
import { reconcileDailyTimecard } from '../../../apps/api/src/modules/reconciliation/reconciliation.service.js';
import { RegularisationRequest } from '../../../apps/api/src/modules/regularisations/regularisation.model.js';
import { RoleAssignment } from '../../../apps/api/src/modules/roles/role.model.js';
import { ensureSystemRoles } from '../../../apps/api/src/modules/roles/system-roles.js';
import { WorkSession } from '../../../apps/api/src/modules/timecard/work-session.model.js';

const uri = process.env.MONGODB_URI ?? '';
const login = process.env.DEMO_LOGIN ?? 'balajid';
const password = process.env.E2E_PASSWORD ?? 'E2e-Test-Password-123';
const AGENT = 'demo-overtime-seed';
const metadata = { ipAddress: '10.0.0.50', userAgent: AGENT };

function shiftDate(workDate: string, days: number): string {
  const date = new Date(`${workDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
const indiaTime = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`);
const isWeekday = (date: string) => ![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
function weekdayBefore(date: string): string {
  let day = shiftDate(date, -1);
  while (!isWeekday(day)) day = shiftDate(day, -1);
  return day;
}

async function main() {
  const database = new URL(uri).pathname.slice(1);
  if (!/_demo_e2e$/.test(database)) {
    throw new Error(`Refusing to run: MONGODB_URI must end in _demo_e2e (got "${database}")`);
  }
  await mongoose.connect(uri);
  const now = new Date();
  const person = await Employee.findOne({ 'hrProfile.userId': login, status: 'active' }).orFail();
  const approver = await Employee.findOne({ employeeCode: 'DEMOADMIN' }).orFail();

  // Comp off needs an approver, and the carry-forward a reporting manager.
  await Employee.updateOne(
    { _id: person._id },
    { $set: { reportingManagerId: approver._id, employmentType: 'permanent' } },
  );
  if (!(await User.exists({ employeeId: person._id }))) {
    const roles = await ensureSystemRoles();
    const user = await User.create({
      employeeId: person._id,
      email: person.email,
      passwordHash: await bcrypt.hash(password, 8),
      status: 'active',
      tokenVersion: 0,
      authSource: 'local',
    });
    await RoleAssignment.create({
      userId: user._id,
      roleId: roles.get('EMPLOYEE')!._id,
      scopeType: 'self',
      scopeIds: [person._id],
      validFrom: new Date(now.getTime() - 86_400_000),
      validUntil: null,
      grantedBy: null,
    });
  }

  // Latest closed pair of weekdays for A, then B and C before it.
  let afterA = weekdayBefore(getWorkDate(now));
  while (!isWeekday(shiftDate(afterA, -1))) afterA = weekdayBefore(afterA);
  const dayA = shiftDate(afterA, -1);
  const dayB = weekdayBefore(dayA);
  const dayC = weekdayBefore(weekdayBefore(dayB));

  // Back to the start: earlier runs, requests and credits, and punches on these days.
  const old = await WorkSession.find({ employeeId: person._id, 'startMetadata.userAgent': AGENT })
    .select({ workDate: 1 })
    .lean();
  const dates = [...new Set([dayA, afterA, dayB, dayC, ...old.map((row) => row.workDate)])];
  const onDays = { employeeId: person._id, workDate: { $in: dates } };
  await WorkSession.collection.deleteMany(onDays);
  await AttendanceEvent.collection.deleteMany({ ...onDays, 'rawPayload.demo': 'true' });
  await OvertimeDay.collection.deleteMany(onDays);
  await RegularisationRequest.collection.deleteMany(onDays);
  await DailyTimecard.collection.deleteMany(onDays);
  await LeaveLedgerEntry.collection.deleteMany({
    employeeId: person._id,
    dedupeKey: { $regex: `^compoff:${String(person._id)}:(${dates.join('|')})` },
  });

  const worked = (workDate: string, startedAt: Date, stoppedAt: Date, extra = {}) =>
    WorkSession.create({
      employeeId: person._id,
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

  const cutoffA = indiaTime(afterA, '07:00');
  const first = await worked(dayA, indiaTime(dayA, '13:00'), cutoffA, {
    stopConfirmedAt: indiaTime(afterA, '09:00'),
  });
  await worked(afterA, cutoffA, indiaTime(afterA, '14:00'), { continuedFromSessionId: first._id });
  await worked(dayB, indiaTime(dayB, '08:00'), indiaTime(dayB, '23:00'));
  const afterC = shiftDate(dayC, 1);
  await worked(dayC, indiaTime(dayC, '07:00'), indiaTime(afterC, '07:00'), {
    stopConfirmedAt: indiaTime(afterC, '09:00'),
  });

  for (const date of dates) await reconcileDailyTimecard(String(person._id), date, now);
  await refreshOvertimeDays({ from: dayC, to: afterA, employeeIds: [person._id], now });

  const hours = (minutes: number) => `${minutes / 60} h`;
  const days = await OvertimeDay.find(onDays).sort({ workDate: 1 }).lean();
  for (const day of days) {
    process.stdout.write(
      `${day.workDate}: worked ${hours(day.workedMinutes)}, extra ${hours(day.extraMinutes)}, ` +
        `comp off ${day.earnedDays} day, carry ${hours(day.carryMinutes)} ` +
        `(${day.carryStatus}, next day ${hours(day.nextDayMinutes ?? 0)})\n`,
    );
  }
  process.stdout.write(`Sign in as ${login} (password from E2E_PASSWORD); approver: demo.admin\n`);
  await mongoose.disconnect();
}

main().catch(async (error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
