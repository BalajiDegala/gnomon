import {
  type AuthUser,
  defaultWorkdayPolicy,
  getWorkDate,
  type LeaveType,
  type WorkforceCounts,
  type WorkforcePerson,
  type WorkforceToday,
  type WorkMode,
} from '@gnomon/shared';
import type { Types } from 'mongoose';

import { AttendanceEvent } from '../attendance/attendance-event.model.js';
import { isLopCounted } from '../employees/attendance-counting.service.js';
import { Employee } from '../employees/employee.model.js';
import { buildEmployeeScopeFilter } from '../employees/employee-scope.service.js';
import { ImportBatch } from '../imports/import-batch.model.js';
import { LeaveRequest } from '../leaves/leave.model.js';
import { DailyTimecard } from '../reconciliation/daily-timecard.model.js';
import { isWorkingDay } from '../reconciliation/reconciliation.service.js';
import {
  attendanceReportDepartment,
  attendanceReportEmployees,
} from '../reporting/attendance-report-identity.js';
import { completeWorkContext } from '../reporting/reporting.service.js';
import { Shift } from '../shifts/shift.model.js';
import { STANDARD_SHIFT } from '../shifts/shift.service.js';
import { WorkSession } from '../timecard/work-session.model.js';

/** Same grace as Attendance details: up to 15 minutes after the start is on time. */
export const LATE_GRACE_MINUTES = 15;
const WORKFORCE_PERMISSIONS = [
  'attendance:all:read',
  'attendance:team:read',
  'audit:read',
] as const;

const leaveTypeNames: Record<LeaveType, string> = {
  casual: 'Casual',
  earned: 'Earned',
  comp_off: 'Comp off',
  unpaid: 'Unpaid',
};
const dayPartNames = { full_day: '', first_half: ' · first half', second_half: ' · second half' };

/** India clock time on a work date, as an instant. */
function indiaAt(workDate: string, minutes: number): Date {
  return new Date(new Date(`${workDate}T00:00:00+05:30`).getTime() + minutes * 60_000);
}
const earliest = (values: Array<Date | null | undefined>) =>
  values.reduce<Date | null>(
    (best, value) => (value && (!best || value < best) ? value : best),
    null,
  );
const latest = (values: Array<Date | null | undefined>) =>
  values.reduce<Date | null>(
    (best, value) => (value && (!best || value > best) ? value : best),
    null,
  );

async function sourceFreshness(source: 'biometric' | 'access_card') {
  const [lastDay, lastImport] = await Promise.all([
    AttendanceEvent.findOne({ source, removedAt: null })
      .sort({ workDate: -1 })
      .select({ workDate: 1 })
      .lean()
      .exec(),
    ImportBatch.findOne({ source, status: { $ne: 'deleted' }, removedAt: null })
      .sort({ createdAt: -1 })
      .select({ createdAt: 1 })
      .lean()
      .exec(),
  ]);
  const lastEvent = lastDay
    ? await AttendanceEvent.findOne({ source, workDate: lastDay.workDate, removedAt: null })
        .sort({ occurredAt: -1 })
        .select({ occurredAt: 1 })
        .lean()
        .exec()
    : null;
  return {
    latestEventAt: lastEvent?.occurredAt.toISOString() ?? null,
    latestImportAt: lastImport?.createdAt.toISOString() ?? null,
  };
}

const emptyCounts = (): WorkforceCounts => ({
  expected: 0,
  office: 0,
  home: 0,
  leave: 0,
  notIn: 0,
  late: 0,
  off: 0,
});

function addTo(counts: WorkforceCounts, person: WorkforcePerson) {
  if (person.state === 'off') {
    counts.off += 1;
    return;
  }
  counts.expected += 1;
  if (person.state === 'office') counts.office += 1;
  if (person.state === 'home') counts.home += 1;
  if (person.state === 'leave') counts.leave += 1;
  if (person.state === 'not_in') counts.notIn += 1;
  if (person.late) counts.late += 1;
}

/**
 * Where everyone being counted is on one day (default today): in the office,
 * at home, on leave or not in yet, with late arrivals, by department. Only
 * people the user may see; door profiles count for the person they belong to.
 */
export async function buildWorkforceToday(
  user: AuthUser,
  input: { date?: string },
  now = new Date(),
): Promise<WorkforceToday> {
  const today = getWorkDate(now);
  const workDate = input.date && input.date <= today ? input.date : today;
  const scope = await buildEmployeeScopeFilter(user, [...WORKFORCE_PERMISSIONS]);
  const employees = await Employee.find({ $and: [scope, { profileSource: { $ne: 'system' } }] })
    .select({
      employeeCode: 1,
      firstName: 1,
      lastName: 1,
      status: 1,
      profileSource: 1,
      hrProfile: 1,
      biometricProfile: 1,
      attendanceIdentity: 1,
      attendanceCounting: 1,
      deactivatedOn: 1,
    })
    .lean()
    .exec();
  const masterOf = attendanceReportEmployees(employees);
  const roster = employees.filter(
    (employee) =>
      employee.status === 'active' &&
      employee.profileSource !== 'door_workbook' &&
      masterOf.get(String(employee._id)) === employee &&
      isLopCounted(employee, workDate),
  );
  const rosterIds = new Set(roster.map((employee) => String(employee._id)));
  const allIds = employees
    .filter((employee) => rosterIds.has(String(masterOf.get(String(employee._id))?._id)))
    .map((employee) => employee._id as Types.ObjectId);

  const [timecards, sessions, leaves, savedDefaultShift, biometric, accessCard] = await Promise.all(
    [
      DailyTimecard.find({ employeeId: { $in: allIds }, workDate })
        .select({
          employeeId: 1,
          calculated: 1,
          finalisation: 1,
          sourceSummary: 1,
          window: 1,
          workContext: 1,
        })
        .lean()
        .exec(),
      WorkSession.find({ employeeId: { $in: allIds }, workDate })
        .select({ employeeId: 1, status: 1, workMode: 1, startedAt: 1 })
        .lean()
        .exec(),
      LeaveRequest.find({ employeeId: { $in: allIds }, status: 'approved', workingDates: workDate })
        .select({ employeeId: 1, leaveType: 1, dayPart: 1 })
        .lean()
        .exec(),
      Shift.findOne({ isDefault: true })
        .select({ name: 1, startTime: 1, endTime: 1 })
        .lean()
        .exec(),
      sourceFreshness('biometric'),
      sourceFreshness('access_card'),
    ],
  );
  const defaultShift = savedDefaultShift
    ? {
        id: String(savedDefaultShift._id),
        name: savedDefaultShift.name,
        startTime: savedDefaultShift.startTime,
        endTime: savedDefaultShift.endTime,
      }
    : { id: null, ...STANDARD_SHIFT };

  const master = (employeeId: unknown) =>
    String(masterOf.get(String(employeeId))?._id ?? employeeId);
  const cardsByPerson = new Map<string, typeof timecards>();
  for (const timecard of timecards) {
    const key = master(timecard.employeeId);
    cardsByPerson.set(key, [...(cardsByPerson.get(key) ?? []), timecard]);
  }
  const sessionsByPerson = new Map<string, typeof sessions>();
  for (const session of sessions) {
    const key = master(session.employeeId);
    sessionsByPerson.set(key, [...(sessionsByPerson.get(key) ?? []), session]);
  }
  const leaveByPerson = new Map(leaves.map((leave) => [master(leave.employeeId), leave]));
  const calendarWorkingDay = isWorkingDay(workDate);

  const people: WorkforcePerson[] = roster.map((employee) => {
    const id = String(employee._id);
    const cards = cardsByPerson.get(id) ?? [];
    const own = cards.find((card) => String(card.employeeId) === id) ?? cards[0];
    const daySessions = sessionsByPerson.get(id) ?? [];
    const leave = leaveByPerson.get(id);
    const officeEvidence = cards.some(
      (card) =>
        (card.sourceSummary?.biometric?.eventCount ?? 0) > 0 ||
        (card.sourceSummary?.accessCard?.eventCount ?? 0) > 0,
    );
    const homeEvidence = daySessions.some((session) => session.workMode === 'home');
    const anySession = daySessions.length > 0;
    const status = own?.calculated?.status ?? null;
    const offDay = status === 'weekend' || status === 'holiday' || (!own && !calendarWorkingDay);
    const fullLeave = (leave && leave.dayPart === 'full_day') || status === 'leave';
    const expectedStart =
      own?.window?.expectedStart ?? indiaAt(workDate, defaultWorkdayPolicy.expectedStartMinutes);
    const expectedEnd =
      own?.window?.expectedEnd ?? indiaAt(workDate, defaultWorkdayPolicy.expectedEndMinutes);
    const firstIn =
      earliest(
        cards.flatMap((card) => [
          card.sourceSummary?.biometric?.firstAt,
          card.sourceSummary?.accessCard?.firstAt,
          card.sourceSummary?.website?.firstAt,
        ]),
      ) ?? earliest(daySessions.map((session) => session.startedAt));
    const lastOut = latest(
      cards.flatMap((card) => [
        card.sourceSummary?.biometric?.lastAt,
        card.sourceSummary?.accessCard?.lastAt,
        card.sourceSummary?.website?.lastAt,
      ]),
    );
    const { workContext } = completeWorkContext(
      {
        shiftId: own?.workContext?.shiftId ? String(own.workContext.shiftId) : null,
        shiftName: own?.workContext?.shiftName ?? null,
        shiftStartTime: own?.workContext?.shiftStartTime ?? null,
        shiftEndTime: own?.workContext?.shiftEndTime ?? null,
        workMode: own?.workContext?.workMode ?? null,
        workModes: [
          ...new Set(
            daySessions.flatMap((session) =>
              session.workMode ? [session.workMode as WorkMode] : [],
            ),
          ),
        ],
      },
      {
        status: status ?? (offDay ? 'weekend' : 'absent'),
        officeEvidence,
        expectedStart,
        expectedEnd,
      },
      defaultShift,
    );
    // An HR correction wins, as on Attendance details: corrected to LOP is not in;
    // corrected to present or half day counts as in (the correction has no mode).
    const corrected = own?.finalisation?.finalSource === 'hr_override';
    const correctedIn = corrected && (status === 'present' || status === 'partial');
    // Door punches, or a website timecard started in office mode, mean in the office.
    const state: WorkforcePerson['state'] =
      corrected && status === 'absent'
        ? 'not_in'
        : officeEvidence || (anySession && !homeEvidence)
          ? 'office'
          : homeEvidence
            ? 'home'
            : correctedIn
              ? 'office'
              : fullLeave
                ? 'leave'
                : offDay
                  ? 'off'
                  : 'not_in';
    const lateMinutes =
      firstIn && (state === 'office' || state === 'home')
        ? Math.max(0, Math.round((firstIn.getTime() - expectedStart.getTime()) / 60_000))
        : 0;
    return {
      employeeId: id,
      employeeCode: employee.employeeCode,
      name: employee.hrProfile?.fullName ?? `${employee.firstName} ${employee.lastName}`.trim(),
      departmentName: attendanceReportDepartment(employee),
      state,
      // Coming in after a first-half leave is not late.
      late: lateMinutes > LATE_GRACE_MINUTES && leave?.dayPart !== 'first_half' && !offDay,
      lateMinutes,
      firstIn: firstIn?.toISOString() ?? null,
      lastOut: lastOut?.toISOString() ?? null,
      timecardRunning: daySessions.some((session) => session.status === 'running'),
      workModes: state === 'office' || state === 'home' ? workContext.workModes : [],
      shiftName: offDay && state === 'off' ? null : workContext.shiftName,
      shiftStartTime: offDay && state === 'off' ? null : workContext.shiftStartTime,
      shiftEndTime: offDay && state === 'off' ? null : workContext.shiftEndTime,
      leaveLabel: leave ? `${leaveTypeNames[leave.leaveType]}${dayPartNames[leave.dayPart]}` : null,
    };
  });

  const counts = emptyCounts();
  const byDepartment = new Map<string, WorkforceCounts & { departmentName: string | null }>();
  for (const person of people) {
    addTo(counts, person);
    const key = person.departmentName ?? '';
    if (!byDepartment.has(key)) {
      byDepartment.set(key, { departmentName: person.departmentName, ...emptyCounts() });
    }
    addTo(byDepartment.get(key)!, person);
  }
  return {
    workDate,
    isToday: workDate === today,
    workingDay: calendarWorkingDay,
    checkedAt: now.toISOString(),
    graceMinutes: LATE_GRACE_MINUTES,
    freshness: { biometric, accessCard },
    counts,
    departments: [...byDepartment.values()].sort(
      (left, right) =>
        right.expected - left.expected ||
        (left.departmentName ?? '~').localeCompare(right.departmentName ?? '~'),
    ),
    people: people.sort((left, right) => left.name.localeCompare(right.name)),
  };
}
