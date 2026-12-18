import { emptyWorkContext, type AttendanceDetailsRow } from '@gnomon/shared';
import { describe, expect, it } from 'vitest';

import {
  buildAttendanceExport,
  buildMuster,
  buildMusterExport,
  countByStatus,
  datesBetween,
  NO_VALUE,
  presetRange,
  rowFlags,
  filterRowsExceptStatus as filterRows,
  groupFor,
  lateEarlyLabel,
  workModeShortLabel,
  filterRowsExceptStatus,
  nextSort,
  orderRows,
  parseSort,
  serializeSort,
} from './attendance-view';

function row(overrides: Partial<AttendanceDetailsRow> & { id: string }): AttendanceDetailsRow {
  return {
    employeeId: overrides.id,
    employeeCode: `DDI${overrides.id}`,
    employeeDisplayName: `Person ${overrides.id}`,
    departmentName: 'Compositing',
    workDate: '2026-11-19',
    status: 'absent',
    requiresReview: false,
    biometric: { status: 'none', firstAt: null, lastAt: null, workedMinutes: 0, eventCount: 0 },
    accessCard: { status: 'none', firstAt: null, lastAt: null, workedMinutes: 0, eventCount: 0 },
    website: { status: 'none', firstAt: null, lastAt: null, workedMinutes: 0, sessionCount: 0 },
    timesheets: { totalMinutes: 0, entryCount: 0, averageProgress: 0 },
    payableMinutes: 0,
    anomalies: [],
    workContext: emptyWorkContext,
    ...overrides,
  };
}

const rows = [
  row({
    id: '1',
    employeeDisplayName: 'Charu',
    departmentName: 'Roto',
    status: 'present',
    payableMinutes: 540,
  }),
  row({ id: '2', employeeDisplayName: 'Asha', departmentName: 'Paint', status: 'absent' }),
  row({
    id: '3',
    employeeDisplayName: 'Bala',
    departmentName: 'Roto',
    status: 'partial',
    payableMinutes: 300,
    workContext: { ...emptyWorkContext, workMode: 'home', shiftName: 'Night shift' },
    website: {
      status: 'complete',
      firstAt: null,
      lastAt: null,
      workedMinutes: 300,
      sessionCount: 1,
    },
  }),
];

describe('attendance view', () => {
  it('round-trips sort rules through the URL format and rejects bad input', () => {
    const rules = [
      { key: 'department', direction: 'asc' },
      { key: 'payable', direction: 'desc' },
    ] as const;
    expect(parseSort(serializeSort(rules))).toEqual(rules);
    expect(parseSort('nope:asc')).toBeNull();
    expect(parseSort('date:up')).toBeNull();
    expect(parseSort('date:asc,date:desc')).toBeNull();
  });

  it('sorts by one column on click and adds levels on shift+click', () => {
    const start = [{ key: 'date', direction: 'desc' }] as const;
    expect(nextSort(start, 'date', false)).toEqual([{ key: 'date', direction: 'asc' }]);
    expect(nextSort(start, 'employee', false)).toEqual([{ key: 'employee', direction: 'asc' }]);
    expect(nextSort(start, 'payable', true)).toEqual([
      ...start,
      { key: 'payable', direction: 'desc' },
    ]);
  });

  it('applies multi-level sorting', () => {
    const ordered = orderRows(
      rows,
      [
        { key: 'department', direction: 'asc' },
        { key: 'payable', direction: 'desc' },
      ],
      'none',
    );
    expect(ordered.map((item) => item.employeeDisplayName)).toEqual(['Asha', 'Charu', 'Bala']);
  });

  it('orders groups naturally and sorts within each group', () => {
    const byStatus = orderRows(rows, [{ key: 'employee', direction: 'asc' }], 'status');
    expect(byStatus.map((item) => item.status)).toEqual(['absent', 'partial', 'present']);
  });

  it('puts the unassigned department group last', () => {
    const withUnassigned = [
      ...rows,
      row({ id: '4', employeeDisplayName: 'Dev', departmentName: null }),
    ];
    const ordered = orderRows(
      withUnassigned,
      [{ key: 'employee', direction: 'asc' }],
      'department',
    );
    expect(ordered.map((item) => item.departmentName)).toEqual(['Paint', 'Roto', 'Roto', null]);
  });

  it('filters by work mode, evidence and search, and counts statuses', () => {
    const home = filterRowsExceptStatus(rows, { search: '', workMode: 'home', source: 'all' });
    expect(home.map((item) => item.id)).toEqual(['3']);
    const noEvidence = filterRowsExceptStatus(rows, {
      search: '',
      workMode: 'all',
      source: 'noEvidence',
    });
    expect(noEvidence).toHaveLength(2);
    expect(
      filterRowsExceptStatus(rows, { search: 'night', workMode: 'all', source: 'all' }),
    ).toHaveLength(1);
    expect(countByStatus(rows)).toMatchObject({ absent: 1, partial: 1, present: 1, leave: 0 });
  });

  it('exports exactly the visible columns, in order, with the group first', () => {
    const csv = buildAttendanceExport(
      orderRows(rows, [{ key: 'employee', direction: 'asc' }], 'department'),
      ['employee', 'workMode', 'status'],
      'department',
    );
    expect(csv.headers).toEqual([
      'Department',
      'Employee',
      'Employee code',
      'Work mode',
      'Attendance',
      'Review required',
      'Anomalies',
    ]);
    expect(csv.rows.map((cells) => [cells[0], cells[1], cells[3], cells[4]])).toEqual([
      ['Paint', 'Asha', '', 'LOP'],
      ['Roto', 'Bala', 'WFH', 'Partial'],
      ['Roto', 'Charu', '', 'Present'],
    ]);
  });

  it('shows and filters a day that moved from office to home', () => {
    const mixed = row({
      id: '9',
      workContext: { ...emptyWorkContext, workMode: 'office', workModes: ['office', 'home'] },
    });
    expect(workModeShortLabel(mixed)).toBe('WFO → WFH');
    const base = { search: '', source: 'all' } as const;
    expect(filterRows([mixed], { ...base, workMode: 'office' })).toHaveLength(1);
    expect(filterRows([mixed], { ...base, workMode: 'home' })).toHaveLength(1);
    expect(filterRows([mixed], { ...base, workMode: 'undeclared' })).toHaveLength(0);
    expect(groupFor(mixed, 'workMode').label).toBe('Office and home (WFO → WFH)');
    expect(buildAttendanceExport([mixed], ['workMode'], 'none').rows[0]).toEqual(['WFO → WFH']);
  });
});

describe('attendance review helpers', () => {
  const base = { search: '', workMode: 'all', source: 'all' } as const;

  it('flags late, early, short, LOP and corrected days', () => {
    const late = row({
      id: 'l',
      status: 'partial',
      lateMinutes: 40,
      earlyMinutes: 5,
      payableMinutes: 400,
      requiredMinutes: 540,
      biometric: {
        status: 'complete',
        firstAt: null,
        lastAt: null,
        workedMinutes: 400,
        eventCount: 2,
      },
    });
    expect([...rowFlags(late)].sort()).toEqual(['late', 'short']);
    expect([...rowFlags(row({ id: 'a' }))]).toEqual(['lop']);
    const corrected = row({ id: 'c', status: 'present', finalSource: 'hr_override' });
    expect(rowFlags(corrected).has('overridden')).toBe(true);
    expect(filterRowsExceptStatus([late, corrected], { ...base, flags: ['late'] })).toEqual([late]);
  });

  it('filters by people values, with "none" for missing ones', () => {
    const studio = row({ id: 's', locationName: 'Studio', designation: 'Artist' });
    const nowhere = row({ id: 'n', locationName: null });
    expect(filterRowsExceptStatus([studio, nowhere], { ...base, locations: ['Studio'] })).toEqual([
      studio,
    ]);
    expect(filterRowsExceptStatus([studio, nowhere], { ...base, locations: [NO_VALUE] })).toEqual([
      nowhere,
    ]);
  });

  it('works out preset ranges with Monday weeks', () => {
    // 2026-12-10 is a Thursday.
    expect(presetRange('this_week', '2026-12-10')).toEqual({
      from: '2026-12-07',
      to: '2026-12-10',
    });
    expect(presetRange('last_week', '2026-12-10')).toEqual({
      from: '2026-11-30',
      to: '2026-12-06',
    });
    expect(presetRange('last_month', '2026-03-05')).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
    });
    expect(presetRange('yesterday', '2026-01-01')).toEqual({
      from: '2025-12-31',
      to: '2025-12-31',
    });
    expect(datesBetween('2026-02-27', '2026-03-02')).toHaveLength(4);
    expect(datesBetween('-01', '-01')).toEqual([]);
    expect(datesBetween('', '2026-03-02')).toEqual([]);
  });

  it('builds the muster with codes, totals and an export', () => {
    const dates = ['2026-12-04', '2026-12-05', '2026-12-07', '2026-12-08'];
    const person = { id: 'p', employeeCode: 'P1', displayName: 'Priya', departmentName: 'Studio' };
    const rows = [
      row({
        id: 'p',
        workDate: '2026-12-04',
        status: 'present',
        payableMinutes: 540,
        lateMinutes: 30,
      }),
      row({
        id: 'p',
        workDate: '2026-12-07',
        status: 'partial',
        finalSource: 'hr_override',
        override: { status: 'half_day', reason: 'x', byName: 'HR', at: '2026-12-08T10:00:00.000Z' },
        payableMinutes: 270,
      }),
      row({ id: 'p', workDate: '2026-12-08', status: 'absent' }),
    ];
    const [line] = buildMuster([person], rows, dates);
    expect(line!.cells.map((cell) => cell.code)).toEqual(['P', 'WO', 'HD', 'LOP']);
    expect(line!.totals).toMatchObject({
      present: 1.5,
      lop: 1.5,
      weekOffs: 1,
      late: 1,
      payableMinutes: 810,
    });
    const sheet = buildMusterExport([line!], dates);
    expect(sheet.headers.slice(4, 8)).toEqual(dates);
    expect(sheet.rows[0]!.slice(0, 8)).toEqual([
      'P1',
      'Priya',
      'Studio',
      '',
      'P',
      'WO',
      'HD',
      'LOP',
    ]);
    expect(sheet.rows[0]!.at(-1)).toBe(13.5);
  });
});

describe('late / early', () => {
  it('reads late in and early out beyond the grace, on time otherwise, empty with no punches', () => {
    const start = '2026-12-10T04:00:00.000Z';
    expect(
      lateEarlyLabel(row({ id: 'a', attendanceStart: start, lateMinutes: 30, earlyMinutes: 70 })),
    ).toBe('Late 30m · Early 1h 10m');
    expect(
      lateEarlyLabel(row({ id: 'b', attendanceStart: start, lateMinutes: 10, earlyMinutes: 0 })),
    ).toBe('On time');
    expect(lateEarlyLabel(row({ id: 'c', attendanceStart: null, attendanceEnd: null }))).toBe('');
  });
});
