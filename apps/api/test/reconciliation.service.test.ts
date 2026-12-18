import { DailyReconciliationDtoSchema } from '@gnomon/shared';
import { describe, expect, it } from 'vitest';

import {
  applyApprovedLeaveToReconciliation,
  applyHolidayToReconciliation,
  calculateDailyReconciliation,
  type ReconciliationInput,
} from '../src/modules/reconciliation/reconciliation.service.js';

const closedNow = new Date('2026-07-28T02:00:00.000Z');

function calculate(overrides: Partial<ReconciliationInput> = {}) {
  return calculateDailyReconciliation({
    workDate: '2026-07-27',
    now: closedNow,
    events: [],
    sessions: [],
    timeEntries: [],
    ...overrides,
  });
}

describe('calculateDailyReconciliation', () => {
  it('marks an aligned nine-hour biometric day present', () => {
    const result = calculate({
      events: [
        { source: 'biometric', eventType: 'in', occurredAt: new Date('2026-07-27T03:30:00Z') },
        { source: 'biometric', eventType: 'out', occurredAt: new Date('2026-07-27T12:30:00Z') },
        { source: 'access_card', eventType: 'entry', occurredAt: new Date('2026-07-27T03:25:00Z') },
        { source: 'access_card', eventType: 'exit', occurredAt: new Date('2026-07-27T12:35:00Z') },
      ],
      sessions: [
        {
          startedAt: new Date('2026-07-27T03:30:00Z'),
          stoppedAt: new Date('2026-07-27T12:30:00Z'),
          status: 'completed',
        },
      ],
      timeEntries: [
        {
          startedAt: new Date('2026-07-27T03:30:00Z'),
          endedAt: new Date('2026-07-27T12:30:00Z'),
          durationMinutes: 540,
          percentage: 100,
        },
      ],
    });

    expect(result.calculated).toMatchObject({
      primarySource: 'biometric',
      grossMinutes: 540,
      status: 'present',
      provisional: false,
      requiresReview: false,
      anomalies: [],
    });
    expect(result.sourceSummary.showEntries.totalMinutes).toBe(540);
    expect(() =>
      DailyReconciliationDtoSchema.parse({ id: 'daily-timecard', ...result }),
    ).not.toThrow();
  });

  it('keeps lower-priority evidence provisional when biometric punches are absent', () => {
    const result = calculate({
      events: [
        { source: 'access_card', eventType: 'entry', occurredAt: new Date('2026-07-27T03:30:00Z') },
        { source: 'access_card', eventType: 'exit', occurredAt: new Date('2026-07-27T12:30:00Z') },
      ],
      sessions: [
        {
          startedAt: new Date('2026-07-27T03:30:00Z'),
          stoppedAt: new Date('2026-07-27T12:30:00Z'),
          status: 'completed',
        },
      ],
    });

    expect(result.calculated.primarySource).toBe('access_card');
    expect(result.calculated.status).toBe('partial');
    expect(result.calculated.provisional).toBe(true);
    expect(result.calculated.anomalies).toEqual(
      expect.arrayContaining(['missing_biometric_in', 'missing_biometric_out']),
    );
  });

  it('detects source endpoints beyond the provisional tolerance', () => {
    const result = calculate({
      events: [
        { source: 'biometric', eventType: 'in', occurredAt: new Date('2026-07-27T03:30:00Z') },
        { source: 'biometric', eventType: 'out', occurredAt: new Date('2026-07-27T12:30:00Z') },
        { source: 'access_card', eventType: 'entry', occurredAt: new Date('2026-07-27T03:00:00Z') },
        { source: 'access_card', eventType: 'exit', occurredAt: new Date('2026-07-27T13:00:00Z') },
      ],
    });

    expect(result.calculated.anomalies).toContain('source_time_mismatch');
  });

  it('does not require review only because optional website evidence is absent', () => {
    const result = calculate({
      events: [
        { source: 'biometric', eventType: 'in', occurredAt: new Date('2026-07-27T03:30:00Z') },
        { source: 'biometric', eventType: 'out', occurredAt: new Date('2026-07-27T12:30:00Z') },
        { source: 'access_card', eventType: 'entry', occurredAt: new Date('2026-07-27T03:29:00Z') },
        { source: 'access_card', eventType: 'exit', occurredAt: new Date('2026-07-27T12:31:00Z') },
      ],
    });

    expect(result.sourceSummary.website.status).toBe('none');
    expect(result.calculated.anomalies).not.toContain('missing_web_start');
    expect(result.calculated.anomalies).not.toContain('missing_web_stop');
    expect(result.calculated.requiresReview).toBe(false);
  });

  it('flags show time that is outside website presence', () => {
    const result = calculate({
      now: new Date('2026-07-27T06:00:00Z'),
      sessions: [
        {
          startedAt: new Date('2026-07-27T03:30:00Z'),
          stoppedAt: new Date('2026-07-27T05:30:00Z'),
          status: 'completed',
        },
      ],
      timeEntries: [
        {
          startedAt: new Date('2026-07-27T05:00:00Z'),
          endedAt: new Date('2026-07-27T06:00:00Z'),
          durationMinutes: 60,
          percentage: 60,
        },
      ],
    });

    expect(result.calculated.workdayClosed).toBe(false);
    expect(result.calculated.anomalies).toContain('show_time_outside_web_session');
    expect(result.calculated.anomalies).not.toContain('insufficient_hours');
  });

  it('calculates live website minutes without premature missing-source anomalies', () => {
    const result = calculate({
      now: new Date('2026-07-27T06:00:00Z'),
      sessions: [
        {
          startedAt: new Date('2026-07-27T03:30:00Z'),
          stoppedAt: null,
          status: 'running',
        },
      ],
    });

    expect(result.sourceSummary.website.status).toBe('running');
    expect(result.sourceSummary.website.workedMinutes).toBe(150);
    expect(result.calculated.primarySource).toBe('website');
    expect(result.calculated.attendanceEnd).toBe('2026-07-27T06:00:00.000Z');
    expect(result.calculated.anomalies).toEqual([]);
  });

  it('starts every working day as LOP before any evidence arrives', () => {
    const openDay = calculate({ now: new Date('2026-07-27T03:00:00Z') });
    expect(openDay.calculated.workdayClosed).toBe(false);
    expect(openDay.calculated.status).toBe('absent');
    expect(openDay.calculated.requiresReview).toBe(false);

    const closedDay = calculate();
    expect(closedDay.calculated.status).toBe('absent');
  });

  it('lifts the LOP default to partial as soon as any evidence arrives', () => {
    const result = calculate({
      now: new Date('2026-07-27T04:00:00Z'),
      events: [
        { source: 'biometric', eventType: 'in', occurredAt: new Date('2026-07-27T03:30:00Z') },
      ],
    });
    expect(result.calculated.status).toBe('partial');
  });

  it('accepts a work-from-home timecard without biometric or access-card punches', () => {
    const result = calculate({
      sessions: [
        {
          startedAt: new Date('2026-07-27T03:30:00Z'),
          stoppedAt: new Date('2026-07-27T12:30:00Z'),
          status: 'completed',
          shiftName: 'Standard shift',
          shiftStartTime: '09:00',
          shiftEndTime: '18:00',
          workMode: 'home',
        },
      ],
    });

    expect(result.workContext).toMatchObject({ shiftName: 'Standard shift', workMode: 'home' });
    expect(result.calculated.primarySource).toBe('website');
    expect(result.calculated.status).toBe('present');
    expect(result.calculated.anomalies).not.toEqual(
      expect.arrayContaining(['missing_biometric_in']),
    );
    expect(result.calculated.anomalies).not.toContain('missing_access_entry');
    expect(() =>
      DailyReconciliationDtoSchema.parse({ id: 'daily-timecard', ...result }),
    ).not.toThrow();
  });

  it('keeps a short work-from-home day partial rather than LOP', () => {
    const result = calculate({
      sessions: [
        {
          startedAt: new Date('2026-07-27T03:30:00Z'),
          stoppedAt: new Date('2026-07-27T07:30:00Z'),
          status: 'completed',
          workMode: 'home',
        },
      ],
    });
    expect(result.calculated.status).toBe('partial');
    expect(result.calculated.anomalies).toEqual(['insufficient_hours']);
  });

  it('still flags missing punches for an office day recorded only on the website', () => {
    const result = calculate({
      sessions: [
        {
          startedAt: new Date('2026-07-27T03:30:00Z'),
          stoppedAt: new Date('2026-07-27T12:30:00Z'),
          status: 'completed',
          workMode: 'office',
        },
      ],
    });
    expect(result.calculated.status).toBe('partial');
    expect(result.calculated.anomalies).toEqual(
      expect.arrayContaining(['missing_biometric_in', 'missing_access_entry']),
    );
  });

  it('adds home time to office time when someone leaves early and continues from home', () => {
    const result = calculate({
      events: [
        { source: 'biometric', eventType: 'in', occurredAt: new Date('2026-07-27T03:30:00Z') },
        { source: 'biometric', eventType: 'out', occurredAt: new Date('2026-07-27T08:30:00Z') },
      ],
      sessions: [
        {
          startedAt: new Date('2026-07-27T03:30:00Z'),
          stoppedAt: new Date('2026-07-27T08:30:00Z'),
          status: 'completed',
          shiftName: 'Standard shift',
          workMode: 'office',
        },
        {
          startedAt: new Date('2026-07-27T09:30:00Z'),
          stoppedAt: new Date('2026-07-27T13:30:00Z'),
          status: 'completed',
          shiftName: 'Standard shift',
          workMode: 'home',
        },
      ],
    });
    // 5 hours at the office (biometric) + 4 hours at home (website).
    expect(result.calculated.grossMinutes).toBe(540);
    expect(result.calculated.status).toBe('present');
    expect(result.calculated.anomalies).not.toContain('insufficient_hours');
    expect(result.calculated.attendanceEnd).toBe('2026-07-27T13:30:00.000Z');
    expect(result.workContext.workModes).toEqual(['office', 'home']);
  });

  it('keeps a mixed day partial while the home session is still running', () => {
    const result = calculate({
      now: new Date('2026-07-27T12:00:00Z'),
      events: [
        { source: 'biometric', eventType: 'in', occurredAt: new Date('2026-07-27T03:30:00Z') },
        { source: 'biometric', eventType: 'out', occurredAt: new Date('2026-07-27T08:30:00Z') },
      ],
      sessions: [
        {
          startedAt: new Date('2026-07-27T09:30:00Z'),
          stoppedAt: null,
          status: 'running',
          workMode: 'home',
        },
      ],
    });
    expect(result.calculated.grossMinutes).toBe(300 + 150);
    expect(result.calculated.status).toBe('partial');
  });

  it('does not mark a closed weekend as absent', () => {
    const result = calculate({
      workDate: '2026-07-26',
      now: new Date('2026-07-27T02:00:00Z'),
    });

    expect(result.calculated.status).toBe('weekend');
    expect(result.calculated.anomalies).toEqual([]);
  });

  it('applies full-day approved leave without rewriting source evidence', () => {
    const calculated = calculate();
    const result = applyApprovedLeaveToReconciliation(calculated, 'full_day');

    expect(result.calculated).toMatchObject({
      status: 'leave',
      anomalies: [],
      provisional: false,
      requiresReview: false,
    });
    expect(result.sourceSummary).toEqual(calculated.sourceSummary);
  });

  it('reduces a half-day requirement while retaining attendance evidence', () => {
    const calculated = calculate({
      events: [
        { source: 'biometric', eventType: 'in', occurredAt: new Date('2026-07-27T03:30:00Z') },
        { source: 'biometric', eventType: 'out', occurredAt: new Date('2026-07-27T08:00:00Z') },
      ],
    });
    const result = applyApprovedLeaveToReconciliation(calculated, 'second_half');

    expect(result.calculated.requiredMinutes).toBe(270);
    expect(result.calculated.differenceMinutes).toBe(0);
    expect(result.calculated.status).toBe('present');
    expect(result.calculated.anomalies).not.toContain('insufficient_hours');
    expect(result.sourceSummary.biometric.workedMinutes).toBe(270);
  });

  it('applies a configured holiday while retaining source evidence', () => {
    const calculated = calculate();
    const result = applyHolidayToReconciliation(calculated);

    expect(result.calculated).toMatchObject({
      status: 'holiday',
      anomalies: [],
      provisional: false,
      requiresReview: false,
    });
    expect(result.sourceSummary).toEqual(calculated.sourceSummary);
  });
});

describe('attendance sources switched off', () => {
  const at = (time: string) => new Date(`2026-07-27T${time}:00Z`);
  const biometricDay = [
    { source: 'biometric' as const, eventType: 'in' as const, occurredAt: at('03:30') },
    { source: 'biometric' as const, eventType: 'out' as const, occurredAt: at('12:30') },
  ];
  const cardDay = [
    { source: 'access_card' as const, eventType: 'entry' as const, occurredAt: at('03:30') },
    { source: 'access_card' as const, eventType: 'exit' as const, occurredAt: at('12:30') },
  ];
  const officeSession = (start: string, stop: string) => ({
    startedAt: at(start),
    stoppedAt: at(stop),
    status: 'completed' as const,
    workMode: 'office' as const,
  });

  it('does not flag missing access-card punches when the access card is off', () => {
    const result = calculate({
      events: biometricDay,
      sources: { biometric: true, accessCard: false },
    });
    expect(result.calculated).toMatchObject({
      status: 'present',
      provisional: false,
      anomalies: [],
    });
  });

  it('lets a complete access-card day decide when biometric is off', () => {
    const result = calculate({
      events: [...biometricDay.slice(0, 1), ...cardDay],
      sources: { biometric: false, accessCard: true },
    });
    expect(result.sourceSummary.biometric.eventCount).toBe(0);
    expect(result.calculated).toMatchObject({
      primarySource: 'access_card',
      status: 'present',
      provisional: false,
      anomalies: [],
    });
  });

  it('keeps today’s rule unchanged: access card alone is not enough while biometric is on', () => {
    const result = calculate({ events: cardDay });
    expect(result.calculated.status).toBe('partial');
    expect(result.calculated.anomalies).toContain('missing_biometric_in');
  });

  it('uses the website timecard for office days when both are off', () => {
    const result = calculate({
      events: [...biometricDay, ...cardDay],
      sessions: [officeSession('03:30', '12:30')],
      sources: { biometric: false, accessCard: false },
    });
    expect(result.sourceSummary.biometric.eventCount).toBe(0);
    expect(result.sourceSummary.accessCard.eventCount).toBe(0);
    expect(result.calculated).toMatchObject({
      primarySource: 'website',
      grossMinutes: 540,
      status: 'present',
      provisional: false,
      anomalies: [],
    });
  });

  it('keeps a short website-only office day partial and an empty one LOP when both are off', () => {
    const sources = { biometric: false, accessCard: false };
    const short = calculate({ sessions: [officeSession('03:30', '08:30')], sources });
    expect(short.calculated.status).toBe('partial');
    expect(short.calculated.anomalies).toEqual(['insufficient_hours']);
    const empty = calculate({ events: biometricDay, sources });
    expect(empty.calculated.status).toBe('absent');
  });

  it('counts a half day of leave with a complete website day when both are off', () => {
    const calculated = calculate({
      sessions: [officeSession('03:30', '08:30')],
      sources: { biometric: false, accessCard: false },
    });
    const result = applyApprovedLeaveToReconciliation(calculated, 'first_half');
    expect(result.calculated.status).toBe('present');
  });
});
