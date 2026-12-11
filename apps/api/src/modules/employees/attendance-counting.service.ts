import { getWorkDate } from '@gnomon/shared';
import {
  Types,
  type AnyBulkWriteOperation,
  type InferSchemaType,
  type QueryFilter,
} from 'mongoose';

import { HttpError } from '../../middleware/errors.js';
import { DailyTimecard } from '../reconciliation/daily-timecard.model.js';
import { isWorkingDay, reconcileDailyTimecard } from '../reconciliation/reconciliation.service.js';
import { Employee, type EmployeeDocument } from './employee.model.js';

/**
 * "Count attendance (LOP)".
 *
 * Every working day Gnomon creates an attendance row for each counted person;
 * it starts as LOP and is lifted by biometric, card or timecard evidence. Only
 * people with counting switched on get those rows, and only from the day it was
 * switched on: people added from Active Directory or by hand start with it off,
 * so an unwanted account never collects LOP. Deactivating someone stops it from
 * the deactivation day.
 */

/** Profiles that can be counted; door/biometric duplicates and the system account never are. */
export const countableProfileSources = ['users_csv', 'manual', 'ldap'] as const;

/** Furthest back counting may be started, so a mistake cannot create years of LOP. */
export const MAX_COUNT_BACKFILL_DAYS = 92;

/**
 * People who get a default (LOP) attendance row on a working day. A record that
 * has no setting yet (created before it existed, until ensureAttendanceCounting
 * runs) keeps the old rule: users.csv and manually added people are counted.
 */
export const countedRosterFilter: QueryFilter<EmployeeDocument> = {
  status: 'active' as const,
  $or: [
    {
      'attendanceCounting.counted': true,
      profileSource: { $in: [...countableProfileSources] },
    },
    { attendanceCounting: null, profileSource: { $in: ['users_csv', 'manual'] } },
  ],
};

type CountingFields = Pick<EmployeeDocument, 'status' | 'attendanceCounting' | 'deactivatedOn'>;

/** Whether an LOP (absent, no evidence) day counts for this person. */
export function isLopCounted(
  employee: CountingFields | null | undefined,
  workDate: string,
): boolean {
  if (!employee) return true;
  const counting = employee.attendanceCounting;
  // Records not migrated yet behave as before.
  if (!counting) return true;
  if (!counting.counted) return false;
  if (counting.from && workDate < counting.from) return false;
  if (employee.deactivatedOn && workDate >= employee.deactivatedOn) return false;
  return true;
}

/** A row that is only the automatic LOP default: no evidence, no request, no override. */
export const defaultLopRowFilter: QueryFilter<InferSchemaType<typeof DailyTimecard.schema>> = {
  'calculated.status': 'absent',
  'sourceSummary.biometric.eventCount': 0,
  'sourceSummary.accessCard.eventCount': 0,
  'sourceSummary.website.sessionCount': 0,
  'sourceSummary.showEntries.entryCount': 0,
  regularisationStatus: 'not_required',
  'finalisation.finalSource': 'calculated',
};

/** A daily row with these fields is only the automatic LOP default. */
export function isDefaultLopRow(row: {
  calculated?: { status?: string } | null;
  sourceSummary?: {
    biometric?: { eventCount?: number } | null;
    accessCard?: { eventCount?: number } | null;
    website?: { sessionCount?: number } | null;
    showEntries?: { entryCount?: number } | null;
  } | null;
  regularisationStatus?: string | null;
  finalisation?: { finalSource?: string | null } | null;
}): boolean {
  return (
    row.calculated?.status === 'absent' &&
    !row.sourceSummary?.biometric?.eventCount &&
    !row.sourceSummary?.accessCard?.eventCount &&
    !row.sourceSummary?.website?.sessionCount &&
    !row.sourceSummary?.showEntries?.entryCount &&
    (row.regularisationStatus ?? 'not_required') === 'not_required' &&
    (row.finalisation?.finalSource ?? 'calculated') === 'calculated'
  );
}

/**
 * Fills in the setting for people created before it existed: directory (users.csv)
 * and manually added people keep being counted from when they were added, as
 * before; everyone else (Active Directory, door and biometric profiles) is off.
 */
export async function ensureAttendanceCounting(): Promise<number> {
  const pending = await Employee.find({ attendanceCounting: null })
    .select({ profileSource: 1, createdAt: 1 })
    .lean()
    .exec();
  if (pending.length === 0) return 0;
  const writes: AnyBulkWriteOperation<EmployeeDocument>[] = pending.map((employee) => {
    const counted = employee.profileSource === 'users_csv' || employee.profileSource === 'manual';
    return {
      updateOne: {
        filter: { _id: employee._id, attendanceCounting: null },
        update: {
          $set: {
            attendanceCounting: {
              counted,
              from: counted && employee.createdAt ? getWorkDate(employee.createdAt) : null,
              changedAt: null,
              changedByUserId: null,
            },
          },
        },
      },
    };
  });
  await Employee.bulkWrite(writes, { ordered: false });
  return writes.length;
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** Checks a requested first counted day and returns it (default today). */
export function resolveCountFrom(from: string | undefined, now = new Date()): string {
  const today = getWorkDate(now);
  const value = from ?? today;
  if (value > today) {
    throw new HttpError(
      400,
      'Attendance cannot be counted from a future date',
      'COUNT_FROM_FUTURE',
    );
  }
  if (value < addDays(today, -MAX_COUNT_BACKFILL_DAYS)) {
    throw new HttpError(
      400,
      `Attendance can be counted from at most ${MAX_COUNT_BACKFILL_DAYS} days ago`,
      'COUNT_FROM_TOO_OLD',
    );
  }
  return value;
}

/**
 * Switches counting on from `from` and creates the missing attendance rows from
 * that day up to today, so a backdated start shows its LOP days straight away.
 */
export async function startCountingAttendance(
  employeeIds: Types.ObjectId[],
  from: string,
  actorUserId: string | null,
  now = new Date(),
): Promise<void> {
  if (employeeIds.length === 0) return;
  await Employee.updateMany(
    { _id: { $in: employeeIds } },
    {
      $set: {
        attendanceCounting: {
          counted: true,
          from,
          changedAt: now,
          changedByUserId: actorUserId ? new Types.ObjectId(actorUserId) : null,
        },
      },
    },
  ).exec();
  const active = await Employee.find({ _id: { $in: employeeIds }, ...countedRosterFilter })
    .select({ _id: 1 })
    .lean()
    .exec();
  const today = getWorkDate(now);
  const dates: string[] = [];
  for (let date = from; date <= today; date = addDays(date, 1)) {
    if (isWorkingDay(date)) dates.push(date);
  }
  for (const employee of active) {
    const existing = new Set(
      (
        await DailyTimecard.find({ employeeId: employee._id, workDate: { $gte: from } })
          .select({ workDate: 1 })
          .lean()
          .exec()
      ).map((row) => row.workDate),
    );
    for (const date of dates) {
      if (!existing.has(date)) await reconcileDailyTimecard(String(employee._id), date, now);
    }
  }
}

/**
 * Switches counting off and removes the automatic LOP rows it created. Rows with
 * any evidence, leave, holiday, request or override are kept.
 */
export async function stopCountingAttendance(
  employeeIds: Types.ObjectId[],
  actorUserId: string | null,
  now = new Date(),
): Promise<number> {
  if (employeeIds.length === 0) return 0;
  const before = await Employee.find({ _id: { $in: employeeIds } })
    .select({ attendanceCounting: 1 })
    .lean()
    .exec();
  await Employee.updateMany(
    { _id: { $in: employeeIds } },
    {
      $set: {
        'attendanceCounting.counted': false,
        'attendanceCounting.changedAt': now,
        'attendanceCounting.changedByUserId': actorUserId ? new Types.ObjectId(actorUserId) : null,
      },
    },
  ).exec();
  let removed = 0;
  for (const employee of before) {
    const result = await DailyTimecard.deleteMany({
      employeeId: employee._id,
      ...(employee.attendanceCounting?.from
        ? { workDate: { $gte: employee.attendanceCounting.from } }
        : {}),
      ...defaultLopRowFilter,
    }).exec();
    removed += result.deletedCount;
  }
  return removed;
}

/** On deactivation: no LOP from that day on (automatic rows already made are removed). */
export async function removeLopFrom(employeeId: Types.ObjectId, from: string): Promise<number> {
  const result = await DailyTimecard.deleteMany({
    employeeId,
    workDate: { $gte: from },
    ...defaultLopRowFilter,
  }).exec();
  return result.deletedCount;
}
