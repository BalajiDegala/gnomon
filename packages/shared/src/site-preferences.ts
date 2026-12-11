import { z } from 'zod';

import { UpdateLdapSettingsRequestSchema, UpdateLdapSyncRequestSchema } from './ldap.js';
import { OvertimeSettingsSchema } from './overtime.js';
import { ShiftRequestSchema } from './shift.js';
import { UpdateSmtpSettingsRequestSchema } from './smtp.js';
import { TipsSettingsSchema } from './tips.js';

/**
 * Site preferences as a JSON file, to back up settings or copy them to another
 * Gnomon. Passwords (SMTP, LDAP bind) are never exported; on import the
 * passwords already saved on the receiving site are kept.
 *
 * People are referred to by employee code, so a file works on a site whose
 * database ids differ.
 */
export const SITE_PREFERENCES_FORMAT = 'gnomon.site-preferences';

export const SitePreferencesSectionSchema = z.enum([
  'shifts',
  'smtp',
  'ldap',
  'ldapSync',
  'tips',
  'departmentApprovals',
  'overtime',
]);
export type SitePreferencesSection = z.infer<typeof SitePreferencesSectionSchema>;

export const sitePreferencesSectionLabels: Record<SitePreferencesSection, string> = {
  shifts: 'Work shifts',
  smtp: 'Outgoing email (SMTP)',
  ldap: 'Directory sign-in (LDAP)',
  ldapSync: 'Directory sync',
  tips: 'Tips',
  departmentApprovals: 'Department approvers',
  overtime: 'Overtime & comp off',
};

export const DepartmentApprovalExportSchema = z.object({
  departmentName: z.string().trim().min(1).max(200),
  approvalSteps: z.union([z.literal(1), z.literal(2)]),
  approver1EmployeeCode: z.string().trim().max(50).nullable(),
  approver2EmployeeCodes: z.array(z.string().trim().min(1).max(50)).max(10).default([]),
  emailTriggers: z.array(z.string().trim().email()).max(25).default([]),
});
export type DepartmentApprovalExport = z.infer<typeof DepartmentApprovalExportSchema>;

export const SitePreferencesFileSchema = z.object({
  format: z.literal(SITE_PREFERENCES_FORMAT),
  version: z.literal(1),
  exportedAt: z.string().optional(),
  shifts: z.array(ShiftRequestSchema).max(200).optional(),
  smtp: UpdateSmtpSettingsRequestSchema.omit({ password: true }).nullable().optional(),
  ldap: UpdateLdapSettingsRequestSchema.omit({ bindPassword: true }).nullable().optional(),
  ldapSync: UpdateLdapSyncRequestSchema.nullable().optional(),
  tips: TipsSettingsSchema.optional(),
  departmentApprovals: z.array(DepartmentApprovalExportSchema).max(1_000).optional(),
  overtime: OvertimeSettingsSchema.optional(),
});
export type SitePreferencesFile = z.infer<typeof SitePreferencesFileSchema>;

export const ImportSitePreferencesRequestSchema = z
  .object({
    file: SitePreferencesFileSchema,
    /** Only these parts of the file are applied. */
    sections: z.array(SitePreferencesSectionSchema).min(1),
    /** Preview (the default) reports what would change without saving. */
    dryRun: z.boolean().default(true),
    /** The administrator's own password; required to apply. */
    password: z.string().max(512).optional(),
  })
  .refine((value) => value.dryRun || Boolean(value.password), {
    message: 'Enter your password to apply the import',
    path: ['password'],
  });
export type ImportSitePreferencesRequest = z.input<typeof ImportSitePreferencesRequestSchema>;

export const SitePreferencesSectionResultSchema = z.object({
  section: SitePreferencesSectionSchema,
  /** One line per thing that is (or would be) changed. */
  changes: z.array(z.string()),
  unchanged: z.number().int().nonnegative(),
  /** Things that were skipped and why. */
  warnings: z.array(z.string()),
});
export type SitePreferencesSectionResult = z.infer<typeof SitePreferencesSectionResultSchema>;

export const ImportSitePreferencesResultSchema = z.object({
  dryRun: z.boolean(),
  sections: z.array(SitePreferencesSectionResultSchema),
});
export type ImportSitePreferencesResult = z.infer<typeof ImportSitePreferencesResultSchema>;

/** Sections the file actually contains. */
export function sitePreferencesSectionsIn(file: SitePreferencesFile): SitePreferencesSection[] {
  return SitePreferencesSectionSchema.options.filter(
    (section) => file[section] !== undefined && file[section] !== null,
  );
}
