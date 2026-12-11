import {
  defaultTipsSettings,
  SITE_PREFERENCES_FORMAT,
  type AuthUser,
  type ImportSitePreferencesRequest,
  ImportSitePreferencesRequestSchema,
  type ImportSitePreferencesResult,
  type SitePreferencesFile,
  type ShiftRequest,
  type SitePreferencesSectionResult,
} from '@gnomon/shared';
import { syncReportingManagers } from '../employees/approvers.service.js';
import { Types } from 'mongoose';

import { HttpError } from '../../middleware/errors.js';
import { confirmCurrentPassword } from '../auth/auth.service.js';
import { Employee } from '../employees/employee.model.js';
import { updateDepartmentApprovalPolicy } from '../policies/approval-policy.service.js';
import { DepartmentApprovalPolicy } from '../policies/department-approval-policy.model.js';
import { Shift } from '../shifts/shift.model.js';
import { listShifts, saveShift } from '../shifts/shift.service.js';
import { LdapSettings } from './ldap-settings.model.js';
import { updateLdapSettings, updateLdapSync } from './ldap.service.js';
import { SmtpSettings } from './smtp-settings.model.js';
import { updateSmtpSettings } from './smtp.service.js';
import { TipsSettings } from './tips-settings.model.js';
import { readOvertimeSettings, updateOvertimeSettings } from '../overtime/overtime.service.js';

type Smtp = NonNullable<SitePreferencesFile['smtp']>;
type Ldap = NonNullable<SitePreferencesFile['ldap']>;
type LdapSync = NonNullable<SitePreferencesFile['ldapSync']>;
type Tips = NonNullable<SitePreferencesFile['tips']>;

async function currentSmtp(): Promise<Smtp | null> {
  const smtp = await SmtpSettings.findOne({ key: 'smtp' }).lean().exec();
  return smtp
    ? {
        enabled: smtp.enabled,
        host: smtp.host,
        port: smtp.port,
        security: smtp.security,
        username: smtp.username,
        allowSelfSignedCertificate: smtp.allowSelfSignedCertificate,
        fromName: smtp.fromName,
        fromAddress: smtp.fromAddress,
        replyTo: smtp.replyTo,
      }
    : null;
}

async function currentLdap(): Promise<{ ldap: Ldap; sync: LdapSync } | null> {
  const ldap = await LdapSettings.findOne({ key: 'ldap' }).lean().exec();
  if (!ldap) return null;
  return {
    ldap: {
      enabled: ldap.enabled,
      url: ldap.url,
      startTls: ldap.startTls,
      allowSelfSignedCertificate: ldap.allowSelfSignedCertificate,
      bindDn: ldap.bindDn,
      baseDn: ldap.baseDn,
      userFilter: ldap.userFilter,
      attributes: {
        username: ldap.attributes.username,
        email: ldap.attributes.email,
        firstName: ldap.attributes.firstName,
        lastName: ldap.attributes.lastName,
        displayName: ldap.attributes.displayName ?? '',
        department: ldap.attributes.department ?? '',
        designation: ldap.attributes.designation ?? '',
        employeeId: ldap.attributes.employeeId ?? '',
      },
      autoCreateUsers: ldap.autoCreateUsers,
      notifyAdmins: ldap.notifyAdmins,
    },
    sync: {
      enabled: ldap.sync?.enabled ?? false,
      filter: ldap.sync?.filter ?? '',
      excluded: ldap.sync?.excluded ?? [],
    },
  };
}

async function currentTips(): Promise<Tips> {
  const tips = await TipsSettings.findOne({ key: 'tips' }).lean().exec();
  return tips
    ? {
        enabled: tips.enabled,
        intervalMinutes: tips.intervalMinutes,
        displaySeconds: tips.displaySeconds,
      }
    : defaultTipsSettings;
}

async function codesById(ids: Types.ObjectId[]): Promise<Map<string, string>> {
  const people = await Employee.find({ _id: { $in: ids } })
    .select({ employeeCode: 1 })
    .lean()
    .exec();
  return new Map(people.map((person) => [String(person._id), person.employeeCode]));
}

/** Every site preference as one JSON document, without passwords. */
export async function exportSitePreferences(): Promise<SitePreferencesFile> {
  const [shifts, smtp, ldap, tips, policies, overtime] = await Promise.all([
    listShifts(),
    currentSmtp(),
    currentLdap(),
    currentTips(),
    DepartmentApprovalPolicy.find().sort({ departmentName: 1 }).lean().exec(),
    readOvertimeSettings(),
  ]);
  const codes = await codesById(
    policies.flatMap((policy) => [
      ...(policy.approver1EmployeeId ? [policy.approver1EmployeeId] : []),
      ...(policy.approver2EmployeeIds ?? []),
    ]),
  );
  return {
    format: SITE_PREFERENCES_FORMAT,
    version: 1,
    exportedAt: new Date().toISOString(),
    shifts: shifts.map((shift) => ({
      name: shift.name,
      startTime: shift.startTime,
      endTime: shift.endTime,
      isDefault: shift.isDefault,
      active: shift.active,
    })),
    smtp,
    ldap: ldap?.ldap ?? null,
    ldapSync: ldap?.sync ?? null,
    tips,
    overtime,
    departmentApprovals: policies.map((policy) => ({
      departmentName: policy.departmentName,
      approvalSteps: policy.approvalSteps,
      approver1EmployeeCode: policy.approver1EmployeeId
        ? (codes.get(String(policy.approver1EmployeeId)) ?? null)
        : null,
      approver2EmployeeCodes: (policy.approver2EmployeeIds ?? []).flatMap(
        (id) => codes.get(String(id)) ?? [],
      ),
      emailTriggers: policy.emailTriggers ?? [],
    })),
  };
}

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/** Names of the top-level fields that differ, for a readable summary. */
function changedFields(before: object, after: object): string[] {
  return Object.keys(after).filter(
    (key) =>
      !same((before as Record<string, unknown>)[key], (after as Record<string, unknown>)[key]),
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Could not be saved';
}

async function importShifts(
  userId: string,
  shifts: NonNullable<SitePreferencesFile['shifts']>,
  apply: boolean,
): Promise<SitePreferencesSectionResult> {
  const result: SitePreferencesSectionResult = {
    section: 'shifts',
    changes: [],
    unchanged: 0,
    warnings: [],
  };
  if (shifts.filter((shift) => shift.isDefault).length > 1) {
    result.warnings.push('The file marks more than one default shift; only the first is used.');
  }
  let defaultSeen = false;
  // The new default first, so the old default can then be changed.
  const ordered = [...shifts].sort(
    (left, right) => Number(right.isDefault) - Number(left.isDefault),
  );
  for (const shift of ordered) {
    const input: ShiftRequest = { ...shift, isDefault: shift.isDefault && !defaultSeen };
    defaultSeen ||= input.isDefault;
    const existing = await Shift.findOne({ nameKey: shift.name.toLowerCase() }).lean().exec();
    const before = existing && {
      name: existing.name,
      startTime: existing.startTime,
      endTime: existing.endTime,
      isDefault: existing.isDefault,
      active: existing.active,
    };
    if (before && same(before, input)) {
      result.unchanged += 1;
      continue;
    }
    const line = before
      ? `Update shift ${shift.name}: ${changedFields(before, input).join(', ')}`
      : `Add shift ${shift.name} (${shift.startTime}–${shift.endTime})`;
    if (apply) {
      try {
        await saveShift(userId, existing ? String(existing._id) : null, input);
      } catch (error) {
        result.warnings.push(`Shift ${shift.name}: ${errorMessage(error)}`);
        continue;
      }
    }
    result.changes.push(line);
  }
  return result;
}

async function importSmtp(
  userId: string,
  smtp: Smtp,
  apply: boolean,
): Promise<SitePreferencesSectionResult> {
  const result: SitePreferencesSectionResult = {
    section: 'smtp',
    changes: [],
    unchanged: 0,
    warnings: [],
  };
  const before = await currentSmtp();
  const stored = await SmtpSettings.findOne({ key: 'smtp' })
    .select('+passwordSealed')
    .lean()
    .exec();
  let input = smtp;
  if (smtp.enabled && smtp.username && !stored?.passwordSealed) {
    input = { ...smtp, enabled: false };
    result.warnings.push(
      'Email is left off because no SMTP password is saved on this site. Enter the password in Outgoing email, then turn it on.',
    );
  }
  if (before && same(before, { ...before, ...input })) {
    result.unchanged = 1;
    return result;
  }
  if (apply) await updateSmtpSettings(userId, input);
  result.changes.push(
    before
      ? `Update ${changedFields(before, input).join(', ')}`
      : `Set up outgoing email via ${input.host}`,
  );
  return result;
}

async function importLdap(
  userId: string,
  ldap: Ldap,
  apply: boolean,
): Promise<SitePreferencesSectionResult> {
  const result: SitePreferencesSectionResult = {
    section: 'ldap',
    changes: [],
    unchanged: 0,
    warnings: [],
  };
  const before = (await currentLdap())?.ldap ?? null;
  if (before && same(before, { ...before, ...ldap })) {
    result.unchanged = 1;
    return result;
  }
  if (ldap.bindDn) {
    const stored = await LdapSettings.findOne({ key: 'ldap' })
      .select('+bindPasswordSealed')
      .lean()
      .exec();
    if (!stored?.bindPasswordSealed) {
      result.warnings.push(
        'No bind password is saved on this site. Enter it in Directory sign-in before people sign in.',
      );
    }
  }
  if (apply) await updateLdapSettings(userId, ldap);
  result.changes.push(
    before
      ? `Update ${changedFields(before, ldap).join(', ')}`
      : `Set up directory sign-in with ${ldap.url}`,
  );
  return result;
}

async function importLdapSync(
  userId: string,
  sync: LdapSync,
  apply: boolean,
  ldapComing: boolean,
): Promise<SitePreferencesSectionResult> {
  const result: SitePreferencesSectionResult = {
    section: 'ldapSync',
    changes: [],
    unchanged: 0,
    warnings: [],
  };
  const before = (await currentLdap())?.sync ?? null;
  if (!before && !ldapComing) {
    result.warnings.push('Skipped: directory sign-in is not set up on this site. Import it too.');
    return result;
  }
  const excluded = [...new Set(sync.excluded)];
  const after = { ...sync, excluded };
  if (before && same(before, after)) {
    result.unchanged = 1;
    return result;
  }
  if (before) {
    if (before.enabled !== after.enabled) {
      result.changes.push(after.enabled ? 'Turn the daily sync on' : 'Turn the daily sync off');
    }
    if (before.filter !== after.filter) result.changes.push('Change the sync search filter');
    const added = excluded.filter((item) => !before.excluded.includes(item)).length;
    const removed = before.excluded.filter((item) => !excluded.includes(item)).length;
    if (added || removed) {
      result.changes.push(
        `Ignore list: ${added} added, ${removed} removed (${excluded.length} total)`,
      );
    }
  } else {
    result.changes.push(`Set up the sync with ${excluded.length} ignored accounts`);
  }
  if (apply) await updateLdapSync(userId, after);
  return result;
}

async function importTips(
  userId: string,
  tips: Tips,
  apply: boolean,
): Promise<SitePreferencesSectionResult> {
  const before = await currentTips();
  const result: SitePreferencesSectionResult = {
    section: 'tips',
    changes: [],
    unchanged: 0,
    warnings: [],
  };
  if (same(before, tips)) {
    result.unchanged = 1;
    return result;
  }
  if (apply) {
    await TipsSettings.findOneAndUpdate(
      { key: 'tips' },
      { $set: { ...tips, updatedByUserId: new Types.ObjectId(userId) } },
      { upsert: true, runValidators: true, setDefaultsOnInsert: true },
    ).exec();
  }
  result.changes.push(`Update ${changedFields(before, tips).join(', ')}`);
  return result;
}

async function importOvertime(
  user: AuthUser,
  overtime: NonNullable<SitePreferencesFile['overtime']>,
  apply: boolean,
): Promise<SitePreferencesSectionResult> {
  if (!user.permissions.includes('overtime:manage')) {
    throw new HttpError(403, 'Overtime settings need the Manage overtime permission', 'FORBIDDEN');
  }
  const before = await readOvertimeSettings();
  const result: SitePreferencesSectionResult = {
    section: 'overtime',
    changes: [],
    unchanged: 0,
    warnings: [],
  };
  if (same(before, overtime)) {
    result.unchanged = 1;
    return result;
  }
  if (apply) await updateOvertimeSettings(overtime, user);
  result.changes.push(`Update ${changedFields(before, overtime).join(', ')}`);
  return result;
}

async function importDepartmentApprovals(
  user: AuthUser,
  rows: NonNullable<SitePreferencesFile['departmentApprovals']>,
  apply: boolean,
): Promise<SitePreferencesSectionResult> {
  const result: SitePreferencesSectionResult = {
    section: 'departmentApprovals',
    changes: [],
    unchanged: 0,
    warnings: [],
  };
  const codes = [
    ...new Set(
      rows.flatMap((row) => [
        ...(row.approver1EmployeeCode ? [row.approver1EmployeeCode] : []),
        ...row.approver2EmployeeCodes,
      ]),
    ),
  ];
  const people = await Employee.find({ employeeCode: { $in: codes } })
    .select({ employeeCode: 1 })
    .lean()
    .exec();
  const idByCode = new Map(people.map((person) => [person.employeeCode, String(person._id)]));
  const policies = await DepartmentApprovalPolicy.find().lean().exec();
  const policyByName = new Map(
    policies.map((policy) => [policy.departmentName.trim().toLowerCase(), policy]),
  );

  for (const row of rows) {
    const policy = policyByName.get(row.departmentName.trim().toLowerCase());
    if (!policy) {
      result.warnings.push(
        `${row.departmentName}: no such department here (departments come from the user directory import).`,
      );
      continue;
    }
    if (!row.approver1EmployeeCode) {
      result.warnings.push(`${row.departmentName}: skipped, the file has no Approver 1.`);
      continue;
    }
    const missing = [row.approver1EmployeeCode, ...row.approver2EmployeeCodes].filter(
      (code) => !idByCode.has(code),
    );
    if (missing.length) {
      result.warnings.push(
        `${row.departmentName}: skipped, no employee with code ${missing.join(', ')}.`,
      );
      continue;
    }
    const approver1EmployeeId = idByCode.get(row.approver1EmployeeCode)!;
    const approver2EmployeeIds =
      row.approvalSteps === 2 ? row.approver2EmployeeCodes.map((code) => idByCode.get(code)!) : [];
    if (row.approvalSteps === 2 && approver2EmployeeIds.length === 0) {
      result.warnings.push(`${row.departmentName}: skipped, two stages but no Approver 2.`);
      continue;
    }
    const emailTriggers = [...new Set(row.emailTriggers.map((email) => email.toLowerCase()))];
    const unchanged =
      policy.approvalSteps === row.approvalSteps &&
      String(policy.approver1EmployeeId) === approver1EmployeeId &&
      same((policy.approver2EmployeeIds ?? []).map(String), approver2EmployeeIds) &&
      same(policy.emailTriggers ?? [], emailTriggers);
    if (unchanged) {
      result.unchanged += 1;
      continue;
    }
    if (apply) {
      try {
        await updateDepartmentApprovalPolicy(user, String(policy._id), {
          approvalSteps: row.approvalSteps,
          approver1EmployeeId,
          approver2EmployeeIds,
          emailTriggers,
        });
      } catch (error) {
        result.warnings.push(`${row.departmentName}: ${errorMessage(error)}`);
        continue;
      }
    }
    result.changes.push(
      `${row.departmentName}: ${row.approvalSteps === 2 ? 'two stages' : 'one stage'}, Approver 1 ${row.approver1EmployeeCode}${
        approver2EmployeeIds.length ? `, Approver 2 ${row.approver2EmployeeCodes.join(', ')}` : ''
      }`,
    );
  }
  return result;
}

/**
 * Previews (dryRun) or applies a site preferences file, section by section.
 * Applying requires the administrator's password. Each section is saved with
 * the same checks as the page; a problem in one section does not stop others.
 */
export async function importSitePreferences(
  user: AuthUser,
  request: ImportSitePreferencesRequest,
  ip: string | null,
): Promise<ImportSitePreferencesResult> {
  const { file, sections, dryRun, password } = ImportSitePreferencesRequestSchema.parse(request);
  if (!dryRun) await confirmCurrentPassword(user, password ?? '', ip);
  const apply = !dryRun;
  const wanted = new Set(sections);
  const results: SitePreferencesSectionResult[] = [];
  const run = async (
    section: SitePreferencesSectionResult['section'],
    work: () => Promise<SitePreferencesSectionResult>,
  ) => {
    try {
      results.push(await work());
    } catch (error) {
      if (error instanceof HttpError && error.status === 403) throw error;
      results.push({ section, changes: [], unchanged: 0, warnings: [errorMessage(error)] });
    }
  };

  if (wanted.has('shifts') && file.shifts) {
    await run('shifts', () => importShifts(user.id, file.shifts!, apply));
  }
  if (wanted.has('smtp') && file.smtp) {
    await run('smtp', () => importSmtp(user.id, file.smtp!, apply));
  }
  const ldapComing = wanted.has('ldap') && Boolean(file.ldap);
  if (ldapComing) await run('ldap', () => importLdap(user.id, file.ldap!, apply));
  if (wanted.has('ldapSync') && file.ldapSync) {
    // When previewing, a site with no LDAP yet would get it from this same file.
    await run('ldapSync', () => importLdapSync(user.id, file.ldapSync!, apply, ldapComing));
  }
  if (wanted.has('tips') && file.tips) {
    await run('tips', () => importTips(user.id, file.tips!, apply));
  }
  if (wanted.has('departmentApprovals') && file.departmentApprovals) {
    await run('departmentApprovals', () =>
      importDepartmentApprovals(user, file.departmentApprovals!, apply),
    );
  }
  if (wanted.has('overtime') && file.overtime) {
    await run('overtime', () => importOvertime(user, file.overtime!, apply));
  }
  if (apply && wanted.has('departmentApprovals')) await syncReportingManagers();
  return { dryRun, sections: results };
}
