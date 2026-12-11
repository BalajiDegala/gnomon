/**
 * Fills the isolated end-to-end database with known people and timecards.
 *
 * SAFETY: it refuses to run unless MONGODB_URI points at a database whose name
 * ends in `_e2e`, and it DROPS that database first so every run starts clean.
 * Your live database (`gnomon`) is never touched.
 *
 * Run through ../scripts/seed.sh (it sets everything up).
 */
import { getWorkDate, getWorkdayWindow } from '@gnomon/shared';
import bcrypt from 'bcryptjs';
import mongoose, { Types } from 'mongoose';

import { User } from '../../../apps/api/src/modules/auth/user.model.js';
import { Employee } from '../../../apps/api/src/modules/employees/employee.model.js';
import { Location } from '../../../apps/api/src/modules/employees/location.model.js';
import { reconcileDailyTimecard } from '../../../apps/api/src/modules/reconciliation/reconciliation.service.js';
import { RoleAssignment } from '../../../apps/api/src/modules/roles/role.model.js';
import { ensureSystemRoles } from '../../../apps/api/src/modules/roles/system-roles.js';
import { autoStopStaleSessions } from '../../../apps/api/src/modules/timecard/auto-stop.service.js';
import { WorkSession } from '../../../apps/api/src/modules/timecard/work-session.model.js';

const uri = process.env.MONGODB_URI ?? '';
const password = process.env.E2E_PASSWORD ?? 'E2e-Test-Password-123';

function databaseName(value: string): string {
  return new URL(value).pathname.replace(/^\//, '');
}

function shiftDate(workDate: string, days: number): string {
  const date = new Date(`${workDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** An India-time clock time on a work date, as a UTC instant. */
function indiaTime(workDate: string, time: string): Date {
  return new Date(`${workDate}T${time}:00+05:30`);
}

const metadata = { ipAddress: '10.0.0.50', userAgent: 'e2e-seed' };

async function main() {
  if (!/_e2e$/.test(databaseName(uri))) {
    throw new Error(
      `Refusing to run: MONGODB_URI must point at a database ending in _e2e (got "${databaseName(uri)}")`,
    );
  }
  const now = new Date();
  const today = getWorkDate(now);
  const todayStart = getWorkdayWindow(today).start; // 07:00 India time today
  if (now.getTime() - todayStart.getTime() < 30 * 60_000) {
    throw new Error('Run the seed after 07:30 India time (the workday starts at 07:00).');
  }

  await mongoose.connect(uri);
  await mongoose.connection.dropDatabase();
  await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).createIndexes()));
  const roles = await ensureSystemRoles();
  const passwordHash = await bcrypt.hash(password, 8);

  async function person(
    code: string,
    login: string,
    firstName: string,
    lastName: string,
    options: { account?: boolean; roles?: Array<'EMPLOYEE' | 'SYSTEM_ADMIN'> } = {},
  ) {
    const email = `${login}@example.test`;
    const employee = await Employee.create({
      employeeCode: code,
      firstName,
      lastName,
      email,
      timezone: 'Asia/Kolkata',
      status: 'active',
      profileSource: 'manual',
      hrProfile: {
        source: 'users_csv',
        userId: login,
        mailId: email,
        fullName: `${firstName} ${lastName}`,
        designation: 'Artist',
        departmentName: 'E2E Compositing',
        leaveApprover1Name: null,
        leaveApprover2Name: null,
        approver1EmployeeId: null,
        approver2EmployeeId: null,
        emailTriggers: [],
        importedAt: now,
      },
    });
    if (options.account === false) return employee;
    const user = await User.create({
      employeeId: employee._id,
      email,
      passwordHash,
      status: 'active',
      tokenVersion: 0,
      authSource: 'local',
    });
    for (const code of options.roles ?? ['EMPLOYEE']) {
      await RoleAssignment.create({
        userId: user._id,
        roleId: roles.get(code)!._id,
        scopeType: code === 'EMPLOYEE' ? 'self' : 'company',
        scopeIds: code === 'EMPLOYEE' ? [employee._id] : [],
        validFrom: new Date(now.getTime() - 86_400_000),
        validUntil: null,
        grantedBy: null,
      });
    }
    return employee;
  }

  const session = (employeeId: Types.ObjectId, workDate: string, startedAt: Date) =>
    WorkSession.create({
      employeeId,
      workDate,
      startedAt,
      status: 'running',
      startMetadata: metadata,
      shiftName: 'General',
      shiftStartTime: '09:00',
      shiftEndTime: '18:00',
      workMode: 'office',
    });

  const admin = await person('E2EADM01', 'e2e.admin', 'Eva', 'Admin', {
    roles: ['EMPLOYEE', 'SYSTEM_ADMIN'],
  });

  // Scenario 1: worked through the night, has not pressed Start today.
  const yesterday = shiftDate(today, -1);
  const notStarted = await person('E2EEMP01', 'e2e.notstarted', 'Nikhil', 'Notstarted');
  await session(notStarted._id, yesterday, indiaTime(yesterday, '09:00'));

  // Scenario 2: worked through the night and already pressed Start today.
  const started = await person('E2EEMP02', 'e2e.started', 'Sana', 'Started');
  await session(started._id, yesterday, indiaTime(yesterday, '09:00'));

  // Scenario 3: answers late; the day after has nothing recorded yet.
  const lateDay = shiftDate(today, -4);
  const late = await person('E2EEMP03', 'e2e.late', 'Lata', 'Late');
  await session(late._id, lateDay, indiaTime(lateDay, '09:00'));

  // Scenario 4: forgot to stop, left at 19:00 (will correct the exit time).
  const forgot = await person('E2EEMP04', 'e2e.forgot', 'Farhan', 'Forgot');
  await session(forgot._id, yesterday, indiaTime(yesterday, '10:00'));
  // A regularisation needs a reporting manager to go to.
  await Employee.updateOne({ _id: forgot._id }, { $set: { reportingManagerId: admin._id } });

  // Scenario 5: long days for Overtime & comp off. Eva is the approver.
  //  - 6 days ago: 13:00 through the 07:00 cutoff (18 h) = 1 day comp off + 2 h carried;
  //    the next day 07:00 to 12:00 (5 h) is short, so the 2 h fill it.
  //  - 3 days ago: 08:00 to 23:00 (15 h), stopped the same day = ½ day, nothing carried.
  const overtime = await person('E2EOVT01', 'e2e.overtime', 'Omar', 'Overtime');
  await Employee.updateOne({ _id: overtime._id }, { $set: { reportingManagerId: admin._id } });
  const longDay = shiftDate(today, -6);
  const afterLongDay = shiftDate(today, -5);
  const sameDay = shiftDate(today, -3);
  const finished = (workDate: string, startedAt: Date, stoppedAt: Date, extra = {}) =>
    WorkSession.create({
      employeeId: overtime._id,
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
  const through = await finished(
    longDay,
    indiaTime(longDay, '13:00'),
    indiaTime(afterLongDay, '07:00'),
    { stopConfirmedAt: indiaTime(afterLongDay, '09:00') },
  );
  await finished(afterLongDay, indiaTime(afterLongDay, '07:00'), indiaTime(afterLongDay, '12:00'), {
    continuedFromSessionId: through._id,
  });
  await finished(sameDay, indiaTime(sameDay, '08:00'), indiaTime(sameDay, '23:00'));
  for (const workDate of [longDay, afterLongDay, sameDay]) {
    await reconcileDailyTimecard(String(overtime._id), workDate, now);
  }

  // People without history, for the bulk delete test.
  for (const index of [1, 2, 3]) {
    await person(`E2ETMP0${index}`, `e2e.temp${index}`, 'Temp', `Person ${index}`, {
      account: false,
    });
  }

  // People lifecycle: someone added (e.g. from Active Directory) whose attendance
  // (LOP) is not counted yet, and an office to move people to.
  const lifecycle = await person('E2ELIF01', 'e2e.lifecycle', 'Lina', 'Lifecycle', {
    account: false,
  });
  await Employee.updateOne(
    { _id: lifecycle._id },
    {
      $set: {
        profileSource: 'ldap',
        attendanceCounting: { counted: false, from: null, changedAt: now, changedByUserId: null },
      },
    },
  );
  await Location.create({
    code: 'E2ESTU',
    name: 'E2E Studio',
    status: 'active',
    createdByUserId: new Types.ObjectId(),
    updatedByUserId: new Types.ObjectId(),
  });

  // Attendance review: Ravi has an LOP day (the last weekday before yesterday)
  // for HR to correct, remind about and see in the muster.
  const review = await person('E2EREV01', 'e2e.review', 'Ravi', 'Review', { account: false });
  await Employee.updateOne(
    { _id: review._id },
    {
      $set: {
        attendanceCounting: {
          counted: true,
          from: shiftDate(today, -30),
          changedAt: now,
          changedByUserId: null,
        },
      },
    },
  );
  let reviewDay = shiftDate(today, -2);
  while ([0, 6].includes(new Date(`${reviewDay}T00:00:00Z`).getUTCDay())) {
    reviewDay = shiftDate(reviewDay, -1);
  }
  await reconcileDailyTimecard(String(review._id), reviewDay, now);

  // What the 07:00 job does: stop everything left running on earlier days.
  const stopped = await autoStopStaleSessions(now);

  // Scenario 2 pressed Start today 20 minutes ago (but never before 07:05).
  const startedToday = new Date(
    Math.max(now.getTime() - 20 * 60_000, todayStart.getTime() + 5 * 60_000),
  );
  await session(started._id, today, startedToday);

  process.stdout.write(
    [
      `Seeded ${databaseName(uri)} for ${today} (India work date).`,
      `Automatic 07:00 stops recorded: ${stopped.stopped}`,
      `Sign in with any of: e2e.admin, e2e.notstarted, e2e.started, e2e.late, e2e.forgot, e2e.overtime`,
      `Password: ${process.env.E2E_PASSWORD ? '(from E2E_PASSWORD)' : password}`,
      '',
    ].join('\n'),
  );
  await mongoose.disconnect();
}

main().catch(async (error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  await mongoose.disconnect().catch(() => undefined);
  process.exitCode = 1;
});
