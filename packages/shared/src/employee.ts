import { z } from 'zod';

import { EmploymentTypeSchema, ProbationStatusSchema } from './leave-policy.js';

const ObjectIdStringSchema = z.string().regex(/^[a-f\d]{24}$/i, 'A valid identifier is required');

export const EmployeeStatusSchema = z.enum(['active', 'inactive']);
export type EmployeeStatus = z.infer<typeof EmployeeStatusSchema>;

export const EmployeeDirectoryQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  status: EmployeeStatusSchema.optional(),
});

export const EmployeeReferenceDtoSchema = z.object({
  id: z.string(),
  employeeCode: z.string(),
  displayName: z.string(),
});
export type EmployeeReferenceDto = z.infer<typeof EmployeeReferenceDtoSchema>;

export const EmployeeAttendanceIdentityDtoSchema = z.object({
  source: z.literal('door_workbook'),
  personnelId: z.string(),
  cardNumber: z.string().nullable(),
  departmentName: z.string().nullable(),
  lastSeenAt: z.string().datetime(),
});
export type EmployeeAttendanceIdentityDto = z.infer<typeof EmployeeAttendanceIdentityDtoSchema>;

export const EmployeeHrProfileDtoSchema = z.object({
  source: z.literal('users_csv'),
  userId: z.string(),
  mailId: z.string().email(),
  fullName: z.string(),
  designation: z.string(),
  departmentName: z.string(),
  leaveApprover1Name: z.string().nullable(),
  leaveApprover2Name: z.string().nullable(),
  approver1EmployeeId: z.string().nullable(),
  approver2EmployeeId: z.string().nullable(),
  emailTriggers: z.array(z.string().email()),
  importedAt: z.string().datetime(),
});
export type EmployeeHrProfileDto = z.infer<typeof EmployeeHrProfileDtoSchema>;

export const EmployeeBiometricProfileDtoSchema = z.object({
  fullName: z.string(),
  departmentName: z.string().nullable(),
  designation: z.string().nullable(),
  companyName: z.string().nullable(),
  importedAt: z.string().datetime(),
});

/** Where a person's leave approvers come from. */
export const approverSources = ['department', 'users_csv', 'manual'] as const;
export const ApproverSourceSchema = z.enum(approverSources);
export type ApproverSource = z.infer<typeof ApproverSourceSchema>;

export const approverSourceLabels: Record<ApproverSource, string> = {
  department: 'Dept',
  users_csv: 'CSV',
  manual: 'Manual',
};

/** The approvers that apply to a person right now, and why. */
export const EffectiveApproversDtoSchema = z.object({
  source: ApproverSourceSchema,
  /** "Keep as it is": users.csv imports never change this person's approvers. */
  locked: z.boolean(),
  approvalSteps: z.union([z.literal(1), z.literal(2)]),
  approver1: EmployeeReferenceDtoSchema.nullable(),
  approver2: z.array(EmployeeReferenceDtoSchema),
});
export type EffectiveApproversDto = z.infer<typeof EffectiveApproversDtoSchema>;

export const UpdateApproversRequestSchema = z
  .object({
    employeeIds: z
      .array(z.string().regex(/^[a-f\d]{24}$/i))
      .min(1)
      .max(2_000),
    /**
     * set: choose approvers by hand (source Manual);
     * reset: back to the department's approvers;
     * lock / unlock: "Keep as it is" on or off.
     */
    action: z.enum(['set', 'reset', 'lock', 'unlock']),
    approver1EmployeeId: z
      .string()
      .regex(/^[a-f\d]{24}$/i)
      .nullable()
      .default(null),
    /** Empty: use the department's Approver 2 pool (if it has one). */
    approver2EmployeeIds: z
      .array(z.string().regex(/^[a-f\d]{24}$/i))
      .max(20)
      .default([]),
    /** With set: also switch on "Keep as it is". */
    lock: z.boolean().default(false),
  })
  .refine((value) => value.action !== 'set' || value.approver1EmployeeId !== null, {
    message: 'Choose Approver 1',
    path: ['approver1EmployeeId'],
  });
export type UpdateApproversRequest = z.infer<typeof UpdateApproversRequestSchema>;

export const UpdateApproversResultSchema = z.object({
  updated: z.number().int().nonnegative(),
  skipped: z.array(z.object({ id: z.string(), name: z.string(), reason: z.string() })),
});
export type UpdateApproversResult = z.infer<typeof UpdateApproversResultSchema>;

/**
 * "Count attendance (LOP)": whether Gnomon creates a daily attendance row (LOP
 * until evidence arrives) for this person, and from which day. New directory
 * (AD) people and people added by hand start with it off.
 */
export const AttendanceCountingDtoSchema = z.object({
  counted: z.boolean(),
  from: z.string().date().nullable(),
});
export type AttendanceCountingDto = z.infer<typeof AttendanceCountingDtoSchema>;

export const EmployeeDirectoryItemDtoSchema = z.object({
  id: z.string(),
  employeeCode: z.string(),
  firstName: z.string(),
  lastName: z.string(),
  displayName: z.string(),
  email: z.string().email(),
  timezone: z.string(),
  status: EmployeeStatusSchema,
  profileSource: z.enum([
    'users_csv',
    'door_workbook',
    'biometric_csv',
    'manual',
    'system',
    'ldap',
  ]),
  biometricProfile: EmployeeBiometricProfileDtoSchema.nullable().optional(),
  hrProfile: EmployeeHrProfileDtoSchema.nullable(),
  attendanceIdentity: EmployeeAttendanceIdentityDtoSchema.nullable(),
  reportingManager: EmployeeReferenceDtoSchema.nullable(),
  approvers: EffectiveApproversDtoSchema.optional(),
  employmentType: EmploymentTypeSchema,
  joiningDate: z.string().date().nullable(),
  probationStatus: ProbationStatusSchema,
  probationEndDate: z.string().date().nullable(),
  location: z
    .object({
      id: z.string(),
      code: z.string(),
      name: z.string(),
    })
    .nullable(),
  attendance: AttendanceCountingDtoSchema,
  /** YYYY-MM-DD the person was set Inactive; null while active. */
  deactivatedOn: z.string().date().nullable(),
  updatedAt: z.string().datetime(),
});
export type EmployeeDirectoryItemDto = z.infer<typeof EmployeeDirectoryItemDtoSchema>;

export const EmployeeDirectoryDtoSchema = z.object({
  employees: z.array(EmployeeDirectoryItemDtoSchema),
  canCreate: z.boolean(),
  canUpdate: z.boolean(),
  canManageApprovers: z.boolean().default(false),
});
export type EmployeeDirectoryDto = z.infer<typeof EmployeeDirectoryDtoSchema>;

export const UserDirectoryImportErrorSchema = z.object({
  rowNumber: z.number().int().positive(),
  employeeId: z.string(),
  reason: z.string(),
});
export type UserDirectoryImportError = z.infer<typeof UserDirectoryImportErrorSchema>;

export const UserDirectoryImportResponseSchema = z.object({
  fileName: z.string(),
  totalRows: z.number().int().nonnegative(),
  importedRows: z.number().int().nonnegative(),
  createdEmployees: z.number().int().nonnegative(),
  updatedEmployees: z.number().int().nonnegative(),
  attendanceIdentitiesLinked: z.number().int().nonnegative(),
  usersWithoutAttendanceIdentity: z.number().int().nonnegative(),
  archivedDoorProfiles: z.number().int().nonnegative(),
  unresolvedApproverNames: z.array(z.string()),
  errors: z.array(UserDirectoryImportErrorSchema),
  /** First counted day given to the new people. */
  countFrom: z.string().optional(),
});
export type UserDirectoryImportResponse = z.infer<typeof UserDirectoryImportResponseSchema>;

/* ------------------------------------------------ users.csv validation (dry run) */

/** What an import would do with one users.csv row. */
export const userDirectoryRowActions = ['new', 'update', 'unchanged'] as const;
export type UserDirectoryRowAction = (typeof userDirectoryRowActions)[number];
export const userDirectoryRowActionLabels: Record<UserDirectoryRowAction, string> = {
  new: 'New',
  update: 'Changes',
  unchanged: 'No change',
};

/** How a row was matched to someone already in Gnomon. */
export const userDirectoryMatchKinds = [
  'employee_id',
  'user_id',
  'email',
  'name',
  'door_id',
  'similar_name',
] as const;
export type UserDirectoryMatchKind = (typeof userDirectoryMatchKinds)[number];
export const userDirectoryMatchLabels: Record<UserDirectoryMatchKind, string> = {
  employee_id: 'Emp ID',
  user_id: 'User ID',
  email: 'Mail ID',
  name: 'Same name',
  door_id: 'Door / biometric ID',
  similar_name: 'Similar name',
};

export const UserDirectoryFieldChangeSchema = z.object({
  field: z.string(),
  label: z.string(),
  from: z.string().nullable(),
  to: z.string().nullable(),
});
export type UserDirectoryFieldChange = z.infer<typeof UserDirectoryFieldChangeSchema>;

export const UserDirectoryExistingPersonSchema = z.object({
  id: z.string(),
  employeeCode: z.string(),
  name: z.string(),
  status: z.enum(['active', 'inactive']),
  profileSource: z.string(),
  /** Work date the person was first added to Gnomon. */
  addedOn: z.string().nullable(),
  /** Work date of the last users.csv import that touched them. */
  lastImportedOn: z.string().nullable(),
  counted: z.boolean(),
  countedFrom: z.string().nullable(),
});
export type UserDirectoryExistingPerson = z.infer<typeof UserDirectoryExistingPersonSchema>;

export const UserDirectoryPreviewRowSchema = z.object({
  rowNumber: z.number().int().positive(),
  employeeId: z.string(),
  userId: z.string(),
  email: z.string(),
  fullName: z.string(),
  designation: z.string(),
  departmentName: z.string(),
  leaveApprover1Name: z.string().nullable(),
  leaveApprover2Name: z.string().nullable(),
  action: z.enum(userDirectoryRowActions),
  matchedBy: z.enum(userDirectoryMatchKinds).nullable(),
  existing: UserDirectoryExistingPersonSchema.nullable(),
  changes: z.array(UserDirectoryFieldChangeSchema),
  /** First day attendance (LOP) is counted after the import; null when not counted. */
  countFrom: z.string().nullable(),
  /** An inactive person who becomes active again. */
  reactivates: z.boolean(),
  /** Door / biometric profile that would be linked to this person. */
  doorProfileName: z.string().nullable(),
  warnings: z.array(z.string()),
});
export type UserDirectoryPreviewRow = z.infer<typeof UserDirectoryPreviewRowSchema>;

export const UserDirectoryNotInFileSchema = z.object({
  id: z.string(),
  employeeCode: z.string(),
  name: z.string(),
  departmentName: z.string().nullable(),
  addedOn: z.string().nullable(),
  lastImportedOn: z.string().nullable(),
});

export const UserDirectoryPreviewSchema = z.object({
  fileName: z.string(),
  totalRows: z.number().int().nonnegative(),
  /** First counted day for new people (today unless chosen). */
  countFrom: z.string(),
  today: z.string(),
  summary: z.object({
    newPeople: z.number().int().nonnegative(),
    updated: z.number().int().nonnegative(),
    unchanged: z.number().int().nonnegative(),
    reactivated: z.number().int().nonnegative(),
    errors: z.number().int().nonnegative(),
    notInFile: z.number().int().nonnegative(),
  }),
  rows: z.array(UserDirectoryPreviewRowSchema),
  errors: z.array(UserDirectoryImportErrorSchema),
  /** users.csv people in Gnomon who are missing from this file (left as they are). */
  notInFile: z.array(UserDirectoryNotInFileSchema),
  unresolvedApproverNames: z.array(z.string()),
});
export type UserDirectoryPreview = z.infer<typeof UserDirectoryPreviewSchema>;

export const CreateEmployeeRequestSchema = z.object({
  employeeCode: z
    .string()
    .trim()
    .min(2)
    .max(50)
    .regex(/^[A-Za-z0-9_-]+$/)
    .transform((value) => value.toUpperCase()),
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  email: z
    .string()
    .trim()
    .email()
    .transform((value) => value.toLowerCase()),
  timezone: z.string().trim().min(3).max(80).default('Asia/Kolkata'),
  /** Off by default: no LOP rows until someone ticks "Count attendance (LOP)". */
  countsAttendance: z.boolean().default(false),
});
export type CreateEmployeeRequest = z.infer<typeof CreateEmployeeRequestSchema>;

export const UpdateEmployeeRequestSchema = z
  .object({
    firstName: z.string().trim().min(1).max(80).optional(),
    lastName: z.string().trim().min(1).max(80).optional(),
    email: z
      .string()
      .trim()
      .email()
      .transform((value) => value.toLowerCase())
      .optional(),
    timezone: z.string().trim().min(3).max(80).optional(),
    // Reporting manager and leave approvers are not editable per person: approvals
    // follow the department's approval policy.
    status: EmployeeStatusSchema.optional(),
    departmentName: z.string().trim().min(1).max(120).optional(),
    designation: z.string().trim().max(120).optional(),
    employmentType: EmploymentTypeSchema.optional(),
    joiningDate: z.string().date().nullable().optional(),
    probationStatus: ProbationStatusSchema.optional(),
    probationEndDate: z.string().date().nullable().optional(),
    /** "Count attendance (LOP)" on or off. */
    countsAttendance: z.boolean().optional(),
    /** With countsAttendance on: the first day to count (default today, never in the future). */
    countsAttendanceFrom: z.string().date().optional(),
    /** Office location; null removes it. */
    locationId: z
      .string()
      .regex(/^[a-f\d]{24}$/i)
      .nullable()
      .optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one employee field is required',
  });
export type UpdateEmployeeRequest = z.infer<typeof UpdateEmployeeRequestSchema>;

/**
 * Change many people at once. Delete and deactivate need the administrator's
 * password again; the other actions do not.
 */
export const bulkEmployeeActions = [
  'activate',
  'deactivate',
  'delete',
  'count_attendance',
  'stop_attendance',
  'set_location',
] as const;
export const BulkEmployeeActionSchema = z.enum(bulkEmployeeActions);
export type BulkEmployeeAction = z.infer<typeof BulkEmployeeActionSchema>;

export const bulkEmployeeActionLabels: Record<BulkEmployeeAction, string> = {
  activate: 'Activate',
  deactivate: 'Deactivate',
  delete: 'Delete',
  count_attendance: 'Start counting attendance (LOP)',
  stop_attendance: 'Stop counting attendance (LOP)',
  set_location: 'Set location',
};

export const BulkEmployeeActionRequestSchema = z
  .object({
    action: BulkEmployeeActionSchema,
    employeeIds: z
      .array(z.string().regex(/^[a-f\d]{24}$/i))
      .min(1)
      .max(2_000),
    /** Also add directory (LDAP) people to the sync's ignore list, so they are not re-added. */
    excludeFromDirectorySync: z.boolean().default(true),
    /** The signed-in administrator's own password (delete and deactivate only). */
    password: z.string().max(512).default(''),
    /** count_attendance: first day to count (default today). */
    countFrom: z.string().date().optional(),
    /** set_location: the location, or null to clear it. */
    locationId: z
      .string()
      .regex(/^[a-f\d]{24}$/i)
      .nullable()
      .optional(),
  })
  .superRefine((value, context) => {
    if ((value.action === 'delete' || value.action === 'deactivate') && !value.password) {
      context.addIssue({ code: 'custom', path: ['password'], message: 'Enter your password' });
    }
    if (value.action === 'set_location' && value.locationId === undefined) {
      context.addIssue({ code: 'custom', path: ['locationId'], message: 'Choose a location' });
    }
  });
export type BulkEmployeeActionRequest = z.input<typeof BulkEmployeeActionRequestSchema>;

const BulkEmployeeRefSchema = z.object({
  id: z.string(),
  employeeCode: z.string(),
  name: z.string(),
});

export const BulkEmployeeActionResultSchema = z.object({
  action: BulkEmployeeActionSchema,
  done: z.array(BulkEmployeeRefSchema),
  /** People left unchanged, with why (e.g. history to keep: set them Inactive instead). */
  failed: z.array(BulkEmployeeRefSchema.extend({ reason: z.string(), canDeactivate: z.boolean() })),
  /** Directory logins added to the sync's ignore list. */
  syncExclusionsAdded: z.number().int().nonnegative(),
});
export type BulkEmployeeActionResult = z.infer<typeof BulkEmployeeActionResultSchema>;
