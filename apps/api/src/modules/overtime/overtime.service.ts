import {
  OvertimeAdminActionSchema,
  OvertimeSettingsSchema,
  applyCarryForward,
  calculateOvertime,
  carryForwardFor,
  defaultOvertimeSettings,
  firstStepTotalHours,
  formatCompOffDays,
  formatMinutesAsHours,
  getWorkDate,
  getWorkdayWindow,
  type AuthUser,
  type CompOffDecisionRequest,
  type MyOvertimeDto,
  type OvertimeAdminActionRequest,
  type OvertimeAdminActionResult,
  type OvertimeDayDto,
  type OvertimeListDto,
  type OvertimeListQuery,
  type OvertimeSettings,
  type OvertimeSettingsDto,
} from '@gnomon/shared';
import { Types, type QueryFilter } from 'mongoose';

import { HttpError } from '../../middleware/errors.js';
import { resolveApproversFor } from '../employees/approvers.service.js';
import { Employee, type EmployeeDocument } from '../employees/employee.model.js';
import { buildEmployeeScopeFilter } from '../employees/employee-scope.service.js';
import {
  creditOvertimeCompOff,
  debitOvertimeCompOff,
  type Actor,
} from '../leave-policy/leave-policy.service.js';
import { Notification } from '../notifications/notification.model.js';
import { DailyTimecard } from '../reconciliation/daily-timecard.model.js';
import { isWorkingDay, reconcileDailyTimecard } from '../reconciliation/reconciliation.service.js';
import { RegularisationRequest } from '../regularisations/regularisation.model.js';
import { recordEvent } from '../system-events/system-event.service.js';
import { WorkSession } from '../timecard/work-session.model.js';
import { OvertimeDay, type OvertimeDayDocument } from './overtime-day.model.js';
import { OvertimeSettingsModel } from './overtime-settings.model.js';

const SYSTEM: Actor = { userId: null, name: null };
const DAY_MS = 24 * 60 * 60_000;

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function personName(employee: Pick<EmployeeDocument, 'firstName' | 'lastName'>): string {
  return `${employee.firstName} ${employee.lastName}`.trim();
}

function compOffKey(employeeId: Types.ObjectId | string, workDate: string): string {
  return `compoff:${String(employeeId)}:${workDate}`;
}

// ---------------------------------------------------------------------------
// Settings

export async function readOvertimeSettings(): Promise<OvertimeSettings> {
  const stored = await OvertimeSettingsModel.findOne({ key: 'overtime' }).lean().exec();
  if (!stored) return defaultOvertimeSettings;
  return {
    normalDayHours: stored.normalDayHours,
    steps: stored.steps.map((step) => ({ extraHours: step.extraHours, days: step.days })),
    carryForwardEnabled: stored.carryForwardEnabled,
    carryForwardMinHours: stored.carryForwardMinHours,
    requireApproval: stored.requireApproval,
    adminCanGrantWithoutRequest: stored.adminCanGrantWithoutRequest,
    adminCanChangeAmount: stored.adminCanChangeAmount,
    autoGrant: stored.autoGrant,
  };
}

export async function getOvertimeSettings(): Promise<OvertimeSettingsDto> {
  const stored = await OvertimeSettingsModel.findOne({ key: 'overtime' })
    .select({ updatedAt: 1, updatedByName: 1 })
    .lean()
    .exec();
  return {
    settings: await readOvertimeSettings(),
    updatedAt: stored?.updatedAt.toISOString() ?? null,
    updatedByName: stored?.updatedByName ?? null,
  };
}

export async function updateOvertimeSettings(
  input: unknown,
  user: Pick<AuthUser, 'id' | 'displayName'>,
): Promise<OvertimeSettingsDto> {
  const parsed = OvertimeSettingsSchema.parse(input);
  const before = await readOvertimeSettings();
  await OvertimeSettingsModel.findOneAndUpdate(
    { key: 'overtime' },
    {
      $set: {
        ...parsed,
        steps: [...parsed.steps].sort((left, right) => left.extraHours - right.extraHours),
        updatedByUserId: new Types.ObjectId(user.id),
        updatedByName: user.displayName,
      },
    },
    { upsert: true, runValidators: true, setDefaultsOnInsert: true },
  ).exec();
  recordEvent({
    category: 'administration',
    action: 'overtime.settings_updated',
    severity: 'info',
    message: 'Overtime & comp off settings saved',
    subject: { type: 'settings', id: 'overtime', employeeCode: null, label: 'Overtime' },
    metadata: { before, after: parsed, actorUserId: user.id },
  });
  return getOvertimeSettings();
}

// ---------------------------------------------------------------------------
// Daily calculation

interface TimecardRow {
  employeeId: Types.ObjectId;
  workDate: string;
  regularisationStatus?: string;
  calculated?: {
    status?: string;
    grossMinutes?: number;
    attendanceStart?: Date | null;
    attendanceEnd?: Date | null;
  };
  finalisation?: { finalSource?: string; finalMinutes?: number } | null;
}

function workedMinutesOf(row: TimecardRow): number {
  if (row.finalisation?.finalSource === 'regularised') return row.finalisation.finalMinutes ?? 0;
  return row.calculated?.grossMinutes ?? 0;
}

const pairKey = (employeeId: Types.ObjectId | string, workDate: string) =>
  `${String(employeeId)}|${workDate}`;

/**
 * Works out every long day in a date range from the daily timecards: comp off
 * from the steps, carry-forward for work continued through the cutoff, and
 * what the carry does on the next day. Only finished days that are settled are
 * counted: a day still waiting in Catch-up (automatic stop) or on a
 * regularisation comes in once it is answered.
 */
export async function refreshOvertimeDays(input: {
  from: string;
  to: string;
  employeeFilter?: QueryFilter<EmployeeDocument>;
  employeeIds?: Array<string | Types.ObjectId>;
  now?: Date;
}): Promise<{ days: number }> {
  const now = input.now ?? new Date();
  const today = getWorkDate(now);
  const to = input.to < today ? input.to : addDays(today, -1);
  if (input.from > to) return { days: 0 };
  const settings = await readOvertimeSettings();
  const minimumHours = Math.min(
    firstStepTotalHours(settings),
    settings.carryForwardEnabled ? settings.carryForwardMinHours : 24,
  );
  const minimumMinutes = Math.round(minimumHours * 60);

  let employeeIds: Types.ObjectId[] | null = input.employeeIds
    ? input.employeeIds.map((id) => new Types.ObjectId(String(id)))
    : null;
  if (!employeeIds && input.employeeFilter && Object.keys(input.employeeFilter).length > 0) {
    employeeIds = (await Employee.find(input.employeeFilter).select({ _id: 1 }).lean().exec()).map(
      (employee) => employee._id,
    );
  }
  const employeeMatch = employeeIds ? { employeeId: { $in: employeeIds } } : {};

  const candidates = (await DailyTimecard.find({
    ...employeeMatch,
    workDate: { $gte: input.from, $lte: to },
    $or: [
      { 'calculated.grossMinutes': { $gte: minimumMinutes } },
      { 'finalisation.finalMinutes': { $gte: minimumMinutes } },
    ],
  })
    .select({
      employeeId: 1,
      workDate: 1,
      regularisationStatus: 1,
      'calculated.status': 1,
      'calculated.grossMinutes': 1,
      'calculated.attendanceStart': 1,
      'calculated.attendanceEnd': 1,
      finalisation: 1,
    })
    .lean()
    .exec()) as unknown as TimecardRow[];

  const pairs = candidates.map((row) => ({ employeeId: row.employeeId, workDate: row.workDate }));
  const nextPairs = candidates.map((row) => ({
    employeeId: row.employeeId,
    workDate: addDays(row.workDate, 1),
  }));
  const [waitingSessions, continuedSessions, nextTimecards, existing] = pairs.length
    ? await Promise.all([
        WorkSession.find({ status: 'auto_stopped', $or: pairs })
          .select({ employeeId: 1, workDate: 1 })
          .lean()
          .exec(),
        WorkSession.find({ continuedFromSessionId: { $ne: null }, $or: nextPairs })
          .select({ employeeId: 1, workDate: 1 })
          .lean()
          .exec(),
        DailyTimecard.find({ $or: nextPairs })
          .select({
            employeeId: 1,
            workDate: 1,
            'calculated.grossMinutes': 1,
            'calculated.attendanceStart': 1,
          })
          .lean()
          .exec() as unknown as Promise<TimecardRow[]>,
        OvertimeDay.find({ $or: pairs }).lean().exec(),
      ])
    : [[], [], [], []];
  const waiting = new Set(waitingSessions.map((row) => pairKey(row.employeeId, row.workDate)));
  const continued = new Set(continuedSessions.map((row) => pairKey(row.employeeId, row.workDate)));
  const nextByKey = new Map(
    nextTimecards.map((row) => [pairKey(row.employeeId, row.workDate), row]),
  );
  const existingByKey = new Map(
    existing.map((row) => [pairKey(row.employeeId, row.workDate), row]),
  );
  const carryRegIds = existing.flatMap((row) =>
    row.carryRegularisationId ? [row.carryRegularisationId] : [],
  );
  const carryRegs = carryRegIds.length
    ? await RegularisationRequest.find({ _id: { $in: carryRegIds } })
        .select({ status: 1 })
        .lean()
        .exec()
    : [];
  const regStatus = new Map(carryRegs.map((reg) => [String(reg._id), reg.status]));

  const counted = new Set<string>();
  let days = 0;
  for (const row of candidates) {
    const key = pairKey(row.employeeId, row.workDate);
    if (waiting.has(key) || row.regularisationStatus === 'pending') continue;
    const worked = workedMinutesOf(row);
    const calculation = calculateOvertime(worked, settings);
    const carryDate = addDays(row.workDate, 1);
    const nextKey = pairKey(row.employeeId, carryDate);
    const next = nextByKey.get(nextKey);
    const window = getWorkdayWindow(row.workDate);
    const nextStart = next?.calculated?.attendanceStart ?? null;
    const endedAtCutoff =
      row.calculated?.attendanceEnd &&
      row.calculated.attendanceEnd.getTime() >= window.end.getTime() - 60_000;
    const startedAtCutoff = nextStart && nextStart.getTime() <= window.end.getTime() + 60_000;
    const continuous = continued.has(nextKey) || Boolean(endedAtCutoff && startedAtCutoff);
    const carryMinutes = carryForwardFor(calculation, continuous, settings);
    if (calculation.earnedDays === 0 && carryMinutes === 0) continue;

    const previous = existingByKey.get(key);
    const nextDayClosed = carryDate < today;
    const nextDayMinutes = nextDayClosed ? (next?.calculated?.grossMinutes ?? 0) : null;
    let carryStatus: OvertimeDayDocument['carryStatus'] = 'none';
    let carryUseMinutes = 0;
    let carryRegularisationId = previous?.carryRegularisationId ?? null;
    if (carryMinutes > 0) {
      if (nextDayMinutes === null) carryStatus = 'waiting';
      else {
        const use = applyCarryForward(nextDayMinutes, carryMinutes, settings.normalDayHours);
        carryUseMinutes = use.usedMinutes;
        carryStatus = use.usedMinutes > 0 ? 'available' : 'dropped';
      }
    }
    if (carryRegularisationId) {
      const status = regStatus.get(String(carryRegularisationId));
      if (status === 'pending_manager' || status === 'pending_hr') carryStatus = 'requested';
      else if (status === 'approved') carryStatus = 'approved';
      else if (status === 'rejected') carryStatus = 'rejected';
      else carryRegularisationId = null;
      if (previous && carryStatus !== 'available') carryUseMinutes = previous.carryUseMinutes;
    }
    const dayKind: OvertimeDayDocument['dayKind'] =
      row.calculated?.status === 'holiday' || row.finalisation?.finalSource === 'holiday'
        ? 'holiday'
        : isWorkingDay(row.workDate)
          ? 'working'
          : 'day_off';

    await OvertimeDay.updateOne(
      { employeeId: row.employeeId, workDate: row.workDate },
      {
        $set: {
          dayKind,
          workedMinutes: worked,
          normalMinutes: calculation.normalMinutes,
          extraMinutes: calculation.extraMinutes,
          earnedDays: calculation.earnedDays,
          continuous,
          carryMinutes,
          carryDate,
          carryStatus,
          carryUseMinutes,
          nextDayMinutes,
          carryRegularisationId,
        },
        $setOnInsert: { status: 'not_requested', decisions: [] },
      },
      { upsert: true, runValidators: true },
    ).exec();
    counted.add(key);
    days += 1;
  }

  // Days that no longer count (hours corrected down) and were never acted on.
  const stale = await OvertimeDay.find({
    ...employeeMatch,
    workDate: { $gte: input.from, $lte: to },
    status: 'not_requested',
    carryRegularisationId: null,
  })
    .select({ employeeId: 1, workDate: 1 })
    .lean()
    .exec();
  const staleIds = stale
    .filter(
      (row) =>
        !counted.has(pairKey(row.employeeId, row.workDate)) &&
        !waiting.has(pairKey(row.employeeId, row.workDate)),
    )
    .map((row) => row._id);
  if (staleIds.length) await OvertimeDay.deleteMany({ _id: { $in: staleIds } }).exec();

  if (settings.autoGrant) await autoGrant({ ...employeeMatch, from: input.from, to }, now);
  return { days };
}

async function autoGrant(
  range: { employeeId?: { $in: Types.ObjectId[] }; from: string; to: string },
  now: Date,
): Promise<void> {
  const due = await OvertimeDay.find({
    ...(range.employeeId ? { employeeId: range.employeeId } : {}),
    workDate: { $gte: range.from, $lte: range.to },
    status: 'not_requested',
    earnedDays: { $gt: 0 },
  })
    .lean()
    .exec();
  for (const day of due) {
    try {
      await grantDay(day, day.earnedDays, SYSTEM, 'Granted automatically', now, true);
    } catch {
      // Not allowed for this person (e.g. comp off blocked for their employment type).
    }
  }
}

// ---------------------------------------------------------------------------
// DTOs

async function toDtos(days: OvertimeDayDocument[]): Promise<OvertimeDayDto[]> {
  const ids = new Set<string>();
  for (const day of days) {
    ids.add(String(day.employeeId));
    if (day.approver1EmployeeId) ids.add(String(day.approver1EmployeeId));
    day.approver2EmployeeIds?.forEach((id) => ids.add(String(id)));
  }
  const people = await Employee.find({ _id: { $in: [...ids].map((id) => new Types.ObjectId(id)) } })
    .select({ firstName: 1, lastName: 1, employeeCode: 1, hrProfile: 1 })
    .lean()
    .exec();
  const byId = new Map(people.map((person) => [String(person._id), person]));
  return days.flatMap((day) => {
    const employee = byId.get(String(day.employeeId));
    if (!employee) return [];
    const approver1 = day.approver1EmployeeId ? byId.get(String(day.approver1EmployeeId)) : null;
    return [
      {
        id: String(day._id),
        employeeId: String(day.employeeId),
        employeeCode: employee.employeeCode,
        employeeDisplayName: personName(employee),
        departmentName: employee.hrProfile?.departmentName ?? null,
        workDate: day.workDate,
        dayKind: day.dayKind,
        workedMinutes: day.workedMinutes,
        normalMinutes: day.normalMinutes,
        extraMinutes: day.extraMinutes,
        earnedDays: day.earnedDays,
        continuous: day.continuous,
        carryMinutes: day.carryMinutes,
        carryDate: day.carryDate,
        carryStatus: day.carryStatus,
        carryUseMinutes: day.carryUseMinutes,
        nextDayMinutes: day.nextDayMinutes,
        carryRegularisationId: day.carryRegularisationId ? String(day.carryRegularisationId) : null,
        status: day.status,
        requestedDays: day.requestedDays,
        grantedDays: day.grantedDays,
        autoGranted: Boolean(day.autoGranted),
        approvalSteps: day.approvalSteps,
        currentStep: day.currentStep,
        approver1Name: approver1 ? personName(approver1) : null,
        approver2Names: (day.approver2EmployeeIds ?? []).flatMap((id) => {
          const person = byId.get(String(id));
          return person ? [personName(person)] : [];
        }),
        reason: day.reason,
        decisions: day.decisions.map((decision) => ({
          step: decision.step,
          decision: decision.decision,
          actorEmployeeId: decision.actorEmployeeId ? String(decision.actorEmployeeId) : null,
          actorDisplayName: decision.actorDisplayName,
          comment: decision.comment,
          days: decision.days,
          decidedAt: decision.decidedAt.toISOString(),
        })),
        requestedAt: day.requestedAt?.toISOString() ?? null,
        decidedAt: day.decidedAt?.toISOString() ?? null,
      },
    ];
  });
}

// ---------------------------------------------------------------------------
// Employee: Catch-up

function catchUpRange(now: Date): { from: string; to: string } {
  const today = getWorkDate(now);
  const previousMonthStart = `${addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7)}-01`;
  return { from: previousMonthStart, to: addDays(today, -1) };
}

export async function listMyOvertime(
  user: AuthUser,
  now = new Date(),
  period?: { from?: string; to?: string },
): Promise<MyOvertimeDto> {
  const window = catchUpRange(now);
  const range = period?.from && period.to ? { from: period.from, to: period.to } : window;
  await refreshOvertimeDays({ ...range, employeeIds: [user.employeeId], now });
  const [days, settings] = await Promise.all([
    OvertimeDay.find({
      employeeId: user.employeeId,
      workDate: { $gte: range.from, $lte: range.to },
    })
      .sort({ workDate: -1 })
      .lean()
      .exec(),
    readOvertimeSettings(),
  ]);
  return {
    items: await toDtos(days),
    requestWindow: window,
    normalDayHours: settings.normalDayHours,
    requireApproval: settings.requireApproval,
    autoGrant: settings.autoGrant,
  };
}

async function notify(
  recipients: Types.ObjectId[],
  day: Pick<OvertimeDayDocument, '_id'>,
  suffix: string,
  kind: 'comp_off_approval_required' | 'comp_off_decided',
  title: string,
  message: string,
  href: string,
): Promise<void> {
  if (recipients.length === 0) return;
  try {
    await Notification.bulkWrite(
      recipients.map((recipient) => ({
        updateOne: {
          filter: { dedupeKey: `overtime:${String(day._id)}:${suffix}:${String(recipient)}` },
          update: {
            $setOnInsert: {
              recipientEmployeeId: recipient,
              kind,
              entityType: 'leave' as const,
              entityId: day._id,
              dedupeKey: `overtime:${String(day._id)}:${suffix}:${String(recipient)}`,
              title,
              message,
              href,
              readAt: null,
            },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    );
  } catch {
    // Notifications are best effort.
  }
}

async function findOwnDay(user: AuthUser, workDate: string, now: Date) {
  await refreshOvertimeDays({ from: workDate, to: workDate, employeeIds: [user.employeeId], now });
  const day = await OvertimeDay.findOne({ employeeId: user.employeeId, workDate }).exec();
  if (!day) {
    throw new HttpError(404, `No extra hours are counted for ${workDate}`, 'OVERTIME_NOT_FOUND');
  }
  return day;
}

/**
 * One click from Catch-up: the comp off request goes to the person's leave
 * approvers (or is granted at once when no approval is needed), and the
 * carry-forward regularisation is sent too when the next day is short.
 */
export async function requestCompOff(
  user: AuthUser,
  input: { workDate: string; reason?: string },
  now = new Date(),
): Promise<{ day: OvertimeDayDto; carrySent: boolean }> {
  const day = await findOwnDay(user, input.workDate, now);
  if (day.earnedDays <= 0) {
    throw new HttpError(409, 'This day does not earn comp off', 'NO_COMP_OFF');
  }
  if (day.status !== 'not_requested') {
    throw new HttpError(409, 'Comp off for this day was already requested', 'COMP_OFF_REQUESTED');
  }
  const settings = await readOvertimeSettings();
  const employee = await Employee.findOne({ _id: user.employeeId, status: 'active' }).lean().exec();
  if (!employee) throw new HttpError(404, 'Employee profile not found', 'EMPLOYEE_NOT_FOUND');
  const reason =
    input.reason?.trim() ||
    `Worked ${formatMinutesAsHours(day.workedMinutes)} on ${day.workDate} (${formatMinutesAsHours(day.extraMinutes)} over the normal day)`;

  if (!settings.requireApproval) {
    await grantDay(day.toObject(), day.earnedDays, SYSTEM, 'No approval needed', now, true, {
      requestedAt: now,
      reason,
    });
  } else {
    const resolved = await resolveApproversFor(employee);
    const approver1 = resolved.approver1EmployeeId;
    if (!approver1) {
      throw new HttpError(409, 'You have no Approver 1 yet', 'LEAVE_APPROVER_REQUIRED');
    }
    if (approver1.equals(employee._id)) {
      throw new HttpError(409, 'You cannot approve your own comp off', 'SELF_APPROVAL_FORBIDDEN');
    }
    const pool = resolved.approver2EmployeeIds.filter((id) => !id.equals(employee._id));
    const approvalSteps: 1 | 2 = resolved.approvalSteps === 2 && pool.length ? 2 : 1;
    const updated = await OvertimeDay.findOneAndUpdate(
      { _id: day._id, status: 'not_requested' },
      {
        $set: {
          status: 'applied',
          requestedDays: day.earnedDays,
          approvalSteps,
          currentStep: 1,
          approver1EmployeeId: approver1,
          approver2EmployeeIds: approvalSteps === 2 ? pool : [],
          reason,
          requestedAt: now,
        },
      },
      { returnDocument: 'after' },
    ).exec();
    if (!updated) {
      throw new HttpError(409, 'Comp off for this day was already requested', 'COMP_OFF_REQUESTED');
    }
    await notify(
      [approver1],
      updated,
      'step1',
      'comp_off_approval_required',
      `${personName(employee)} requested ${formatCompOffDays(updated.earnedDays)} of comp off`,
      `For working ${formatMinutesAsHours(updated.workedMinutes)} on ${updated.workDate}.`,
      '/comp-off-approvals',
    );
  }

  let carrySent = false;
  const fresh = await OvertimeDay.findById(day._id).orFail().exec();
  if (fresh.carryStatus === 'available') {
    await createCarryRegularisation(employee, fresh, now);
    carrySent = true;
  }
  const [dto] = await toDtos([(await OvertimeDay.findById(day._id).lean().orFail().exec())!]);
  return { day: dto!, carrySent };
}

/** Sends the ready-made carry-forward regularisation on its own. */
export async function sendCarryForward(
  user: AuthUser,
  input: { workDate: string },
  now = new Date(),
): Promise<OvertimeDayDto> {
  const day = await findOwnDay(user, input.workDate, now);
  if (day.carryStatus !== 'available') {
    throw new HttpError(
      409,
      day.carryStatus === 'requested' || day.carryStatus === 'approved'
        ? 'The carry-forward was already sent'
        : 'Nothing carries forward from this day',
      'CARRY_FORWARD_NOT_AVAILABLE',
    );
  }
  const employee = await Employee.findOne({ _id: user.employeeId, status: 'active' }).lean().exec();
  if (!employee) throw new HttpError(404, 'Employee profile not found', 'EMPLOYEE_NOT_FOUND');
  await createCarryRegularisation(employee, day, now);
  const [dto] = await toDtos([await OvertimeDay.findById(day._id).lean().orFail().exec()]);
  return dto!;
}

async function createCarryRegularisation(
  employee: EmployeeDocument,
  day: OvertimeDayDocument,
  now: Date,
): Promise<void> {
  if (!employee.reportingManagerId) {
    throw new HttpError(
      409,
      'A Reporting Manager must be assigned before regularisation can be submitted',
      'REPORTING_MANAGER_REQUIRED',
    );
  }
  const window = getWorkdayWindow(day.carryDate);
  const next = await DailyTimecard.findOne({ employeeId: employee._id, workDate: day.carryDate })
    .select({ 'calculated.attendanceStart': 1 })
    .lean()
    .exec();
  const start = (next?.calculated?.attendanceStart as Date | null | undefined) ?? window.start;
  const total = (day.nextDayMinutes ?? 0) + day.carryUseMinutes;
  const end = new Date(Math.min(start.getTime() + total * 60_000, window.end.getTime()));
  const requestedStart =
    end.getTime() - start.getTime() < total * 60_000
      ? new Date(Math.max(window.start.getTime(), end.getTime() - total * 60_000))
      : start;
  const deduplicationKey = `${String(employee._id)}:${day.carryDate}:carry_forward`;
  let request;
  try {
    request = await RegularisationRequest.create({
      employeeId: employee._id,
      managerEmployeeId: employee.reportingManagerId,
      workDate: day.carryDate,
      source: 'website',
      missingEvent: 'closing',
      requestedStart,
      requestedEnd: end,
      requestedMinutes: Math.max(
        1,
        Math.round((end.getTime() - requestedStart.getTime()) / 60_000),
      ),
      reason:
        `Carry-forward: ${formatMinutesAsHours(day.carryUseMinutes)} from ${day.workDate} ` +
        `(worked ${formatMinutesAsHours(day.workedMinutes)} without stopping through the cutoff), ` +
        `added to ${formatMinutesAsHours(day.nextDayMinutes ?? 0)} worked on ${day.carryDate}`,
      kind: 'carry_forward',
      carriedFromDate: day.workDate,
      carriedMinutes: day.carryUseMinutes,
      status: 'pending_manager',
      currentStep: 1,
      approvalPolicyVersion: 'REGULARISATION_V1',
      deduplicationKey,
      decisions: [],
      submittedAt: now,
    });
  } catch (error) {
    if ((error as { code?: number }).code === 11000) {
      throw new HttpError(409, 'The carry-forward was already sent', 'REGULARISATION_EXISTS');
    }
    throw error;
  }
  await OvertimeDay.updateOne(
    { _id: day._id },
    { $set: { carryStatus: 'requested', carryRegularisationId: request._id } },
  ).exec();
  await reconcileDailyTimecard(String(employee._id), day.carryDate, now).catch(() => undefined);
}

/** Keeps the long day in step when its carry-forward regularisation is decided or cancelled. */
export async function syncCarryForwardStatus(regularisationId: Types.ObjectId): Promise<void> {
  const request = await RegularisationRequest.findById(regularisationId)
    .select({ status: 1, kind: 1 })
    .lean()
    .exec();
  if (!request || request.kind !== 'carry_forward') return;
  if (request.status === 'cancelled') {
    await OvertimeDay.updateOne(
      { carryRegularisationId: regularisationId },
      { $set: { carryStatus: 'available', carryRegularisationId: null } },
    ).exec();
    return;
  }
  const carryStatus =
    request.status === 'approved'
      ? 'approved'
      : request.status === 'rejected'
        ? 'rejected'
        : 'requested';
  await OvertimeDay.updateOne(
    { carryRegularisationId: regularisationId },
    { $set: { carryStatus } },
  ).exec();
}

// ---------------------------------------------------------------------------
// Approvers

function companyOverride(user: AuthUser): boolean {
  return user.grants.some(
    (grant) =>
      grant.roleCode === 'SYSTEM_ADMIN' &&
      grant.permissions.includes('leave:approve') &&
      grant.scope.type === 'company',
  );
}

export async function listCompOffApprovals(user: AuthUser): Promise<OvertimeDayDto[]> {
  const me = new Types.ObjectId(user.employeeId);
  const days = await OvertimeDay.find({
    status: 'applied',
    employeeId: { $ne: me },
    ...(companyOverride(user)
      ? {}
      : {
          $or: [
            { currentStep: 1, approver1EmployeeId: me },
            { currentStep: 2, approver2EmployeeIds: me },
          ],
        }),
  })
    .sort({ requestedAt: 1 })
    .lean()
    .exec();
  return toDtos(days);
}

export async function listCompOffDecisionHistory(user: AuthUser): Promise<OvertimeDayDto[]> {
  const days = await OvertimeDay.find({
    'decisions.actorEmployeeId': new Types.ObjectId(user.employeeId),
  })
    .sort({ updatedAt: -1 })
    .limit(300)
    .lean()
    .exec();
  return toDtos(days);
}

export async function decideCompOff(
  user: AuthUser,
  id: string,
  input: CompOffDecisionRequest,
  now = new Date(),
): Promise<OvertimeDayDto> {
  const day = await OvertimeDay.findOne({ _id: id, status: 'applied' }).lean().exec();
  if (!day) throw new HttpError(404, 'Pending comp off request not found', 'REQUEST_NOT_FOUND');
  if (String(day.employeeId) === user.employeeId) {
    throw new HttpError(403, 'Self approval is not allowed', 'SELF_APPROVAL_FORBIDDEN');
  }
  const step = day.currentStep === 2 ? 2 : 1;
  const approvers = step === 1 ? [day.approver1EmployeeId] : day.approver2EmployeeIds;
  if (
    !approvers.some((approver) => approver && String(approver) === user.employeeId) &&
    !companyOverride(user)
  ) {
    throw new HttpError(403, 'This request is outside your approval scope', 'SCOPE_FORBIDDEN');
  }
  const approved = input.decision === 'approved';
  const final = approved && (step === 2 || day.approvalSteps === 1);
  const decision = {
    step,
    decision: input.decision,
    actorUserId: new Types.ObjectId(user.id),
    actorEmployeeId: new Types.ObjectId(user.employeeId),
    actorDisplayName: user.displayName,
    comment: input.comment ?? '',
    days: approved ? day.requestedDays : null,
    decidedAt: now,
  };
  if (final) {
    const added = await creditOvertimeCompOff(
      {
        employeeId: day.employeeId,
        workedDate: day.workDate,
        days: day.requestedDays ?? day.earnedDays,
        reason: `Comp off for working ${formatMinutesAsHours(day.workedMinutes)} on ${day.workDate} (approved by ${user.displayName})`,
        key: compOffKey(day.employeeId, day.workDate),
      },
      { userId: user.id, name: user.displayName },
      now,
    );
    if (!added) {
      throw new HttpError(
        409,
        `Comp off for ${day.workDate} was already given to this person`,
        'COMP_OFF_EXISTS',
      );
    }
  }
  const updated = await OvertimeDay.findOneAndUpdate(
    { _id: day._id, status: 'applied', currentStep: day.currentStep },
    {
      $set: {
        status: approved ? (final ? 'approved' : 'applied') : 'rejected',
        currentStep: approved ? (final ? 3 : 2) : step,
        ...(final ? { grantedDays: day.requestedDays ?? day.earnedDays } : {}),
        ...(approved && !final ? {} : { decidedAt: now }),
      },
      $push: { decisions: decision },
    },
    { returnDocument: 'after' },
  )
    .lean()
    .exec();
  if (!updated)
    throw new HttpError(409, 'The request was already decided', 'REQUEST_ALREADY_DECIDED');
  await Notification.updateMany(
    {
      entityId: day._id,
      kind: 'comp_off_approval_required',
      recipientEmployeeId: decision.actorEmployeeId,
    },
    { $set: { readAt: now } },
  ).exec();
  if (approved && !final) {
    await notify(
      updated.approver2EmployeeIds,
      updated,
      'step2',
      'comp_off_approval_required',
      `Comp off waiting for your approval`,
      `${formatCompOffDays(updated.requestedDays ?? updated.earnedDays)} for ${updated.workDate}, approved at step 1 by ${user.displayName}.`,
      '/comp-off-approvals',
    );
  } else {
    await notify(
      [updated.employeeId],
      updated,
      'outcome',
      'comp_off_decided',
      approved ? 'Comp off approved' : 'Comp off rejected',
      approved
        ? `${formatCompOffDays(updated.grantedDays ?? 0)} for ${updated.workDate} added to your balance.`
        : `For ${updated.workDate}: ${input.comment}`,
      '/catch-up',
    );
  }
  const [dto] = await toDtos([updated]);
  return dto!;
}

// ---------------------------------------------------------------------------
// Admin

async function grantDay(
  day: OvertimeDayDocument,
  days: number,
  actor: Actor & { employeeId?: string | null },
  comment: string,
  now: Date,
  automatic: boolean,
  extra: Record<string, unknown> = {},
): Promise<void> {
  if (days > 0) {
    const added = await creditOvertimeCompOff(
      {
        employeeId: day.employeeId,
        workedDate: day.workDate,
        days,
        reason: `Comp off for working ${formatMinutesAsHours(day.workedMinutes)} on ${day.workDate}${comment ? ` (${comment})` : ''}`,
        key: compOffKey(day.employeeId, day.workDate),
      },
      actor,
      now,
    );
    if (!added) {
      throw new HttpError(
        409,
        'Comp off for this day was already given (Leave policy page)',
        'COMP_OFF_EXISTS',
      );
    }
  }
  const updated = await OvertimeDay.findOneAndUpdate(
    { _id: day._id, status: day.status },
    {
      $set: {
        status: automatic ? 'approved' : 'granted_by_admin',
        autoGranted: automatic,
        grantedDays: days,
        currentStep: 3,
        decidedAt: now,
        ...extra,
      },
      $push: {
        decisions: {
          step: 0,
          decision: 'granted',
          actorUserId: actor.userId ? new Types.ObjectId(actor.userId) : null,
          actorEmployeeId: actor.employeeId ? new Types.ObjectId(actor.employeeId) : null,
          actorDisplayName: actor.name ?? 'Gnomon',
          comment,
          days,
          decidedAt: now,
        },
      },
    },
    { returnDocument: 'after' },
  )
    .lean()
    .exec();
  if (!updated) throw new HttpError(409, 'This day changed meanwhile', 'REQUEST_ALREADY_DECIDED');
  // Any request waiting with approvers is closed.
  await Notification.updateMany(
    { entityId: day._id, kind: 'comp_off_approval_required', readAt: null },
    { $set: { readAt: now } },
  ).exec();
  if (!automatic) {
    await notify(
      [day.employeeId],
      updated,
      `granted-${updated.decisions.length}`,
      'comp_off_decided',
      `${formatCompOffDays(days)} of comp off granted`,
      `For working on ${day.workDate}.${comment ? ` ${comment}` : ''}`,
      '/catch-up',
    );
  }
}

export async function listOvertime(
  user: AuthUser,
  query: OvertimeListQuery,
  now = new Date(),
): Promise<OvertimeListDto> {
  if (query.from > query.to) {
    throw new HttpError(400, 'The start date is after the end date', 'INVALID_RANGE');
  }
  if (Date.parse(query.to) - Date.parse(query.from) > 400 * DAY_MS) {
    throw new HttpError(400, 'Choose a range of at most 400 days', 'RANGE_TOO_LONG');
  }
  const scope = await buildEmployeeScopeFilter(user, ['overtime:read']);
  await refreshOvertimeDays({ from: query.from, to: query.to, employeeFilter: scope, now });

  const employeeFilter: QueryFilter<EmployeeDocument> = { ...scope };
  if (query.department) employeeFilter['hrProfile.departmentName'] = query.department;
  if (query.search) {
    const pattern = new RegExp(query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    employeeFilter.$and = [
      ...((employeeFilter.$and as unknown[]) ?? []),
      { $or: [{ firstName: pattern }, { lastName: pattern }, { employeeCode: pattern }] },
    ] as never;
  }
  const restrictEmployees =
    Object.keys(employeeFilter).length > 0
      ? (await Employee.find(employeeFilter).select({ _id: 1 }).lean().exec()).map((e) => e._id)
      : null;
  const days = await OvertimeDay.find({
    workDate: { $gte: query.from, $lte: query.to },
    ...(query.status ? { status: query.status } : {}),
    ...(restrictEmployees ? { employeeId: { $in: restrictEmployees } } : {}),
  })
    .sort({ workDate: -1 })
    .limit(5_000)
    .lean()
    .exec();
  const [items, settings, departments] = await Promise.all([
    toDtos(days),
    readOvertimeSettings(),
    Employee.distinct('hrProfile.departmentName', { ...scope, status: 'active' }).exec(),
  ]);
  return {
    from: query.from,
    to: query.to,
    items,
    canManage: user.permissions.includes('overtime:manage'),
    adminCanGrantWithoutRequest: settings.adminCanGrantWithoutRequest,
    adminCanChangeAmount: settings.adminCanChangeAmount,
    departments: (departments as Array<string | null>)
      .filter((name): name is string => Boolean(name))
      .sort((left, right) => left.localeCompare(right)),
  };
}

export async function overtimeAdminAction(
  user: AuthUser,
  input: OvertimeAdminActionRequest,
  now = new Date(),
): Promise<OvertimeAdminActionResult> {
  const parsed = OvertimeAdminActionSchema.parse(input);
  const settings = await readOvertimeSettings();
  const scope = await buildEmployeeScopeFilter(user, ['overtime:manage']);
  const days = await OvertimeDay.find({
    _id: { $in: parsed.ids.map((id) => new Types.ObjectId(id)) },
  })
    .lean()
    .exec();
  const inScope = new Set(
    (
      await Employee.find({ ...scope, _id: { $in: days.map((day) => day.employeeId) } })
        .select({ _id: 1, firstName: 1, lastName: 1 })
        .lean()
        .exec()
    ).map((employee) => String(employee._id)),
  );
  const names = new Map(
    (
      await Employee.find({ _id: { $in: days.map((day) => day.employeeId) } })
        .select({ firstName: 1, lastName: 1 })
        .lean()
        .exec()
    ).map((employee) => [String(employee._id), personName(employee)]),
  );
  const actor = { userId: user.id, name: user.displayName, employeeId: user.employeeId };
  const result: OvertimeAdminActionResult = { updated: 0, skipped: [] };
  const skip = (day: OvertimeDayDocument, reason: string) =>
    result.skipped.push({
      id: String(day._id),
      label: `${names.get(String(day.employeeId)) ?? 'Unknown'} · ${day.workDate}`,
      reason,
    });

  for (const day of days) {
    if (!inScope.has(String(day.employeeId))) {
      skip(day, 'Outside the people you manage');
      continue;
    }
    if (String(day.employeeId) === user.employeeId) {
      skip(day, 'You cannot decide your own comp off');
      continue;
    }
    try {
      if (parsed.action === 'reject') {
        if (!['not_requested', 'applied'].includes(day.status)) {
          skip(
            day,
            day.status === 'rejected' ? 'Already rejected' : 'Already granted: adjust it instead',
          );
          continue;
        }
        const updated = await OvertimeDay.findOneAndUpdate(
          { _id: day._id, status: day.status },
          {
            $set: { status: 'rejected', decidedAt: now },
            $push: {
              decisions: {
                step: 0,
                decision: 'rejected',
                actorUserId: new Types.ObjectId(user.id),
                actorEmployeeId: new Types.ObjectId(user.employeeId),
                actorDisplayName: user.displayName,
                comment: parsed.reason,
                days: null,
                decidedAt: now,
              },
            },
          },
          { returnDocument: 'after' },
        )
          .lean()
          .exec();
        if (!updated) {
          skip(day, 'Changed meanwhile');
          continue;
        }
        await Notification.updateMany(
          { entityId: day._id, kind: 'comp_off_approval_required', readAt: null },
          { $set: { readAt: now } },
        ).exec();
        if (day.status === 'applied') {
          await notify(
            [day.employeeId],
            updated,
            `rejected-${updated.decisions.length}`,
            'comp_off_decided',
            'Comp off rejected',
            `For ${day.workDate}: ${parsed.reason}`,
            '/catch-up',
          );
        }
        result.updated += 1;
        continue;
      }

      const suggested = day.requestedDays ?? day.earnedDays;
      const amount = parsed.days ?? suggested;
      if (parsed.action === 'grant') {
        if (day.status === 'approved' || day.status === 'granted_by_admin') {
          skip(day, 'Already granted: adjust it instead');
          continue;
        }
        if (day.status === 'not_requested' && !settings.adminCanGrantWithoutRequest) {
          skip(day, 'Not requested, and admins cannot grant without a request (Overtime settings)');
          continue;
        }
        if (amount !== suggested && !settings.adminCanChangeAmount) {
          skip(day, 'Admins cannot change the amount (Overtime settings)');
          continue;
        }
        if (amount <= 0) {
          skip(day, 'Enter an amount above zero, or reject the day');
          continue;
        }
        await grantDay(day, amount, actor, parsed.reason, now, false);
        result.updated += 1;
        continue;
      }

      // adjust
      if (day.status !== 'approved' && day.status !== 'granted_by_admin') {
        skip(day, 'Not granted yet: grant it instead');
        continue;
      }
      if (!settings.adminCanChangeAmount) {
        skip(day, 'Admins cannot change the amount (Overtime settings)');
        continue;
      }
      const delta = amount - (day.grantedDays ?? 0);
      if (delta === 0) {
        skip(day, 'Already this amount');
        continue;
      }
      const key = `${compOffKey(day.employeeId, day.workDate)}:adjust:${day.decisions.length}`;
      const reason = `Comp off for ${day.workDate} changed from ${formatCompOffDays(day.grantedDays ?? 0)} to ${formatCompOffDays(amount)}${parsed.reason ? ` (${parsed.reason})` : ''}`;
      if (delta > 0) {
        await creditOvertimeCompOff(
          { employeeId: day.employeeId, workedDate: day.workDate, days: delta, reason, key },
          actor,
          now,
        );
      } else {
        await debitOvertimeCompOff(
          { employeeId: day.employeeId, days: -delta, reason, key },
          actor,
          now,
        );
      }
      const updated = await OvertimeDay.findOneAndUpdate(
        { _id: day._id, status: day.status, grantedDays: day.grantedDays },
        {
          $set: { grantedDays: amount, decidedAt: now },
          $push: {
            decisions: {
              step: 0,
              decision: 'adjusted',
              actorUserId: new Types.ObjectId(user.id),
              actorEmployeeId: new Types.ObjectId(user.employeeId),
              actorDisplayName: user.displayName,
              comment: parsed.reason,
              days: amount,
              decidedAt: now,
            },
          },
        },
        { returnDocument: 'after' },
      )
        .lean()
        .exec();
      if (updated) {
        await notify(
          [day.employeeId],
          updated,
          `adjusted-${updated.decisions.length}`,
          'comp_off_decided',
          'Comp off changed',
          reason,
          '/catch-up',
        );
      }
      result.updated += 1;
    } catch (error) {
      skip(day, error instanceof HttpError ? error.message : 'Could not be updated');
    }
  }
  for (const id of parsed.ids) {
    if (!days.some((day) => String(day._id) === id)) {
      result.skipped.push({ id, label: id, reason: 'Not found' });
    }
  }
  recordEvent({
    category: 'leave',
    action: `overtime.${parsed.action}`,
    severity: 'info',
    message: `Overtime: ${parsed.action} on ${result.updated} day(s)`,
    subject: { type: 'overtime', id: parsed.ids[0]!, employeeCode: null, label: parsed.action },
    metadata: { ids: parsed.ids, days: parsed.days ?? null, reason: parsed.reason, result },
  });
  return result;
}

/** Daily job: counts the last week's long days for everyone (and auto-grants when on). */
export async function runDailyOvertime(now = new Date()): Promise<{ days: number }> {
  const today = getWorkDate(now);
  return refreshOvertimeDays({ from: addDays(today, -8), to: addDays(today, -1), now });
}
