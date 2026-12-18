import { describe, expect, it } from 'vitest';

import { attendanceSourcesOn, describeAttendanceSources } from './attendance-sources.js';

describe('attendanceSourcesOn', () => {
  const periods = [
    { from: '2026-12-20', biometric: true, accessCard: true },
    { from: '2026-12-10', biometric: false, accessCard: true },
  ];

  it('uses both sources before any change', () => {
    expect(attendanceSourcesOn([], '2026-12-01')).toEqual({ biometric: true, accessCard: true });
    expect(attendanceSourcesOn(periods, '2026-12-09')).toEqual({
      biometric: true,
      accessCard: true,
    });
  });

  it('uses the latest period starting on or before the day, whatever the order', () => {
    expect(attendanceSourcesOn(periods, '2026-12-10').biometric).toBe(false);
    expect(attendanceSourcesOn(periods, '2026-12-19').biometric).toBe(false);
    expect(attendanceSourcesOn(periods, '2026-12-20').biometric).toBe(true);
  });

  it('describes each combination', () => {
    expect(describeAttendanceSources({ biometric: false, accessCard: false })).toBe(
      'Website timecard only',
    );
    expect(describeAttendanceSources({ biometric: false, accessCard: true })).toBe(
      'Access card only',
    );
  });
});
