import {
  BulkLeaveCreditRequestSchema,
  creditUnderCap,
  daysInMonth,
  defaultLeavePolicySettings,
  proRataJoiningCredit,
  withRuleDefaults,
  GrantCompOffRequestSchema,
  leaveTypeBlockReason,
  LeavePolicySettingsSchema,
  RunMonthlyCreditRequestSchema,
  type BulkLeaveCreditRequest,
  type CreditedLeaveType,
  type EmploymentType,
  type GrantCompOffRequest,
  type LeaveAudience,
  type LeaveCreditResult,
  type LeaveLedgerEntryDto,
  type LeaveLedgerKind,
  type LeavePolicySettings,
  type LeavePolicySettingsDto,
  type LeaveRulesDto,
  type LeavePolicyOverview,
  type MonthCreditStatus,
  type UpdateEmploymentRequest,
  UpdateEmploymentRequestSchema,
  ApplyLeaveSheetRequestSchema,
  employmentTypeLabels,
  type ApplyLeaveSheetRequest,
  type LeaveSheetResult,
  type ProbationStatus,
  type RunMonthlyCreditRequest,
  formatCompOffDays,
} from '@gnomon/shared';
import { Types } from 'mongoose';

import { HttpError } from '../../middleware/errors.js';
import { Employee, type EmployeeDocument } from '../employees/employee.model.js';
import { EmployeeAuditEvent } from '../employees/employee-audit.model.js';
import { LeaveBalance, LeaveRequest } from '../leaves/leave.model.js';
import { Notification } from '../notifications/notification.model.js';
import { recordEvent } from '../system-events/system-event.service.js';
import { claimJobRun } from '../jobs/job-run.model.js';
import { LeaveLedgerEntry, type LeaveLedgerEntryDocument } from './leave-ledger.model.js';
import { LeavePolicySettingsModel } from './leave-policy.model.js';

const DAY_MS = 24 * 60 * 60_000;
const IST_OFFSET_MS = 330 * 60_000;
const SAMPLE_SIZE = 12;

/** People who earn leave: active directory people, not unlinked import duplicates. */
const rosterFilter = {
  status: 'active' as const,
  profileSource: { $in: ['users_csv' as const, 'manual' as const, 'ldap' as const] },
};

export interface Actor {
  userId: string | null;
  name: string | null;
}
const SYSTEM: Actor = { userId: null, name: null };

/** Calendar date in India for an instant (leave credits follow the calendar, not the 07:00 workday). */
export function indiaDate(now: Date): string {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

const round = (value: number) => Math.round(value * 100) / 100;

function displayName(employee: Pick<EmployeeDocument, 'firstName' | 'lastName' | 'hrProfile'>) {
  return employee.hrProfile?.fullName ?? `${employee.firstName} ${employee.lastName}`.trim();
}

function departmentOf(employee: Pick<EmployeeDocument, 'hrProfile' | 'biometricProfile'>) {
  return (
    employee.hrProfile?.departmentName ||
    employee.biometricProfile?.departmentName ||
    ''
  ).trim();
}

const employmentOf = (employee: Pick<EmployeeDocument, 'employmentType'>): EmploymentType =>
  employee.employmentType ?? 'permanent';
const probationOf = (employee: Pick<EmployeeDocument, 'probationStatus'>): ProbationStatus =>
  employee.probationStatus ?? 'confirmed';

// ---------------------------------------------------------------------------
// Settings

export async function getLeavePolicy(): Promise<LeavePolicySettingsDto> {
  const stored = await LeavePolicySettingsModel.findOne({ key: 'leave_policy' }).lean().exec();
  if (!stored) return { ...defaultLeavePolicySettings, updatedAt: null };
  const settings = LeavePolicySettingsSchema.parse({
    employmentTypes: stored.employmentTypes,
    probationBlocksEarned: stored.probationBlocksEarned,
    creditEarnedDuringProbation: stored.creditEarnedDuringProbation,
    monthlyCreditsEnabled: stored.monthlyCreditsEnabled,
    monthlyCreditsFrom: stored.monthlyCreditsFrom ?? null,
    casualYearEnd: stored.casualYearEnd,
    earnedCarryForwardCap: stored.earnedCarryForwardCap ?? null,
    compOffExpiryDays: stored.compOffExpiryDays,
    rules: withRuleDefaults(stored.rules),
  });
  return { ...settings, updatedAt: stored.updatedAt.toISOString() };
}

export async function updateLeavePolicy(
  userId: string,
  input: LeavePolicySettings,
): Promise<LeavePolicySettingsDto> {
  const parsed = LeavePolicySettingsSchema.parse(input);
  if (parsed.monthlyCreditsEnabled && !parsed.monthlyCreditsFrom) {
    throw new HttpError(
      400,
      'Choose the first month to credit before turning monthly credits on',
      'LEAVE_POLICY_START_MONTH_REQUIRED',
    );
  }
  await LeavePolicySettingsModel.findOneAndUpdate(
    { key: 'leave_policy' },
    { $set: { ...parsed, updatedByUserId: new Types.ObjectId(userId) } },
    { upsert: true, runValidators: true, setDefaultsOnInsert: true },
  ).exec();
  return getLeavePolicy();
}

// ---------------------------------------------------------------------------
// Ledger and balances

/** Sum of ledger entries per `${employeeId}|${leaveType}` for one year. */
export async function ledgerTotals(
  employeeIds: Types.ObjectId[],
  year: number,
): Promise<Map<string, number>> {
  if (employeeIds.length === 0) return new Map();
  const rows = await LeaveLedgerEntry.aggregate<{
    _id: { employeeId: Types.ObjectId; leaveType: string };
    total: number;
  }>([
    { $match: { employeeId: { $in: employeeIds }, year } },
    {
      $group: {
        _id: { employeeId: '$employeeId', leaveType: '$leaveType' },
        total: { $sum: '$days' },
        count: { $sum: 1 },
      },
    },
  ]).exec();
  return new Map(
    rows.map((row) => [`${String(row._id.employeeId)}|${row._id.leaveType}`, round(row.total)]),
  );
}

/**
 * Available days for one person, leave type and year: configured balance plus
 * ledger entries minus pending and approved leave. Null when nothing is set up.
 */
export async function availableDays(
  employeeId: Types.ObjectId,
  leaveType: CreditedLeaveType,
  year: number,
): Promise<number | null> {
  const [balance, ledger, used] = await Promise.all([
    LeaveBalance.findOne({ employeeId, leaveType, year }).lean().exec(),
    LeaveLedgerEntry.aggregate<{ total: number; count: number }>([
      { $match: { employeeId, leaveType, year } },
      { $group: { _id: null, total: { $sum: '$days' }, count: { $sum: 1 } } },
    ]).exec(),
    LeaveRequest.aggregate<{ total: number }>([
      {
        $match: {
          employeeId,
          leaveType,
          startDate: { $gte: `${year}-01-01`, $lte: `${year}-12-31` },
          status: { $in: ['pending_manager', 'pending_hr', 'approved'] },
        },
      },
      { $group: { _id: null, total: { $sum: '$requestedDays' } } },
    ]).exec(),
  ]);
  if (!balance && !ledger[0]?.count) return null;
  return round(
    (balance ? balance.entitledDays + balance.adjustedDays : 0) +
      (ledger[0]?.total ?? 0) -
      (used[0]?.total ?? 0),
  );
}

interface NewEntry {
  employeeId: Types.ObjectId;
  leaveType: CreditedLeaveType;
  year: number;
  days: number;
  kind: LeaveLedgerKind;
  reason: string;
  dedupeKey: string;
  workedDate?: string | null;
  expiresOn?: string | null;
}

/** Writes entries whose dedupe key is new; returns how many were added. */
async function postEntries(entries: NewEntry[], actor: Actor): Promise<number> {
  if (entries.length === 0) return 0;
  const result = await LeaveLedgerEntry.bulkWrite(
    entries.map((entry) => ({
      updateOne: {
        filter: { dedupeKey: entry.dedupeKey },
        update: {
          $setOnInsert: {
            ...entry,
            days: round(entry.days),
            workedDate: entry.workedDate ?? null,
            expiresOn: entry.expiresOn ?? null,
            expiryProcessedAt: null,
            createdByUserId: actor.userId ? new Types.ObjectId(actor.userId) : null,
            createdByName: actor.name,
          },
        },
        upsert: true,
      },
    })),
    { ordered: false },
  );
  return result.upsertedCount;
}

async function existingKeys(keys: string[]): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const rows = await LeaveLedgerEntry.find({ dedupeKey: { $in: keys } })
    .select({ dedupeKey: 1 })
    .lean()
    .exec();
  return new Set(rows.map((row) => row.dedupeKey));
}

async function notifyCredits(
  rows: Array<{ employeeId: Types.ObjectId; key: string; title: string; message: string }>,
) {
  if (rows.length === 0) return;
  try {
    await Notification.bulkWrite(
      rows.map((row) => ({
        updateOne: {
          filter: { dedupeKey: `leave-credit:${row.key}` },
          update: {
            $setOnInsert: {
              recipientEmployeeId: row.employeeId,
              kind: 'leave_credit' as const,
              entityType: 'leave' as const,
              entityId: row.employeeId,
              dedupeKey: `leave-credit:${row.key}`,
              title: row.title,
              message: row.message,
              href: '/leave',
              readAt: null,
            },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    );
  } catch {
    // Notifications never undo a credit.
  }
}

const typeLabel: Record<CreditedLeaveType, string> = {
  casual: 'Casual/Sick',
  earned: 'Privilege',
  comp_off: 'Comp off',
};

function summarise(
  dryRun: boolean,
  planned: NewEntry[],
  done: Set<string>,
  names: Map<string, string>,
  skipped: LeaveCreditResult['skipped'],
): LeaveCreditResult {
  const pending = planned.filter((entry) => !done.has(entry.dedupeKey));
  const perEmployee = new Map<string, string[]>();
  for (const entry of pending) {
    const key = String(entry.employeeId);
    perEmployee.set(key, [
      ...(perEmployee.get(key) ?? []),
      `${round(entry.days)} ${typeLabel[entry.leaveType]}`,
    ]);
  }
  return {
    dryRun,
    employees: perEmployee.size,
    entries: pending.length,
    totalDays: round(pending.reduce((sum, entry) => sum + entry.days, 0)),
    alreadyDone: planned.length - pending.length,
    skipped: skipped.slice(0, 50),
    sample: [...perEmployee.entries()].slice(0, SAMPLE_SIZE).map(([id, credits]) => ({
      name: names.get(id) ?? id,
      credits: credits.join(', '),
    })),
  };
}

// ---------------------------------------------------------------------------
// Monthly credit

function monthLabel(month: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${month}-01T00:00:00Z`));
}

/**
 * Credits each rostered person's monthly casual/sick and privilege leave for
 * one month, following their employment type. Safe to run again: a person is
 * credited at most once per type and month. People who join after the 1st
 * start the following month.
 */
interface MonthlyPlan {
  employee: EmployeeDocument;
  entries: NewEntry[];
  /** Why nothing (or not everything) is credited, for people who are skipped. */
  note: string | null;
  eligible: boolean;
}

/** What each person would receive for a month under the current policy. */
function planMonthly(
  month: string,
  employees: EmployeeDocument[],
  policy: LeavePolicySettings,
  /** Available days per `${employeeId}|${leaveType}`, for the privilege leave cap. */
  available: Map<string, number> = new Map(),
): MonthlyPlan[] {
  const year = Number(month.slice(0, 4));
  const firstDay = `${month}-01`;
  const lastDay = `${month}-${String(daysInMonth(month)).padStart(2, '0')}`;
  const { rules } = policy;
  return employees.map((employee) => {
    // Joining after the 1st (or, without a joining date, being added to Gnomon
    // after it) starts credits from the next month, unless the joining month
    // is credited pro-rata.
    const joined =
      employee.joiningDate ?? (employee.createdAt ? indiaDate(employee.createdAt) : null);
    const proRata =
      rules.proRataJoiningMonth &&
      Boolean(employee.joiningDate) &&
      joined !== null &&
      joined > firstDay &&
      joined <= lastDay;
    if (joined && joined > firstDay && !proRata) {
      return {
        employee,
        entries: [],
        eligible: false,
        note: employee.joiningDate ? `Joined ${joined}` : `Added to Gnomon on ${joined}`,
      };
    }
    const group = policy.employmentTypes[employmentOf(employee)];
    const entries: NewEntry[] = [];
    let note: string | null = proRata ? `Pro-rata from joining on ${joined}` : null;
    for (const [leaveType, monthlyDays] of [
      ['casual', group.monthlyCasualDays],
      ['earned', group.monthlyEarnedDays],
    ] as Array<[CreditedLeaveType, number]>) {
      if (monthlyDays <= 0) continue;
      if (
        leaveType === 'earned' &&
        probationOf(employee) === 'on_probation' &&
        !policy.creditEarnedDuringProbation
      ) {
        note = 'No privilege leave during probation';
        continue;
      }
      let days = proRata ? (proRataJoiningCredit(monthlyDays, joined!, month) ?? 0) : monthlyDays;
      if (leaveType === 'earned' && rules.earnedBalanceCap.enabled) {
        const cap = rules.earnedBalanceCap.maxDays;
        const capped = creditUnderCap(
          days,
          available.get(`${String(employee._id)}|earned`) ?? 0,
          cap,
        );
        if (capped < days) note = `Privilege leave is at the ${cap}-day limit`;
        days = capped;
      }
      if (days <= 0) continue;
      entries.push({
        employeeId: employee._id,
        leaveType,
        year,
        days,
        kind: 'monthly_credit',
        reason: proRata
          ? `Pro-rata credit for ${monthLabel(month)} (joined ${joined})`
          : `Monthly credit for ${monthLabel(month)}`,
        dedupeKey: `monthly:${String(employee._id)}:${leaveType}:${month}`,
      });
    }
    if (
      !note &&
      probationOf(employee) === 'on_probation' &&
      policy.probationBlocksEarned &&
      entries.some((entry) => entry.leaveType === 'earned')
    ) {
      note = 'Privilege leave locked until probation is confirmed';
    }
    return { employee, entries, eligible: true, note };
  });
}

/**
 * Credits each rostered person's monthly casual/sick and privilege leave for
 * one month, following their employment type. Safe to run again: a person is
 * credited at most once per type and month. People who join after the 1st
 * start the following month.
 */
export async function runMonthlyCredit(
  input: RunMonthlyCreditRequest,
  actor: Actor = SYSTEM,
): Promise<LeaveCreditResult> {
  const { month, dryRun, employeeIds } = RunMonthlyCreditRequestSchema.parse(input);
  const policy = await getLeavePolicy();
  const employees = await Employee.find({
    ...rosterFilter,
    ...(employeeIds ? { _id: { $in: employeeIds.map((id) => new Types.ObjectId(id)) } } : {}),
  })
    .lean()
    .exec();
  const plans = planMonthly(
    month,
    employees,
    policy,
    policy.rules.earnedBalanceCap.enabled
      ? await availableBalances(
          employees.map((employee) => employee._id),
          Number(month.slice(0, 4)),
        )
      : undefined,
  );
  const names = new Map(
    plans.map((plan) => [String(plan.employee._id), displayName(plan.employee)]),
  );
  const skipped = plans
    .filter((plan) => !plan.eligible)
    .map((plan) => ({ name: displayName(plan.employee), reason: plan.note ?? 'Not eligible' }));
  const planned = plans.flatMap((plan) => plan.entries);
  const done = await existingKeys(planned.map((entry) => entry.dedupeKey));
  const result = summarise(dryRun, planned, done, names, skipped);
  if (!dryRun) {
    const fresh = planned.filter((entry) => !done.has(entry.dedupeKey));
    await postEntries(fresh, actor);
    await notifyCredits(
      [...new Map(fresh.map((entry) => [String(entry.employeeId), entry])).values()].map(
        (entry) => ({
          employeeId: entry.employeeId,
          key: `monthly:${String(entry.employeeId)}:${month}`,
          title: `Leave credited for ${monthLabel(month)}`,
          message: fresh
            .filter((item) => String(item.employeeId) === String(entry.employeeId))
            .map((item) => `${round(item.days)} ${typeLabel[item.leaveType]}`)
            .join(' and '),
        }),
      ),
    );
    recordEvent({
      category: 'leave',
      action: 'leave.monthly_credit',
      severity: 'info',
      outcome: 'success',
      message: `Monthly leave credit for ${month}: ${result.entries} credits to ${result.employees} people`,
      metadata: { month, entries: result.entries, employees: result.employees },
    });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Overview for the Leave policy page

/**
 * Every rostered person with their employment details, this year's balances,
 * comp off about to expire and what the month's credit will do for them.
 */
export async function leavePolicyOverview(
  month: string,
  now = new Date(),
): Promise<LeavePolicyOverview> {
  const policy = await getLeavePolicy();
  const year = Number(month.slice(0, 4));
  const today = indiaDate(now);
  const employees = await Employee.find(rosterFilter).lean().exec();
  const ids = employees.map((employee) => employee._id);
  const [balances, ledger, usage, expiring] = await Promise.all([
    LeaveBalance.find({ employeeId: { $in: ids }, year })
      .lean()
      .exec(),
    LeaveLedgerEntry.aggregate<{
      _id: { employeeId: Types.ObjectId; leaveType: CreditedLeaveType };
      total: number;
      credits: number;
    }>([
      { $match: { employeeId: { $in: ids }, year } },
      {
        $group: {
          _id: { employeeId: '$employeeId', leaveType: '$leaveType' },
          total: { $sum: '$days' },
          credits: { $sum: { $cond: [{ $gt: ['$days', 0] }, '$days', 0] } },
        },
      },
    ]).exec(),
    LeaveRequest.aggregate<{
      _id: { employeeId: Types.ObjectId; leaveType: string };
      total: number;
    }>([
      {
        $match: {
          employeeId: { $in: ids },
          startDate: { $gte: `${year}-01-01`, $lte: `${year}-12-31` },
          status: { $in: ['pending_manager', 'pending_hr', 'approved'] },
        },
      },
      {
        $group: {
          _id: { employeeId: '$employeeId', leaveType: '$leaveType' },
          total: { $sum: '$requestedDays' },
        },
      },
    ]).exec(),
    LeaveLedgerEntry.find({
      employeeId: { $in: ids },
      leaveType: 'comp_off',
      days: { $gt: 0 },
      expiryProcessedAt: null,
      expiresOn: { $gt: today, $lte: addDays(today, 30) },
    })
      .sort({ expiresOn: 1 })
      .lean()
      .exec(),
  ]);
  const key = (employeeId: unknown, leaveType: string) => `${String(employeeId)}|${leaveType}`;
  const balanceBy = new Map(balances.map((row) => [key(row.employeeId, row.leaveType), row]));
  const ledgerBy = new Map(ledger.map((row) => [key(row._id.employeeId, row._id.leaveType), row]));
  const usedBy = new Map(
    usage.map((row) => [key(row._id.employeeId, row._id.leaveType), row.total]),
  );
  const expiringBy = new Map<string, { days: number; on: string }>();
  for (const grant of expiring) {
    const id = String(grant.employeeId);
    if (!expiringBy.has(id)) expiringBy.set(id, { days: grant.days, on: grant.expiresOn! });
  }

  const plans = planMonthly(
    month,
    employees,
    policy,
    policy.rules.earnedBalanceCap.enabled ? await availableBalances(ids, year) : undefined,
  );
  const done = await existingKeys(
    plans.flatMap((plan) => plan.entries.map((entry) => entry.dedupeKey)),
  );

  return {
    month,
    year,
    people: plans.map(({ employee, entries, eligible, note }) => {
      const id = String(employee._id);
      const available = (leaveType: CreditedLeaveType) => {
        const balance = balanceBy.get(key(id, leaveType));
        const credited = ledgerBy.get(key(id, leaveType));
        if (!balance && !credited) return null;
        return round(
          (balance ? balance.entitledDays + balance.adjustedDays : 0) +
            (credited?.total ?? 0) -
            (usedBy.get(key(id, leaveType)) ?? 0),
        );
      };
      const doneCount = entries.filter((entry) => done.has(entry.dedupeKey)).length;
      const status: MonthCreditStatus = !eligible
        ? 'not_eligible'
        : entries.length === 0
          ? 'nothing_to_credit'
          : doneCount === entries.length
            ? 'credited'
            : doneCount > 0
              ? 'partly_credited'
              : 'will_credit';
      const person = {
        employmentType: employmentOf(employee),
        probationStatus: probationOf(employee),
      };
      return {
        employeeId: id,
        employeeCode: employee.employeeCode,
        name: displayName(employee),
        department: departmentOf(employee) || null,
        designation:
          employee.hrProfile?.designation || employee.biometricProfile?.designation || null,
        profileSource: employee.profileSource,
        ...person,
        probationEndDate: employee.probationEndDate ?? null,
        joiningDate: employee.joiningDate ?? null,
        balances: {
          casual: available('casual'),
          earned: available('earned'),
          comp_off: available('comp_off'),
        },
        creditedThisYear: round(
          (['casual', 'earned', 'comp_off'] as const).reduce(
            (sum, leaveType) => sum + (ledgerBy.get(key(id, leaveType))?.credits ?? 0),
            0,
          ),
        ),
        compOffExpiring: expiringBy.get(id) ?? null,
        month: {
          casual: entries.find((entry) => entry.leaveType === 'casual')?.days ?? 0,
          earned: entries.find((entry) => entry.leaveType === 'earned')?.days ?? 0,
          status,
          note,
        },
        blockedLeaveTypes: (['casual', 'earned', 'comp_off', 'unpaid'] as const).filter((type) =>
          leaveTypeBlockReason(type, person, policy),
        ),
      };
    }),
  };
}

/** Sets employment type, probation or joining date for several people at once. */
export async function updateEmployment(
  input: UpdateEmploymentRequest,
  actorUserId: string,
): Promise<{ updated: number }> {
  const parsed = UpdateEmploymentRequestSchema.parse(input);
  const set: Record<string, unknown> = {};
  if (parsed.employmentType) set.employmentType = parsed.employmentType;
  if (parsed.probationStatus) {
    set.probationStatus = parsed.probationStatus;
    if (parsed.probationStatus === 'confirmed') set.probationEndDate = null;
  }
  if (parsed.probationEndDate !== undefined && parsed.probationStatus !== 'confirmed') {
    set.probationEndDate = parsed.probationEndDate;
  }
  if (parsed.joiningDate !== undefined) set.joiningDate = parsed.joiningDate;
  const ids = parsed.employeeIds.map((id) => new Types.ObjectId(id));
  const result = await Employee.updateMany({ _id: { $in: ids } }, { $set: set }).exec();
  await EmployeeAuditEvent.insertMany(
    ids.map((employeeId) => ({
      employeeId,
      actorUserId: new Types.ObjectId(actorUserId),
      action: 'updated',
      changes: Object.fromEntries(Object.entries(set).map(([field, to]) => [field, { to }])),
    })),
  ).catch(() => undefined);
  return { updated: result.modifiedCount };
}

// ---------------------------------------------------------------------------
// Grid edits and CSV import

/** Available days per `${employeeId}|${leaveType}` for one year (missing = nothing set up). */
async function availableBalances(
  employeeIds: Types.ObjectId[],
  year: number,
): Promise<Map<string, number>> {
  if (employeeIds.length === 0) return new Map();
  const [balances, ledger, usage] = await Promise.all([
    LeaveBalance.find({ employeeId: { $in: employeeIds }, year })
      .lean()
      .exec(),
    LeaveLedgerEntry.aggregate<{
      _id: { employeeId: Types.ObjectId; leaveType: string };
      total: number;
    }>([
      { $match: { employeeId: { $in: employeeIds }, year } },
      {
        $group: {
          _id: { employeeId: '$employeeId', leaveType: '$leaveType' },
          total: { $sum: '$days' },
        },
      },
    ]).exec(),
    LeaveRequest.aggregate<{
      _id: { employeeId: Types.ObjectId; leaveType: string };
      total: number;
    }>([
      {
        $match: {
          employeeId: { $in: employeeIds },
          startDate: { $gte: `${year}-01-01`, $lte: `${year}-12-31` },
          status: { $in: ['pending_manager', 'pending_hr', 'approved'] },
        },
      },
      {
        $group: {
          _id: { employeeId: '$employeeId', leaveType: '$leaveType' },
          total: { $sum: '$requestedDays' },
        },
      },
    ]).exec(),
  ]);
  const key = (employeeId: unknown, leaveType: string) => `${String(employeeId)}|${leaveType}`;
  const result = new Map<string, number>();
  for (const row of balances) {
    result.set(key(row.employeeId, row.leaveType), row.entitledDays + row.adjustedDays);
  }
  for (const row of ledger) {
    const id = key(row._id.employeeId, row._id.leaveType);
    result.set(id, (result.get(id) ?? 0) + row.total);
  }
  for (const row of usage) {
    const id = key(row._id.employeeId, row._id.leaveType);
    if (result.has(id)) result.set(id, result.get(id)! - row.total);
  }
  for (const [id, value] of result) result.set(id, round(value));
  return result;
}

/**
 * Sets employment details and balances for many people at once: edits made
 * in the Leave policy grid and rows of an imported CSV. Balances are targets
 * ("Casual/Sick should be 4"); the difference is posted to the ledger as a
 * correction. A row with a problem is skipped as a whole.
 */
export async function applyLeaveSheet(
  input: ApplyLeaveSheetRequest,
  actor: Actor,
  now = new Date(),
): Promise<LeaveSheetResult> {
  const parsed = ApplyLeaveSheetRequestSchema.parse(input);
  const policy = await getLeavePolicy();
  const today = indiaDate(now);
  const reason = parsed.reason?.trim() ?? '';
  const employees = await Employee.find(rosterFilter).lean().exec();
  const byId = new Map(employees.map((employee) => [String(employee._id), employee]));
  const byCode = new Map(
    employees.map((employee) => [employee.employeeCode.trim().toLowerCase(), employee]),
  );

  const errors: LeaveSheetResult['errors'] = [];
  const seen = new Map<string, number | undefined>();
  const matched: Array<{
    row: (typeof parsed.rows)[number];
    employee: (typeof employees)[number];
  }> = [];
  for (const row of parsed.rows) {
    const employee = row.employeeId
      ? byId.get(row.employeeId)
      : byCode.get(row.employeeCode!.trim().toLowerCase());
    if (!employee) {
      errors.push({
        line: row.line,
        employeeCode: row.employeeCode,
        message: row.employeeCode
          ? `No active person with code ${row.employeeCode}`
          : 'This person is no longer active',
      });
      continue;
    }
    const id = String(employee._id);
    if (seen.has(id)) {
      const earlier = seen.get(id);
      errors.push({
        line: row.line,
        employeeCode: employee.employeeCode,
        name: displayName(employee),
        message: `Listed more than once${earlier ? ` (also line ${earlier})` : ''}; only the first row is used`,
      });
      continue;
    }
    seen.set(id, row.line);
    matched.push({ row, employee });
  }

  const available = await availableBalances(
    matched.filter(({ row }) => row.balances).map(({ employee }) => employee._id),
    parsed.year,
  );
  const actionId = new Types.ObjectId().toString();
  const changes: LeaveSheetResult['changes'] = [];
  const updates: Array<{ id: Types.ObjectId; set: Record<string, unknown> }> = [];
  const entries: Array<NewEntry & { target: number }> = [];
  let unchanged = 0;

  for (const { row, employee } of matched) {
    const id = String(employee._id);
    const name = displayName(employee);
    const rowChanges: LeaveSheetResult['changes'] = [];
    const change = (
      field: LeaveSheetResult['changes'][number]['field'],
      from: string | number | null,
      to: string | number | null,
    ) =>
      rowChanges.push({
        line: row.line,
        employeeId: id,
        employeeCode: employee.employeeCode,
        name,
        field,
        from,
        to,
      });
    const set: Record<string, unknown> = {};

    const currentType = employmentOf(employee);
    const nextType = row.employmentType ?? currentType;
    if (nextType !== currentType) {
      set.employmentType = nextType;
      change('employmentType', currentType, nextType);
    }
    const currentStatus = probationOf(employee);
    const nextStatus = row.probationStatus ?? currentStatus;
    if (nextStatus !== currentStatus) {
      set.probationStatus = nextStatus;
      change('probationStatus', currentStatus, nextStatus);
    }
    const currentEnd = employee.probationEndDate ?? null;
    const nextEnd =
      nextStatus === 'confirmed'
        ? null
        : row.probationEndDate !== undefined
          ? row.probationEndDate
          : currentEnd;
    if (nextEnd !== currentEnd) {
      set.probationEndDate = nextEnd;
      change('probationEndDate', currentEnd, nextEnd);
    }
    const currentJoining = employee.joiningDate ?? null;
    if (row.joiningDate !== undefined && row.joiningDate !== currentJoining) {
      set.joiningDate = row.joiningDate;
      change('joiningDate', currentJoining, row.joiningDate);
    }

    let problem: string | null = null;
    const rowEntries: typeof entries = [];
    for (const leaveType of ['casual', 'earned', 'comp_off'] as const) {
      const target = row.balances?.[leaveType];
      if (target === undefined) continue;
      const current = available.get(`${id}|${leaveType}`) ?? null;
      if (current !== null && round(target) === current) continue;
      if (target > 0 && !policy.employmentTypes[nextType].allowedLeaveTypes.includes(leaveType)) {
        problem = `${employmentTypeLabels[nextType]} employees do not get ${typeLabel[leaveType]} leave`;
        break;
      }
      const delta = round(target - (current ?? 0));
      change(leaveType, current, round(target));
      rowEntries.push({
        employeeId: employee._id,
        leaveType,
        year: parsed.year,
        days: delta,
        kind: 'balance_adjustment',
        reason,
        dedupeKey: `adjust:${actionId}:${id}:${leaveType}`,
        target: round(target),
        ...(leaveType === 'comp_off' && delta > 0
          ? { workedDate: today, expiresOn: addDays(today, policy.compOffExpiryDays) }
          : {}),
      });
    }
    if (problem) {
      errors.push({ line: row.line, employeeCode: employee.employeeCode, name, message: problem });
      continue;
    }
    if (rowChanges.length === 0) {
      unchanged += 1;
      continue;
    }
    changes.push(...rowChanges);
    if (Object.keys(set).length) updates.push({ id: employee._id, set });
    entries.push(...rowEntries);
  }

  if (!parsed.dryRun) {
    if (entries.length && reason.length < 5) {
      throw new HttpError(
        400,
        'Give a reason for the balance changes (at least 5 characters)',
        'LEAVE_SHEET_REASON',
      );
    }
    if (updates.length) {
      await Employee.bulkWrite(
        updates.map((update) => ({
          updateOne: { filter: { _id: update.id }, update: { $set: update.set } },
        })),
        { ordered: false },
      );
      await EmployeeAuditEvent.insertMany(
        updates.map((update) => ({
          employeeId: update.id,
          actorUserId: actor.userId ? new Types.ObjectId(actor.userId) : null,
          action: 'updated',
          changes: Object.fromEntries(
            Object.entries(update.set).map(([field, to]) => [field, { to }]),
          ),
        })),
      ).catch(() => undefined);
    }
    if (entries.length) {
      await postEntries(
        entries.map(({ target: _target, ...entry }) => entry),
        actor,
      );
      await notifyCredits(
        entries.map((entry) => ({
          employeeId: entry.employeeId,
          key: entry.dedupeKey,
          title: `Your ${typeLabel[entry.leaveType]} balance is now ${entry.target} day${entry.target === 1 ? '' : 's'}`,
          message: reason,
        })),
      );
    }
  }

  return {
    dryRun: parsed.dryRun,
    people: new Set(changes.map((item) => item.employeeId)).size,
    unchanged,
    changes,
    errors,
  };
}

// ---------------------------------------------------------------------------
// Credit to a group

async function audienceEmployees(audience: LeaveAudience) {
  const employees = await Employee.find(rosterFilter).lean().exec();
  if (audience.type === 'all') return employees;
  if (audience.type === 'employment_type') {
    return employees.filter((employee) => employmentOf(employee) === audience.employmentType);
  }
  if (audience.type === 'departments') {
    const wanted = new Set(audience.departments.map((name) => name.trim().toLowerCase()));
    return employees.filter((employee) => wanted.has(departmentOf(employee).toLowerCase()));
  }
  const wanted = new Set(audience.employeeIds);
  const found = await Employee.find({
    _id: { $in: [...wanted].map((id) => new Types.ObjectId(id)) },
    status: 'active',
  })
    .lean()
    .exec();
  return found;
}

export async function bulkCredit(
  input: BulkLeaveCreditRequest,
  actor: Actor,
  now = new Date(),
): Promise<LeaveCreditResult> {
  const parsed = BulkLeaveCreditRequestSchema.parse(input);
  const policy = await getLeavePolicy();
  const today = indiaDate(now);
  const year = Number(today.slice(0, 4));
  const employees = await audienceEmployees(parsed.audience);
  const names = new Map(employees.map((employee) => [String(employee._id), displayName(employee)]));
  const skipped: LeaveCreditResult['skipped'] = [];
  const actionId = new Types.ObjectId().toString();
  const planned: NewEntry[] = [];
  for (const employee of employees) {
    const block = leaveTypeBlockReason(
      parsed.leaveType,
      { employmentType: employmentOf(employee), probationStatus: 'confirmed' },
      policy,
    );
    if (block) {
      skipped.push({ name: displayName(employee), reason: block });
      continue;
    }
    planned.push({
      employeeId: employee._id,
      leaveType: parsed.leaveType,
      year,
      days: parsed.days,
      kind: 'bulk_credit',
      reason: parsed.reason,
      dedupeKey: `bulk:${actionId}:${String(employee._id)}`,
      ...(parsed.leaveType === 'comp_off'
        ? { workedDate: today, expiresOn: addDays(today, policy.compOffExpiryDays) }
        : {}),
    });
  }
  if (planned.length === 0 && !parsed.dryRun) {
    throw new HttpError(400, 'Nobody in this group can receive this leave', 'LEAVE_CREDIT_EMPTY');
  }
  const result = summarise(parsed.dryRun, planned, new Set(), names, skipped);
  if (!parsed.dryRun) {
    await postEntries(planned, actor);
    await notifyCredits(
      planned.map((entry) => ({
        employeeId: entry.employeeId,
        key: entry.dedupeKey,
        title: `${round(entry.days)} day${entry.days === 1 ? '' : 's'} of ${typeLabel[entry.leaveType]} leave added`,
        message: parsed.reason,
      })),
    );
  }
  return result;
}

// ---------------------------------------------------------------------------
// Comp off

export async function grantCompOff(
  input: GrantCompOffRequest,
  actor: Actor,
  now = new Date(),
): Promise<LeaveLedgerEntryDto> {
  const parsed = GrantCompOffRequestSchema.parse(input);
  const policy = await getLeavePolicy();
  const today = indiaDate(now);
  if (parsed.workedDate > today) {
    throw new HttpError(400, 'The day worked cannot be in the future', 'COMP_OFF_FUTURE_DATE');
  }
  const expiresOn = parsed.expiresOn ?? addDays(parsed.workedDate, policy.compOffExpiryDays);
  if (expiresOn <= today) {
    throw new HttpError(400, 'This comp off would already have expired', 'COMP_OFF_EXPIRED');
  }
  const employee = await Employee.findOne({
    _id: new Types.ObjectId(parsed.employeeId),
    status: 'active',
  })
    .lean()
    .exec();
  if (!employee) throw new HttpError(404, 'Active employee not found', 'EMPLOYEE_NOT_FOUND');
  const block = leaveTypeBlockReason(
    'comp_off',
    { employmentType: employmentOf(employee), probationStatus: 'confirmed' },
    policy,
  );
  if (block) throw new HttpError(409, block, 'LEAVE_TYPE_NOT_ALLOWED');

  const dedupeKey = `compoff:${String(employee._id)}:${parsed.workedDate}`;
  const added = await postEntries(
    [
      {
        employeeId: employee._id,
        leaveType: 'comp_off',
        year: Number(today.slice(0, 4)),
        days: parsed.days,
        kind: 'comp_off_grant',
        reason: parsed.reason,
        dedupeKey,
        workedDate: parsed.workedDate,
        expiresOn,
      },
    ],
    actor,
  );
  if (added === 0) {
    throw new HttpError(
      409,
      `Comp off for ${parsed.workedDate} was already granted to this person`,
      'COMP_OFF_EXISTS',
    );
  }
  await notifyCredits([
    {
      employeeId: employee._id,
      key: dedupeKey,
      title: `${formatCompOffDays(parsed.days)} of comp off added`,
      message: `For working on ${parsed.workedDate}. Use it by ${expiresOn}.`,
    },
  ]);
  const entry = await LeaveLedgerEntry.findOne({ dedupeKey }).lean().orFail().exec();
  return toLedgerDto(entry, new Map([[String(employee._id), employee]]));
}

/**
 * Comp off earned on the Overtime page or from a request: credited with the
 * policy's expiry. `key` keeps each credit unique (one per day, plus one per
 * adjustment). Returns false when this credit was already posted.
 */
export async function creditOvertimeCompOff(
  input: {
    employeeId: Types.ObjectId;
    workedDate: string;
    days: number;
    reason: string;
    key: string;
  },
  actor: Actor,
  now = new Date(),
): Promise<boolean> {
  const policy = await getLeavePolicy();
  const today = indiaDate(now);
  const employee = await Employee.findById(input.employeeId).lean().exec();
  if (!employee) throw new HttpError(404, 'Employee not found', 'EMPLOYEE_NOT_FOUND');
  const block = leaveTypeBlockReason(
    'comp_off',
    { employmentType: employmentOf(employee), probationStatus: 'confirmed' },
    policy,
  );
  if (block) throw new HttpError(409, block, 'LEAVE_TYPE_NOT_ALLOWED');
  const expiresOn = addDays(input.workedDate, policy.compOffExpiryDays);
  const added = await postEntries(
    [
      {
        employeeId: input.employeeId,
        leaveType: 'comp_off',
        year: Number(today.slice(0, 4)),
        days: input.days,
        kind: 'comp_off_grant',
        reason: input.reason,
        dedupeKey: input.key,
        workedDate: input.workedDate,
        expiresOn: expiresOn > today ? expiresOn : addDays(today, 1),
      },
    ],
    actor,
  );
  if (added > 0) {
    await notifyCredits([
      {
        employeeId: input.employeeId,
        key: input.key,
        title: `${formatCompOffDays(input.days)} of comp off added`,
        message: `For working on ${input.workedDate}. Use it by ${expiresOn > today ? expiresOn : addDays(today, 1)}.`,
      },
    ]);
  }
  return added > 0;
}

/** Takes back comp off when an admin lowers a grant. */
export async function debitOvertimeCompOff(
  input: { employeeId: Types.ObjectId; days: number; reason: string; key: string },
  actor: Actor,
  now = new Date(),
): Promise<boolean> {
  const added = await postEntries(
    [
      {
        employeeId: input.employeeId,
        leaveType: 'comp_off',
        year: Number(indiaDate(now).slice(0, 4)),
        days: -Math.abs(input.days),
        kind: 'balance_adjustment',
        reason: input.reason,
        dedupeKey: input.key,
      },
    ],
    actor,
  );
  return added > 0;
}

/**
 * Expires comp off not used by its expiry date. Leave is taken from the oldest
 * grant first, so a grant expires only by the part of the balance that is not
 * covered by grants that are still valid.
 */
export async function processCompOffExpiry(now = new Date()): Promise<{ expired: number }> {
  const today = indiaDate(now);
  const year = Number(today.slice(0, 4));
  const due = await LeaveLedgerEntry.find({
    leaveType: 'comp_off',
    days: { $gt: 0 },
    expiresOn: { $ne: null, $lte: today },
    expiryProcessedAt: null,
  })
    .sort({ expiresOn: 1 })
    .lean()
    .exec();
  let expired = 0;
  for (const grant of due) {
    const stillValid = await LeaveLedgerEntry.aggregate<{ total: number }>([
      {
        $match: {
          employeeId: grant.employeeId,
          leaveType: 'comp_off',
          days: { $gt: 0 },
          expiresOn: { $gt: today },
        },
      },
      { $group: { _id: null, total: { $sum: '$days' } } },
    ]).exec();
    const available = (await availableDays(grant.employeeId, 'comp_off', year)) ?? 0;
    const lapse = round(Math.max(0, Math.min(grant.days, available - (stillValid[0]?.total ?? 0))));
    if (lapse > 0) {
      await postEntries(
        [
          {
            employeeId: grant.employeeId,
            leaveType: 'comp_off',
            year,
            days: -lapse,
            kind: 'comp_off_expiry',
            reason: `Comp off${grant.workedDate ? ` for ${grant.workedDate}` : ''} expired on ${grant.expiresOn}`,
            dedupeKey: `compoff-expiry:${String(grant._id)}`,
          },
        ],
        SYSTEM,
      );
      expired += 1;
    }
    await LeaveLedgerEntry.updateOne(
      { _id: grant._id },
      { $set: { expiryProcessedAt: now } },
    ).exec();
  }
  return { expired };
}

// ---------------------------------------------------------------------------
// Year end

/**
 * Closes `year`: casual/sick leave lapses (unless the policy carries it),
 * privilege leave carries forward (up to the cap) and comp off carries forward
 * (its grants still expire on their own dates). Runs once per year.
 */
export async function runYearEnd(year: number): Promise<{ employees: number; entries: number }> {
  const policy = await getLeavePolicy();
  const [balanceOwners, ledgerOwners] = await Promise.all([
    LeaveBalance.distinct('employeeId', { year }).exec(),
    LeaveLedgerEntry.distinct('employeeId', { year }).exec(),
  ]);
  const owners = [
    ...new Map(
      [...balanceOwners, ...ledgerOwners].map((id) => [String(id), id as Types.ObjectId]),
    ).values(),
  ];
  const entries: NewEntry[] = [];
  for (const employeeId of owners) {
    for (const leaveType of ['casual', 'earned', 'comp_off'] as const) {
      const available = await availableDays(employeeId, leaveType, year);
      if (available === null || available <= 0) continue;
      const lapses = leaveType === 'casual' && policy.casualYearEnd === 'lapse';
      if (lapses) {
        entries.push({
          employeeId,
          leaveType,
          year,
          days: -available,
          kind: 'year_end_lapse',
          reason: `Unused ${typeLabel[leaveType]} leave lapsed at the end of ${year}`,
          dedupeKey: `year-end:${String(employeeId)}:${leaveType}:${year}`,
        });
        continue;
      }
      const carried =
        leaveType === 'earned' && policy.earnedCarryForwardCap !== null
          ? Math.min(available, policy.earnedCarryForwardCap)
          : available;
      entries.push({
        employeeId,
        leaveType,
        year: year + 1,
        days: carried,
        kind: 'carry_forward',
        reason: `Carried forward from ${year}`,
        dedupeKey: `carry:${String(employeeId)}:${leaveType}:${year + 1}`,
      });
      if (carried < available) {
        entries.push({
          employeeId,
          leaveType,
          year,
          days: -round(available - carried),
          kind: 'year_end_lapse',
          reason: `Above the carry-forward limit of ${policy.earnedCarryForwardCap} days`,
          dedupeKey: `year-end:${String(employeeId)}:${leaveType}:${year}`,
        });
      }
    }
  }
  const added = await postEntries(entries, SYSTEM);
  recordEvent({
    category: 'leave',
    action: 'leave.year_end',
    severity: 'info',
    outcome: 'success',
    message: `Leave year ${year} closed: ${added} carry-forward and lapse entries for ${owners.length} people`,
    metadata: { year, entries: added, employees: owners.length },
  });
  return { employees: owners.length, entries: added };
}

// ---------------------------------------------------------------------------
// Probation

export async function confirmEndedProbations(now = new Date()): Promise<{ confirmed: number }> {
  const today = indiaDate(now);
  const due = await Employee.find({
    probationStatus: 'on_probation',
    probationEndDate: { $ne: null, $lte: today },
  })
    .select({ _id: 1, probationEndDate: 1 })
    .lean()
    .exec();
  for (const employee of due) {
    await Employee.updateOne(
      { _id: employee._id, probationStatus: 'on_probation' },
      { $set: { probationStatus: 'confirmed' } },
    ).exec();
    await EmployeeAuditEvent.create({
      employeeId: employee._id,
      actorUserId: null,
      action: 'updated',
      changes: {
        probationStatus: { from: 'on_probation', to: 'confirmed' },
        reason: `Probation ended ${employee.probationEndDate}`,
      },
    }).catch(() => undefined);
  }
  return { confirmed: due.length };
}

// ---------------------------------------------------------------------------
// Rules and history

export async function leaveRulesFor(
  employee: Pick<EmployeeDocument, 'employmentType' | 'probationStatus' | 'probationEndDate'>,
): Promise<LeaveRulesDto> {
  const policy = await getLeavePolicy();
  const person = { employmentType: employmentOf(employee), probationStatus: probationOf(employee) };
  const { rules } = policy;
  return {
    ...person,
    probationEndDate: employee.probationEndDate ?? null,
    application: {
      earnedNoticeDays: rules.earnedAdvanceNotice.enabled ? rules.earnedAdvanceNotice.days : null,
      casualLateApplication: rules.casualLateApplication.enabled
        ? {
            workingDays: rules.casualLateApplication.workingDays,
            payrollCutoffDay: rules.casualLateApplication.payrollCutoffDay,
          }
        : null,
      sandwichUnplannedLeave: rules.sandwichUnplannedLeave,
      sickCertificateAfterDays: rules.sickCertificate.enabled
        ? rules.sickCertificate.afterDays
        : null,
      unpaidOnlyWhenExhausted: rules.unpaidOnlyWhenExhausted,
    },
    blocked: (['casual', 'earned', 'comp_off', 'unpaid'] as const).flatMap((leaveType) => {
      const reason = leaveTypeBlockReason(leaveType, person, policy);
      return reason ? [{ leaveType, reason }] : [];
    }),
  };
}

/** Throws when this person may not apply for this leave type. */
export async function assertLeaveTypeAllowed(
  employee: Pick<EmployeeDocument, 'employmentType' | 'probationStatus'>,
  leaveType: Parameters<typeof leaveTypeBlockReason>[0],
) {
  const policy = await getLeavePolicy();
  const reason = leaveTypeBlockReason(
    leaveType,
    { employmentType: employmentOf(employee), probationStatus: probationOf(employee) },
    policy,
  );
  if (reason) throw new HttpError(409, reason, 'LEAVE_TYPE_NOT_ALLOWED');
}

function toLedgerDto(
  entry: LeaveLedgerEntryDocument,
  employees: Map<
    string,
    Pick<EmployeeDocument, 'employeeCode' | 'firstName' | 'lastName' | 'hrProfile'>
  >,
): LeaveLedgerEntryDto {
  const employee = employees.get(String(entry.employeeId));
  return {
    id: String(entry._id),
    employeeId: String(entry.employeeId),
    ...(employee
      ? { employeeCode: employee.employeeCode, employeeName: displayName(employee) }
      : {}),
    leaveType: entry.leaveType,
    year: entry.year,
    days: entry.days,
    kind: entry.kind,
    reason: entry.reason,
    workedDate: entry.workedDate,
    expiresOn: entry.expiresOn,
    createdAt: entry.createdAt.toISOString(),
    createdByName: entry.createdByName,
  };
}

export async function listLedger(input: {
  employeeId?: string;
  year?: number;
  kinds?: LeaveLedgerKind[];
  limit?: number;
}): Promise<LeaveLedgerEntryDto[]> {
  const entries = await LeaveLedgerEntry.find({
    ...(input.employeeId ? { employeeId: new Types.ObjectId(input.employeeId) } : {}),
    ...(input.year ? { year: input.year } : {}),
    ...(input.kinds ? { kind: { $in: input.kinds } } : {}),
  })
    .sort({ createdAt: -1 })
    .limit(input.limit ?? 100)
    .lean()
    .exec();
  const employees = await Employee.find({ _id: { $in: entries.map((entry) => entry.employeeId) } })
    .select({ employeeCode: 1, firstName: 1, lastName: 1, 'hrProfile.fullName': 1 })
    .lean()
    .exec();
  return entries.map((entry) =>
    toLedgerDto(entry, new Map(employees.map((employee) => [String(employee._id), employee]))),
  );
}

/** Information-only history entry when an HRMS file sets a balance. */
export async function recordBalanceImport(
  rows: Array<{
    employeeId: Types.ObjectId;
    leaveType: CreditedLeaveType;
    year: number;
    days: number;
  }>,
  fileLabel: string,
  actor: Actor,
) {
  const stamp = Date.now();
  await postEntries(
    rows.map((row) => ({
      employeeId: row.employeeId,
      leaveType: row.leaveType,
      year: row.year,
      days: 0,
      kind: 'balance_import',
      reason: `Balance set to ${round(row.days)} from ${fileLabel}`.slice(0, 300),
      dedupeKey: `import:${stamp}:${String(row.employeeId)}:${row.leaveType}:${row.year}`,
    })),
    actor,
  );
}

// ---------------------------------------------------------------------------
// Daily job

/**
 * Daily leave housekeeping: confirm ended probations, expire comp off, credit
 * the month (from the 1st, when switched on) and close the previous year in
 * January. Each step is idempotent.
 */
export async function runDailyLeaveMaintenance(now = new Date()) {
  const today = indiaDate(now);
  const month = today.slice(0, 7);
  const year = Number(today.slice(0, 4));
  const policy = await getLeavePolicy();
  const probation = await confirmEndedProbations(now);
  // Close last year before this year's first credit, so lapses use the right
  // balance. Year end applies from the year the leave policy was first saved,
  // so switching this on never rewrites balances from earlier years.
  const policyCreated = await LeavePolicySettingsModel.findOne({ key: 'leave_policy' })
    .select({ createdAt: 1 })
    .lean()
    .exec();
  const yearEnd =
    policyCreated &&
    policyCreated.createdAt.getUTCFullYear() <= year - 1 &&
    (await claimJobRun('leave-year-end', String(year - 1), now))
      ? await runYearEnd(year - 1)
      : null;
  const compOff = await processCompOffExpiry(now);
  const monthly =
    policy.monthlyCreditsEnabled && policy.monthlyCreditsFrom && month >= policy.monthlyCreditsFrom
      ? await runMonthlyCredit({ month, dryRun: false })
      : null;
  return {
    probationConfirmed: probation.confirmed,
    compOffExpired: compOff.expired,
    monthlyCredits: monthly?.entries ?? 0,
    yearEnd,
  };
}
