import {
  defaultAttendanceSources,
  defaultWorkdayPolicy,
  type AttendanceSources,
  getWorkDate,
  getWorkdayWindow,
  type DailyAttendanceStatus,
  type DailyReconciliationDto,
  type LeaveDayPart,
  type ReconciliationAnomaly,
  type ReconciliationSource,
  type WorkSessionStatus,
} from '@gnomon/shared';

import { HttpError } from '../../middleware/errors.js';
import { AttendanceEvent, type AttendanceEventType } from '../attendance/attendance-event.model.js';
import { LeaveRequest } from '../leaves/leave.model.js';
import { findApplicableHoliday } from '../policies/holiday-applicability.service.js';
import { workContextFromSessions, type WorkContextSource } from '../timecard/timecard.service.js';
import { WorkSession } from '../timecard/work-session.model.js';
import { TimeEntry } from '../timesheets/time-entry.model.js';
import { RegularisationRequest } from '../regularisations/regularisation.model.js';
import {
  AttendanceOverride,
  type AttendanceOverrideDocument,
} from './attendance-override.model.js';
import { attendanceSourcesFor } from './attendance-sources.service.js';
import { DailyTimecard } from './daily-timecard.model.js';

export const SOURCE_MISMATCH_TOLERANCE_MINUTES = 15;

export interface ReconciliationAttendanceEvent {
  source: 'biometric' | 'access_card';
  eventType: AttendanceEventType;
  occurredAt: Date;
}

export interface ReconciliationWorkSession extends WorkContextSource {
  stoppedAt: Date | null;
  status: WorkSessionStatus;
}

export interface ReconciliationTimeEntry {
  startedAt: Date | null;
  endedAt: Date | null;
  durationMinutes: number;
  percentage: number;
}

export interface ReconciliationInput {
  workDate: string;
  now: Date;
  events: ReconciliationAttendanceEvent[];
  sessions: ReconciliationWorkSession[];
  timeEntries: ReconciliationTimeEntry[];
  /** Punch sources that count on this day (Administration → Attendance sources). */
  sources?: AttendanceSources;
}

type ReconciliationCalculation = Omit<DailyReconciliationDto, 'id'>;
type BiometricSummary = DailyReconciliationDto['sourceSummary']['biometric'];
type AccessCardSummary = DailyReconciliationDto['sourceSummary']['accessCard'];
type WebsiteSummary = DailyReconciliationDto['sourceSummary']['website'];

export function applyApprovedLeaveToReconciliation(
  calculation: ReconciliationCalculation,
  dayPart: LeaveDayPart,
): ReconciliationCalculation {
  if (dayPart === 'full_day') {
    return {
      ...calculation,
      calculated: {
        ...calculation.calculated,
        status: 'leave',
        anomalies: [],
        provisional: false,
        requiresReview: false,
      },
    };
  }

  const requiredMinutes = Math.ceil(calculation.calculated.requiredMinutes / 2);
  const anomalies = calculation.calculated.anomalies.filter(
    (anomaly) =>
      anomaly !== 'insufficient_hours' || calculation.calculated.grossMinutes < requiredMinutes,
  );
  // "Not provisional" means the primary source is the one that decides the day.
  const primarySummary =
    calculation.calculated.primarySource === 'biometric'
      ? calculation.sourceSummary.biometric
      : calculation.calculated.primarySource === 'access_card'
        ? calculation.sourceSummary.accessCard
        : calculation.calculated.primarySource === 'website'
          ? calculation.sourceSummary.website
          : null;
  const hasCompletePrimaryEvidence =
    !calculation.calculated.provisional && primarySummary?.status === 'complete';
  return {
    ...calculation,
    calculated: {
      ...calculation.calculated,
      requiredMinutes,
      differenceMinutes: calculation.calculated.grossMinutes - requiredMinutes,
      status:
        hasCompletePrimaryEvidence && calculation.calculated.grossMinutes >= requiredMinutes
          ? 'present'
          : calculation.calculated.status,
      anomalies,
      requiresReview: anomalies.length > 0,
    },
  };
}

export function applyHolidayToReconciliation(
  calculation: ReconciliationCalculation,
): ReconciliationCalculation {
  return {
    ...calculation,
    calculated: {
      ...calculation.calculated,
      status: 'holiday',
      anomalies: [],
      provisional: false,
      requiresReview: false,
    },
  };
}

function minutesBetween(start: Date, end: Date): number {
  return Math.max(0, Math.floor((end.getTime() - start.getTime()) / 60_000));
}

function summarizeBiometric(events: ReconciliationAttendanceEvent[]): BiometricSummary {
  const ordered = events
    .filter((event) => event.source === 'biometric')
    .sort((left, right) => left.occurredAt.getTime() - right.occurredAt.getTime());
  const first = ordered.find((event) => event.eventType === 'in')?.occurredAt ?? null;
  const last =
    [...ordered].reverse().find((event) => event.eventType === 'out')?.occurredAt ?? null;
  const valid = Boolean(first && last && last > first);
  const status: BiometricSummary['status'] =
    ordered.length === 0
      ? 'none'
      : !first
        ? 'missing_in'
        : !last
          ? 'missing_out'
          : valid
            ? 'complete'
            : 'invalid';

  return {
    status,
    firstAt: first?.toISOString() ?? null,
    lastAt: last?.toISOString() ?? null,
    workedMinutes: valid ? minutesBetween(first!, last!) : 0,
    eventCount: ordered.length,
  };
}

function summarizeAccessCard(events: ReconciliationAttendanceEvent[]): AccessCardSummary {
  const ordered = events
    .filter((event) => event.source === 'access_card')
    .sort((left, right) => left.occurredAt.getTime() - right.occurredAt.getTime());
  const first = ordered.find((event) => event.eventType === 'entry')?.occurredAt ?? null;
  const last =
    [...ordered].reverse().find((event) => event.eventType === 'exit')?.occurredAt ?? null;
  const valid = Boolean(first && last && last > first);
  const status: AccessCardSummary['status'] =
    ordered.length === 0
      ? 'none'
      : !first
        ? 'missing_entry'
        : !last
          ? 'missing_exit'
          : valid
            ? 'complete'
            : 'invalid';

  return {
    status,
    firstAt: first?.toISOString() ?? null,
    lastAt: last?.toISOString() ?? null,
    workedMinutes: valid ? minutesBetween(first!, last!) : 0,
    eventCount: ordered.length,
  };
}

function summarizeWebsite(
  sessions: ReconciliationWorkSession[],
  now: Date,
  windowEnd: Date,
): WebsiteSummary {
  let ordered = [...sessions].sort(
    (left, right) => left.startedAt.getTime() - right.startedAt.getTime(),
  );
  if (ordered.length === 0) {
    return {
      status: 'none',
      firstAt: null,
      lastAt: null,
      workedMinutes: 0,
      sessionCount: 0,
    };
  }

  const cutoff = new Date(Math.min(now.getTime(), windowEnd.getTime()));
  // An automatic 07:00 stop is not a real exit until the employee confirms it,
  // so the day stays incomplete ("Timecard not stopped") until then.
  ordered = ordered.map((session) =>
    session.status === 'auto_stopped' ? { ...session, stoppedAt: null } : session,
  );
  const running = ordered.some((session) => session.status === 'running' && !session.stoppedAt);
  const incomplete = ordered.some(
    (session) => !session.stoppedAt && !(session.status === 'running' && now < windowEnd),
  );
  const stopped = ordered.flatMap((session) => (session.stoppedAt ? [session.stoppedAt] : []));
  const totalMinutes = ordered.reduce((total, session) => {
    const end = session.stoppedAt ?? cutoff;
    return total + minutesBetween(session.startedAt, end);
  }, 0);

  return {
    status: incomplete ? 'incomplete' : running ? 'running' : 'complete',
    firstAt: ordered[0]!.startedAt.toISOString(),
    lastAt: stopped.length ? stopped.at(-1)!.toISOString() : null,
    workedMinutes: totalMinutes,
    sessionCount: ordered.length,
  };
}

export function isWorkingDay(workDate: string): boolean {
  const weekday = new Date(`${workDate}T00:00:00.000Z`).getUTCDay() || 7;
  return defaultWorkdayPolicy.workingWeekdays.includes(weekday);
}

function endpointsDiffer(
  left: { firstAt: string | null; lastAt: string | null },
  right: { firstAt: string | null; lastAt: string | null },
): boolean {
  if (!left.firstAt || !left.lastAt || !right.firstAt || !right.lastAt) return false;
  const tolerance = SOURCE_MISMATCH_TOLERANCE_MINUTES * 60_000;
  return (
    Math.abs(new Date(left.firstAt).getTime() - new Date(right.firstAt).getTime()) > tolerance ||
    Math.abs(new Date(left.lastAt).getTime() - new Date(right.lastAt).getTime()) > tolerance
  );
}

function selectPrimarySource(
  biometric: BiometricSummary,
  accessCard: AccessCardSummary,
  website: WebsiteSummary,
): ReconciliationSource {
  if (biometric.eventCount > 0) return 'biometric';
  if (accessCard.eventCount > 0) return 'access_card';
  if (website.sessionCount > 0) return 'website';
  return 'none';
}

export function calculateDailyReconciliation(
  input: ReconciliationInput,
): ReconciliationCalculation {
  const window = getWorkdayWindow(input.workDate);
  const workdayClosed = input.now >= window.end;
  const workingDay = isWorkingDay(input.workDate);
  // A source that is turned off is ignored entirely, as if it had no punches.
  const sources = input.sources ?? defaultAttendanceSources;
  const events = input.events.filter((event) =>
    event.source === 'biometric' ? sources.biometric : sources.accessCard,
  );
  const biometric = summarizeBiometric(events);
  const accessCard = summarizeAccessCard(events);
  const website = summarizeWebsite(input.sessions, input.now, window.end);
  const showEntries = {
    totalMinutes: input.timeEntries.reduce((total, entry) => total + entry.durationMinutes, 0),
    entryCount: input.timeEntries.length,
    averageProgress: input.timeEntries.length
      ? Math.round(
          input.timeEntries.reduce((total, entry) => total + entry.percentage, 0) /
            input.timeEntries.length,
        )
      : 0,
  };
  const workContext = workContextFromSessions(input.sessions);
  // Work mode is chosen per session. A day with only home sessions and no
  // office punches uses the website timecard as its evidence; missing punches
  // are expected, not errors. A mixed day (office first, then home, e.g. after
  // leaving early) adds the home-session time to the office time.
  const homeSessions = input.sessions.filter((session) => session.workMode === 'home');
  const home = summarizeWebsite(homeSessions, input.now, window.end);
  const officeEvidence = biometric.eventCount > 0 || accessCard.eventCount > 0;
  const workingFromHome = homeSessions.length > 0 && !officeEvidence;
  const mixedDay = homeSessions.length > 0 && officeEvidence;
  const officeSummary = biometric.eventCount > 0 ? biometric : accessCard;
  const primarySource = selectPrimarySource(biometric, accessCard, website);
  const primarySummary =
    primarySource === 'biometric'
      ? biometric
      : primarySource === 'access_card'
        ? accessCard
        : primarySource === 'website'
          ? website
          : null;
  const grossMinutes = mixedDay
    ? officeSummary.workedMinutes + home.workedMinutes
    : (primarySummary?.workedMinutes ?? 0);
  const attendanceStart = primarySummary?.firstAt ?? null;
  const liveEnd = new Date(Math.min(input.now.getTime(), window.end.getTime())).toISOString();
  const attendanceEnd = mixedDay
    ? home.status === 'running'
      ? liveEnd
      : (home.lastAt ?? primarySummary?.lastAt ?? null)
    : primarySource === 'website' && website.status === 'running'
      ? liveEnd
      : (primarySummary?.lastAt ?? null);
  const anomalies = new Set<ReconciliationAnomaly>();

  if (biometric.status === 'invalid' || accessCard.status === 'invalid') {
    anomalies.add('invalid_event_order');
  }

  if (workingDay && workdayClosed) {
    if (!workingFromHome) {
      if (sources.biometric && !biometric.firstAt) anomalies.add('missing_biometric_in');
      if (sources.biometric && !biometric.lastAt) anomalies.add('missing_biometric_out');
      if (sources.accessCard && !accessCard.firstAt) anomalies.add('missing_access_entry');
      if (sources.accessCard && !accessCard.lastAt) anomalies.add('missing_access_exit');
    }
    // Website timecards are optional supporting evidence. If an employee starts a
    // website session it still participates in reconciliation, but an entirely
    // absent website session must not turn a complete biometric/access-card day
    // into a review exception.
    if (website.sessionCount > 0 && !website.firstAt) anomalies.add('missing_web_start');
    if (website.sessionCount > 0 && (!website.lastAt || website.status === 'incomplete')) {
      anomalies.add('missing_web_stop');
    }
    if (grossMinutes < defaultWorkdayPolicy.requiredMinutes) anomalies.add('insufficient_hours');
  } else if (!workingFromHome) {
    if (biometric.status === 'missing_in') anomalies.add('missing_biometric_in');
    if (accessCard.status === 'missing_entry') anomalies.add('missing_access_entry');
  }

  const completeSources = [biometric, accessCard, website].filter(
    (source) => source.firstAt && source.lastAt && source.status === 'complete',
  );
  if (
    completeSources.some((source, index) =>
      completeSources.slice(index + 1).some((other) => endpointsDiffer(source, other)),
    )
  ) {
    anomalies.add('source_time_mismatch');
  }

  const sessionWindows = input.sessions.map((session) => ({
    start: session.startedAt,
    end: session.stoppedAt ?? new Date(Math.min(input.now.getTime(), window.end.getTime())),
  }));
  if (
    input.timeEntries.some(
      (entry) =>
        // Hours-only entries have no clock window, so there is nothing to compare.
        entry.startedAt !== null &&
        entry.endedAt !== null &&
        !sessionWindows.some(
          (session) => entry.startedAt! >= session.start && entry.endedAt! <= session.end,
        ),
    )
  ) {
    anomalies.add('show_time_outside_web_session');
  }
  const knownPresenceMinutes = Math.max(
    biometric.workedMinutes,
    accessCard.workedMinutes,
    website.workedMinutes,
  );
  if (
    showEntries.totalMinutes > 0 &&
    showEntries.totalMinutes > knownPresenceMinutes + SOURCE_MISMATCH_TOLERANCE_MINUTES
  ) {
    anomalies.add('show_time_exceeds_presence');
  }

  // The source that decides an office day: biometric when it is on, else the
  // access card when it is on, else the website timecard (as for home days).
  const decider: ReconciliationSource = sources.biometric
    ? 'biometric'
    : sources.accessCard
      ? 'access_card'
      : 'website';
  const deciderSummary =
    decider === 'biometric' ? biometric : decider === 'access_card' ? accessCard : null;

  // Every working day starts as LOP ('absent'). Any biometric, access-card or
  // website-timecard evidence lifts it to partial; complete evidence that covers
  // the required hours makes it present.
  const hasEvidence =
    biometric.eventCount > 0 || accessCard.eventCount > 0 || website.sessionCount > 0;
  const meetsRequiredHours = grossMinutes >= defaultWorkdayPolicy.requiredMinutes;
  let status: DailyAttendanceStatus = 'partial';
  if (!workingDay) status = 'weekend';
  else if (!hasEvidence) status = 'absent';
  else if (
    mixedDay &&
    officeSummary.status === 'complete' &&
    home.status === 'complete' &&
    meetsRequiredHours
  ) {
    status = 'present';
  } else if (!mixedDay && deciderSummary?.status === 'complete' && meetsRequiredHours) {
    status = 'present';
  } else if (
    (workingFromHome || decider === 'website') &&
    website.status === 'complete' &&
    website.workedMinutes >= defaultWorkdayPolicy.requiredMinutes
  ) {
    status = 'present';
  }

  const anomalyList = [...anomalies];
  return {
    workDate: input.workDate,
    timezone: defaultWorkdayPolicy.timezone,
    window: {
      start: window.start.toISOString(),
      end: window.end.toISOString(),
      expectedStart: window.expectedStart.toISOString(),
      expectedEnd: window.expectedEnd.toISOString(),
      requiredMinutes: defaultWorkdayPolicy.requiredMinutes,
    },
    sourceSummary: { biometric, accessCard, website, showEntries },
    workContext,
    calculated: {
      primarySource,
      attendanceStart,
      attendanceEnd,
      grossMinutes,
      breakMinutes: 0,
      payableMinutes: grossMinutes,
      requiredMinutes: defaultWorkdayPolicy.requiredMinutes,
      differenceMinutes: grossMinutes - defaultWorkdayPolicy.requiredMinutes,
      status,
      anomalies: anomalyList,
      workdayClosed,
      provisional: primarySource !== decider,
      requiresReview: anomalyList.length > 0,
    },
    generatedAt: input.now.toISOString(),
  };
}

let indexesReady: Promise<unknown> | null = null;

function ensureIndexes(): Promise<unknown> {
  indexesReady ??= DailyTimecard.createIndexes();
  return indexesReady;
}

/** Applies an HR correction (present / half day / LOP) to a calculated day. */
function applyOverride(
  persisted: Record<string, unknown>,
  override: Pick<AttendanceOverrideDocument, 'status' | 'byUserId' | 'updatedAt'>,
) {
  const calculated = persisted.calculated as {
    status: string;
    payableMinutes: number;
    requiredMinutes: number;
    differenceMinutes: number;
    attendanceStart: Date | string | null;
    attendanceEnd: Date | string | null;
  };
  const required = calculated.requiredMinutes;
  const minutes =
    override.status === 'present' ? required : override.status === 'half_day' ? required / 2 : 0;
  persisted.calculated = {
    ...calculated,
    status:
      override.status === 'present'
        ? 'present'
        : override.status === 'half_day'
          ? 'partial'
          : 'absent',
    payableMinutes: Math.round(minutes),
    differenceMinutes: Math.round(minutes) - required,
  };
  persisted.finalisation = {
    isFinal: true,
    finalSource: 'hr_override',
    finalStart: calculated.attendanceStart,
    finalEnd: calculated.attendanceEnd,
    finalMinutes: Math.round(minutes),
    finalisedBy: override.byUserId,
    finalisedAt: override.updatedAt,
  };
}

export async function reconcileDailyTimecard(
  employeeId: string,
  workDate = getWorkDate(new Date()),
  now = new Date(),
): Promise<DailyReconciliationDto> {
  await ensureIndexes();
  if (workDate > getWorkDate(now)) {
    throw new HttpError(400, 'A future work date cannot be reconciled', 'FUTURE_WORK_DATE');
  }
  const [events, sessions, timeEntries, regularisations, approvedLeave, holiday, override] =
    await Promise.all([
      AttendanceEvent.find({ employeeId, workDate, removedAt: null })
        .select({ source: 1, eventType: 1, occurredAt: 1 })
        .lean()
        .exec(),
      WorkSession.find({ employeeId, workDate })
        .select({
          startedAt: 1,
          stoppedAt: 1,
          status: 1,
          shiftId: 1,
          shiftName: 1,
          shiftStartTime: 1,
          shiftEndTime: 1,
          workMode: 1,
        })
        .lean()
        .exec(),
      TimeEntry.find({ employeeId, workDate })
        .select({ startedAt: 1, endedAt: 1, durationMinutes: 1, percentage: 1 })
        .lean()
        .exec(),
      RegularisationRequest.find({
        employeeId,
        workDate,
        status: { $in: ['pending_manager', 'pending_hr', 'approved', 'rejected'] },
      })
        .sort({ submittedAt: -1 })
        .lean()
        .exec(),
      LeaveRequest.findOne({ employeeId, status: 'approved', workingDates: workDate })
        .lean()
        .exec(),
      findApplicableHoliday(employeeId, workDate),
      AttendanceOverride.findOne({ employeeId, workDate, active: true }).lean().exec(),
    ]);
  const calculation = calculateDailyReconciliation({
    workDate,
    now,
    events,
    sessions,
    timeEntries,
    sources: await attendanceSourcesFor(workDate),
  });
  const pendingRegularisation = regularisations.find((request) =>
    ['pending_manager', 'pending_hr'].includes(request.status),
  );
  const approvedRegularisation = regularisations.find((request) => request.status === 'approved');
  const latestRegularisation = regularisations[0];
  const regularisationStatus = pendingRegularisation
    ? 'pending'
    : approvedRegularisation
      ? 'approved'
      : latestRegularisation?.status === 'rejected'
        ? 'rejected'
        : 'not_required';
  const finalApproval = approvedRegularisation?.decisions.find(
    (decision) => decision.step === 2 && decision.decision === 'approved',
  );
  const fullDayLeave = approvedLeave?.dayPart === 'full_day';
  const effectiveCalculation =
    approvedLeave && !approvedRegularisation
      ? applyApprovedLeaveToReconciliation(calculation, approvedLeave.dayPart)
      : holiday && !approvedRegularisation
        ? applyHolidayToReconciliation(calculation)
        : calculation;
  const persistedCalculation: Record<string, unknown> = {
    ...effectiveCalculation,
    regularisationStatus,
    finalisation: approvedRegularisation
      ? {
          isFinal: true,
          finalSource: 'regularised',
          finalStart: approvedRegularisation.requestedStart,
          finalEnd: approvedRegularisation.requestedEnd,
          finalMinutes: approvedRegularisation.requestedMinutes,
          finalisedBy: finalApproval?.actorUserId ?? null,
          finalisedAt: finalApproval?.decidedAt ?? approvedRegularisation.updatedAt,
        }
      : fullDayLeave
        ? {
            isFinal: true,
            finalSource: 'approved_leave',
            finalStart: null,
            finalEnd: null,
            finalMinutes: 0,
            finalisedBy: approvedLeave.decision?.actorUserId ?? null,
            finalisedAt: approvedLeave.decision?.decidedAt ?? approvedLeave.updatedAt,
          }
        : holiday && !approvedLeave
          ? {
              isFinal: true,
              finalSource: 'holiday',
              finalStart: null,
              finalEnd: null,
              finalMinutes: 0,
              finalisedBy: holiday.updatedByUserId,
              finalisedAt: holiday.updatedAtDate,
            }
          : {
              isFinal: false,
              finalSource: 'calculated',
              finalStart: effectiveCalculation.calculated.attendanceStart,
              finalEnd: effectiveCalculation.calculated.attendanceEnd,
              finalMinutes: effectiveCalculation.calculated.payableMinutes,
              finalisedBy: null,
              finalisedAt: null,
            },
  };

  // An HR correction has the last word on the day's result.
  if (override) applyOverride(persistedCalculation, override);

  const record = await DailyTimecard.findOneAndUpdate(
    { employeeId, workDate },
    {
      $set: persistedCalculation,
      $inc: { version: 1 },
    },
    {
      upsert: true,
      returnDocument: 'after',
      runValidators: true,
      setDefaultsOnInsert: false,
    },
  )
    .select({ _id: 1 })
    .lean()
    .exec();

  return { id: String(record!._id), ...effectiveCalculation };
}
