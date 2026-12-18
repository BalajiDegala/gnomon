import {
  AttendanceSourcesSchema,
  attendanceSourcesOn,
  describeAttendanceSources,
  getWorkDate,
  type AttendanceSources,
  type AttendanceSourcesDto,
  type AuthUser,
} from '@gnomon/shared';
import { Types } from 'mongoose';

import { recordEvent } from '../system-events/system-event.service.js';
import {
  AttendanceSourceSettings,
  type AttendanceSourcePeriodDocument,
} from './attendance-sources.model.js';

type Period = Pick<AttendanceSourcePeriodDocument, 'from' | 'biometric' | 'accessCard'> &
  Partial<AttendanceSourcePeriodDocument>;

// Days are recalculated thousands at a time (imports, nightly job): keep the
// periods briefly instead of reading them for every person-day.
const CACHE_MS = 15_000;
let cache: { at: number; periods: Period[] } | null = null;

async function readPeriods(): Promise<Period[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.periods;
  const stored = await AttendanceSourceSettings.findOne({ key: 'attendance-sources' })
    .lean()
    .exec();
  const periods = [...(stored?.periods ?? [])].sort((left, right) =>
    left.from.localeCompare(right.from),
  );
  cache = { at: Date.now(), periods };
  return periods;
}

/** Forgets the cached periods (after a change, and between tests). */
export function clearAttendanceSourcesCache(): void {
  cache = null;
}

/** The punch sources that count on one workday. */
export async function attendanceSourcesFor(workDate: string): Promise<AttendanceSources> {
  return attendanceSourcesOn(await readPeriods(), workDate);
}

export async function getAttendanceSources(now = new Date()): Promise<AttendanceSourcesDto> {
  const periods = await readPeriods();
  return {
    current: attendanceSourcesOn(periods, getWorkDate(now)),
    periods: periods.map((period) => ({
      from: period.from,
      biometric: period.biometric,
      accessCard: period.accessCard,
      changedAt: period.changedAt ? new Date(period.changedAt).toISOString() : null,
      changedByName: period.changedByName ?? null,
    })),
  };
}

/**
 * Changes the sources from today on. Past days keep the rule they had, even if
 * they are recalculated later. Returns whether anything changed.
 */
export async function updateAttendanceSources(
  input: unknown,
  user: Pick<AuthUser, 'id' | 'displayName'>,
  now = new Date(),
): Promise<{ changed: boolean; today: string }> {
  const next = AttendanceSourcesSchema.parse(input);
  const today = getWorkDate(now);
  clearAttendanceSourcesCache();
  const periods = await readPeriods();
  const before = attendanceSourcesOn(periods, today);
  if (before.biometric === next.biometric && before.accessCard === next.accessCard) {
    return { changed: false, today };
  }
  // Today's earlier change (if any) is replaced; a period that only repeats the
  // rule before today is not kept.
  const kept = periods.filter((period) => period.from < today);
  const previous = attendanceSourcesOn(kept, today);
  const same = previous.biometric === next.biometric && previous.accessCard === next.accessCard;
  const updated = same
    ? kept
    : [
        ...kept,
        {
          from: today,
          biometric: next.biometric,
          accessCard: next.accessCard,
          changedAt: now,
          changedByUserId: new Types.ObjectId(user.id),
          changedByName: user.displayName,
        },
      ];
  await AttendanceSourceSettings.findOneAndUpdate(
    { key: 'attendance-sources' },
    { $set: { periods: updated } },
    { upsert: true, runValidators: true, setDefaultsOnInsert: true },
  ).exec();
  clearAttendanceSourcesCache();
  recordEvent({
    category: 'administration',
    action: 'attendance_sources.updated',
    severity: 'warn',
    message: `Attendance sources from ${today}: ${describeAttendanceSources(next)} (was ${describeAttendanceSources(before)})`,
    subject: {
      type: 'settings',
      id: 'attendance-sources',
      employeeCode: null,
      label: 'Attendance sources',
    },
    metadata: { before, after: next, from: today, actorUserId: user.id },
  });
  return { changed: true, today };
}
