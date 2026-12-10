import { defaultLeaveRuleSettings, type LeaveRuleSettings } from '@gnomon/shared';
import { describe, expect, it } from 'vitest';

import {
  assertUnpaidAllowed,
  evaluateLeaveApplication,
} from '../src/modules/leaves/leave-application-rules.js';

const allOff = defaultLeaveRuleSettings;
const allOn: LeaveRuleSettings = {
  proRataJoiningMonth: true,
  earnedBalanceCap: { enabled: true, maxDays: 60 },
  earnedAdvanceNotice: { enabled: true, days: 7 },
  casualLateApplication: { enabled: true, workingDays: 3, payrollCutoffDay: 25 },
  sandwichUnplannedLeave: true,
  sickCertificate: { enabled: true, afterDays: 2 },
  unpaidOnlyWhenExhausted: true,
};
const noHolidays = new Set<string>();

function evaluate(
  request: Parameters<typeof evaluateLeaveApplication>[0]['request'],
  options: { today: string; workingDays: number; rules?: LeaveRuleSettings },
) {
  return evaluateLeaveApplication({
    request,
    workingDays: options.workingDays,
    today: options.today,
    rules: options.rules ?? allOn,
    holidays: noHolidays,
  });
}

describe('leave application rules', () => {
  it('change nothing while every rule is off', () => {
    const outcome = evaluate(
      { leaveType: 'earned', startDate: '2026-12-04', endDate: '2026-12-07', dayPart: 'full_day' },
      { today: '2026-12-04', workingDays: 2, rules: allOff },
    );
    expect(outcome).toMatchObject({
      requestedDays: 2,
      sandwichDates: [],
      unforeseen: false,
      medicalCertificateRequired: false,
    });
  });

  it('rejects privilege leave inside the notice period unless unforeseen', () => {
    const request = {
      leaveType: 'earned' as const,
      startDate: '2026-12-08',
      endDate: '2026-12-08',
      dayPart: 'full_day' as const,
    };
    expect(() => evaluate(request, { today: '2026-12-03', workingDays: 1 })).toThrow(
      /at least 7 days in advance/,
    );
    expect(
      evaluate({ ...request, unforeseen: true }, { today: '2026-12-03', workingDays: 1 })
        .unforeseen,
    ).toBe(true);
    expect(evaluate(request, { today: '2026-12-01', workingDays: 1 }).unforeseen).toBe(false);
  });

  it('rejects casual leave applied after the late-application deadline', () => {
    const request = {
      leaveType: 'casual' as const,
      startDate: '2026-12-01',
      endDate: '2026-12-01',
      dayPart: 'full_day' as const,
    };
    // Tuesday 1 Dec -> deadline Friday 4 Dec.
    expect(() => evaluate(request, { today: '2026-12-07', workingDays: 1 })).toThrow(
      /had to be applied by 2026-12-04/,
    );
    expect(() => evaluate(request, { today: '2026-12-04', workingDays: 1 })).not.toThrow();
  });

  it('counts a sandwiched weekend for unplanned leave only', () => {
    const request = {
      leaveType: 'casual' as const,
      startDate: '2026-12-04',
      endDate: '2026-12-07',
      dayPart: 'full_day' as const,
    };
    const unplanned = evaluate(request, { today: '2026-12-04', workingDays: 2 });
    expect(unplanned).toMatchObject({ unplanned: true, requestedDays: 4 });
    expect(unplanned.sandwichDates).toEqual(['2026-12-05', '2026-12-06']);
    const planned = evaluate(request, { today: '2026-12-01', workingDays: 2 });
    expect(planned).toMatchObject({ unplanned: false, requestedDays: 2, sandwichDates: [] });
  });

  it('flags sick leave longer than two days for a medical certificate', () => {
    const base = {
      leaveType: 'casual' as const,
      startDate: '2026-12-14',
      endDate: '2026-12-16',
      dayPart: 'full_day' as const,
    };
    expect(
      evaluate({ ...base, casualKind: 'sick' }, { today: '2026-12-10', workingDays: 3 })
        .medicalCertificateRequired,
    ).toBe(true);
    expect(
      evaluate({ ...base, casualKind: 'casual' }, { today: '2026-12-10', workingDays: 3 })
        .medicalCertificateRequired,
    ).toBe(false);
    expect(
      evaluate(
        { ...base, endDate: '2026-12-15', casualKind: 'sick' },
        { today: '2026-12-10', workingDays: 2 },
      ).medicalCertificateRequired,
    ).toBe(false);
  });

  it('allows unpaid leave only once usable paid balances are used up', () => {
    const balances = [
      { leaveType: 'casual' as const, availableDays: 0 },
      { leaveType: 'earned' as const, availableDays: 4 },
    ];
    expect(() => assertUnpaidAllowed(allOn, balances, new Set())).toThrow(/4 Privilege/);
    // Privilege leave they may not use (probation) does not count.
    expect(() => assertUnpaidAllowed(allOn, balances, new Set(['earned']))).not.toThrow();
    expect(() => assertUnpaidAllowed(allOff, balances, new Set())).not.toThrow();
  });
});
