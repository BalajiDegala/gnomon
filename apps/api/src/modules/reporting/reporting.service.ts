import {
  getWorkDate,
  type AttendanceDetailsDto,
  type AttendanceDetailsQuery,
  type AuthUser,
  type WorkforceReportDto,
  type WorkforceReportQuery,
} from '@gnomon/shared';
import type { InferSchemaType, QueryFilter, Types } from 'mongoose';

import { HttpError } from '../../middleware/errors.js';
import { Employee } from '../employees/employee.model.js';
import { buildEmployeeScopeFilter } from '../employees/employee-scope.service.js';
import { LeaveRequest } from '../leaves/leave.model.js';
import { DailyTimecard } from '../reconciliation/daily-timecard.model.js';
import { RegularisationRequest } from '../regularisations/regularisation.model.js';
import { Show } from '../shows/show.model.js';
import { TimeEntry } from '../timesheets/time-entry.model.js';
import {
  attendanceReportDepartment,
  attendanceReportEmployees,
} from './attendance-report-identity.js';
import { isDefaultLopRow, isLopCounted } from '../employees/attendance-counting.service.js';
import { Location } from '../employees/location.model.js';
import { AttendanceOverride } from '../reconciliation/attendance-override.model.js';
import { Shift } from '../shifts/shift.model.js';
import { STANDARD_SHIFT } from '../shifts/shift.service.js';

const REPORT_PERMISSIONS = ['attendance:all:read', 'attendance:team:read', 'audit:read'] as const;

const indiaClock = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'Asia/Kolkata',
});

/** "09:00" India time of an instant. */
function indiaTimeOfDay(instant: Date | null | undefined): string | null {
  return instant ? indiaClock.format(instant) : null;
}

type WorkContextRow = AttendanceDetailsDto['rows'][number]['workContext'];
type WorkContextSourceRow = NonNullable<AttendanceDetailsDto['rows'][number]['workContextSource']>;

/**
 * Shift and work mode for a day. Only website-timecard sessions record a
 * chosen shift and mode, so office days known only from door punches would
 * show neither: they get the default shift the day was calculated with, and
 * office as the mode (office then home when home sessions follow punches).
 */
export function completeWorkContext(
  context: WorkContextRow,
  day: {
    status: string;
    officeEvidence: boolean;
    expectedStart: Date | null | undefined;
    expectedEnd: Date | null | undefined;
  },
  defaultShift: { id: string | null; name: string; startTime: string; endTime: string },
): { workContext: WorkContextRow; workContextSource: WorkContextSourceRow } {
  const workContext = { ...context, workModes: [...context.workModes] };
  const source: WorkContextSourceRow = {
    shift: context.shiftName ? 'chosen' : null,
    mode: context.workModes.length ? 'chosen' : null,
  };
  const workingDay = !['weekend', 'holiday', 'leave'].includes(day.status);
  if (!context.shiftName && (workingDay || day.officeEvidence)) {
    const start = indiaTimeOfDay(day.expectedStart) ?? defaultShift.startTime;
    const end = indiaTimeOfDay(day.expectedEnd) ?? defaultShift.endTime;
    const sameHours = start === defaultShift.startTime && end === defaultShift.endTime;
    workContext.shiftId = sameHours ? defaultShift.id : null;
    workContext.shiftName = sameHours ? defaultShift.name : 'Standard hours';
    workContext.shiftStartTime = start;
    workContext.shiftEndTime = end;
    source.shift = 'default';
  }
  if (day.officeEvidence && !workContext.workModes.includes('office')) {
    // Door punches put the person in the office; any home sessions came after.
    workContext.workModes.unshift('office');
    workContext.workMode = 'office';
    source.mode = context.workModes.length ? 'mixed' : 'punches';
  }
  return { workContext, workContextSource: source };
}

// Reconciliation keeps empty daily summaries after imports are removed (and can
// create them just by viewing a date). Empty summaries are only shown when they
// are LOP ('absent') working days: every active employee gets one of those at
// the start of each working day until evidence arrives. Apply the same rule to
// rows, counts and month discovery in both reports.
const recordedAttendanceFilter: QueryFilter<InferSchemaType<typeof DailyTimecard.schema>> = {
  $or: [
    { 'calculated.status': 'absent' },
    { 'sourceSummary.biometric.eventCount': { $gt: 0 } },
    { 'sourceSummary.accessCard.eventCount': { $gt: 0 } },
    { 'sourceSummary.website.sessionCount': { $gt: 0 } },
    { 'sourceSummary.showEntries.entryCount': { $gt: 0 } },
    { regularisationStatus: { $in: ['pending', 'approved', 'rejected'] } },
    {
      'finalisation.finalSource': {
        $in: ['regularised', 'approved_leave', 'holiday', 'hr_override'],
      },
    },
  ],
};

export function assertReportDateRange(input: WorkforceReportQuery): void {
  const from = Date.parse(`${input.dateFrom}T00:00:00.000Z`);
  const to = Date.parse(`${input.dateTo}T00:00:00.000Z`);
  const inclusiveDays = Math.floor((to - from) / 86_400_000) + 1;
  if (inclusiveDays > 92) {
    throw new HttpError(400, 'Reports are limited to 92 days at a time', 'REPORT_RANGE_TOO_LARGE');
  }
}

export async function buildWorkforceReport(
  user: AuthUser,
  input: WorkforceReportQuery,
): Promise<WorkforceReportDto> {
  assertReportDateRange(input);
  const scope = await buildEmployeeScopeFilter(user, [...REPORT_PERMISSIONS]);
  const employees = await Employee.find({
    // Attendance imports can provision profiles without a login account. They
    // still belong in attendance/workforce reports; only the system account is
    // excluded from the employee-facing report population.
    $and: [scope, { profileSource: { $ne: 'system' } }],
  })
    .select({
      employeeCode: 1,
      firstName: 1,
      lastName: 1,
      status: 1,
      attendanceCounting: 1,
      deactivatedOn: 1,
    })
    .lean()
    .exec();
  const employeeIds = employees.map((employee) => employee._id);
  const employeeById = new Map(employees.map((employee) => [String(employee._id), employee]));
  const dateFilter = { $gte: input.dateFrom, $lte: input.dateTo };

  const [timecards, leaveRequests, regularisations, timeEntries] = await Promise.all([
    DailyTimecard.find({
      ...recordedAttendanceFilter,
      employeeId: { $in: employeeIds },
      workDate: dateFilter,
    })
      .sort({ workDate: -1 })
      .lean()
      .exec(),
    LeaveRequest.find({
      employeeId: { $in: employeeIds },
      startDate: { $lte: input.dateTo },
      endDate: { $gte: input.dateFrom },
    })
      .sort({ startDate: -1, submittedAt: -1 })
      .lean()
      .exec(),
    RegularisationRequest.find({ employeeId: { $in: employeeIds }, workDate: dateFilter })
      .sort({ workDate: -1, submittedAt: -1 })
      .lean()
      .exec(),
    TimeEntry.find({ employeeId: { $in: employeeIds }, workDate: dateFilter })
      .sort({ workDate: -1, createdAt: -1 })
      .lean()
      .exec(),
  ]);

  const shows = await Show.find({ _id: { $in: timeEntries.map((entry) => entry.showId) } })
    .select({ code: 1, name: 1 })
    .lean()
    .exec();
  const showById = new Map(shows.map((show) => [String(show._id), show]));
  const employeeDetails = (employeeId: unknown) => {
    const employee = employeeById.get(String(employeeId));
    return {
      employeeId: String(employeeId),
      employeeCode: employee?.employeeCode ?? 'UNKNOWN',
      employeeDisplayName: employee
        ? `${employee.firstName} ${employee.lastName}`.trim()
        : 'Unknown employee',
    };
  };

  const attendance: WorkforceReportDto['attendance'] = timecards
    .filter(
      (timecard) =>
        !isDefaultLopRow(timecard) ||
        isLopCounted(employeeById.get(String(timecard.employeeId)), timecard.workDate),
    )
    .map((timecard) => {
      const calculated = timecard.calculated;
      return {
        id: String(timecard._id),
        ...employeeDetails(timecard.employeeId),
        workDate: timecard.workDate,
        status: calculated?.status ?? 'absent',
        primarySource: calculated?.primarySource ?? 'none',
        payableMinutes: calculated?.payableMinutes ?? 0,
        requiredMinutes: calculated?.requiredMinutes ?? 540,
        differenceMinutes: calculated?.differenceMinutes ?? -540,
        requiresReview: calculated?.requiresReview ?? true,
        anomalies: calculated?.anomalies ?? [],
        finalSource: timecard.finalisation?.finalSource ?? 'calculated',
      };
    });
  const leave: WorkforceReportDto['leave'] = leaveRequests.map((request) => ({
    id: String(request._id),
    ...employeeDetails(request.employeeId),
    leaveType: request.leaveType,
    startDate: request.startDate,
    endDate: request.endDate,
    dayPart: request.dayPart,
    requestedDays: request.requestedDays,
    status: request.status,
    submittedAt: request.submittedAt.toISOString(),
  }));
  const regularisationRows: WorkforceReportDto['regularisations'] = regularisations.map(
    (request) => ({
      id: String(request._id),
      ...employeeDetails(request.employeeId),
      workDate: request.workDate,
      source: request.source,
      missingEvent: request.missingEvent,
      requestedMinutes: request.requestedMinutes,
      status: request.status,
      submittedAt: request.submittedAt.toISOString(),
    }),
  );
  const timesheets: WorkforceReportDto['timesheets'] = timeEntries.map((entry) => {
    const show = showById.get(String(entry.showId));
    return {
      id: String(entry._id),
      ...employeeDetails(entry.employeeId),
      workDate: entry.workDate,
      showCode: show?.code ?? 'UNKNOWN',
      showName: show?.name ?? 'Unknown show',
      durationMinutes: entry.durationMinutes,
      percentage: entry.percentage ?? 100,
      comment: entry.comment,
    };
  });

  const pendingApprovals =
    leave.filter((row) => row.status === 'pending_manager' || row.status === 'pending_hr').length +
    regularisationRows.filter(
      (row) => row.status === 'pending_manager' || row.status === 'pending_hr',
    ).length;

  return {
    dateFrom: input.dateFrom,
    dateTo: input.dateTo,
    generatedAt: new Date().toISOString(),
    summary: {
      scopedEmployees: employees.filter((employee) => employee.status === 'active').length,
      attendanceRecords: attendance.length,
      presentDays: attendance.filter((row) => row.status === 'present').length,
      exceptionDays: attendance.filter((row) => row.requiresReview).length,
      payableMinutes: attendance.reduce((total, row) => total + row.payableMinutes, 0),
      approvedLeaveDays: leaveRequests
        .filter((request) => request.status === 'approved')
        .reduce(
          (total, request) =>
            total +
            request.workingDates.filter((date) => date >= input.dateFrom && date <= input.dateTo)
              .length *
              (request.dayPart === 'full_day' ? 1 : 0.5),
          0,
        ),
      pendingApprovals,
      timesheetMinutes: timesheets.reduce((total, row) => total + row.durationMinutes, 0),
    },
    attendance,
    leave,
    regularisations: regularisationRows,
    timesheets,
  };
}

function isoInstant(value: unknown): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export async function buildAttendanceDetails(
  user: AuthUser,
  input: {
    month?: AttendanceDetailsQuery['month'];
    dateFrom?: string;
    dateTo?: string;
    includeInactive?: boolean;
  },
): Promise<AttendanceDetailsDto> {
  const scope = await buildEmployeeScopeFilter(user, [...REPORT_PERMISSIONS]);
  const employees = await Employee.find({
    // Attendance imports can provision profiles without a login account. They
    // still belong in attendance/workforce reports; only the system account is
    // excluded from the employee-facing report population.
    $and: [scope, { profileSource: { $ne: 'system' } }],
  })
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
      employmentType: 1,
      locationId: 1,
      reportingManagerId: 1,
      createdAt: 1,
    })
    .sort({ firstName: 1, lastName: 1, employeeCode: 1 })
    .lean()
    .exec();
  const employeeIds = employees.map((employee) => employee._id);
  // Resolve identity across the scoped directory, including employees with no
  // timecard in this month. Card-only dates must keep the same HR department.
  const employeeById = attendanceReportEmployees(employees);
  const latestTimecard = await DailyTimecard.findOne({
    ...recordedAttendanceFilter,
    employeeId: { $in: employeeIds },
  })
    .select({ workDate: 1 })
    .sort({ workDate: -1 })
    .lean()
    .exec();
  const recordedMonths = await DailyTimecard.aggregate<{
    month: string;
    attendanceDays: number;
    employeeCount: number;
    biometricDays: number;
    biometricEvents: number;
    accessCardDays: number;
    accessCardEvents: number;
    websiteDays: number;
    websiteSessions: number;
    timesheetDays: number;
    timesheetEntries: number;
  }>([
    { $match: { ...recordedAttendanceFilter, employeeId: { $in: employeeIds } } },
    {
      $group: {
        _id: { $substrBytes: ['$workDate', 0, 7] },
        attendanceDays: { $sum: 1 },
        employees: { $addToSet: '$employeeId' },
        biometricDays: {
          $sum: { $cond: [{ $gt: ['$sourceSummary.biometric.eventCount', 0] }, 1, 0] },
        },
        biometricEvents: { $sum: { $ifNull: ['$sourceSummary.biometric.eventCount', 0] } },
        accessCardDays: {
          $sum: { $cond: [{ $gt: ['$sourceSummary.accessCard.eventCount', 0] }, 1, 0] },
        },
        accessCardEvents: { $sum: { $ifNull: ['$sourceSummary.accessCard.eventCount', 0] } },
        websiteDays: {
          $sum: { $cond: [{ $gt: ['$sourceSummary.website.sessionCount', 0] }, 1, 0] },
        },
        websiteSessions: { $sum: { $ifNull: ['$sourceSummary.website.sessionCount', 0] } },
        timesheetDays: {
          $sum: { $cond: [{ $gt: ['$sourceSummary.showEntries.entryCount', 0] }, 1, 0] },
        },
        timesheetEntries: { $sum: { $ifNull: ['$sourceSummary.showEntries.entryCount', 0] } },
      },
    },
    {
      $project: {
        _id: 0,
        month: '$_id',
        attendanceDays: 1,
        employeeCount: { $size: '$employees' },
        biometricDays: 1,
        biometricEvents: 1,
        accessCardDays: 1,
        accessCardEvents: 1,
        websiteDays: 1,
        websiteSessions: 1,
        timesheetDays: 1,
        timesheetEntries: 1,
      },
    },
    { $sort: { month: -1 } },
  ]).exec();
  const widestCoverageMonth = [...recordedMonths].sort(
    (left, right) =>
      right.employeeCount - left.employeeCount ||
      right.attendanceDays - left.attendanceDays ||
      right.month.localeCompare(left.month),
  )[0];
  const latestRecordedMonth = latestTimecard?.workDate.slice(0, 7) ?? null;
  const month =
    (input.dateFrom ? input.dateFrom.slice(0, 7) : undefined) ??
    input.month ??
    widestCoverageMonth?.month ??
    latestRecordedMonth ??
    getWorkDate(new Date()).slice(0, 7);
  const monthStart = input.dateFrom ?? `${month}-01`;
  const monthEnd =
    input.dateTo ??
    new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0))
      .toISOString()
      .slice(0, 10);
  const timecards = await DailyTimecard.find({
    ...recordedAttendanceFilter,
    employeeId: { $in: employeeIds },
    workDate: { $gte: monthStart, $lte: monthEnd },
  })
    .sort({ workDate: -1, employeeId: 1 })
    .lean()
    .exec();

  // Inactive people are hidden unless asked for, and automatic LOP days that do
  // not count (attendance not counted for the person, or after they left) never show.
  const visibleTimecards = timecards.filter((timecard) => {
    const employee = employeeById.get(String(timecard.employeeId));
    if (!input.includeInactive && employee?.status === 'inactive') return false;
    return !isDefaultLopRow(timecard) || isLopCounted(employee, timecard.workDate);
  });
  const [extras, savedDefaultShift] = await Promise.all([
    attendanceExtras(employees, visibleTimecards, monthStart, monthEnd),
    Shift.findOne({ isDefault: true }).select({ name: 1, startTime: 1, endTime: 1 }).lean().exec(),
  ]);
  const defaultShift = savedDefaultShift
    ? {
        id: String(savedDefaultShift._id),
        name: savedDefaultShift.name,
        startTime: savedDefaultShift.startTime,
        endTime: savedDefaultShift.endTime,
      }
    : { id: null, ...STANDARD_SHIFT };
  const rows: AttendanceDetailsDto['rows'] = visibleTimecards.map((timecard) => {
    const employee = employeeById.get(String(timecard.employeeId));
    const window = timecard.window;
    const start = timecard.calculated?.attendanceStart ?? null;
    const end = timecard.calculated?.attendanceEnd ?? null;
    const minutesBetween = (later: Date | null | undefined, earlier: Date | null | undefined) =>
      later && earlier
        ? Math.max(0, Math.round((later.getTime() - earlier.getTime()) / 60_000))
        : 0;
    const working = !['weekend', 'holiday', 'leave'].includes(timecard.calculated?.status ?? '');
    const person = employee ? extras.people.get(String(employee._id)) : undefined;
    const override = extras.overrides.get(`${String(timecard.employeeId)}:${timecard.workDate}`);
    const biometric = timecard.sourceSummary?.biometric;
    const accessCard = timecard.sourceSummary?.accessCard;
    const website = timecard.sourceSummary?.website;
    const timesheets = timecard.sourceSummary?.showEntries;
    const calculated = timecard.calculated;
    return {
      id: String(timecard._id),
      employeeId: String(employee?._id ?? timecard.employeeId),
      employeeCode: employee?.employeeCode ?? 'UNKNOWN',
      employeeDisplayName: employee
        ? (employee.hrProfile?.fullName ?? `${employee.firstName} ${employee.lastName}`.trim())
        : 'Unknown employee',
      departmentName: attendanceReportDepartment(employee),
      workDate: timecard.workDate,
      status: calculated?.status ?? 'absent',
      // A day HR has decided needs no more review.
      requiresReview:
        timecard.finalisation?.finalSource === 'hr_override'
          ? false
          : (calculated?.requiresReview ?? true),
      biometric: {
        status: biometric?.status ?? 'none',
        firstAt: isoInstant(biometric?.firstAt),
        lastAt: isoInstant(biometric?.lastAt),
        workedMinutes: biometric?.workedMinutes ?? 0,
        eventCount: biometric?.eventCount ?? 0,
      },
      accessCard: {
        status: accessCard?.status ?? 'none',
        firstAt: isoInstant(accessCard?.firstAt),
        lastAt: isoInstant(accessCard?.lastAt),
        workedMinutes: accessCard?.workedMinutes ?? 0,
        eventCount: accessCard?.eventCount ?? 0,
      },
      website: {
        status: website?.status ?? 'none',
        firstAt: isoInstant(website?.firstAt),
        lastAt: isoInstant(website?.lastAt),
        workedMinutes: website?.workedMinutes ?? 0,
        sessionCount: website?.sessionCount ?? 0,
      },
      timesheets: {
        totalMinutes: timesheets?.totalMinutes ?? 0,
        entryCount: timesheets?.entryCount ?? 0,
        averageProgress: timesheets?.averageProgress ?? 0,
      },
      payableMinutes: calculated?.payableMinutes ?? 0,
      anomalies: calculated?.anomalies ?? [],
      ...completeWorkContext(
        {
          shiftId: timecard.workContext?.shiftId ? String(timecard.workContext.shiftId) : null,
          shiftName: timecard.workContext?.shiftName ?? null,
          shiftStartTime: timecard.workContext?.shiftStartTime ?? null,
          shiftEndTime: timecard.workContext?.shiftEndTime ?? null,
          workMode: timecard.workContext?.workMode ?? null,
          // Older rows predate per-session work modes; fall back to the single mode.
          workModes: timecard.workContext?.workModes?.length
            ? timecard.workContext.workModes
            : timecard.workContext?.workMode
              ? [timecard.workContext.workMode]
              : [],
        },
        {
          status: calculated?.status ?? 'absent',
          officeEvidence: Boolean(biometric?.eventCount || accessCard?.eventCount),
          expectedStart: window?.expectedStart,
          expectedEnd: window?.expectedEnd,
        },
        defaultShift,
      ),
      designation: person?.designation ?? null,
      locationName: person?.locationName ?? null,
      employmentType: person?.employmentType ?? null,
      reportingManagerName: person?.reportingManagerName ?? null,
      employeeStatus: employee?.status ?? 'active',
      expectedStart: isoInstant(window?.expectedStart),
      expectedEnd: isoInstant(window?.expectedEnd),
      attendanceStart: isoInstant(start),
      attendanceEnd: isoInstant(end),
      requiredMinutes: timecard.calculated?.requiredMinutes ?? 540,
      lateMinutes: working ? minutesBetween(start, window?.expectedStart) : 0,
      earlyMinutes: working && end ? minutesBetween(window?.expectedEnd, end) : 0,
      finalSource: timecard.finalisation?.finalSource ?? 'calculated',
      override: override ?? null,
    };
  });
  const recordedEmployees = new Set(rows.map((row) => row.employeeId));
  return {
    month,
    latestRecordedMonth,
    availableMonths: recordedMonths.map((recordedMonth) => ({
      month: recordedMonth.month,
      attendanceDays: recordedMonth.attendanceDays,
      employeesWithRecords: recordedMonth.employeeCount,
      biometricDays: recordedMonth.biometricDays,
      biometricEvents: recordedMonth.biometricEvents,
      accessCardDays: recordedMonth.accessCardDays,
      accessCardEvents: recordedMonth.accessCardEvents,
      websiteDays: recordedMonth.websiteDays,
      websiteSessions: recordedMonth.websiteSessions,
      timesheetDays: recordedMonth.timesheetDays,
      timesheetEntries: recordedMonth.timesheetEntries,
    })),
    generatedAt: new Date().toISOString(),
    summary: {
      scopedEmployees: new Set(
        employees
          .filter((employee) => employee.status === 'active')
          .map((employee) => String(employeeById.get(String(employee._id))!._id)),
      ).size,
      employeesWithRecords: recordedEmployees.size,
      attendanceDays: rows.length,
      completeBiometricDays: rows.filter((row) => row.biometric.status === 'complete').length,
      completeAccessCardDays: rows.filter((row) => row.accessCard.status === 'complete').length,
      websiteSessionDays: rows.filter((row) => row.website.sessionCount > 0).length,
      timesheetDays: rows.filter((row) => row.timesheets.entryCount > 0).length,
    },
    rows,
    dateFrom: monthStart,
    dateTo: monthEnd,
    canOverride: user.permissions.includes('attendance:override'),
    people: employees
      .filter(
        (employee) =>
          ['users_csv', 'manual', 'ldap'].includes(employee.profileSource) &&
          (input.includeInactive || employee.status === 'active'),
      )
      .map((employee) => {
        const person = extras.people.get(String(employee._id));
        const counting = employee.attendanceCounting;
        const countedFrom = counting
          ? counting.counted
            ? (counting.from ?? null)
            : null
          : ['users_csv', 'manual'].includes(employee.profileSource) && employee.createdAt
            ? getWorkDate(employee.createdAt)
            : null;
        return {
          id: String(employee._id),
          employeeCode: employee.employeeCode,
          displayName:
            employee.hrProfile?.fullName ?? `${employee.firstName} ${employee.lastName}`.trim(),
          status: employee.status,
          departmentName: attendanceReportDepartment(employee),
          designation: person?.designation ?? null,
          locationName: person?.locationName ?? null,
          employmentType: person?.employmentType ?? null,
          reportingManagerName: person?.reportingManagerName ?? null,
          countedFrom,
          deactivatedOn: employee.deactivatedOn ?? null,
        };
      }),
  };
}

/** Location, manager and job details of the people shown, and HR corrections in the range. */
async function attendanceExtras(
  employees: Array<{
    _id: Types.ObjectId;
    hrProfile?: { designation?: string | null } | null;
    biometricProfile?: { designation?: string | null } | null;
    employmentType?: 'permanent' | 'contract';
    locationId?: Types.ObjectId | null;
    reportingManagerId?: Types.ObjectId | null;
  }>,
  timecards: Array<{ employeeId: unknown; workDate: string }>,
  from: string,
  to: string,
) {
  const locationIds = employees.flatMap((employee) => employee.locationId ?? []);
  const managerIds = employees.flatMap((employee) => employee.reportingManagerId ?? []);
  const employeeIds = [...new Set(timecards.map((row) => String(row.employeeId)))];
  const [locations, managers, overrides] = await Promise.all([
    locationIds.length
      ? Location.find({ _id: { $in: locationIds } })
          .select({ name: 1 })
          .lean()
          .exec()
      : [],
    managerIds.length
      ? Employee.find({ _id: { $in: managerIds } })
          .select({ firstName: 1, lastName: 1, 'hrProfile.fullName': 1 })
          .lean()
          .exec()
      : [],
    employeeIds.length
      ? AttendanceOverride.find({
          employeeId: { $in: employeeIds },
          workDate: { $gte: from, $lte: to },
          active: true,
        })
          .lean()
          .exec()
      : [],
  ]);
  const locationName = new Map(locations.map((location) => [String(location._id), location.name]));
  const managerName = new Map(
    managers.map((manager) => [
      String(manager._id),
      manager.hrProfile?.fullName ?? `${manager.firstName} ${manager.lastName}`.trim(),
    ]),
  );
  return {
    people: new Map(
      employees.map((employee) => [
        String(employee._id),
        {
          designation:
            employee.hrProfile?.designation || employee.biometricProfile?.designation || null,
          locationName: employee.locationId
            ? (locationName.get(String(employee.locationId)) ?? null)
            : null,
          employmentType: employee.employmentType ?? null,
          reportingManagerName: employee.reportingManagerId
            ? (managerName.get(String(employee.reportingManagerId)) ?? null)
            : null,
        },
      ]),
    ),
    overrides: new Map(
      overrides.map((override) => [
        `${String(override.employeeId)}:${override.workDate}`,
        {
          status: override.status,
          reason: override.reason,
          byName: override.byName,
          at: override.updatedAt.toISOString(),
        },
      ]),
    ),
  };
}
