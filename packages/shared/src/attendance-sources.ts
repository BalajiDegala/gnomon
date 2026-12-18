import { z } from 'zod';

/**
 * Which punch sources count towards a day's attendance. A source that is off
 * is still imported and stored, but ignored when the day is worked out: its
 * missing punches are not flagged and its times do not decide the status.
 * With both off, office days are decided by the website timecard, like work
 * from home.
 */
export const AttendanceSourcesSchema = z.object({
  biometric: z.boolean(),
  accessCard: z.boolean(),
});
export type AttendanceSources = z.infer<typeof AttendanceSourcesSchema>;

export const defaultAttendanceSources: AttendanceSources = { biometric: true, accessCard: true };

/** The sources in use from one workday on, until the next period starts. */
export const AttendanceSourcePeriodSchema = AttendanceSourcesSchema.extend({
  from: z.string().date(),
  changedAt: z.string().datetime().nullable(),
  changedByName: z.string().nullable(),
});
export type AttendanceSourcePeriod = z.infer<typeof AttendanceSourcePeriodSchema>;

export const AttendanceSourcesDtoSchema = z.object({
  /** Sources in use today. */
  current: AttendanceSourcesSchema,
  /** Oldest first. Days before the first period use both sources. */
  periods: z.array(AttendanceSourcePeriodSchema),
});
export type AttendanceSourcesDto = z.infer<typeof AttendanceSourcesDtoSchema>;

export const UpdateAttendanceSourcesResultSchema = AttendanceSourcesDtoSchema.extend({
  /** Days of today recalculated with the new rule. */
  recalculated: z.number().int().nonnegative(),
});
export type UpdateAttendanceSourcesResult = z.infer<typeof UpdateAttendanceSourcesResultSchema>;

/** The sources that apply to a workday: the latest period starting on or before it. */
export function attendanceSourcesOn(
  periods: ReadonlyArray<Pick<AttendanceSourcePeriod, 'from' | 'biometric' | 'accessCard'>>,
  workDate: string,
): AttendanceSources {
  let found: AttendanceSources = defaultAttendanceSources;
  for (const period of [...periods].sort((left, right) => left.from.localeCompare(right.from))) {
    if (period.from > workDate) break;
    found = { biometric: period.biometric, accessCard: period.accessCard };
  }
  return found;
}

/** Plain words for a set of sources, e.g. "Biometric and access card". */
export function describeAttendanceSources(sources: AttendanceSources): string {
  if (sources.biometric && sources.accessCard) return 'Biometric and access card';
  if (sources.biometric) return 'Biometric only';
  if (sources.accessCard) return 'Access card only';
  return 'Website timecard only';
}
