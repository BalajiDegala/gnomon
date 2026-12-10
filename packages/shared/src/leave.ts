import { z } from 'zod';

export const LeaveTypeSchema = z.enum(['casual', 'earned', 'comp_off', 'unpaid']);
export type LeaveType = z.infer<typeof LeaveTypeSchema>;

/** Casual and sick leave share one balance; the kind decides the sick-leave rules. */
export const LeaveCasualKindSchema = z.enum(['casual', 'sick']);
export type LeaveCasualKind = z.infer<typeof LeaveCasualKindSchema>;

/** A document attached to a leave request (e.g. a medical certificate). */
export const LeaveAttachmentSummarySchema = z.object({
  id: z.string(),
  fileName: z.string(),
  contentType: z.enum(['application/pdf', 'image/jpeg', 'image/png']),
  size: z.number().int().positive(),
  uploadedAt: z.string().datetime(),
});
export type LeaveAttachmentSummary = z.infer<typeof LeaveAttachmentSummarySchema>;

export const LeaveAttachmentContentDtoSchema = z.object({
  fileName: z.string(),
  contentType: z.enum(['application/pdf', 'image/jpeg', 'image/png']),
  dataBase64: z.string(),
});
export type LeaveAttachmentContentDto = z.infer<typeof LeaveAttachmentContentDtoSchema>;

export const LeaveDayPartSchema = z.enum(['full_day', 'first_half', 'second_half']);
export type LeaveDayPart = z.infer<typeof LeaveDayPartSchema>;

export const LeaveStatusSchema = z.enum([
  'pending_manager',
  'pending_hr',
  'approved',
  'rejected',
  'cancelled',
]);
export type LeaveStatus = z.infer<typeof LeaveStatusSchema>;

export const LeaveDecisionSchema = z.object({
  step: z.number().int().min(1).max(2),
  decision: z.enum(['approved', 'rejected']),
  actorDisplayName: z.string(),
  /** Lets an approver find their own step in the history. */
  actorEmployeeId: z.string().optional(),
  actorRole: z.enum(['reporting_manager', 'department_approver', 'system_admin']),
  comment: z.string(),
  decidedAt: z.string().datetime(),
});
export type LeaveDecision = z.infer<typeof LeaveDecisionSchema>;

export const LeaveRequestDtoSchema = z.object({
  id: z.string(),
  employeeId: z.string(),
  employeeCode: z.string(),
  employeeDisplayName: z.string(),
  leaveType: LeaveTypeSchema,
  startDate: z.string().date(),
  endDate: z.string().date(),
  dayPart: LeaveDayPartSchema,
  requestedDays: z.number().positive(),
  workingDates: z.array(z.string().date()),
  /** Unplanned leave: weekly offs / holidays inside the range counted as leave. */
  sandwichDates: z.array(z.string().date()).default([]),
  casualKind: LeaveCasualKindSchema.nullable().default(null),
  /** Applied on or after the first day of leave. */
  unplanned: z.boolean().default(false),
  /** Privilege leave applied inside the notice period for unforeseen circumstances. */
  unforeseen: z.boolean().default(false),
  medicalCertificateRequired: z.boolean().default(false),
  attachments: z.array(LeaveAttachmentSummarySchema).default([]),
  reason: z.string(),
  status: LeaveStatusSchema,
  approvalSteps: z.union([z.literal(1), z.literal(2)]),
  currentStep: z.number().int().min(1).max(3),
  approver1DisplayName: z.string(),
  approver2DisplayName: z.string().nullable(),
  approver2DisplayNames: z.array(z.string()),
  approvalPolicyVersion: z.string(),
  decision: LeaveDecisionSchema.nullable(),
  decisions: z.array(LeaveDecisionSchema),
  submittedAt: z.string().datetime(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type LeaveRequestDto = z.infer<typeof LeaveRequestDtoSchema>;

export const LeaveApprovalRoutePreviewDtoSchema = z.object({
  approvalSteps: z.union([z.literal(1), z.literal(2)]),
  approver1DisplayName: z.string().nullable(),
  approver2DisplayNames: z.array(z.string()),
});
export type LeaveApprovalRoutePreviewDto = z.infer<typeof LeaveApprovalRoutePreviewDtoSchema>;

export const LeaveBalanceDtoSchema = z.object({
  leaveType: LeaveTypeSchema,
  year: z.number().int(),
  entitledDays: z.number().nonnegative().nullable(),
  adjustedDays: z.number().nullable(),
  /** Credits, grants, carry forward, lapses and expiries from the leave ledger. */
  creditedDays: z.number().default(0),
  pendingDays: z.number().nonnegative(),
  approvedDays: z.number().nonnegative(),
  availableDays: z.number().nullable(),
  balanceTracked: z.boolean(),
});
export type LeaveBalanceDto = z.infer<typeof LeaveBalanceDtoSchema>;

export const CreateLeaveRequestSchema = z
  .object({
    leaveType: LeaveTypeSchema,
    startDate: z.string().date(),
    endDate: z.string().date(),
    dayPart: LeaveDayPartSchema.default('full_day'),
    reason: z.string().trim().min(5).max(1_000),
    /** Casual leave only: casual or sick. */
    casualKind: LeaveCasualKindSchema.optional(),
    /** Privilege leave inside the advance-notice period, for unforeseen circumstances. */
    unforeseen: z.boolean().optional(),
  })
  .superRefine((value, context) => {
    if (value.endDate < value.startDate) {
      context.addIssue({
        code: 'custom',
        path: ['endDate'],
        message: 'End date must be on or after start date',
      });
    }
    if (value.startDate.slice(0, 4) !== value.endDate.slice(0, 4)) {
      context.addIssue({
        code: 'custom',
        path: ['endDate'],
        message: 'A leave request must stay inside one calendar year',
      });
    }
    if (value.dayPart !== 'full_day' && value.startDate !== value.endDate) {
      context.addIssue({
        code: 'custom',
        path: ['dayPart'],
        message: 'Half-day leave is available only for a single date',
      });
    }
  });
export type CreateLeaveRequest = z.infer<typeof CreateLeaveRequestSchema>;

export const LeaveDecisionRequestSchema = z
  .object({
    decision: z.enum(['approved', 'rejected']),
    comment: z.string().trim().max(1_000).default(''),
  })
  .refine((value) => value.decision === 'approved' || value.comment.length >= 3, {
    path: ['comment'],
    message: 'A rejection reason is required',
  });
export type LeaveDecisionRequest = z.infer<typeof LeaveDecisionRequestSchema>;

export const LeaveBalanceQuerySchema = z.object({
  year: z.coerce.number().int().min(2000).max(2200).optional(),
});

/** Days in a requested leave range that already have recorded work. */
export const LeaveWorkCheckQuerySchema = z.object({
  startDate: z.string().date(),
  endDate: z.string().date(),
});
export const LeaveWorkCheckDtoSchema = z.object({
  days: z.array(
    z.object({
      workDate: z.string().date(),
      trackedMinutes: z.number().int().nonnegative(),
      running: z.boolean(),
    }),
  ),
});
export type LeaveWorkCheckDto = z.infer<typeof LeaveWorkCheckDtoSchema>;

export const LeaveBalanceImportFormatSchema = z.enum(['permanent', 'contract']);
export type LeaveBalanceImportFormat = z.infer<typeof LeaveBalanceImportFormatSchema>;

export const LeaveBalanceImportIssueSchema = z.object({
  rowNumber: z.number().int().positive(),
  employeeCode: z.string(),
  reason: z.string(),
});
export type LeaveBalanceImportIssue = z.infer<typeof LeaveBalanceImportIssueSchema>;

export const LeaveBalanceImportResponseSchema = z.object({
  fileName: z.string(),
  format: LeaveBalanceImportFormatSchema,
  year: z.number().int(),
  asOfLabel: z.string().nullable(),
  totalRows: z.number().int().nonnegative(),
  employeesUpdated: z.number().int().nonnegative(),
  balancesWritten: z.number().int().nonnegative(),
  /** Leave types in the file the app does not track (e.g. Work From Home), with row counts. */
  ignoredLeaveTypes: z.record(z.string(), z.number().int().nonnegative()),
  unmatchedEmployeeCodes: z.array(z.string()),
  errors: z.array(LeaveBalanceImportIssueSchema),
});
export type LeaveBalanceImportResponse = z.infer<typeof LeaveBalanceImportResponseSchema>;
