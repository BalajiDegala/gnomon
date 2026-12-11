import { z } from 'zod';

import { LeaveTypeSchema, type LeaveType } from './leave.js';

/**
 * Employment details that drive leave rules, the leave policy administrators
 * edit on Site preferences, and the leave ledger (every credit, grant, carry
 * forward, lapse and expiry, so people can see why a balance is what it is).
 */
export const EmploymentTypeSchema = z.enum(['permanent', 'contract']);
export type EmploymentType = z.infer<typeof EmploymentTypeSchema>;
export const employmentTypeLabels: Record<EmploymentType, string> = {
  permanent: 'Permanent',
  contract: 'Contract',
};

export const ProbationStatusSchema = z.enum(['on_probation', 'confirmed']);
export type ProbationStatus = z.infer<typeof ProbationStatusSchema>;
export const probationStatusLabels: Record<ProbationStatus, string> = {
  on_probation: 'On probation',
  confirmed: 'Confirmed',
};

export const CreditedLeaveTypeSchema = z.enum(['casual', 'earned', 'comp_off']);
export type CreditedLeaveType = z.infer<typeof CreditedLeaveTypeSchema>;

const days = (max: number) =>
  z
    .number()
    .min(0)
    .max(max)
    .refine((value) => Number.isInteger(value * 4), 'Use steps of 0.25 days');

export const EmploymentLeavePolicySchema = z.object({
  /** Casual / sick leave credited on the 1st of every month. */
  monthlyCasualDays: days(5),
  /** Privilege (earned) leave credited on the 1st of every month. */
  monthlyEarnedDays: days(5),
  /** Leave types this group may apply for. */
  allowedLeaveTypes: z.array(LeaveTypeSchema).min(1),
});
export type EmploymentLeavePolicy = z.infer<typeof EmploymentLeavePolicySchema>;

const MonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');

/**
 * Leave Policy v3.0 rules. Each one is off until HR switches it on, so saving
 * the policy never changes behaviour by surprise.
 */
export const LeaveRuleSettingsSchema = z.object({
  /** New joiners: the joining month's credit is pro-rata to the joining date. */
  proRataJoiningMonth: z.boolean(),
  /** Privilege leave accumulates only up to this many days; credits above it lapse. */
  earnedBalanceCap: z.object({ enabled: z.boolean(), maxDays: days(365) }),
  /** Privilege leave must be applied this many calendar days ahead, unless unforeseen. */
  earnedAdvanceNotice: z.object({
    enabled: z.boolean(),
    days: z.number().int().min(1).max(90),
  }),
  /**
   * Casual/sick leave taken in the past must be applied within this many working
   * days after returning, or by the payroll cutoff, whichever is earlier.
   */
  casualLateApplication: z.object({
    enabled: z.boolean(),
    workingDays: z.number().int().min(0).max(30),
    /** Day of the month payroll closes (null = no cutoff check). */
    payrollCutoffDay: z.number().int().min(1).max(31).nullable(),
  }),
  /** Unplanned leave: weekly offs and holidays inside the range count as leave. */
  sandwichUnplannedLeave: z.boolean(),
  /** Sick leave longer than this many days needs a medical certificate. */
  sickCertificate: z.object({
    enabled: z.boolean(),
    afterDays: z.number().min(0.5).max(30),
  }),
  /** Unpaid leave only once the paid leave balances are used up. */
  unpaidOnlyWhenExhausted: z.boolean(),
});
export type LeaveRuleSettings = z.infer<typeof LeaveRuleSettingsSchema>;

export const defaultLeaveRuleSettings: LeaveRuleSettings = {
  proRataJoiningMonth: false,
  earnedBalanceCap: { enabled: false, maxDays: 60 },
  earnedAdvanceNotice: { enabled: false, days: 7 },
  casualLateApplication: { enabled: false, workingDays: 3, payrollCutoffDay: null },
  sandwichUnplannedLeave: false,
  sickCertificate: { enabled: false, afterDays: 2 },
  unpaidOnlyWhenExhausted: false,
};

/** Fills rules missing from a stored policy (saved before the rule existed) with defaults. */
export function withRuleDefaults(stored: unknown): LeaveRuleSettings {
  const value = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...defaultLeaveRuleSettings };
  for (const [key, fallback] of Object.entries(defaultLeaveRuleSettings)) {
    const current = value[key];
    if (current === undefined || current === null) continue;
    merged[key] =
      typeof fallback === 'object' && typeof current === 'object'
        ? { ...fallback, ...current }
        : current;
  }
  return LeaveRuleSettingsSchema.parse(merged);
}

export const LeavePolicySettingsSchema = z.object({
  employmentTypes: z.object({
    permanent: EmploymentLeavePolicySchema,
    contract: EmploymentLeavePolicySchema,
  }),
  /** People on probation cannot apply for privilege leave. */
  probationBlocksEarned: z.boolean(),
  /** Privilege leave keeps being credited during probation (usable once confirmed). */
  creditEarnedDuringProbation: z.boolean(),
  /** Monthly credits run automatically on the 1st, from this month onwards. */
  monthlyCreditsEnabled: z.boolean(),
  monthlyCreditsFrom: MonthSchema.nullable(),
  /** Year end: casual/sick leave lapses (or carries forward). */
  casualYearEnd: z.enum(['lapse', 'carry']),
  /** Year end: privilege leave carries forward up to this many days (null = no cap). */
  earnedCarryForwardCap: days(365).nullable(),
  /** Comp off expires this many days after the day worked. */
  compOffExpiryDays: z.number().int().min(1).max(365),
  /** Leave Policy v3.0 rules, each switched on separately. */
  rules: LeaveRuleSettingsSchema.default(defaultLeaveRuleSettings),
});
export type LeavePolicySettings = z.infer<typeof LeavePolicySettingsSchema>;

export const defaultLeavePolicySettings: LeavePolicySettings = {
  employmentTypes: {
    permanent: {
      monthlyCasualDays: 1,
      monthlyEarnedDays: 1,
      allowedLeaveTypes: ['casual', 'earned', 'comp_off', 'unpaid'],
    },
    contract: {
      monthlyCasualDays: 1,
      monthlyEarnedDays: 0,
      allowedLeaveTypes: ['casual', 'comp_off', 'unpaid'],
    },
  },
  probationBlocksEarned: true,
  creditEarnedDuringProbation: true,
  monthlyCreditsEnabled: false,
  monthlyCreditsFrom: null,
  casualYearEnd: 'lapse',
  earnedCarryForwardCap: null,
  compOffExpiryDays: 90,
  rules: defaultLeaveRuleSettings,
};

export const LeavePolicySettingsDtoSchema = LeavePolicySettingsSchema.extend({
  updatedAt: z.string().datetime().nullable(),
});
export type LeavePolicySettingsDto = z.infer<typeof LeavePolicySettingsDtoSchema>;

export const LeaveLedgerKindSchema = z.enum([
  'monthly_credit',
  'bulk_credit',
  'comp_off_grant',
  'comp_off_expiry',
  'carry_forward',
  'year_end_lapse',
  'balance_import',
  'balance_adjustment',
]);
export type LeaveLedgerKind = z.infer<typeof LeaveLedgerKindSchema>;
export const leaveLedgerKindLabels: Record<LeaveLedgerKind, string> = {
  monthly_credit: 'Monthly credit',
  bulk_credit: 'Credit by admin',
  comp_off_grant: 'Comp off granted',
  comp_off_expiry: 'Comp off expired',
  carry_forward: 'Carried forward',
  year_end_lapse: 'Lapsed at year end',
  balance_import: 'Balance set from HRMS file',
  balance_adjustment: 'Balance corrected by admin',
};

export const LeaveLedgerEntryDtoSchema = z.object({
  id: z.string(),
  employeeId: z.string(),
  employeeCode: z.string().optional(),
  employeeName: z.string().optional(),
  leaveType: CreditedLeaveTypeSchema,
  year: z.number().int(),
  /** Change to the balance; 0 for information-only entries (balance imports). */
  days: z.number(),
  kind: LeaveLedgerKindSchema,
  reason: z.string(),
  workedDate: z.string().date().nullable(),
  expiresOn: z.string().date().nullable(),
  createdAt: z.string().datetime(),
  createdByName: z.string().nullable(),
});
export type LeaveLedgerEntryDto = z.infer<typeof LeaveLedgerEntryDtoSchema>;

export const RunMonthlyCreditRequestSchema = z.object({
  month: MonthSchema,
  dryRun: z.boolean().default(true),
  /** Only these people (default: everyone). */
  employeeIds: z
    .array(z.string().regex(/^[a-f\d]{24}$/i))
    .max(2_000)
    .optional(),
});
export type RunMonthlyCreditRequest = z.input<typeof RunMonthlyCreditRequestSchema>;

export const LeaveAudienceSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('all') }),
  z.object({ type: z.literal('employment_type'), employmentType: EmploymentTypeSchema }),
  z.object({
    type: z.literal('departments'),
    departments: z.array(z.string().trim().min(1)).min(1).max(50),
  }),
  z.object({
    type: z.literal('employees'),
    employeeIds: z
      .array(z.string().regex(/^[a-f\d]{24}$/i))
      .min(1)
      .max(500),
  }),
]);
export type LeaveAudience = z.infer<typeof LeaveAudienceSchema>;

export const BulkLeaveCreditRequestSchema = z.object({
  leaveType: CreditedLeaveTypeSchema,
  days: z
    .number()
    .min(0.25)
    .max(30)
    .refine((value) => Number.isInteger(value * 4), 'Use steps of 0.25 days'),
  audience: LeaveAudienceSchema,
  reason: z.string().trim().min(5).max(300),
  dryRun: z.boolean().default(true),
});
export type BulkLeaveCreditRequest = z.input<typeof BulkLeaveCreditRequestSchema>;

export const GrantCompOffRequestSchema = z.object({
  employeeId: z.string().regex(/^[a-f\d]{24}$/i),
  workedDate: z.string().date(),
  /** Half-day steps; long days can earn more than one day. */
  days: z
    .number()
    .min(0.5)
    .max(5)
    .refine((value) => Number.isInteger(value * 2), 'Use half days'),
  reason: z.string().trim().min(5).max(300),
  /** Defaults to the worked date plus the policy's expiry days. */
  expiresOn: z.string().date().optional(),
});
export type GrantCompOffRequest = z.input<typeof GrantCompOffRequestSchema>;

export const LeaveCreditResultSchema = z.object({
  dryRun: z.boolean(),
  /** People who receive (or would receive) at least one credit. */
  employees: z.number().int().nonnegative(),
  entries: z.number().int().nonnegative(),
  totalDays: z.number(),
  /** Already credited for this month / action. */
  alreadyDone: z.number().int().nonnegative(),
  skipped: z.array(z.object({ name: z.string(), reason: z.string() })),
  sample: z.array(z.object({ name: z.string(), credits: z.string() })),
});
export type LeaveCreditResult = z.infer<typeof LeaveCreditResultSchema>;

/** What the signed-in person may apply for (shown on the Leave page). */
export const LeaveRulesDtoSchema = z.object({
  employmentType: EmploymentTypeSchema,
  probationStatus: ProbationStatusSchema,
  probationEndDate: z.string().date().nullable(),
  /** Leave types they may not apply for, with the reason shown to them. */
  blocked: z.array(z.object({ leaveType: LeaveTypeSchema, reason: z.string() })),
  /** Application rules currently switched on (so the form can explain them up front). */
  application: z
    .object({
      earnedNoticeDays: z.number().int().nullable(),
      casualLateApplication: z
        .object({ workingDays: z.number().int(), payrollCutoffDay: z.number().int().nullable() })
        .nullable(),
      sandwichUnplannedLeave: z.boolean(),
      sickCertificateAfterDays: z.number().nullable(),
      unpaidOnlyWhenExhausted: z.boolean(),
    })
    .default({
      earnedNoticeDays: null,
      casualLateApplication: null,
      sandwichUnplannedLeave: false,
      sickCertificateAfterDays: null,
      unpaidOnlyWhenExhausted: false,
    }),
});
export type LeaveRulesDto = z.infer<typeof LeaveRulesDtoSchema>;

/** Why a leave type is unavailable to someone, or null when it is allowed. */
export function leaveTypeBlockReason(
  leaveType: LeaveType,
  employee: { employmentType: EmploymentType; probationStatus: ProbationStatus },
  policy: Pick<LeavePolicySettings, 'employmentTypes' | 'probationBlocksEarned'>,
): string | null {
  const group = policy.employmentTypes[employee.employmentType];
  if (!group.allowedLeaveTypes.includes(leaveType)) {
    return `Not available to ${employmentTypeLabels[employee.employmentType].toLowerCase()} employees`;
  }
  if (
    leaveType === 'earned' &&
    employee.probationStatus === 'on_probation' &&
    policy.probationBlocksEarned
  ) {
    return 'Privilege leave is available after probation is confirmed';
  }
  return null;
}

export const MonthCreditStatusSchema = z.enum([
  'will_credit',
  'credited',
  'partly_credited',
  'not_eligible',
  'nothing_to_credit',
]);
export type MonthCreditStatus = z.infer<typeof MonthCreditStatusSchema>;
export const monthCreditStatusLabels: Record<MonthCreditStatus, string> = {
  will_credit: 'Will be credited',
  credited: 'Credited',
  partly_credited: 'Partly credited',
  not_eligible: 'Not eligible yet',
  nothing_to_credit: 'Nothing to credit',
};

/** One person on the Leave policy page: rules, balances and this month's credit. */
export const LeavePolicyPersonSchema = z.object({
  employeeId: z.string(),
  employeeCode: z.string(),
  name: z.string(),
  department: z.string().nullable(),
  designation: z.string().nullable(),
  profileSource: z.string(),
  employmentType: EmploymentTypeSchema,
  probationStatus: ProbationStatusSchema,
  probationEndDate: z.string().date().nullable(),
  joiningDate: z.string().date().nullable(),
  /** Available days this year; null when nothing is set up for that type. */
  balances: z.object({
    casual: z.number().nullable(),
    earned: z.number().nullable(),
    comp_off: z.number().nullable(),
  }),
  /** Credits this year from the ledger (monthly, admin, comp off, carry forward...). */
  creditedThisYear: z.number(),
  /** The next comp off grant that expires, within 30 days. */
  compOffExpiring: z.object({ days: z.number(), on: z.string().date() }).nullable(),
  month: z.object({
    casual: z.number(),
    earned: z.number(),
    status: MonthCreditStatusSchema,
    note: z.string().nullable(),
  }),
  blockedLeaveTypes: z.array(LeaveTypeSchema),
});
export type LeavePolicyPerson = z.infer<typeof LeavePolicyPersonSchema>;

export const LeavePolicyOverviewSchema = z.object({
  month: z.string(),
  year: z.number().int(),
  people: z.array(LeavePolicyPersonSchema),
});
export type LeavePolicyOverview = z.infer<typeof LeavePolicyOverviewSchema>;

export const UpdateEmploymentRequestSchema = z
  .object({
    employeeIds: z
      .array(z.string().regex(/^[a-f\d]{24}$/i))
      .min(1)
      .max(2_000),
    employmentType: EmploymentTypeSchema.optional(),
    probationStatus: ProbationStatusSchema.optional(),
    probationEndDate: z.string().date().nullable().optional(),
    joiningDate: z.string().date().nullable().optional(),
  })
  .refine(
    (value) =>
      value.employmentType !== undefined ||
      value.probationStatus !== undefined ||
      value.probationEndDate !== undefined ||
      value.joiningDate !== undefined,
    { message: 'Choose at least one change' },
  );
export type UpdateEmploymentRequest = z.infer<typeof UpdateEmploymentRequestSchema>;

// ---------------------------------------------------------------------------
// Grid editing and CSV import: one request shape for both.

const ObjectIdSchema = z.string().regex(/^[a-f\d]{24}$/i);
const BalanceTargetSchema = z
  .number()
  .min(0)
  .max(365)
  .refine((value) => Number.isInteger(value * 4), 'Use steps of 0.25 days');

/** What one row sets for one person. Fields left out are not changed. */
export const LeaveSheetRowSchema = z
  .object({
    /** CSV line number, echoed back in the preview. */
    line: z.number().int().positive().optional(),
    employeeId: ObjectIdSchema.optional(),
    employeeCode: z.string().trim().min(1).max(64).optional(),
    employmentType: EmploymentTypeSchema.optional(),
    probationStatus: ProbationStatusSchema.optional(),
    probationEndDate: z.string().date().nullable().optional(),
    joiningDate: z.string().date().nullable().optional(),
    /** Available days to set; the difference is posted as a correction. */
    balances: z
      .object({
        casual: BalanceTargetSchema.optional(),
        earned: BalanceTargetSchema.optional(),
        comp_off: BalanceTargetSchema.optional(),
      })
      .optional(),
  })
  .refine((row) => row.employeeId || row.employeeCode, {
    message: 'Each row needs an employee code',
  });
export type LeaveSheetRow = z.infer<typeof LeaveSheetRowSchema>;

export const ApplyLeaveSheetRequestSchema = z.object({
  rows: z.array(LeaveSheetRowSchema).min(1).max(5_000),
  /** The year whose balances are set. */
  year: z.number().int().min(2000).max(2200),
  /** Required when balances change; shown to the person and in the history. */
  reason: z.string().trim().max(300).optional(),
  dryRun: z.boolean().default(true),
});
export type ApplyLeaveSheetRequest = z.input<typeof ApplyLeaveSheetRequestSchema>;

export const LeaveSheetFieldSchema = z.enum([
  'employmentType',
  'probationStatus',
  'probationEndDate',
  'joiningDate',
  'casual',
  'earned',
  'comp_off',
]);
export type LeaveSheetField = z.infer<typeof LeaveSheetFieldSchema>;
export const leaveSheetFieldLabels: Record<LeaveSheetField, string> = {
  employmentType: 'Employment type',
  probationStatus: 'Probation',
  probationEndDate: 'Probation end',
  joiningDate: 'Joined',
  casual: 'Casual/Sick balance',
  earned: 'Privilege balance',
  comp_off: 'Comp off balance',
};

export const LeaveSheetResultSchema = z.object({
  dryRun: z.boolean(),
  /** People with at least one change. */
  people: z.number().int().nonnegative(),
  /** Rows that matched a person but change nothing. */
  unchanged: z.number().int().nonnegative(),
  changes: z.array(
    z.object({
      line: z.number().int().optional(),
      employeeId: z.string(),
      employeeCode: z.string(),
      name: z.string(),
      field: LeaveSheetFieldSchema,
      from: z.union([z.string(), z.number()]).nullable(),
      to: z.union([z.string(), z.number()]).nullable(),
    }),
  ),
  /** Rows that were not (or will not be) applied, with why. */
  errors: z.array(
    z.object({
      line: z.number().int().optional(),
      employeeCode: z.string().optional(),
      name: z.string().optional(),
      message: z.string(),
    }),
  ),
});
export type LeaveSheetResult = z.infer<typeof LeaveSheetResultSchema>;
