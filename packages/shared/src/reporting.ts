import { z } from 'zod';

import { CalendarMonthSchema } from './calendar.js';
import { LeaveDayPartSchema, LeaveStatusSchema, LeaveTypeSchema } from './leave.js';
import { RegularisationSourceSchema, RegularisationStatusSchema } from './regularisation.js';
import { WorkContextSchema } from './shift.js';

export const WorkforceReportQuerySchema = z
  .object({
    dateFrom: z.string().date(),
    dateTo: z.string().date(),
  })
  .refine((value) => value.dateFrom <= value.dateTo, {
    path: ['dateTo'],
    message: 'The end date must be on or after the start date',
  });
export type WorkforceReportQuery = z.infer<typeof WorkforceReportQuerySchema>;

export const AttendanceReportRowSchema = z.object({
  id: z.string(),
  employeeId: z.string(),
  employeeCode: z.string(),
  employeeDisplayName: z.string(),
  workDate: z.string().date(),
  status: z.enum([
    'present',
    'partial',
    'absent',
    'leave',
    'holiday',
    'weekend',
    'pending_regularisation',
  ]),
  primarySource: z.enum(['biometric', 'access_card', 'website', 'none']),
  payableMinutes: z.number().int().nonnegative(),
  requiredMinutes: z.number().int().positive(),
  differenceMinutes: z.number().int(),
  requiresReview: z.boolean(),
  anomalies: z.array(z.string()),
  finalSource: z.enum(['calculated', 'regularised', 'approved_leave', 'holiday', 'hr_override']),
});
export type AttendanceReportRow = z.infer<typeof AttendanceReportRowSchema>;

export const LeaveReportRowSchema = z.object({
  id: z.string(),
  employeeId: z.string(),
  employeeCode: z.string(),
  employeeDisplayName: z.string(),
  leaveType: LeaveTypeSchema,
  startDate: z.string().date(),
  endDate: z.string().date(),
  dayPart: LeaveDayPartSchema,
  requestedDays: z.number().positive(),
  status: LeaveStatusSchema,
  submittedAt: z.string().datetime(),
});
export type LeaveReportRow = z.infer<typeof LeaveReportRowSchema>;

export const RegularisationReportRowSchema = z.object({
  id: z.string(),
  employeeId: z.string(),
  employeeCode: z.string(),
  employeeDisplayName: z.string(),
  workDate: z.string().date(),
  source: RegularisationSourceSchema,
  missingEvent: z.enum(['opening', 'closing', 'both']),
  requestedMinutes: z.number().int().positive(),
  status: RegularisationStatusSchema,
  submittedAt: z.string().datetime(),
});
export type RegularisationReportRow = z.infer<typeof RegularisationReportRowSchema>;

export const TimesheetReportRowSchema = z.object({
  id: z.string(),
  employeeId: z.string(),
  employeeCode: z.string(),
  employeeDisplayName: z.string(),
  workDate: z.string().date(),
  showCode: z.string(),
  showName: z.string(),
  durationMinutes: z.number().int().positive(),
  percentage: z.number().int().min(10).max(100).multipleOf(10),
  comment: z.string(),
});
export type TimesheetReportRow = z.infer<typeof TimesheetReportRowSchema>;

export const WorkforceReportSummarySchema = z.object({
  scopedEmployees: z.number().int().nonnegative(),
  attendanceRecords: z.number().int().nonnegative(),
  presentDays: z.number().int().nonnegative(),
  exceptionDays: z.number().int().nonnegative(),
  payableMinutes: z.number().int().nonnegative(),
  approvedLeaveDays: z.number().nonnegative(),
  pendingApprovals: z.number().int().nonnegative(),
  timesheetMinutes: z.number().int().nonnegative(),
});
export type WorkforceReportSummary = z.infer<typeof WorkforceReportSummarySchema>;

export const WorkforceReportDtoSchema = z.object({
  dateFrom: z.string().date(),
  dateTo: z.string().date(),
  generatedAt: z.string().datetime(),
  summary: WorkforceReportSummarySchema,
  attendance: z.array(AttendanceReportRowSchema),
  leave: z.array(LeaveReportRowSchema),
  regularisations: z.array(RegularisationReportRowSchema),
  timesheets: z.array(TimesheetReportRowSchema),
});
export type WorkforceReportDto = z.infer<typeof WorkforceReportDtoSchema>;

/** Longest range Attendance details loads at once. */
export const MAX_ATTENDANCE_RANGE_DAYS = 92;

export const AttendanceDetailsQuerySchema = z
  .object({
    /** A whole month (used when no dates are given). */
    month: CalendarMonthSchema.optional(),
    /** A range of work dates, at most MAX_ATTENDANCE_RANGE_DAYS long. */
    dateFrom: z.string().date().optional(),
    dateTo: z.string().date().optional(),
    /** Inactive people are hidden unless asked for. */
    includeInactive: z
      .union([z.boolean(), z.enum(['true', 'false'])])
      .transform((value) => value === true || value === 'true')
      .default(false),
  })
  .superRefine((value, context) => {
    if (Boolean(value.dateFrom) !== Boolean(value.dateTo)) {
      context.addIssue({ code: 'custom', path: ['dateTo'], message: 'Give both dates' });
      return;
    }
    if (value.dateFrom && value.dateTo) {
      if (value.dateFrom > value.dateTo) {
        context.addIssue({
          code: 'custom',
          path: ['dateTo'],
          message: 'The end date must be on or after the start date',
        });
      }
      const days =
        (Date.parse(`${value.dateTo}T00:00:00Z`) - Date.parse(`${value.dateFrom}T00:00:00Z`)) /
          86_400_000 +
        1;
      if (days > MAX_ATTENDANCE_RANGE_DAYS) {
        context.addIssue({
          code: 'custom',
          path: ['dateTo'],
          message: `Choose at most ${MAX_ATTENDANCE_RANGE_DAYS} days`,
        });
      }
    }
  });
export type AttendanceDetailsQuery = z.infer<typeof AttendanceDetailsQuerySchema>;

const SourceEndpointSchema = z.object({
  firstAt: z.string().datetime().nullable(),
  lastAt: z.string().datetime().nullable(),
  workedMinutes: z.number().int().nonnegative(),
  eventCount: z.number().int().nonnegative(),
});

export const AttendanceDetailsRowSchema = z.object({
  id: z.string(),
  employeeId: z.string(),
  employeeCode: z.string(),
  employeeDisplayName: z.string(),
  departmentName: z.string().nullable(),
  workDate: z.string().date(),
  status: z.enum([
    'present',
    'partial',
    'absent',
    'leave',
    'holiday',
    'weekend',
    'pending_regularisation',
  ]),
  requiresReview: z.boolean(),
  biometric: SourceEndpointSchema.extend({
    status: z.enum(['complete', 'missing_in', 'missing_out', 'invalid', 'none']),
  }),
  accessCard: SourceEndpointSchema.extend({
    status: z.enum(['complete', 'missing_entry', 'missing_exit', 'invalid', 'none']),
  }),
  website: z.object({
    status: z.enum(['running', 'complete', 'incomplete', 'none']),
    firstAt: z.string().datetime().nullable(),
    lastAt: z.string().datetime().nullable(),
    workedMinutes: z.number().int().nonnegative(),
    sessionCount: z.number().int().nonnegative(),
  }),
  timesheets: z.object({
    totalMinutes: z.number().int().nonnegative(),
    entryCount: z.number().int().nonnegative(),
    averageProgress: z.number().int().min(0).max(100),
  }),
  payableMinutes: z.number().int().nonnegative(),
  anomalies: z.array(z.string()),
  workContext: WorkContextSchema,
  /**
   * Where the shift and mode came from: chosen on the website timecard, or
   * filled in (the default shift the day was calculated with; office from
   * door punches). Null when the day has none.
   */
  workContextSource: z
    .object({
      shift: z.enum(['chosen', 'default']).nullable(),
      mode: z.enum(['chosen', 'punches', 'mixed']).nullable(),
    })
    .optional(),
  /** The person's details, for filtering. */
  designation: z.string().nullable().optional(),
  locationName: z.string().nullable().optional(),
  employmentType: z.enum(['permanent', 'contract']).nullable().optional(),
  reportingManagerName: z.string().nullable().optional(),
  employeeStatus: z.enum(['active', 'inactive']).optional(),
  /** Expected start and end of the day (shift), and the first in / last out seen. */
  expectedStart: z.string().datetime().nullable().optional(),
  expectedEnd: z.string().datetime().nullable().optional(),
  attendanceStart: z.string().datetime().nullable().optional(),
  attendanceEnd: z.string().datetime().nullable().optional(),
  requiredMinutes: z.number().int().nonnegative().optional(),
  /** Minutes after the expected start of the first in (0 when on time). */
  lateMinutes: z.number().int().nonnegative().optional(),
  /** Minutes before the expected end of the last out (0 when not early). */
  earlyMinutes: z.number().int().nonnegative().optional(),
  /** Where the final result comes from (calculated, regularised, leave, holiday, HR). */
  finalSource: z
    .enum(['calculated', 'regularised', 'approved_leave', 'holiday', 'hr_override'])
    .optional(),
  override: z
    .lazy(() => AttendanceOverrideDtoSchema)
    .nullable()
    .optional(),
});
export type AttendanceDetailsRow = z.infer<typeof AttendanceDetailsRowSchema>;

/** An HR correction of one day. */
export const attendanceOverrideStatuses = ['present', 'half_day', 'absent'] as const;
export const AttendanceOverrideStatusSchema = z.enum(attendanceOverrideStatuses);
export type AttendanceOverrideStatus = z.infer<typeof AttendanceOverrideStatusSchema>;
export const attendanceOverrideLabels: Record<AttendanceOverrideStatus, string> = {
  present: 'Present',
  half_day: 'Half day',
  absent: 'LOP',
};

export const AttendanceOverrideDtoSchema = z.object({
  status: AttendanceOverrideStatusSchema,
  reason: z.string(),
  byName: z.string(),
  at: z.string().datetime(),
});
export type AttendanceOverrideDto = z.infer<typeof AttendanceOverrideDtoSchema>;

/** A person in Attendance details (for the monthly grid and people filters). */
export const AttendancePersonSchema = z.object({
  id: z.string(),
  employeeCode: z.string(),
  displayName: z.string(),
  status: z.enum(['active', 'inactive']),
  departmentName: z.string().nullable(),
  designation: z.string().nullable(),
  locationName: z.string().nullable(),
  employmentType: z.enum(['permanent', 'contract']).nullable(),
  reportingManagerName: z.string().nullable(),
  /** Attendance (LOP) counted from this day; null when not counted. */
  countedFrom: z.string().date().nullable(),
  deactivatedOn: z.string().date().nullable(),
});
export type AttendancePerson = z.infer<typeof AttendancePersonSchema>;

export const AttendanceDetailsMonthAvailabilitySchema = z.object({
  month: CalendarMonthSchema,
  attendanceDays: z.number().int().nonnegative(),
  employeesWithRecords: z.number().int().nonnegative(),
  biometricDays: z.number().int().nonnegative(),
  biometricEvents: z.number().int().nonnegative(),
  accessCardDays: z.number().int().nonnegative(),
  accessCardEvents: z.number().int().nonnegative(),
  websiteDays: z.number().int().nonnegative(),
  websiteSessions: z.number().int().nonnegative(),
  timesheetDays: z.number().int().nonnegative(),
  timesheetEntries: z.number().int().nonnegative(),
});
export type AttendanceDetailsMonthAvailability = z.infer<
  typeof AttendanceDetailsMonthAvailabilitySchema
>;

export const AttendanceDetailsDtoSchema = z.object({
  month: CalendarMonthSchema,
  /** The work dates shown (a whole month unless a range was asked for). */
  dateFrom: z.string().date().optional(),
  dateTo: z.string().date().optional(),
  /** Everyone in scope, including people with no rows in the range. */
  people: z.array(AttendancePersonSchema).optional(),
  /** Whether the signed-in user may correct days and send reminders. */
  canOverride: z.boolean().optional(),
  latestRecordedMonth: CalendarMonthSchema.nullable(),
  availableMonths: z.array(AttendanceDetailsMonthAvailabilitySchema),
  generatedAt: z.string().datetime(),
  summary: z.object({
    scopedEmployees: z.number().int().nonnegative(),
    employeesWithRecords: z.number().int().nonnegative(),
    attendanceDays: z.number().int().nonnegative(),
    completeBiometricDays: z.number().int().nonnegative(),
    completeAccessCardDays: z.number().int().nonnegative(),
    websiteSessionDays: z.number().int().nonnegative(),
    timesheetDays: z.number().int().nonnegative(),
  }),
  rows: z.array(AttendanceDetailsRowSchema),
});
export type AttendanceDetailsDto = z.infer<typeof AttendanceDetailsDtoSchema>;

/** Everything about one person's day, for the day panel. */
export const AttendanceDayQuerySchema = z.object({
  employeeId: z.string().regex(/^[a-f\d]{24}$/i),
  workDate: z.string().date(),
});
export type AttendanceDayQuery = z.infer<typeof AttendanceDayQuerySchema>;

export const AttendanceDayDtoSchema = z.object({
  employee: z.object({
    id: z.string(),
    employeeCode: z.string(),
    displayName: z.string(),
    departmentName: z.string().nullable(),
  }),
  workDate: z.string().date(),
  row: AttendanceDetailsRowSchema.nullable(),
  /** Every biometric and access-card punch of the day, oldest first. */
  punches: z.array(
    z.object({
      source: z.string(),
      eventType: z.string(),
      occurredAt: z.string().datetime(),
    }),
  ),
  /** Website timecard sessions. */
  sessions: z.array(
    z.object({
      startedAt: z.string().datetime(),
      stoppedAt: z.string().datetime().nullable(),
      status: z.string(),
      workMode: z.string().nullable(),
    }),
  ),
  leave: z.array(
    z.object({
      id: z.string(),
      leaveType: z.string(),
      dayPart: z.string(),
      status: z.string(),
    }),
  ),
  regularisations: z.array(
    z.object({
      id: z.string(),
      status: z.string(),
      requestedStart: z.string().datetime().nullable(),
      requestedEnd: z.string().datetime().nullable(),
      reason: z.string(),
    }),
  ),
  override: AttendanceOverrideDtoSchema.nullable(),
  /** Earlier corrections of this day, newest first. */
  overrideHistory: z.array(
    AttendanceOverrideDtoSchema.extend({
      status: z.union([AttendanceOverrideStatusSchema, z.literal('cleared')]),
    }),
  ),
  lastReminderAt: z.string().datetime().nullable(),
  canOverride: z.boolean(),
});
export type AttendanceDayDto = z.infer<typeof AttendanceDayDtoSchema>;

/** HR correction of a day, or `clear` to go back to the calculated result. */
export const AttendanceOverrideRequestSchema = z.object({
  employeeId: z.string().regex(/^[a-f\d]{24}$/i),
  workDate: z.string().date(),
  status: z.union([AttendanceOverrideStatusSchema, z.literal('clear')]),
  reason: z.string().trim().min(3, 'Give a reason').max(300),
});
export type AttendanceOverrideRequest = z.infer<typeof AttendanceOverrideRequestSchema>;

/** Ask people to explain days (in Catch-up), by notification and email. */
export const AttendanceReminderRequestSchema = z.object({
  items: z
    .array(
      z.object({
        employeeId: z.string().regex(/^[a-f\d]{24}$/i),
        workDate: z.string().date(),
      }),
    )
    .min(1)
    .max(500),
  note: z.string().trim().max(300).default(''),
});
export type AttendanceReminderRequest = z.input<typeof AttendanceReminderRequestSchema>;

export const AttendanceReminderResultSchema = z.object({
  /** People notified (one message per person, listing their days). */
  people: z.number().int().nonnegative(),
  days: z.number().int().nonnegative(),
  emailed: z.number().int().nonnegative(),
  /** Days already reminded today, or that need no answer. */
  skipped: z.number().int().nonnegative(),
});
export type AttendanceReminderResult = z.infer<typeof AttendanceReminderResultSchema>;

/* ------------------------------------------------ team timesheet review */

export const TeamTimesheetQuerySchema = z
  .object({
    dateFrom: z.string().date(),
    dateTo: z.string().date(),
  })
  .refine((value) => value.dateFrom <= value.dateTo, {
    path: ['dateTo'],
    message: 'The end date must be on or after the start date',
  });
export type TeamTimesheetQuery = z.infer<typeof TeamTimesheetQuerySchema>;

export const TeamTimesheetRowSchema = z.object({
  id: z.string(),
  employeeId: z.string(),
  employeeCode: z.string(),
  employeeDisplayName: z.string(),
  departmentName: z.string().nullable(),
  workDate: z.string().date(),
  showId: z.string(),
  showCode: z.string(),
  showName: z.string(),
  startedAt: z.string().datetime().nullable(),
  endedAt: z.string().datetime().nullable(),
  durationMinutes: z.number().int().positive(),
  percentage: z.number().int().min(10).max(100),
  comment: z.string(),
});
export type TeamTimesheetRow = z.infer<typeof TeamTimesheetRowSchema>;

export const TeamTimesheetDtoSchema = z.object({
  dateFrom: z.string().date(),
  dateTo: z.string().date(),
  generatedAt: z.string().datetime(),
  /** Every department and show the viewer may filter by, even with no entries in range. */
  departments: z.array(z.string()),
  shows: z.array(z.object({ id: z.string(), code: z.string(), name: z.string() })),
  rows: z.array(TeamTimesheetRowSchema),
});
export type TeamTimesheetDto = z.infer<typeof TeamTimesheetDtoSchema>;
