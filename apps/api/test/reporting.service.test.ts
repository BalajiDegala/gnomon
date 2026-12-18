import { describe, expect, it } from 'vitest';

import {
  assertReportDateRange,
  completeWorkContext,
} from '../src/modules/reporting/reporting.service.js';

describe('workforce report date range', () => {
  it('accepts a 92-day reporting window', () => {
    expect(() =>
      assertReportDateRange({ dateFrom: '2026-05-02', dateTo: '2026-08-01' }),
    ).not.toThrow();
  });

  it('rejects a reporting window longer than 92 days', () => {
    expect(() =>
      assertReportDateRange({ dateFrom: '2026-05-01', dateTo: '2026-08-01' }),
    ).toThrowError(/limited to 92 days/i);
  });
});

describe('attendance shift and work mode', () => {
  const empty = {
    shiftId: null,
    shiftName: null,
    shiftStartTime: null,
    shiftEndTime: null,
    workMode: null,
    workModes: [],
  };
  const standard = { id: 'shift-1', name: 'Standard shift', startTime: '09:00', endTime: '18:00' };
  const day = {
    status: 'present',
    officeEvidence: true,
    expectedStart: new Date('2026-12-10T03:30:00Z'), // 09:00 India
    expectedEnd: new Date('2026-12-10T12:30:00Z'), // 18:00 India
  };

  it('fills the default shift and office for a day known only from door punches', () => {
    const result = completeWorkContext(empty, day, standard);
    expect(result.workContext).toMatchObject({
      shiftId: 'shift-1',
      shiftName: 'Standard shift',
      shiftStartTime: '09:00',
      shiftEndTime: '18:00',
      workMode: 'office',
      workModes: ['office'],
    });
    expect(result.workContextSource).toEqual({ shift: 'default', mode: 'punches' });
  });

  it('keeps a chosen shift and shows office then home when home sessions follow punches', () => {
    const chosen = {
      ...empty,
      shiftName: 'Night',
      shiftStartTime: '21:00',
      shiftEndTime: '06:00',
      workMode: 'home' as const,
      workModes: ['home' as const],
    };
    const result = completeWorkContext(chosen, day, standard);
    expect(result.workContext.shiftName).toBe('Night');
    expect(result.workContext.workModes).toEqual(['office', 'home']);
    expect(result.workContextSource).toEqual({ shift: 'chosen', mode: 'mixed' });
  });

  it('names other hours plainly and leaves weekends and LOP days without a mode', () => {
    const tenToSeven = completeWorkContext(
      empty,
      {
        ...day,
        expectedStart: new Date('2026-12-10T04:30:00Z'),
        expectedEnd: new Date('2026-12-10T13:30:00Z'),
      },
      standard,
    );
    expect(tenToSeven.workContext).toMatchObject({
      shiftId: null,
      shiftName: 'Standard hours',
      shiftStartTime: '10:00',
    });
    const weekend = completeWorkContext(
      empty,
      { ...day, status: 'weekend', officeEvidence: false },
      standard,
    );
    expect(weekend.workContextSource).toEqual({ shift: null, mode: null });
    const lop = completeWorkContext(
      empty,
      { ...day, status: 'absent', officeEvidence: false },
      standard,
    );
    expect(lop.workContextSource).toEqual({ shift: 'default', mode: null });
  });
});
