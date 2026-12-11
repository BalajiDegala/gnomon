import {
  defaultLdapSyncExclusions,
  getWorkDate,
  isExcludedFromSync,
  ldapSyncNoEmpIdReason,
  type LdapSyncResult,
} from '@gnomon/shared';
import { randomBytes } from 'node:crypto';

import bcrypt from 'bcryptjs';
import { Types } from 'mongoose';
import pino from 'pino';

import { HttpError } from '../../middleware/errors.js';
import { removeLopFrom } from '../employees/attendance-counting.service.js';
import { Employee, type EmployeeDocument } from '../employees/employee.model.js';
import { Notification } from '../notifications/notification.model.js';
import { Role, RoleAssignment } from '../roles/role.model.js';
import { SecurityAuditEvent } from '../roles/security-audit.model.js';
import { ensureSystemRoles } from '../roles/system-roles.js';
import type { LdapSettingsDocument } from '../settings/ldap-settings.model.js';
import {
  describeLdapError,
  listDirectoryPeople,
  saveLdapSyncResult,
  storedLdapSettings,
  type DirectoryPerson,
  type LdapProfile,
} from '../settings/ldap.service.js';
import { sendMail } from '../settings/smtp.service.js';
import { User, type UserRecord } from './user.model.js';

const logger = pino({ name: 'ldap-accounts' });

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Directory accounts never use a local password; this one cannot be guessed or used. */
async function unusablePasswordHash(): Promise<string> {
  return bcrypt.hash(randomBytes(32).toString('base64'), 10);
}

/**
 * Finds the one existing Gnomon person this directory account belongs to, so a
 * sign-in never creates a duplicate. Matches by email (account, profile or HR
 * mail ID), directory user ID (HR user ID or the part of the account email
 * before the @) or employee ID. More than one distinct match is refused.
 */
async function findExistingPerson(profile: LdapProfile): Promise<{
  user: UserRecord | null;
  employeeId: Types.ObjectId | null;
}> {
  const linked = await User.findOne({ ldapDn: profile.dn }).exec();
  if (linked) return { user: linked, employeeId: linked.employeeId };

  const userConditions: object[] = [
    { email: new RegExp(`^${escapeRegExp(profile.username)}@`, 'i') },
  ];
  const employeeConditions: object[] = [{ 'hrProfile.userId': profile.username }];
  if (profile.email) {
    userConditions.push({ email: profile.email });
    employeeConditions.push({ email: profile.email }, { 'hrProfile.mailId': profile.email });
  }
  if (profile.employeeId) {
    employeeConditions.push({ employeeCode: profile.employeeId.toUpperCase() });
  }
  const [users, employees] = await Promise.all([
    User.find({ $or: userConditions }).limit(3).exec(),
    Employee.find({ $or: employeeConditions }).select({ _id: 1 }).limit(3).lean().exec(),
  ]);
  const employeeIds = new Set([
    ...users.map((user) => String(user.employeeId)),
    ...employees.map((employee) => String(employee._id)),
  ]);
  if (employeeIds.size > 1) {
    throw new HttpError(
      409,
      'This directory account matches more than one Gnomon person. Ask an administrator to merge them.',
      'LDAP_AMBIGUOUS_ACCOUNT',
    );
  }
  if (employeeIds.size === 0) return { user: null, employeeId: null };
  const employeeId = new Types.ObjectId([...employeeIds][0]!);
  const user = users.find((candidate) => candidate.employeeId.equals(employeeId)) ?? null;
  return { user: user ?? (await User.findOne({ employeeId }).exec()), employeeId };
}

function sanitizeCode(value: string): string {
  return value
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 40);
}

/**
 * The Emp ID the directory gives for a person, or null. Only a value that looks
 * like a code counts (letters/digits with at least one digit, e.g. DDIH0123), so
 * a location or other text in the mapped attribute is not taken for an Emp ID.
 */
export function directoryEmployeeCode(profile: Pick<LdapProfile, 'employeeId'>): string | null {
  const raw = profile.employeeId?.trim() ?? '';
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{1,39}$/.test(raw) || !/\d/.test(raw)) return null;
  return sanitizeCode(raw);
}

async function uniqueEmployeeCode(profile: LdapProfile): Promise<string> {
  const base = directoryEmployeeCode(profile) ?? `AD-${sanitizeCode(profile.username) || 'USER'}`;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const code = attempt === 0 ? base : `${base}-${attempt + 1}`;
    if (!(await Employee.exists({ employeeCode: code }))) return code;
  }
  return `${base}-${randomBytes(3).toString('hex').toUpperCase()}`;
}

async function grantEmployeeRole(userId: Types.ObjectId, employeeId: Types.ObjectId) {
  const roles = await ensureSystemRoles();
  const employeeRole = roles.get('EMPLOYEE');
  if (!employeeRole) throw new Error('Employee role is unavailable');
  await RoleAssignment.findOneAndUpdate(
    { userId, roleId: employeeRole._id, scopeType: 'self' },
    {
      $setOnInsert: {
        userId,
        roleId: employeeRole._id,
        scopeType: 'self',
        scopeIds: [employeeId],
        validFrom: new Date(),
        validUntil: null,
        grantedBy: null,
      },
    },
    { upsert: true },
  ).exec();
}

/** Employees of users who administer Gnomon (system admins and Site preferences managers). */
async function administratorRecipients(): Promise<
  Array<{ employeeId: Types.ObjectId; email: string }>
> {
  const roles = await Role.find({
    $or: [{ code: 'SYSTEM_ADMIN' }, { permissions: 'settings:directory' }],
  })
    .select({ _id: 1 })
    .lean()
    .exec();
  const now = new Date();
  const assignments = await RoleAssignment.find({
    roleId: { $in: roles.map((role) => role._id) },
    validFrom: { $lte: now },
    $or: [{ validUntil: null }, { validUntil: { $gt: now } }],
  })
    .select({ userId: 1 })
    .lean()
    .exec();
  const users = await User.find({
    _id: { $in: assignments.map((assignment) => assignment.userId) },
    status: 'active',
  })
    .select({ employeeId: 1, email: 1 })
    .lean()
    .exec();
  return users.map((user) => ({ employeeId: user.employeeId, email: user.email }));
}

async function notifyAdministrators(
  settings: LdapSettingsDocument,
  user: UserRecord,
  employee: Pick<EmployeeDocument, 'employeeCode' | 'firstName' | 'lastName'>,
  createdEmployee: boolean,
) {
  try {
    const recipients = await administratorRecipients();
    const name = `${employee.firstName} ${employee.lastName}`.trim();
    const title = createdEmployee
      ? 'New user from Active Directory'
      : 'Directory sign-in linked to an existing person';
    const message = createdEmployee
      ? `${name} (${employee.employeeCode}) signed in with Active Directory and was added with the Employee role. Attendance (LOP) is not counted for them until you tick "Count attendance (LOP)" on the People page.`
      : `${name} (${employee.employeeCode}) now signs in with Active Directory and has the Employee role.`;
    if (recipients.length) {
      await Notification.bulkWrite(
        recipients.map((recipient) => ({
          updateOne: {
            filter: { dedupeKey: `user:${String(user._id)}:ldap:${String(recipient.employeeId)}` },
            update: {
              $setOnInsert: {
                recipientEmployeeId: recipient.employeeId,
                kind: 'user_provisioned' as const,
                entityType: 'user' as const,
                entityId: user._id,
                dedupeKey: `user:${String(user._id)}:ldap:${String(recipient.employeeId)}`,
                title,
                message,
                href: `/people?q=${encodeURIComponent(employee.employeeCode)}&status=all`,
                readAt: null,
              },
            },
            upsert: true,
          },
        })),
        { ordered: false },
      );
    }
    const emails = recipients
      .map((recipient) => recipient.email)
      .filter((email) => !email.endsWith('.invalid'));
    if (settings.notifyAdmins && emails.length) {
      await sendMail({
        to: emails,
        subject: `Gnomon: ${title}`,
        text: `${message}\n\nReview their department, location and roles in Gnomon under People and Administration.`,
      });
    }
  } catch (error) {
    // A notification problem must never block someone from signing in.
    logger.warn({ error }, 'Could not notify administrators about a directory account');
  }
}

/**
 * The HR details a directory account provides: login ID, mail, name, job title
 * and department. Always recorded, so directory people have a login ID even when
 * the directory has no department for them (an administrator, the user
 * directory CSV or a later sync can fill it in).
 */
function hrProfileFromDirectory(profile: LdapProfile, email: string) {
  return {
    source: 'users_csv' as const,
    userId: profile.username,
    mailId: email,
    fullName: profile.displayName ?? `${profile.firstName} ${profile.lastName}`.trim(),
    designation: profile.designation ?? '',
    departmentName: profile.department ?? '',
    leaveApprover1Name: null,
    leaveApprover2Name: null,
    approver1EmployeeId: null,
    approver2EmployeeId: null,
    emailTriggers: [],
    importedAt: new Date(),
  };
}

/** A new Gnomon person from a directory profile (Employee role is granted with the account). */
async function createEmployeeFromProfile(profile: LdapProfile) {
  const email = profile.email ?? `${profile.username}@gnomon.invalid`;
  const created = await Employee.create({
    employeeCode: await uniqueEmployeeCode(profile),
    firstName: profile.firstName,
    lastName: profile.lastName,
    email,
    timezone: 'Asia/Kolkata',
    reportingManagerId: null,
    departmentId: null,
    locationId: null,
    attendanceIdentity: null,
    profileSource: 'ldap',
    hrProfile: hrProfileFromDirectory(profile, email),
    status: 'active',
    // No LOP until an administrator ticks "Count attendance (LOP)" for them:
    // the directory also holds service and test accounts.
    attendanceCounting: {
      counted: false,
      from: null,
      changedAt: new Date(),
      changedByUserId: null,
    },
  });
  return created;
}

async function createDirectoryAccount(
  profile: LdapProfile,
  employee: Pick<EmployeeDocument, '_id' | 'email'>,
  createdEmployee: boolean,
) {
  const employeeId = employee._id;
  // The login email must be unique; fall back to the directory email when the
  // profile email is already used by another account.
  const accountEmail = (await User.exists({ email: employee.email }))
    ? (profile.email ?? `${profile.username}@gnomon.invalid`)
    : employee.email;
  const user = await User.create({
    employeeId,
    email: accountEmail,
    passwordHash: await unusablePasswordHash(),
    status: 'active',
    tokenVersion: 0,
    authSource: 'ldap',
    ldapDn: profile.dn,
  });
  await grantEmployeeRole(user._id, employeeId);
  await SecurityAuditEvent.create({
    actorUserId: user._id,
    targetUserId: user._id,
    action: 'account_provisioned',
    details: { source: 'ldap', dn: profile.dn, createdEmployee },
  }).catch(() => undefined);
  return user;
}

/**
 * Turns a successful directory sign-in into a Gnomon account:
 * - an existing account is linked (its password now comes from the directory);
 * - an existing person without an account gets one;
 * - otherwise (when allowed) a new person and account are created.
 * New accounts receive the Employee role and administrators are notified.
 */
export async function resolveLdapAccount(
  profile: LdapProfile,
  settings: LdapSettingsDocument,
): Promise<UserRecord> {
  const existing = await findExistingPerson(profile);

  if (existing.user) {
    if (existing.user.status !== 'active') {
      throw new HttpError(403, 'This account is not active', 'ACCOUNT_INACTIVE');
    }
    if (existing.user.authSource !== 'ldap' || existing.user.ldapDn !== profile.dn) {
      existing.user.authSource = 'ldap';
      existing.user.ldapDn = profile.dn;
      await existing.user.save();
    }
    await grantEmployeeRole(existing.user._id, existing.user.employeeId);
    return existing.user;
  }

  let employeeId = existing.employeeId;
  let createdEmployee = false;
  if (employeeId) {
    const employee = await Employee.findById(employeeId).select({ status: 1 }).lean().exec();
    if (!employee || employee.status !== 'active') {
      throw new HttpError(403, 'This person is not active in Gnomon', 'ACCOUNT_INACTIVE');
    }
  } else {
    if (!settings.autoCreateUsers) {
      throw new HttpError(
        403,
        'Your directory account is not set up in Gnomon yet. Please contact an administrator.',
        'LDAP_ACCOUNT_NOT_PROVISIONED',
      );
    }
    if (!directoryEmployeeCode(profile)) {
      // Only people with an Emp ID come from the directory; everyone else is
      // added through the users CSV first.
      throw new HttpError(
        403,
        'Your directory account is not set up in Gnomon yet. Please contact an administrator.',
        'LDAP_ACCOUNT_NOT_PROVISIONED',
      );
    }
    const created = await createEmployeeFromProfile(profile);
    employeeId = created._id;
    createdEmployee = true;
  }

  const employee = await Employee.findById(employeeId).lean().exec();
  if (!employee) throw new HttpError(404, 'Employee profile not found', 'EMPLOYEE_NOT_FOUND');
  const user = await createDirectoryAccount(profile, employee, createdEmployee);
  await notifyAdministrators(settings, user, employee, createdEmployee);
  return User.findById(user._id).select('+passwordHash').orFail().exec();
}

// ---------------------------------------------------------------------------
// Daily directory sync

const SAMPLE = 15;
/** Never disable more than this share of directory accounts in one run. */
const MAX_DEACTIVATION_SHARE = 0.1;
const MIN_DEACTIVATION_LIMIT = 5;

function personName(
  profile: Pick<LdapProfile, 'displayName' | 'firstName' | 'lastName' | 'username'>,
) {
  return (
    profile.displayName ?? (`${profile.firstName} ${profile.lastName}`.trim() || profile.username)
  );
}

/**
 * Brings Gnomon in line with the directory:
 * - existing people (matched by login, email or Emp ID, never duplicated) get a
 *   directory sign-in; their details are left as they are, only blanks are
 *   filled in;
 * - a directory person who is not in Gnomon yet is added only when the
 *   directory has an Emp ID for them; the rest are skipped and listed;
 * - everyone with an account has the Employee role;
 * - accounts whose directory entry is disabled or gone are disabled, and
 *   re-enabled if the entry comes back. A run that would disable more than 10%
 *   of directory accounts at once disables nobody and reports it instead.
 * People who were never linked to the directory (local accounts such as the
 * built-in administrator) are never touched.
 */
export async function syncDirectory(
  options: { dryRun: boolean },
  now = new Date(),
): Promise<LdapSyncResult> {
  const result: LdapSyncResult = {
    at: now.toISOString(),
    dryRun: options.dryRun,
    ok: false,
    message: '',
    directoryUsers: 0,
    created: 0,
    linked: 0,
    updated: 0,
    deactivated: 0,
    reactivated: 0,
    heldBack: 0,
    skipped: [],
    samples: { created: [], linked: [], deactivated: [], reactivated: [] },
    excludedCount: 0,
  };
  const sample = (key: keyof LdapSyncResult['samples'], name: string, username: string) => {
    // Everyone who would be added is listed, so admins can exclude accounts first.
    const cap = key === 'created' ? 500 : SAMPLE;
    if (result.samples[key].length < cap) result.samples[key].push({ name, username });
  };

  const settings = await storedLdapSettings();
  if (!settings) {
    result.message = 'Directory settings are not saved yet';
    return result;
  }
  let people: DirectoryPerson[];
  try {
    people = await listDirectoryPeople(settings);
  } catch (error) {
    result.message = `Could not read the directory: ${describeLdapError(error)}`;
    if (!options.dryRun) {
      await saveLdapSyncResult(result);
      await notifySyncFailure(result, settings.notifyAdmins);
    }
    return result;
  }
  result.directoryUsers = people.length;
  if (people.length === 0) {
    result.message = 'The directory returned nobody for this search; nothing was changed';
    if (!options.dryRun) {
      await saveLdapSyncResult(result);
      await notifySyncFailure(result, settings.notifyAdmins);
    }
    return result;
  }

  const enabledDns = new Set<string>();
  const keptUserIds = new Set<string>();
  const createdPeople: string[] = [];
  const reactivatedNames: string[] = [];
  const excluded = settings.sync?.excluded ?? defaultLdapSyncExclusions;

  for (const person of people) {
    if (!isExcludedFromSync(person, excluded)) continue;
    // Excluded accounts are left exactly as they are.
    result.excludedCount += 1;
    enabledDns.add(person.dn.toLowerCase());
  }

  for (const person of people.filter(
    (candidate) => !candidate.disabled && !isExcludedFromSync(candidate, excluded),
  )) {
    const name = personName(person);
    enabledDns.add(person.dn.toLowerCase());
    let existing: Awaited<ReturnType<typeof findExistingPerson>>;
    try {
      existing = await findExistingPerson(person);
    } catch (error) {
      result.skipped.push({
        name,
        reason: error instanceof Error ? error.message : 'Could not be matched',
      });
      continue;
    }

    if (existing.user) {
      keptUserIds.add(String(existing.user._id));
      if (existing.user.status !== 'active') {
        if (existing.user.deactivatedBySync) {
          result.reactivated += 1;
          sample('reactivated', name, person.username);
          reactivatedNames.push(name);
          if (!options.dryRun) {
            existing.user.status = 'active';
            existing.user.deactivatedBySync = false;
            existing.user.authSource = 'ldap';
            existing.user.ldapDn = person.dn;
            await existing.user.save();
            await Employee.updateOne(
              { _id: existing.user.employeeId },
              { $set: { status: 'active', deactivatedOn: null } },
            ).exec();
          }
        } else {
          result.skipped.push({ name, reason: 'Account disabled in Gnomon by an administrator' });
        }
        continue;
      }
      if (existing.user.authSource !== 'ldap' || existing.user.ldapDn !== person.dn) {
        result.linked += 1;
        sample('linked', name, person.username);
        if (!options.dryRun) {
          existing.user.authSource = 'ldap';
          existing.user.ldapDn = person.dn;
          await existing.user.save();
        }
      }
      if (await refreshDirectoryProfile(existing.user.employeeId, person, options.dryRun)) {
        result.updated += 1;
      }
      if (!options.dryRun) {
        await grantEmployeeRole(existing.user._id, existing.user.employeeId);
      }
      continue;
    }

    if (existing.employeeId) {
      const employee = await Employee.findById(existing.employeeId).lean().exec();
      if (!employee || employee.status !== 'active') {
        result.skipped.push({ name, reason: 'Profile is inactive in Gnomon' });
        continue;
      }
      result.linked += 1;
      sample('linked', name, person.username);
      if (!options.dryRun) {
        const user = await createDirectoryAccount(person, employee, false);
        keptUserIds.add(String(user._id));
      }
      continue;
    }

    if (!directoryEmployeeCode(person)) {
      result.skipped.push({ name, reason: ldapSyncNoEmpIdReason });
      continue;
    }
    result.created += 1;
    sample('created', name, person.username);
    createdPeople.push(name);
    if (!options.dryRun) {
      const employee = await createEmployeeFromProfile(person);
      const user = await createDirectoryAccount(person, employee, true);
      keptUserIds.add(String(user._id));
    }
  }

  // Directory accounts that are disabled or no longer found.
  const linkedAccounts = await User.find({ authSource: 'ldap', status: 'active' }).exec();
  const toDisable = linkedAccounts.filter(
    (user) =>
      !keptUserIds.has(String(user._id)) &&
      !(user.ldapDn && enabledDns.has(user.ldapDn.toLowerCase())),
  );
  const limit = Math.max(
    MIN_DEACTIVATION_LIMIT,
    Math.ceil(linkedAccounts.length * MAX_DEACTIVATION_SHARE),
  );
  const disabledNames: string[] = [];
  if (toDisable.length > limit) {
    result.heldBack = toDisable.length;
  } else {
    const employees = await Employee.find({
      _id: { $in: toDisable.map((user) => user.employeeId) },
    })
      .select({ firstName: 1, lastName: 1, 'hrProfile.fullName': 1 })
      .lean()
      .exec();
    const nameById = new Map(
      employees.map((employee) => [
        String(employee._id),
        employee.hrProfile?.fullName ?? `${employee.firstName} ${employee.lastName}`.trim(),
      ]),
    );
    for (const user of toDisable) {
      const name = nameById.get(String(user.employeeId)) ?? user.email;
      result.deactivated += 1;
      sample('deactivated', name, user.ldapDn?.match(/^CN=([^,]+)/i)?.[1] ?? user.email);
      disabledNames.push(name);
      if (options.dryRun) continue;
      user.status = 'inactive';
      user.deactivatedBySync = true;
      user.tokenVersion += 1;
      await user.save();
      const deactivatedOn = getWorkDate(now);
      await Employee.updateOne(
        { _id: user.employeeId, status: 'active' },
        { $set: { status: 'inactive', deactivatedOn } },
      ).exec();
      await removeLopFrom(user.employeeId, deactivatedOn);
      await SecurityAuditEvent.create({
        actorUserId: user._id,
        targetUserId: user._id,
        action: 'account_updated',
        details: { source: 'ldap_sync', change: 'disabled', dn: user.ldapDn },
      }).catch(() => undefined);
    }
  }

  result.ok = true;
  const noEmpId = result.skipped.filter((item) => item.reason === ldapSyncNoEmpIdReason).length;
  result.message = [
    `${result.created} added`,
    `${result.linked} linked`,
    `${result.deactivated} disabled`,
    `${result.reactivated} re-enabled`,
    ...(noEmpId ? [`${noEmpId} not added (no Emp ID in the directory)`] : []),
    ...(result.heldBack
      ? [
          `${result.heldBack} not disabled: more than ${Math.round(MAX_DEACTIVATION_SHARE * 100)}% of directory accounts at once — check the base DN and filter`,
        ]
      : []),
  ].join(', ');

  if (!options.dryRun) {
    await saveLdapSyncResult(result);
    await notifySyncChanges(
      result,
      { added: createdPeople, disabled: disabledNames, reactivated: reactivatedNames },
      settings.notifyAdmins,
    );
  }
  return result;
}

/**
 * Fills in what a directory-created profile is missing (login ID, department,
 * job title). Details already in Gnomon are never overwritten.
 */
async function refreshDirectoryProfile(
  employeeId: Types.ObjectId,
  person: LdapProfile,
  dryRun: boolean,
): Promise<boolean> {
  const employee = await Employee.findById(employeeId).lean().exec();
  if (!employee || employee.profileSource !== 'ldap') return false;
  const set: Record<string, unknown> = {};
  if (person.firstName && !employee.firstName) set.firstName = person.firstName;
  if (person.lastName && !employee.lastName) set.lastName = person.lastName;
  if (!employee.hrProfile) {
    // Created before directory people always had a profile: add it now.
    set.hrProfile = hrProfileFromDirectory(person, person.email ?? employee.email);
  } else {
    if (!employee.hrProfile.userId) set['hrProfile.userId'] = person.username;
    if (person.department && !employee.hrProfile.departmentName) {
      set['hrProfile.departmentName'] = person.department;
    }
    if (person.designation && !employee.hrProfile.designation) {
      set['hrProfile.designation'] = person.designation;
    }
    if (!employee.hrProfile.fullName) {
      set['hrProfile.fullName'] =
        person.displayName ?? `${person.firstName} ${person.lastName}`.trim();
    }
  }
  if (Object.keys(set).length === 0) return false;
  if (!dryRun) await Employee.updateOne({ _id: employeeId }, { $set: set }).exec();
  return true;
}

interface SyncNotice {
  kind: 'user_provisioned' | 'directory_sync';
  title: string;
  message: string;
  href: string;
  /** Extra lines for the email only (full name lists). */
  detail?: string[];
}

function nameList(names: string[], limit = 8): string {
  return (
    names.slice(0, limit).join(', ') +
    (names.length > limit ? ` and ${names.length - limit} more` : '')
  );
}

/**
 * Tells administrators what a directory sync changed or why it failed: one
 * in-app notification per kind of change, and (with "Email admins about
 * directory changes" on) one email with the full lists.
 */
async function notifyDirectoryNotices(at: string, notices: SyncNotice[], email: boolean) {
  if (notices.length === 0) return;
  try {
    const recipients = await administratorRecipients();
    const rows = notices.flatMap((notice, index) =>
      recipients.map((recipient) => {
        const dedupeKey = `ldap-sync:${at}:${index}:${String(recipient.employeeId)}`;
        return {
          updateOne: {
            filter: { dedupeKey },
            update: {
              $setOnInsert: {
                recipientEmployeeId: recipient.employeeId,
                kind: notice.kind,
                entityType: 'user' as const,
                entityId: recipient.employeeId,
                dedupeKey,
                title: notice.title.slice(0, 160),
                message: notice.message.slice(0, 500),
                href: notice.href,
                readAt: null,
              },
            },
            upsert: true,
          },
        };
      }),
    );
    if (rows.length) await Notification.bulkWrite(rows, { ordered: false });
    const emails = recipients
      .map((recipient) => recipient.email)
      .filter((address) => !address.endsWith('.invalid'));
    if (email && emails.length) {
      const subject =
        notices.length === 1
          ? `Gnomon: ${notices[0]!.title}`
          : `Gnomon: directory sync — ${notices.map((notice) => notice.title).join('; ')}`;
      const text = [
        ...notices.flatMap((notice) => [
          notice.title,
          notice.message,
          ...(notice.detail ?? []),
          '',
        ]),
        'Open Gnomon → People to review them.',
      ].join('\n');
      const sent = await sendMail({ to: emails, subject: subject.slice(0, 200), text });
      if (!sent.sent) logger.warn({ reason: sent.reason }, 'Directory sync email not sent');
    }
  } catch (error) {
    logger.warn({ error }, 'Could not notify administrators about the directory sync');
  }
}

async function notifySyncChanges(
  result: LdapSyncResult,
  people: { added: string[]; disabled: string[]; reactivated: string[] },
  email: boolean,
) {
  const notices: SyncNotice[] = [];
  if (people.added.length) {
    notices.push({
      kind: 'user_provisioned',
      title: `${people.added.length} new ${people.added.length === 1 ? 'person' : 'people'} from Active Directory`,
      message: `${nameList(people.added)}. Attendance (LOP) is not counted for them yet: check their department and location, then tick "Count attendance (LOP)", or deactivate accounts you do not want.`,
      href: '/people?attendance=not_counted&status=active',
      detail: people.added.length > 8 ? [`All: ${people.added.join(', ')}`] : [],
    });
  }
  if (people.disabled.length) {
    notices.push({
      kind: 'directory_sync',
      title: `${people.disabled.length} ${people.disabled.length === 1 ? 'person' : 'people'} deactivated (disabled in Active Directory)`,
      message: `${nameList(people.disabled)}. They can no longer sign in and get no LOP from today.`,
      href: '/people?status=inactive',
      detail: people.disabled.length > 8 ? [`All: ${people.disabled.join(', ')}`] : [],
    });
  }
  if (people.reactivated.length) {
    notices.push({
      kind: 'directory_sync',
      title: `${people.reactivated.length} ${people.reactivated.length === 1 ? 'person' : 'people'} re-enabled from Active Directory`,
      message: `${nameList(people.reactivated)} can sign in again.`,
      href: '/people?status=active',
    });
  }
  if (result.heldBack) {
    notices.push({
      kind: 'directory_sync',
      title: 'Directory sync stopped a mass deactivation',
      message: `${result.heldBack} accounts were NOT disabled because that is more than ${Math.round(MAX_DEACTIVATION_SHARE * 100)}% at once. Check the base DN and filter in Administration → Directory.`,
      href: '/administration?section=directory',
    });
  }
  await notifyDirectoryNotices(result.at, notices, email);
}

/** A sync that could not run. */
async function notifySyncFailure(result: LdapSyncResult, email: boolean) {
  await notifyDirectoryNotices(
    result.at,
    [
      {
        kind: 'directory_sync',
        title: 'Directory sync failed',
        message: `${result.message}. Nobody was added or disabled.`,
        href: '/administration?section=directory',
      },
    ],
    email,
  );
}
