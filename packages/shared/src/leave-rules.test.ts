import { describe, expect, it } from 'vitest';

import {
  defaultLeaveRuleSettings,
  LeavePolicySettingsSchema,
  withRuleDefaults,
} from './leave-policy.js';
import {
  creditUnderCap,
  isUnplannedLeave,
  lateApplicationDeadline,
  needsMedicalCertificate,
  noticeDaysGiven,
  proRataJoiningCredit,
  sandwichedDates,
} from './leave-rules.js';

const noHolidays = new Set<string>();

describe('pro-rata joining credit', () => {
  it('gives the full credit when joining on the 1st', () => {
    expect(proRataJoiningCredit(1, '2026-09-01', '2026-09')).toBe(1);
  });
  it('rounds the share of the month to the nearest half day', () => {
    // 21 of 30 days = 0.7 -> 0.5
    expect(proRataJoiningCredit(1, '2026-09-10', '2026-09')).toBe(0.5);
    // 26 of 30 days = 0.87 -> 1
    expect(proRataJoiningCredit(1, '2026-09-05', '2026-09')).toBe(1);
    // 5 of 30 days = 0.17 -> 0
    expect(proRataJoiningCredit(1, '2026-09-26', '2026-09')).toBe(0);
  });
  it('does not apply outside the joining month', () => {
    expect(proRataJoiningCredit(1, '2026-08-20', '2026-09')).toBeNull();
  });
});

describe('privilege leave cap', () => {
  it('credits only up to the cap', () => {
    expect(creditUnderCap(1, 59.5, 60)).toBe(0.5);
    expect(creditUnderCap(1, 60, 60)).toBe(0);
    expect(creditUnderCap(1, 64, 60)).toBe(0);
    expect(creditUnderCap(1, 20, 60)).toBe(1);
  });
});

describe('notice and unplanned leave', () => {
  it('counts calendar days of notice', () => {
    expect(noticeDaysGiven('2026-12-01', '2026-12-08')).toBe(7);
    expect(noticeDaysGiven('2026-12-03', '2026-12-08')).toBe(5);
  });
  it('treats leave applied on or after its first day as unplanned', () => {
    expect(isUnplannedLeave('2026-12-08', '2026-12-08')).toBe(true);
    expect(isUnplannedLeave('2026-12-10', '2026-12-08')).toBe(true);
    expect(isUnplannedLeave('2026-12-07', '2026-12-08')).toBe(false);
  });
});

describe('sandwiched weekly offs and holidays', () => {
  it('counts a weekend between Friday and Monday', () => {
    // 2026-12-04 is a Friday.
    expect(sandwichedDates('2026-12-04', '2026-12-07', noHolidays)).toEqual([
      '2026-12-05',
      '2026-12-06',
    ]);
  });
  it('counts a holiday inside the range', () => {
    expect(sandwichedDates('2026-12-01', '2026-12-03', new Set(['2026-12-02']))).toEqual([
      '2026-12-02',
    ]);
  });
  it('ignores weekends at the edges of the range', () => {
    expect(sandwichedDates('2026-12-05', '2026-12-08', noHolidays)).toEqual([]);
    expect(sandwichedDates('2026-12-04', '2026-12-06', noHolidays)).toEqual([]);
  });
});

describe('late application deadline', () => {
  it('allows three working days after returning', () => {
    // Leave ends Thursday 2026-12-03 -> Fri, Mon, Tue.
    expect(lateApplicationDeadline('2026-12-03', 3, null, noHolidays)).toBe('2026-12-08');
  });
  it('uses the payroll cutoff when it comes first', () => {
    expect(lateApplicationDeadline('2026-12-24', 3, 25, noHolidays)).toBe('2026-12-25');
  });
  it('uses next month’s cutoff for leave after this month’s cutoff', () => {
    expect(lateApplicationDeadline('2026-12-28', 3, 25, noHolidays)).toBe('2026-12-31');
  });
  it('clamps the cutoff day to short months', () => {
    expect(lateApplicationDeadline('2027-02-26', 3, 31, noHolidays)).toBe('2027-02-28');
  });
});

describe('medical certificate', () => {
  it('is needed for more than the threshold', () => {
    expect(needsMedicalCertificate(2, 2)).toBe(false);
    expect(needsMedicalCertificate(3, 2)).toBe(true);
  });
});

describe('rule settings', () => {
  it('are all off by default', () => {
    expect(defaultLeaveRuleSettings.proRataJoiningMonth).toBe(false);
    expect(defaultLeaveRuleSettings.earnedBalanceCap.enabled).toBe(false);
    expect(defaultLeaveRuleSettings.earnedAdvanceNotice.enabled).toBe(false);
  });
  it('fill in rules missing from an older stored policy', () => {
    const rules = withRuleDefaults({ earnedBalanceCap: { enabled: true } });
    expect(rules.earnedBalanceCap).toEqual({ enabled: true, maxDays: 60 });
    expect(rules.sickCertificate).toEqual({ enabled: false, afterDays: 2 });
  });
  it('default when a saved policy has no rules', () => {
    const parsed = LeavePolicySettingsSchema.parse({
      employmentTypes: {
        permanent: { monthlyCasualDays: 1, monthlyEarnedDays: 1, allowedLeaveTypes: ['casual'] },
        contract: { monthlyCasualDays: 1, monthlyEarnedDays: 0, allowedLeaveTypes: ['casual'] },
      },
      probationBlocksEarned: true,
      creditEarnedDuringProbation: true,
      monthlyCreditsEnabled: false,
      monthlyCreditsFrom: null,
      casualYearEnd: 'lapse',
      earnedCarryForwardCap: null,
      compOffExpiryDays: 90,
    });
    expect(parsed.rules).toEqual(defaultLeaveRuleSettings);
  });
});
