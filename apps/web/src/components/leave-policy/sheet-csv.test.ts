import { describe, expect, it } from 'vitest';

import { buildCsv, parseCsv } from '../../lib/csv';
import { readDate, readLeaveSheetCsv } from './sheet-csv';

describe('parseCsv', () => {
  it('reads quotes, doubled quotes, CRLF, BOM and the formula guard', () => {
    const text = `﻿${buildCsv(
      ['A', 'B'],
      [
        ['x, "y"', '-1'],
        ['', 'z'],
      ],
    )}\r\n\r\n`;
    expect(parseCsv(text)).toEqual([
      ['A', 'B'],
      ['x, "y"', '-1'],
      ['', 'z'],
    ]);
  });
});

describe('readDate', () => {
  it('accepts ISO and Indian day-first dates', () => {
    expect(readDate('2026-03-05')).toBe('2026-03-05');
    expect(readDate('05/03/2026')).toBe('2026-03-05');
    expect(readDate('5-Mar-2026')).toBe('2026-03-05');
    expect(readDate('31/02/2026')).toBeNull();
    expect(readDate('soon')).toBeNull();
  });
});

describe('readLeaveSheetCsv', () => {
  it('maps known columns, ignores the rest and skips blank cells', () => {
    const parsed = readLeaveSheetCsv([
      [
        'Employee code',
        'Employee',
        'Employment type',
        'Probation',
        'Probation end',
        'Joined',
        'Casual/Sick',
        'Privilege',
        'Comp off',
      ],
      ['E1', 'Asha', 'Contract', 'On probation', '30-06-2026', '', '2.5', '', '1'],
      ['E2', 'Ravi', '', 'Confirmed', '', '-', '', '0', ''],
      ['', 'Nobody', 'Permanent', '', '', '', '', '', ''],
      ['E3', 'Bad', 'Intern', '', '', '', '1.3', '', ''],
    ]);
    expect(parsed.rows).toEqual([
      {
        line: 2,
        employeeCode: 'E1',
        employmentType: 'contract',
        probationStatus: 'on_probation',
        probationEndDate: '2026-06-30',
        balances: { casual: 2.5, comp_off: 1 },
      },
      {
        line: 3,
        employeeCode: 'E2',
        probationStatus: 'confirmed',
        joiningDate: null,
        balances: { earned: 0 },
      },
    ]);
    expect(parsed.errors.map((error) => error.line)).toEqual([4, 5]);
    expect(parsed.errors[1]!.message).toContain('Intern');
  });

  it('needs an employee code column and something to change', () => {
    expect(readLeaveSheetCsv([['Name'], ['x']]).errors[0]!.message).toMatch(/Employee code/);
    expect(
      readLeaveSheetCsv([
        ['Code', 'Name'],
        ['E1', 'x'],
      ]).errors[0]!.message,
    ).toMatch(/Nothing to change/);
  });
});
