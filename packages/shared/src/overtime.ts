import { z } from 'zod';

/**
 * Overtime & comp off.
 *
 * A workday runs from cutoff to cutoff (07:00 to 07:00). Hours beyond the
 * normal day earn comp off in steps; when someone works through the cutoff
 * without stopping, what is left after the last step reached carries to the
 * next day only, where it can fill a short day.
 */

const halfDays = (value: number) => Number.isInteger(value * 2);
const quarterHours = (value: number) => Number.isInteger(value * 4);

export const CompOffStepSchema = z.object({
  /** Hours over the normal day needed for this step. */
  extraHours: z.number().min(0.25).max(23).refine(quarterHours, 'Use quarter hours'),
  /** Comp off earned at this step, in days. */
  days: z.number().min(0.5).max(5).refine(halfDays, 'Use half days'),
});
export type CompOffStep = z.infer<typeof CompOffStepSchema>;

export const OvertimeSettingsSchema = z
  .object({
    /** The normal working day, in hours. */
    normalDayHours: z.union([z.literal(8), z.literal(9)]),
    steps: z.array(CompOffStepSchema).min(1).max(10),
    /** Leftover hours carry to the next day (continuous work through the cutoff only). */
    carryForwardEnabled: z.boolean(),
    /** Total hours that must be worked before anything carries forward. */
    carryForwardMinHours: z.number().min(1).max(24).refine(quarterHours, 'Use quarter hours'),
    /** Comp off requested from Catch-up waits for the leave approvers. */
    requireApproval: z.boolean(),
    adminCanGrantWithoutRequest: z.boolean(),
    adminCanChangeAmount: z.boolean(),
    /** Comp off is granted as soon as the day is counted: no request, no approval. */
    autoGrant: z.boolean(),
  })
  .superRefine((value, context) => {
    value.steps.forEach((step, index) => {
      const previous = value.steps[index - 1];
      if (previous && step.extraHours <= previous.extraHours) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['steps', index, 'extraHours'],
          message: 'Each step needs more hours than the one before',
        });
      }
      if (previous && step.days <= previous.days) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['steps', index, 'days'],
          message: 'Each step must give more comp off than the one before',
        });
      }
      if (value.normalDayHours + step.extraHours > 24) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['steps', index, 'extraHours'],
          message: `A day holds 24 hours at most (${value.normalDayHours} h normal + ${step.extraHours} h is more)`,
        });
      }
    });
  });
export type OvertimeSettings = z.infer<typeof OvertimeSettingsSchema>;

export const defaultOvertimeSettings: OvertimeSettings = {
  normalDayHours: 9,
  steps: [
    { extraHours: 5, days: 0.5 },
    { extraHours: 7, days: 1 },
    { extraHours: 12, days: 1.5 },
    { extraHours: 15, days: 2 },
  ],
  carryForwardEnabled: true,
  carryForwardMinHours: 16,
  requireApproval: true,
  adminCanGrantWithoutRequest: true,
  adminCanChangeAmount: true,
  autoGrant: false,
};

export const OvertimeSettingsDtoSchema = z.object({
  settings: OvertimeSettingsSchema,
  updatedAt: z.string().datetime().nullable(),
  updatedByName: z.string().nullable(),
});
export type OvertimeSettingsDto = z.infer<typeof OvertimeSettingsDtoSchema>;

export interface OvertimeCalculation {
  workedMinutes: number;
  normalMinutes: number;
  extraMinutes: number;
  /** Comp off from the highest step reached (0 when none). */
  earnedDays: number;
  /** Extra minutes the reached step needed (0 when none). */
  stepMinutes: number;
  /** Extra minutes left after the reached step. */
  leftoverMinutes: number;
}

/** Comp off for one day's worked minutes. */
export function calculateOvertime(
  workedMinutes: number,
  settings: Pick<OvertimeSettings, 'normalDayHours' | 'steps'>,
): OvertimeCalculation {
  const normalMinutes = settings.normalDayHours * 60;
  const extraMinutes = Math.max(0, workedMinutes - normalMinutes);
  const reached = [...settings.steps]
    .sort((left, right) => left.extraHours - right.extraHours)
    .filter((step) => step.extraHours * 60 <= extraMinutes)
    .at(-1);
  const stepMinutes = reached ? Math.round(reached.extraHours * 60) : 0;
  return {
    workedMinutes,
    normalMinutes,
    extraMinutes,
    earnedDays: reached?.days ?? 0,
    stepMinutes,
    leftoverMinutes: extraMinutes - stepMinutes,
  };
}

/** Minutes that carry to the next day: only for work continued through the cutoff. */
export function carryForwardFor(
  calculation: OvertimeCalculation,
  continuous: boolean,
  settings: Pick<OvertimeSettings, 'carryForwardEnabled' | 'carryForwardMinHours'>,
): number {
  if (!continuous || !settings.carryForwardEnabled) return 0;
  if (calculation.workedMinutes < settings.carryForwardMinHours * 60) return 0;
  return calculation.leftoverMinutes;
}

/**
 * What carried minutes do on the next day: they fill a short day up to the
 * normal day, and are dropped when the day already reaches it.
 */
export function applyCarryForward(
  nextDayMinutes: number,
  carriedMinutes: number,
  normalDayHours: number,
): { usedMinutes: number; dropped: boolean } {
  const shortBy = normalDayHours * 60 - nextDayMinutes;
  if (carriedMinutes <= 0 || shortBy <= 0) return { usedMinutes: 0, dropped: carriedMinutes > 0 };
  return { usedMinutes: Math.min(carriedMinutes, shortBy), dropped: false };
}

/** Smallest total hours that earn any comp off. */
export function firstStepTotalHours(settings: Pick<OvertimeSettings, 'normalDayHours' | 'steps'>) {
  const first = Math.min(...settings.steps.map((step) => step.extraHours));
  return settings.normalDayHours + first;
}

export const OvertimeStatusSchema = z.enum([
  'not_requested',
  'applied',
  'approved',
  'rejected',
  'granted_by_admin',
]);
export type OvertimeStatus = z.infer<typeof OvertimeStatusSchema>;
export const overtimeStatusLabels: Record<OvertimeStatus, string> = {
  not_requested: 'Not requested',
  applied: 'Applied',
  approved: 'Approved',
  rejected: 'Rejected',
  granted_by_admin: 'Granted by admin',
};

export const CarryForwardStatusSchema = z.enum([
  /** Nothing carries (not continuous, below the minimum, or no leftover). */
  'none',
  /** The next day has not finished yet. */
  'waiting',
  /** The next day is short: a ready-made regularisation can be sent. */
  'available',
  'requested',
  'approved',
  'rejected',
  /** The next day already reached the normal day. */
  'dropped',
]);
export type CarryForwardStatus = z.infer<typeof CarryForwardStatusSchema>;
export const carryForwardStatusLabels: Record<CarryForwardStatus, string> = {
  none: '—',
  waiting: 'Waiting for next day',
  available: 'Ready to send',
  requested: 'Sent for approval',
  approved: 'Used',
  rejected: 'Rejected',
  dropped: 'Dropped (next day full)',
};

export const OvertimeDecisionSchema = z.object({
  step: z.number().int().min(0).max(2),
  decision: z.enum(['approved', 'rejected', 'granted', 'adjusted']),
  /** Null when Gnomon did it automatically. */
  actorEmployeeId: z.string().nullable(),
  actorDisplayName: z.string(),
  comment: z.string(),
  days: z.number().nullable(),
  decidedAt: z.string().datetime(),
});
export type OvertimeDecision = z.infer<typeof OvertimeDecisionSchema>;

export const OvertimeDayDtoSchema = z.object({
  id: z.string(),
  employeeId: z.string(),
  employeeCode: z.string(),
  employeeDisplayName: z.string(),
  departmentName: z.string().nullable(),
  workDate: z.string().date(),
  dayKind: z.enum(['working', 'day_off', 'holiday']),
  workedMinutes: z.number().int().nonnegative(),
  normalMinutes: z.number().int().nonnegative(),
  extraMinutes: z.number().int().nonnegative(),
  /** What the steps give for this day. */
  earnedDays: z.number(),
  /** Worked through the cutoff into the next day without stopping. */
  continuous: z.boolean(),
  carryMinutes: z.number().int().nonnegative(),
  carryDate: z.string().date(),
  carryStatus: CarryForwardStatusSchema,
  /** Minutes the carry adds to the next day (when short). */
  carryUseMinutes: z.number().int().nonnegative(),
  nextDayMinutes: z.number().int().nonnegative().nullable(),
  carryRegularisationId: z.string().nullable(),
  status: OvertimeStatusSchema,
  requestedDays: z.number().nullable(),
  grantedDays: z.number().nullable(),
  autoGranted: z.boolean(),
  approvalSteps: z.number().int().min(1).max(2),
  currentStep: z.number().int().min(1).max(3),
  approver1Name: z.string().nullable(),
  approver2Names: z.array(z.string()),
  reason: z.string(),
  decisions: z.array(OvertimeDecisionSchema),
  requestedAt: z.string().datetime().nullable(),
  decidedAt: z.string().datetime().nullable(),
});
export type OvertimeDayDto = z.infer<typeof OvertimeDayDtoSchema>;

export const OvertimeListQuerySchema = z.object({
  from: z.string().date(),
  to: z.string().date(),
  status: OvertimeStatusSchema.optional(),
  department: z.string().trim().max(200).optional(),
  search: z.string().trim().max(100).optional(),
});
export type OvertimeListQuery = z.infer<typeof OvertimeListQuerySchema>;

export const OvertimeListDtoSchema = z.object({
  from: z.string().date(),
  to: z.string().date(),
  items: z.array(OvertimeDayDtoSchema),
  canManage: z.boolean(),
  adminCanGrantWithoutRequest: z.boolean(),
  adminCanChangeAmount: z.boolean(),
  departments: z.array(z.string()),
});
export type OvertimeListDto = z.infer<typeof OvertimeListDtoSchema>;

export const MyOvertimeDtoSchema = z.object({
  items: z.array(OvertimeDayDtoSchema),
  /** Days Catch-up offers for requesting: comp off can be requested inside this window. */
  requestWindow: z.object({ from: z.string().date(), to: z.string().date() }),
  normalDayHours: z.number(),
  requireApproval: z.boolean(),
  autoGrant: z.boolean(),
});
export type MyOvertimeDto = z.infer<typeof MyOvertimeDtoSchema>;

/** Employee's own long days for a period (Comp off page); default is the Catch-up window. */
export const MyOvertimeQuerySchema = z
  .object({ from: z.string().date().optional(), to: z.string().date().optional() })
  .refine((value) => Boolean(value.from) === Boolean(value.to), {
    message: 'Give both from and to',
  })
  .refine(
    (value) =>
      !value.from ||
      (value.from <= value.to! &&
        Date.parse(value.to!) - Date.parse(value.from) <= 400 * 86_400_000),
    { message: 'The period must run forwards and be at most 400 days' },
  );
export type MyOvertimeQuery = z.infer<typeof MyOvertimeQuerySchema>;

export const RequestCompOffSchema = z.object({
  workDate: z.string().date(),
  reason: z.string().trim().max(300).optional(),
});
export type RequestCompOffRequest = z.infer<typeof RequestCompOffSchema>;

export const SendCarryForwardSchema = z.object({
  /** The long day the hours carry from. */
  workDate: z.string().date(),
});
export type SendCarryForwardRequest = z.infer<typeof SendCarryForwardSchema>;

export const CompOffDecisionRequestSchema = z
  .object({
    decision: z.enum(['approved', 'rejected']),
    comment: z.string().trim().max(1_000).default(''),
  })
  .refine((value) => value.decision === 'approved' || value.comment.length >= 3, {
    path: ['comment'],
    message: 'A rejection reason is required',
  });
export type CompOffDecisionRequest = z.input<typeof CompOffDecisionRequestSchema>;

export const OvertimeAdminActionSchema = z
  .object({
    ids: z
      .array(z.string().regex(/^[a-f\d]{24}$/i))
      .min(1)
      .max(1_000),
    /**
     * grant: give comp off (not requested, applied or rejected days);
     * adjust: change the amount already granted;
     * reject: close a day that has not been granted.
     */
    action: z.enum(['grant', 'adjust', 'reject']),
    /** Overrides what the steps give (needs "admins can change the amount"). */
    days: z.number().min(0).max(5).refine(halfDays, 'Use half days').optional(),
    reason: z.string().trim().max(300).default(''),
  })
  .refine((value) => value.action !== 'reject' || value.reason.length >= 3, {
    path: ['reason'],
    message: 'A reason is required to reject',
  })
  .refine((value) => value.action !== 'adjust' || value.days !== undefined, {
    path: ['days'],
    message: 'Enter the new amount',
  });
export type OvertimeAdminActionRequest = z.input<typeof OvertimeAdminActionSchema>;

export const OvertimeAdminActionResultSchema = z.object({
  updated: z.number().int().nonnegative(),
  skipped: z.array(z.object({ id: z.string(), label: z.string(), reason: z.string() })),
});
export type OvertimeAdminActionResult = z.infer<typeof OvertimeAdminActionResultSchema>;

/** "1½ days", "½ day", "2 days". */
export function formatCompOffDays(days: number): string {
  if (days === 0) return 'none';
  const whole = Math.floor(days);
  const half = days - whole >= 0.5;
  const text = `${whole > 0 ? whole : ''}${half ? '½' : ''}`;
  return `${text} ${days > 1 ? 'days' : 'day'}`;
}

/** "7 h 30 m", "2 h". */
export function formatMinutesAsHours(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} m`;
  return rest ? `${hours} h ${rest} m` : `${hours} h`;
}
