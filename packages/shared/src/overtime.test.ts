import { describe, expect, it } from 'vitest';

import {
  OvertimeSettingsSchema,
  applyCarryForward,
  calculateOvertime,
  carryForwardFor,
  defaultOvertimeSettings,
  firstStepTotalHours,
  formatCompOffDays,
} from './overtime.js';

const hours = (value: number) => value * 60;

describe('calculateOvertime', () => {
  it.each([
    [13.5, 0, hours(4.5)],
    [14, 0.5, 0],
    [15, 0.5, hours(1)],
    [16, 1, 0],
    [18, 1, hours(2)],
    [21, 1.5, 0],
    [22, 1.5, hours(1)],
    [24, 2, 0],
  ])('%s h worked earns %s days with %s minutes left', (worked, days, leftover) => {
    const result = calculateOvertime(hours(worked), defaultOvertimeSettings);
    expect(result.earnedDays).toBe(days);
    expect(result.leftoverMinutes).toBe(leftover);
  });

  it('moves every total down by an hour with an 8-hour day', () => {
    const settings = { ...defaultOvertimeSettings, normalDayHours: 8 as const };
    expect(calculateOvertime(hours(13), settings).earnedDays).toBe(0.5);
    expect(calculateOvertime(hours(15), settings).earnedDays).toBe(1);
    expect(firstStepTotalHours(settings)).toBe(13);
  });
});

describe('carry forward', () => {
  it('carries the leftover only for continuous work at or over the minimum', () => {
    const long = calculateOvertime(hours(18), defaultOvertimeSettings);
    expect(carryForwardFor(long, true, defaultOvertimeSettings)).toBe(hours(2));
    expect(carryForwardFor(long, false, defaultOvertimeSettings)).toBe(0);
    const short = calculateOvertime(hours(15), defaultOvertimeSettings);
    expect(carryForwardFor(short, true, defaultOvertimeSettings)).toBe(0);
    expect(
      carryForwardFor(long, true, { ...defaultOvertimeSettings, carryForwardEnabled: false }),
    ).toBe(0);
  });

  it('fills a short next day and is dropped when the day is already full', () => {
    expect(applyCarryForward(hours(5), hours(2), 9)).toEqual({
      usedMinutes: hours(2),
      dropped: false,
    });
    expect(applyCarryForward(hours(8), hours(2), 9)).toEqual({
      usedMinutes: hours(1),
      dropped: false,
    });
    expect(applyCarryForward(hours(9), hours(2), 9)).toEqual({ usedMinutes: 0, dropped: true });
  });
});

describe('settings', () => {
  it('rejects steps out of order or beyond 24 hours', () => {
    const bad = OvertimeSettingsSchema.safeParse({
      ...defaultOvertimeSettings,
      steps: [
        { extraHours: 7, days: 1 },
        { extraHours: 5, days: 0.5 },
      ],
    });
    expect(bad.success).toBe(false);
    const tooLong = OvertimeSettingsSchema.safeParse({
      ...defaultOvertimeSettings,
      steps: [{ extraHours: 16, days: 2 }],
    });
    expect(tooLong.success).toBe(false);
    expect(OvertimeSettingsSchema.safeParse(defaultOvertimeSettings).success).toBe(true);
  });

  it('formats days', () => {
    expect(formatCompOffDays(0.5)).toBe('½ day');
    expect(formatCompOffDays(1)).toBe('1 day');
    expect(formatCompOffDays(1.5)).toBe('1½ days');
    expect(formatCompOffDays(2)).toBe('2 days');
  });
});

describe('MyOvertimeQuerySchema', () => {
  it('accepts no period or a forward period of up to 400 days', async () => {
    const { MyOvertimeQuerySchema } = await import('./overtime.js');
    expect(MyOvertimeQuerySchema.safeParse({}).success).toBe(true);
    expect(MyOvertimeQuerySchema.safeParse({ from: '2026-01-01', to: '2026-12-31' }).success).toBe(
      true,
    );
  });

  it('rejects half a period, a backwards one and one over 400 days', async () => {
    const { MyOvertimeQuerySchema } = await import('./overtime.js');
    expect(MyOvertimeQuerySchema.safeParse({ from: '2026-01-01' }).success).toBe(false);
    expect(MyOvertimeQuerySchema.safeParse({ from: '2026-02-01', to: '2026-01-01' }).success).toBe(
      false,
    );
    expect(MyOvertimeQuerySchema.safeParse({ from: '2025-01-01', to: '2026-12-31' }).success).toBe(
      false,
    );
  });
});
