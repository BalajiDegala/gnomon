import {
  AttendanceOverrideRequestSchema,
  AttendanceReminderRequestSchema,
  attendanceOverrideLabels,
  getWorkDate,
  type AttendanceDayDto,
  type AttendanceOverrideRequest,
  type AttendanceReminderRequest,
  type AttendanceReminderResult,
  type AuthUser,
} from '@gnomon/shared';
import pino from 'pino';
import { Types } from 'mongoose';

import { HttpError } from '../../middleware/errors.js';
import { AttendanceEvent } from '../attendance/attendance-event.model.js';
import { User } from '../auth/user.model.js';
import { Employee } from '../employees/employee.model.js';
import { assertEmployeeInScope } from '../employees/employee-scope.service.js';
import { LeaveRequest } from '../leaves/leave.model.js';
import { Notification } from '../notifications/notification.model.js';
import { AttendanceOverride } from '../reconciliation/attendance-override.model.js';
import { reconcileDailyTimecard } from '../reconciliation/reconciliation.service.js';
import { RegularisationRequest } from '../regularisations/regularisation.model.js';
import { sendMail } from '../settings/smtp.service.js';
import { recordEvent } from '../system-events/system-event.service.js';
import { WorkSession } from '../timecard/work-session.model.js';
import { buildAttendanceDetails } from './reporting.service.js';

const logger = pino({ name: 'attendance-review' });

function personName(employee: {
  firstName: string;
  lastName: string;
  hrProfile?: { fullName?: string | null } | null;
}) {
  return employee.hrProfile?.fullName || `${employee.firstName} ${employee.lastName}`.trim();
}

function canOverride(user: AuthUser) {
  return user.permissions.includes('attendance:override');
}

function reminderKey(employeeId: string, workDate: string, sentOn: string) {
  return `attendance-reminder:${employeeId}:${workDate}:${sentOn}`;
}

/** Everything about one person's day: punches, sessions, requests and HR corrections. */
export async function getAttendanceDay(
  user: AuthUser,
  employeeId: string,
  workDate: string,
): Promise<AttendanceDayDto> {
  await assertEmployeeInScope(user, employeeId, 'attendance:all:read').catch(async () =>
    assertEmployeeInScope(user, employeeId, 'attendance:team:read'),
  );
  const employee = await Employee.findById(employeeId).lean().exec();
  if (!employee) throw new HttpError(404, 'Employee not found', 'EMPLOYEE_NOT_FOUND');
  const id = employee._id;
  const [details, punches, sessions, leave, regularisations, overrides, reminder] =
    await Promise.all([
      buildAttendanceDetails(user, { dateFrom: workDate, dateTo: workDate, includeInactive: true }),
      AttendanceEvent.find({ employeeId: id, workDate, removedAt: null })
        .select({ source: 1, eventType: 1, occurredAt: 1 })
        .sort({ occurredAt: 1 })
        .lean()
        .exec(),
      WorkSession.find({ employeeId: id, workDate })
        .select({ startedAt: 1, stoppedAt: 1, status: 1, workMode: 1 })
        .sort({ startedAt: 1 })
        .lean()
        .exec(),
      LeaveRequest.find({ employeeId: id, workingDates: workDate })
        .select({ leaveType: 1, dayPart: 1, status: 1 })
        .lean()
        .exec(),
      RegularisationRequest.find({ employeeId: id, workDate })
        .select({ status: 1, requestedStart: 1, requestedEnd: 1, reason: 1 })
        .sort({ submittedAt: -1 })
        .lean()
        .exec(),
      AttendanceOverride.find({ employeeId: id, workDate }).sort({ createdAt: -1 }).lean().exec(),
      Notification.findOne({
        kind: 'attendance_reminder',
        recipientEmployeeId: id,
        dedupeKey: new RegExp(`^attendance-reminder:${String(id)}:${workDate}:`),
      })
        .sort({ createdAt: -1 })
        .select({ createdAt: 1 })
        .lean()
        .exec(),
    ]);
  const active = overrides.find((override) => override.active) ?? null;
  return {
    employee: {
      id: String(id),
      employeeCode: employee.employeeCode,
      displayName: personName(employee),
      departmentName: employee.hrProfile?.departmentName || null,
    },
    workDate,
    row: details.rows.find((row) => row.employeeId === String(id)) ?? null,
    punches: punches.map((punch) => ({
      source: punch.source,
      eventType: punch.eventType,
      occurredAt: punch.occurredAt.toISOString(),
    })),
    sessions: sessions.map((session) => ({
      startedAt: session.startedAt.toISOString(),
      stoppedAt: session.stoppedAt ? session.stoppedAt.toISOString() : null,
      status: session.status,
      workMode: session.workMode ?? null,
    })),
    leave: leave.map((request) => ({
      id: String(request._id),
      leaveType: request.leaveType,
      dayPart: request.dayPart,
      status: request.status,
    })),
    regularisations: regularisations.map((request) => ({
      id: String(request._id),
      status: request.status,
      requestedStart: request.requestedStart ? request.requestedStart.toISOString() : null,
      requestedEnd: request.requestedEnd ? request.requestedEnd.toISOString() : null,
      reason: request.reason,
    })),
    override: active
      ? {
          status: active.status,
          reason: active.reason,
          byName: active.byName,
          at: active.updatedAt.toISOString(),
        }
      : null,
    overrideHistory: overrides.flatMap((override) => [
      ...(override.clearedAt
        ? [
            {
              status: 'cleared' as const,
              reason: override.clearedReason ?? '',
              byName: override.clearedByName ?? '',
              at: override.clearedAt.toISOString(),
            },
          ]
        : []),
      {
        status: override.status,
        reason: override.reason,
        byName: override.byName,
        at: override.createdAt.toISOString(),
      },
    ]),
    lastReminderAt: reminder?.createdAt ? reminder.createdAt.toISOString() : null,
    canOverride: canOverride(user),
  };
}

/**
 * HR marks a day present, half day or LOP (with a reason), or clears the
 * correction. The day is re-calculated straight away.
 */
export async function overrideAttendanceDay(
  user: AuthUser,
  input: AttendanceOverrideRequest,
): Promise<AttendanceDayDto> {
  const value = AttendanceOverrideRequestSchema.parse(input);
  if (!canOverride(user)) {
    throw new HttpError(403, 'You cannot correct attendance', 'FORBIDDEN');
  }
  await assertEmployeeInScope(user, value.employeeId, 'attendance:override');
  if (value.workDate > getWorkDate(new Date())) {
    throw new HttpError(400, 'A future day cannot be corrected', 'FUTURE_WORK_DATE');
  }
  if (value.employeeId === user.employeeId) {
    throw new HttpError(403, 'You cannot correct your own attendance', 'SELF_OVERRIDE');
  }
  const employeeId = new Types.ObjectId(value.employeeId);
  const current = await AttendanceOverride.findOne({
    employeeId,
    workDate: value.workDate,
    active: true,
  }).exec();
  if (current) {
    current.active = false;
    current.clearedReason = value.reason;
    current.clearedByName = user.displayName;
    current.clearedAt = new Date();
    await current.save();
  } else if (value.status === 'clear') {
    throw new HttpError(404, 'This day has no correction to clear', 'NO_OVERRIDE');
  }
  if (value.status !== 'clear') {
    await AttendanceOverride.create({
      employeeId,
      workDate: value.workDate,
      status: value.status,
      reason: value.reason,
      byUserId: new Types.ObjectId(user.id),
      byName: user.displayName,
      active: true,
    });
  }
  await reconcileDailyTimecard(value.employeeId, value.workDate);
  recordEvent({
    category: 'timecard',
    action: value.status === 'clear' ? 'attendance.override_cleared' : 'attendance.override_set',
    severity: 'info',
    outcome: 'success',
    message:
      value.status === 'clear'
        ? `${user.displayName} cleared the correction of ${value.workDate}`
        : `${user.displayName} marked ${value.workDate} as ${attendanceOverrideLabels[value.status]}`,
    metadata: {
      employeeId: value.employeeId,
      workDate: value.workDate,
      status: value.status,
      reason: value.reason,
    },
  });
  return getAttendanceDay(user, value.employeeId, value.workDate);
}

/**
 * Asks people to explain days in Catch-up: one notification (and email) per
 * person listing their days. A day is reminded at most once a day.
 */
export async function sendAttendanceReminders(
  user: AuthUser,
  input: AttendanceReminderRequest,
): Promise<AttendanceReminderResult> {
  const value = AttendanceReminderRequestSchema.parse(input);
  if (!canOverride(user)) {
    throw new HttpError(403, 'You cannot send attendance reminders', 'FORBIDDEN');
  }
  const today = getWorkDate(new Date());
  const byEmployee = new Map<string, Set<string>>();
  for (const item of value.items) {
    if (item.workDate >= today) continue;
    const days = byEmployee.get(item.employeeId) ?? new Set<string>();
    days.add(item.workDate);
    byEmployee.set(item.employeeId, days);
  }
  const result: AttendanceReminderResult = {
    people: 0,
    days: 0,
    emailed: 0,
    skipped: value.items.length - [...byEmployee.values()].reduce((n, d) => n + d.size, 0),
  };
  for (const [employeeId, dates] of byEmployee) {
    try {
      await assertEmployeeInScope(user, employeeId, 'attendance:override');
    } catch {
      result.skipped += dates.size;
      continue;
    }
    const employee = await Employee.findById(employeeId).lean().exec();
    if (!employee || employee.status !== 'active') {
      result.skipped += dates.size;
      continue;
    }
    const already = new Set(
      (
        await Notification.find({
          dedupeKey: { $in: [...dates].map((date) => reminderKey(employeeId, date, today)) },
        })
          .select({ dedupeKey: 1 })
          .lean()
          .exec()
      ).map((notice) => notice.dedupeKey),
    );
    const fresh = [...dates].filter((date) => !already.has(reminderKey(employeeId, date, today)));
    result.skipped += dates.size - fresh.length;
    if (fresh.length === 0) continue;
    fresh.sort();
    const list = fresh.join(', ');
    const title =
      fresh.length === 1
        ? `Please explain your attendance on ${fresh[0]}`
        : `Please explain your attendance on ${fresh.length} days`;
    const message = `${user.displayName} asks you to explain ${list} in Catch-up (apply for leave or a regularisation).${value.note ? ` Note: ${value.note}` : ''}`;
    await Notification.insertMany(
      fresh.map((date, index) => ({
        recipientEmployeeId: employee._id,
        kind: 'attendance_reminder',
        entityType: 'attendance',
        entityId: employee._id,
        dedupeKey: reminderKey(employeeId, date, today),
        title: title.slice(0, 160),
        message: message.slice(0, 500),
        href: '/catch-up',
        // One visible notification per person; the others only record the reminder.
        readAt: index === 0 ? null : new Date(),
      })),
      { ordered: false },
    ).catch(() => undefined);
    result.people += 1;
    result.days += fresh.length;
    const account = await User.findOne({ employeeId: employee._id, status: 'active' })
      .select({ email: 1 })
      .lean()
      .exec();
    const address = employee.hrProfile?.mailId || account?.email || employee.email;
    if (address && !address.endsWith('.invalid')) {
      const sent = await sendMail({
        to: [address],
        subject: `Gnomon: ${title}`,
        text: `Hello ${personName(employee)},\n\n${message}\n\nOpen Gnomon → Catch-up to answer.`,
      }).catch((error: unknown) => {
        logger.warn({ error }, 'Attendance reminder email failed');
        return { sent: false as const, reason: 'error' };
      });
      if (sent.sent) result.emailed += 1;
    }
  }
  recordEvent({
    category: 'timecard',
    action: 'attendance.reminders_sent',
    severity: 'info',
    outcome: 'success',
    message: `${user.displayName} reminded ${result.people} people about ${result.days} days`,
    metadata: { ...result },
  });
  return result;
}
