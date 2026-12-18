/**
 * Fills a DEMO database with realistic, large attendance data built from
 * data/users.csv: every person in it, about three months of biometric and
 * access-card punches (on time, late, early out, missed punches, absences),
 * some work-from-home website sessions, then the real attendance calculation
 * for every person and day.
 *
 * For trying the Attendance details page at scale. Never touches a real
 * database: MONGODB_URI must end in _demo_e2e. Run: qa/e2e/scripts/demo.sh
 */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { getWorkDate } from '@gnomon/shared';
import bcrypt from 'bcryptjs';
import mongoose, { Types } from 'mongoose';

import { AttendanceEvent } from '../../../apps/api/src/modules/attendance/attendance-event.model.js';
import { User } from '../../../apps/api/src/modules/auth/user.model.js';
import { Employee } from '../../../apps/api/src/modules/employees/employee.model.js';
import { Location } from '../../../apps/api/src/modules/employees/location.model.js';
import { importUserDirectoryCsv } from '../../../apps/api/src/modules/imports/user-directory-import.service.js';
import { reconcileDailyTimecard } from '../../../apps/api/src/modules/reconciliation/reconciliation.service.js';
import { RoleAssignment } from '../../../apps/api/src/modules/roles/role.model.js';
import { ensureSystemRoles } from '../../../apps/api/src/modules/roles/system-roles.js';
import { WorkSession } from '../../../apps/api/src/modules/timecard/work-session.model.js';

const uri = process.env.MONGODB_URI ?? '';
const password = process.env.E2E_PASSWORD ?? 'E2e-Test-Password-123';
const usersCsv = process.env.DEMO_USERS_CSV ?? resolve(process.cwd(), '../../data/users.csv');
/** Days of history (up to yesterday). */
const DAYS = Number(process.env.DEMO_DAYS ?? 92);

function shiftDate(workDate: string, days: number): string {
  const date = new Date(`${workDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** India clock minutes after midnight on a work date, as a UTC instant. */
function indiaAt(workDate: string, minutes: number): Date {
  return new Date(new Date(`${workDate}T00:00:00+05:30`).getTime() + minutes * 60_000);
}

/** Small deterministic random generator, so every run gives the same data. */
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

async function main() {
  const database = new URL(uri).pathname.slice(1);
  if (!/_demo_e2e$/.test(database)) {
    throw new Error(`Refusing to run: MONGODB_URI must end in _demo_e2e (got "${database}")`);
  }
  const started = Date.now();
  const now = new Date();
  const today = getWorkDate(now);
  const first = shiftDate(today, -DAYS);

  await mongoose.connect(uri);
  await mongoose.connection.dropDatabase();
  await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).createIndexes()));
  const roles = await ensureSystemRoles();

  // People from users.csv, through the real import.
  const result = await importUserDirectoryCsv({
    fileName: 'users.csv',
    csvText: await readFile(usersCsv, 'utf8'),
    importedBy: String(new Types.ObjectId()),
  });
  process.stdout.write(`Imported ${result.importedRows} people from ${usersCsv}\n`);

  // Admin to sign in with (not counted for attendance).
  const adminEmployee = await Employee.create({
    employeeCode: 'DEMOADMIN',
    firstName: 'Demo',
    lastName: 'Admin',
    email: 'demo.admin@example.test',
    timezone: 'Asia/Kolkata',
    status: 'active',
    profileSource: 'manual',
    attendanceCounting: { counted: false, from: null, changedAt: now, changedByUserId: null },
    hrProfile: {
      source: 'users_csv',
      userId: 'demo.admin',
      mailId: 'demo.admin@example.test',
      fullName: 'Demo Admin',
      designation: 'Administrator',
      departmentName: 'Administration',
      leaveApprover1Name: null,
      leaveApprover2Name: null,
      approver1EmployeeId: null,
      approver2EmployeeId: null,
      emailTriggers: [],
      importedAt: now,
    },
  });
  const admin = await User.create({
    employeeId: adminEmployee._id,
    email: 'demo.admin@example.test',
    passwordHash: await bcrypt.hash(password, 8),
    status: 'active',
    tokenVersion: 0,
    authSource: 'local',
  });
  for (const code of ['EMPLOYEE', 'SYSTEM_ADMIN'] as const) {
    await RoleAssignment.create({
      userId: admin._id,
      roleId: roles.get(code)!._id,
      scopeType: code === 'EMPLOYEE' ? 'self' : 'company',
      scopeIds: code === 'EMPLOYEE' ? [adminEmployee._id] : [],
      validFrom: new Date(now.getTime() - 86_400_000),
      validUntil: null,
      grantedBy: null,
    });
  }

  // Offices, employment type, managers, and counting from the first demo day.
  const locations = await Location.insertMany(
    ['Mumbai Studio', 'Pune Studio', 'Hyderabad Studio'].map((name, index) => ({
      code: `DEMO${index + 1}`,
      name,
      status: 'active',
      createdByUserId: admin._id,
      updatedByUserId: admin._id,
    })),
  );
  const people = await Employee.find({ profileSource: 'users_csv' }).lean();
  await Employee.bulkWrite(
    people.map((person) => {
      const roll = random(hash(person.employeeCode))();
      return {
        updateOne: {
          filter: { _id: person._id },
          update: {
            $set: {
              locationId: locations[Math.floor(roll * 10) % 3]!._id,
              employmentType: roll < 0.75 ? 'permanent' : 'contract',
              reportingManagerId: person.hrProfile?.approver1EmployeeId ?? null,
              attendanceCounting: {
                counted: true,
                from: first,
                changedAt: now,
                changedByUserId: admin._id,
              },
            },
          },
        },
      };
    }),
  );

  // Punches and website sessions.
  const batchId = new Types.ObjectId();
  const metadata = { ipAddress: '10.0.0.50', userAgent: 'demo-seed' };
  const events: Array<Record<string, unknown>> = [];
  const sessions: Array<Record<string, unknown>> = [];
  const dates = Array.from({ length: DAYS }, (_, index) => shiftDate(first, index));
  for (const person of people) {
    const next = random(hash(`${person.employeeCode}:days`));
    // Each person has habits: some are often late, some leave early, some use the card too.
    const lateness = next() * 0.25;
    const earliness = next() * 0.12;
    const usesCard = next() < 0.6;
    const wfhRate = next() < 0.3 ? 0.15 : 0.02;
    for (const date of dates) {
      const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
      if ((weekday === 0 || weekday === 6) && next() > 0.03) continue; // occasional weekend work
      const roll = next();
      if (roll < 0.05) continue; // absent (LOP unless explained)
      let start = 9 * 60 - 20 + Math.floor(next() * 35); // 08:40–09:15
      if (next() < lateness) start = 9 * 60 + 20 + Math.floor(next() * 100); // 09:20–11:00
      let end = start + 9 * 60 + Math.floor(next() * 75) - 15; // about 9 h
      if (next() < earliness) end = start + 5 * 60 + Math.floor(next() * 150); // 5–7.5 h
      if (roll < 0.05 + wfhRate) {
        sessions.push({
          employeeId: person._id,
          workDate: date,
          startedAt: indiaAt(date, start),
          stoppedAt: indiaAt(date, end),
          durationMinutes: end - start,
          status: 'completed',
          startMetadata: metadata,
          stopMetadata: metadata,
          shiftName: 'General',
          shiftStartTime: '09:00',
          shiftEndTime: '18:00',
          workMode: 'home',
        });
        continue;
      }
      const missingOut = next() < 0.03;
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
          device: { deviceId: 'DEMO-1', deviceName: 'Main door', locationId: null },
          rawPayload: { demo: 'true' },
          fingerprint: `demo:${person.employeeCode}:${source}:${type}:${occurredAt.toISOString()}`,
          isSynthetic: false,
          removedAt: null,
        });
      };
      punch('biometric', 'in', start);
      if (!missingOut) punch('biometric', 'out', end);
      if (usesCard) {
        punch('access_card', 'entry', start - 2);
        punch('access_card', 'exit', end + 2);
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
    `Created ${events.length.toLocaleString('en-IN')} punches and ${sessions.length} WFH sessions\n`,
  );

  // The real calculation, for every person and day.
  const jobs = people.flatMap((person) => dates.map((date) => ({ id: String(person._id), date })));
  let done = 0;
  await pool(jobs, 12, async (job) => {
    await reconcileDailyTimecard(job.id, job.date, now);
    done += 1;
    if (done % 2_000 === 0) process.stdout.write(`  calculated ${done}/${jobs.length} days\n`);
  });

  process.stdout.write(
    [
      `Demo data ready in ${Math.round((Date.now() - started) / 1000)} s: ${people.length} people, ${first} to ${shiftDate(today, -1)}.`,
      'Sign in as demo.admin (password from E2E_PASSWORD).',
      '',
    ].join('\n'),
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
