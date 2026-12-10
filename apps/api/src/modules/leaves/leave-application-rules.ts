import {
  isUnplannedLeave,
  lateApplicationDeadline,
  needsMedicalCertificate,
  noticeDaysGiven,
  sandwichedDates,
  type CreateLeaveRequest,
  type LeaveBalanceDto,
  type LeaveCasualKind,
  type LeaveRuleSettings,
  type LeaveType,
} from '@gnomon/shared';

import { HttpError } from '../../middleware/errors.js';

export interface LeaveApplicationOutcome {
  requestedDays: number;
  sandwichDates: string[];
  casualKind: LeaveCasualKind | null;
  unplanned: boolean;
  unforeseen: boolean;
  medicalCertificateRequired: boolean;
}

/**
 * Applies the Leave Policy v3.0 rules that are switched on to a new request.
 * Throws when the request breaks a rule; otherwise returns the days to deduct
 * (including sandwiched weekly offs / holidays) and the flags shown to approvers.
 *
 * `today` is the India calendar date the request is submitted on. `holidays`
 * must cover the leave range and, for the late-application rule, about six
 * weeks after it.
 */
export function evaluateLeaveApplication(input: {
  request: Pick<
    CreateLeaveRequest,
    'leaveType' | 'startDate' | 'endDate' | 'dayPart' | 'casualKind' | 'unforeseen'
  >;
  workingDays: number;
  today: string;
  rules: LeaveRuleSettings;
  holidays: ReadonlySet<string>;
}): LeaveApplicationOutcome {
  const { request, rules, today, holidays } = input;
  const unplanned = isUnplannedLeave(today, request.startDate);
  const casualKind = request.leaveType === 'casual' ? (request.casualKind ?? 'casual') : null;

  let unforeseen = false;
  if (request.leaveType === 'earned' && rules.earnedAdvanceNotice.enabled) {
    const required = rules.earnedAdvanceNotice.days;
    if (noticeDaysGiven(today, request.startDate) < required) {
      if (!request.unforeseen) {
        throw new HttpError(
          409,
          `Privilege leave must be applied at least ${required} days in advance. If this could not be planned, mark it as unforeseen circumstances.`,
          'LEAVE_NOTICE_REQUIRED',
        );
      }
      unforeseen = true;
    }
  }

  if (
    request.leaveType === 'casual' &&
    rules.casualLateApplication.enabled &&
    request.endDate < today
  ) {
    const { workingDays, payrollCutoffDay } = rules.casualLateApplication;
    const deadline = lateApplicationDeadline(
      request.endDate,
      workingDays,
      payrollCutoffDay,
      holidays,
    );
    if (today > deadline) {
      throw new HttpError(
        409,
        `Casual/sick leave taken in the past had to be applied by ${deadline} (${workingDays} working days after returning${payrollCutoffDay ? ' or the payroll cutoff, whichever is earlier' : ''}). Contact HR to record it.`,
        'LEAVE_APPLICATION_TOO_LATE',
      );
    }
  }

  const sandwichDates =
    rules.sandwichUnplannedLeave && unplanned && request.dayPart === 'full_day'
      ? sandwichedDates(request.startDate, request.endDate, holidays)
      : [];
  const requestedDays = input.workingDays + sandwichDates.length;

  const medicalCertificateRequired =
    casualKind === 'sick' &&
    rules.sickCertificate.enabled &&
    needsMedicalCertificate(requestedDays, rules.sickCertificate.afterDays);

  return {
    requestedDays,
    sandwichDates,
    casualKind,
    unplanned,
    unforeseen,
    medicalCertificateRequired,
  };
}

/**
 * Unpaid leave is only for people whose paid leave is used up: throws when a
 * paid leave type they may use still has at least half a day available.
 */
export function assertUnpaidAllowed(
  rules: LeaveRuleSettings,
  balances: Pick<LeaveBalanceDto, 'leaveType' | 'availableDays'>[],
  blockedTypes: ReadonlySet<LeaveType>,
) {
  if (!rules.unpaidOnlyWhenExhausted) return;
  const labels: Record<string, string> = {
    casual: 'Casual/Sick',
    earned: 'Privilege',
    comp_off: 'Comp off',
  };
  const remaining = balances.filter(
    (balance) =>
      balance.leaveType !== 'unpaid' &&
      !blockedTypes.has(balance.leaveType) &&
      balance.availableDays !== null &&
      balance.availableDays >= 0.5,
  );
  if (remaining.length > 0) {
    throw new HttpError(
      409,
      `Unpaid leave is available once paid leave is used up. You still have ${remaining
        .map((balance) => `${balance.availableDays} ${labels[balance.leaveType]}`)
        .join(', ')}.`,
      'UNPAID_BALANCE_AVAILABLE',
    );
  }
}
