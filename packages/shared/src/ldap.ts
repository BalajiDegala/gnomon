import { z } from 'zod';

export const LdapTestResultSchema = z.object({
  at: z.string().datetime(),
  ok: z.boolean(),
  message: z.string(),
});
export type LdapTestResult = z.infer<typeof LdapTestResultSchema>;

/** Directory attribute names Gnomon reads for each person. */
export const LdapAttributeMapSchema = z.object({
  username: z.string().trim().min(1).max(64),
  email: z.string().trim().min(1).max(64),
  firstName: z.string().trim().min(1).max(64),
  lastName: z.string().trim().min(1).max(64),
  displayName: z.string().trim().max(64),
  department: z.string().trim().max(64),
  designation: z.string().trim().max(64),
  employeeId: z.string().trim().max(64),
});
export type LdapAttributeMap = z.infer<typeof LdapAttributeMapSchema>;

export const defaultLdapAttributes: LdapAttributeMap = {
  username: 'sAMAccountName',
  email: 'mail',
  firstName: 'givenName',
  lastName: 'sn',
  displayName: 'displayName',
  department: 'department',
  designation: 'title',
  employeeId: 'employeeID',
};

/** Active Directory default: match the login against the account name, UPN or email. */
export const defaultLdapUserFilter =
  '(&(objectClass=user)(|(sAMAccountName={{login}})(userPrincipalName={{login}})(mail={{login}})))';

/** Never contains the bind password; `hasBindPassword` says whether one is stored. */
export const LdapSettingsDtoSchema = z.object({
  configured: z.boolean(),
  enabled: z.boolean(),
  url: z.string(),
  startTls: z.boolean(),
  allowSelfSignedCertificate: z.boolean(),
  bindDn: z.string(),
  hasBindPassword: z.boolean(),
  passwordNeedsReentry: z.boolean(),
  baseDn: z.string(),
  userFilter: z.string(),
  attributes: LdapAttributeMapSchema,
  autoCreateUsers: z.boolean(),
  notifyAdmins: z.boolean(),
  lastTest: LdapTestResultSchema.nullable(),
  sync: z.lazy(() => LdapSyncStateSchema),
  updatedAt: z.string().datetime().nullable(),
});
export type LdapSettingsDto = z.infer<typeof LdapSettingsDtoSchema>;

export const UpdateLdapSettingsRequestSchema = z.object({
  enabled: z.boolean(),
  url: z
    .string()
    .trim()
    .regex(/^ldaps?:\/\/[^\s/]+(:\d{1,5})?\/?$/i, 'Use ldap://host[:port] or ldaps://host[:port]'),
  startTls: z.boolean().default(false),
  allowSelfSignedCertificate: z.boolean().default(false),
  bindDn: z.string().trim().max(512),
  /** Omit to keep the stored password; empty string removes it. */
  bindPassword: z.string().max(512).optional(),
  baseDn: z.string().trim().min(1, 'Enter the base DN to search').max(512),
  userFilter: z
    .string()
    .trim()
    .min(1)
    .max(1_000)
    .refine((value) => value.includes('{{login}}'), 'The filter must contain {{login}}'),
  attributes: LdapAttributeMapSchema,
  autoCreateUsers: z.boolean().default(true),
  notifyAdmins: z.boolean().default(true),
});
export type UpdateLdapSettingsRequest = z.infer<typeof UpdateLdapSettingsRequestSchema>;

/** Test the saved settings; with a login (and password) it also looks up / signs in that user. */
export const TestLdapRequestSchema = z.object({
  login: z.string().trim().max(256).optional(),
  password: z.string().max(512).optional(),
});
export type TestLdapRequest = z.infer<typeof TestLdapRequestSchema>;

/** Default search for the daily directory sync: every person account under the base DN. */
export const defaultLdapSyncFilter = '(&(objectCategory=person)(objectClass=user)(mail=*))';

/**
 * Accounts the sync ignores (never added, never disabled): a login name, a
 * login pattern with `*` (e.g. `temp*` or `*.test`), or an OU such as
 * `OU=service-accounts` to skip everything inside it.
 */
export const defaultLdapSyncExclusions = ['OU=service-accounts'];

/** Whether a directory account is excluded from the sync. */
export function isExcludedFromSync(
  account: { username: string; dn: string },
  excluded: readonly string[],
): boolean {
  const dn = account.dn.toLowerCase();
  const username = account.username.toLowerCase();
  return excluded.some((rule) => {
    const value = rule.trim().toLowerCase();
    if (!value) return false;
    if (isOuExclusion(value)) {
      return dn.includes(`,${value},`) || dn.endsWith(`,${value}`);
    }
    if (value.includes('*')) {
      const pattern = value
        .split('*')
        .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*');
      return new RegExp(`^${pattern}$`).test(username);
    }
    return username === value;
  });
}

/** `OU=` / `CN=` rules exclude a whole part of the directory. */
export function isOuExclusion(rule: string): boolean {
  const value = rule.trim().toLowerCase();
  return value.startsWith('ou=') || value.startsWith('cn=');
}

/** Rules that are one account's login name (not an OU and not a pattern). */
export function isSingleAccountExclusion(rule: string): boolean {
  return !isOuExclusion(rule) && !rule.includes('*');
}

/** Sync "skipped" reason for directory people not added because they have no Emp ID. */
export const ldapSyncNoEmpIdReason =
  'No Emp ID in the directory: not added (add them through the users CSV instead)';

const SyncPersonSchema = z.object({ name: z.string(), username: z.string() });

export const LdapSyncResultSchema = z.object({
  at: z.string().datetime(),
  dryRun: z.boolean(),
  ok: z.boolean(),
  message: z.string(),
  directoryUsers: z.number().int().nonnegative(),
  created: z.number().int().nonnegative(),
  linked: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
  deactivated: z.number().int().nonnegative(),
  reactivated: z.number().int().nonnegative(),
  /** Deactivations not applied because too many people would have been disabled at once. */
  heldBack: z.number().int().nonnegative(),
  skipped: z.array(z.object({ name: z.string(), reason: z.string() })),
  /** A few names per change, for the preview. */
  /** Who changes (everyone added; a sample of the rest), for the preview. */
  samples: z.object({
    created: z.array(SyncPersonSchema),
    linked: z.array(SyncPersonSchema),
    deactivated: z.array(SyncPersonSchema),
    reactivated: z.array(SyncPersonSchema),
  }),
  excludedCount: z.number().int().nonnegative().default(0),
});
export type LdapSyncResult = z.infer<typeof LdapSyncResultSchema>;

export const LdapSyncStateSchema = z.object({
  enabled: z.boolean(),
  filter: z.string(),
  excluded: z.array(z.string()),
  lastRun: LdapSyncResultSchema.nullable(),
});
export type LdapSyncState = z.infer<typeof LdapSyncStateSchema>;

export const UpdateLdapSyncRequestSchema = z.object({
  enabled: z.boolean(),
  filter: z
    .string()
    .trim()
    .min(3)
    .max(1_000)
    .refine((value) => value.startsWith('(') && value.endsWith(')'), 'Use an LDAP filter in ( )'),
  excluded: z.array(z.string().trim().min(1).max(300)).max(2_000).default([]),
});
export type UpdateLdapSyncRequest = z.infer<typeof UpdateLdapSyncRequestSchema>;

export const RunLdapSyncRequestSchema = z.object({ dryRun: z.boolean().default(true) });
