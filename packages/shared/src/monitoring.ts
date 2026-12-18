import { z } from 'zod';

import { WorkModeSchema } from './shift.js';

/* ----------------------------------------------------------- system health */

/** ok = green, warn = amber, error = red, off = not set up / not in use. */
export const healthLevels = ['ok', 'warn', 'error', 'off'] as const;
export const HealthLevelSchema = z.enum(healthLevels);
export type HealthLevel = z.infer<typeof HealthLevelSchema>;

export const HealthCheckSchema = z.object({
  id: z.string(),
  title: z.string(),
  level: HealthLevelSchema,
  /** One line: what is going on. */
  summary: z.string(),
  /** A few more lines (counts, last result, what to do). */
  details: z.array(z.string()),
  /** When the thing last happened (job run, import, sync, email). */
  lastAt: z.string().datetime().nullable(),
  /** Where to look or fix it, as an app path (e.g. /administration?section=email). */
  href: z.string().nullable(),
});
export type HealthCheck = z.infer<typeof HealthCheckSchema>;

export const SystemHealthSchema = z.object({
  checkedAt: z.string().datetime(),
  version: z.string().nullable(),
  checks: z.array(HealthCheckSchema),
});
export type SystemHealth = z.infer<typeof SystemHealthSchema>;

/* ------------------------------------------------------- today's workforce */

/**
 * Where a person is on the day: in the office (door punches), working from
 * home (website timecard), on leave, off (weekend / holiday), or not in.
 */
export const workforceStates = ['office', 'home', 'leave', 'not_in', 'off'] as const;
export const WorkforceStateSchema = z.enum(workforceStates);
export type WorkforceState = z.infer<typeof WorkforceStateSchema>;

export const workforceStateLabels: Record<WorkforceState, string> = {
  office: 'In office',
  home: 'Working from home',
  leave: 'On leave',
  not_in: 'Not in yet',
  off: 'Day off',
};

export const WorkforcePersonSchema = z.object({
  employeeId: z.string(),
  employeeCode: z.string(),
  name: z.string(),
  departmentName: z.string().nullable(),
  state: WorkforceStateSchema,
  /** Arrived more than the grace after the shift start. */
  late: z.boolean(),
  lateMinutes: z.number().int().nonnegative(),
  firstIn: z.string().datetime().nullable(),
  lastOut: z.string().datetime().nullable(),
  /** Website timecard running now. */
  timecardRunning: z.boolean(),
  workModes: z.array(WorkModeSchema),
  shiftName: z.string().nullable(),
  shiftStartTime: z.string().nullable(),
  shiftEndTime: z.string().nullable(),
  /** Leave type and part of day, e.g. "Casual · first half". */
  leaveLabel: z.string().nullable(),
});
export type WorkforcePerson = z.infer<typeof WorkforcePersonSchema>;

export const WorkforceCountsSchema = z.object({
  expected: z.number().int().nonnegative(),
  office: z.number().int().nonnegative(),
  home: z.number().int().nonnegative(),
  leave: z.number().int().nonnegative(),
  notIn: z.number().int().nonnegative(),
  late: z.number().int().nonnegative(),
  off: z.number().int().nonnegative(),
});
export type WorkforceCounts = z.infer<typeof WorkforceCountsSchema>;

export const WorkforceDepartmentSchema = WorkforceCountsSchema.extend({
  departmentName: z.string().nullable(),
});
export type WorkforceDepartment = z.infer<typeof WorkforceDepartmentSchema>;

export const WorkforceSourceFreshnessSchema = z.object({
  /** Latest punch recorded for the source (any person). */
  latestEventAt: z.string().datetime().nullable(),
  /** When the latest import of that source was uploaded. */
  latestImportAt: z.string().datetime().nullable(),
});

export const WorkforceTodaySchema = z.object({
  workDate: z.string().date(),
  isToday: z.boolean(),
  workingDay: z.boolean(),
  checkedAt: z.string().datetime(),
  /** Minutes after the shift start before someone counts as late. */
  graceMinutes: z.number().int().nonnegative(),
  freshness: z.object({
    biometric: WorkforceSourceFreshnessSchema,
    accessCard: WorkforceSourceFreshnessSchema,
  }),
  counts: WorkforceCountsSchema,
  departments: z.array(WorkforceDepartmentSchema),
  people: z.array(WorkforcePersonSchema),
});
export type WorkforceToday = z.infer<typeof WorkforceTodaySchema>;

export const WorkforceTodayQuerySchema = z.object({
  date: z.string().date().optional(),
});
