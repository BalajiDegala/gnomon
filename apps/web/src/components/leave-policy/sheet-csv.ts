import {
  employmentTypeLabels,
  monthCreditStatusLabels,
  probationStatusLabels,
  type EmploymentType,
  type LeavePolicyPerson,
  type LeaveSheetRow,
  type ProbationStatus,
} from '@gnomon/shared';

import type { CsvValue } from '../../lib/csv';

/** Columns the import reads; everything else in the file is ignored. */
export const editableCsvHeaders = [
  'Employee code',
  'Employment type',
  'Probation',
  'Probation end',
  'Joined',
  'Casual/Sick',
  'Privilege',
  'Comp off',
] as const;

/** The export: importable columns plus read-only context. */
export function leaveSheetCsv(people: readonly LeavePolicyPerson[]): {
  headers: string[];
  rows: CsvValue[][];
} {
  return {
    headers: [
      'Employee code',
      'Employee',
      'Department',
      'Designation',
      'Employment type',
      'Probation',
      'Probation end',
      'Joined',
      'Casual/Sick',
      'Privilege',
      'Comp off',
      'Comp off expiring',
      'Credited this year',
      'This month CL',
      'This month PL',
      'Month status',
    ],
    rows: people.map((person) => [
      person.employeeCode,
      person.name,
      person.department ?? '',
      person.designation ?? '',
      employmentTypeLabels[person.employmentType],
      probationStatusLabels[person.probationStatus],
      person.probationEndDate ?? '',
      person.joiningDate ?? '',
      person.balances.casual,
      person.balances.earned,
      person.balances.comp_off,
      person.compOffExpiring
        ? `${person.compOffExpiring.days} by ${person.compOffExpiring.on}`
        : '',
      person.creditedThisYear,
      person.month.casual,
      person.month.earned,
      `${monthCreditStatusLabels[person.month.status]}${person.month.note ? ` (${person.month.note})` : ''}`,
    ]),
  };
}

const normalise = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

type Column =
  | 'code'
  | 'employmentType'
  | 'probationStatus'
  | 'probationEndDate'
  | 'joiningDate'
  | 'casual'
  | 'earned'
  | 'comp_off';

const headerAliases: Record<Column, string[]> = {
  code: ['employeecode', 'code', 'empcode', 'employeeid', 'empid', 'empno', 'employeeno'],
  employmentType: ['employmenttype', 'type', 'employment'],
  probationStatus: ['probation', 'probationstatus'],
  probationEndDate: ['probationend', 'probationenddate', 'probationuntil', 'confirmationdate'],
  joiningDate: ['joined', 'joiningdate', 'dateofjoining', 'doj', 'joindate'],
  casual: ['casualsick', 'casual', 'cl', 'casualleave', 'sick', 'sl'],
  earned: ['privilege', 'pl', 'earned', 'privilegeleave', 'earnedleave', 'el'],
  comp_off: ['compoff', 'co', 'compensatoryoff'],
};

const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** YYYY-MM-DD, DD-MM-YYYY, DD/MM/YYYY or DD-Mon-YYYY → YYYY-MM-DD; null if unreadable. */
export function readDate(text: string): string | null {
  const value = text.trim();
  let year: number;
  let month: number;
  let day: number;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
  if (match) [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else if ((match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(value))) {
    [day, month, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else if ((match = /^(\d{1,2})[\s/-]([a-z]{3})[a-z]*[\s/-](\d{2,4})$/i.exec(value))) {
    day = Number(match[1]);
    month = months.indexOf(match[2]!.toLowerCase()) + 1;
    year = Number(match[3]!.length === 2 ? `20${match[3]}` : match[3]);
  } else return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    month < 1 ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date.toISOString().slice(0, 10);
}

function readEmploymentType(text: string): EmploymentType | null {
  const value = normalise(text);
  if (['permanent', 'perm', 'fulltime', 'employee'].includes(value)) return 'permanent';
  if (['contract', 'contractor', 'consultant', 'temp', 'temporary'].includes(value)) {
    return 'contract';
  }
  return null;
}

function readProbation(text: string): ProbationStatus | null {
  const value = normalise(text);
  if (['onprobation', 'probation', 'yes', 'y', 'true'].includes(value)) return 'on_probation';
  if (['confirmed', 'confirm', 'no', 'n', 'false'].includes(value)) return 'confirmed';
  return null;
}

export interface ParsedLeaveSheet {
  rows: LeaveSheetRow[];
  /** Problems found while reading the file (the server checks the rest). */
  errors: Array<{ line?: number; message: string }>;
  /** Columns that will be read, by their heading in the file. */
  columns: string[];
}

/**
 * Turns an uploaded CSV into sheet rows. Blank cells change nothing; "-"
 * clears a date. Unknown columns are ignored so an export can be re-imported.
 */
export function readLeaveSheetCsv(cells: readonly (readonly string[])[]): ParsedLeaveSheet {
  const [header, ...body] = cells;
  if (!header) return { rows: [], errors: [{ message: 'The file is empty' }], columns: [] };
  const index = new Map<Column, number>();
  const columns: string[] = [];
  header.forEach((title, position) => {
    const key = normalise(title);
    const column = (Object.keys(headerAliases) as Column[]).find((name) =>
      headerAliases[name].includes(key),
    );
    if (column && !index.has(column)) {
      index.set(column, position);
      if (column !== 'code') columns.push(title.trim());
    }
  });
  if (!index.has('code')) {
    return {
      rows: [],
      errors: [{ message: 'Add an "Employee code" column so people can be matched' }],
      columns,
    };
  }
  if (columns.length === 0) {
    return {
      rows: [],
      errors: [
        {
          message: `Nothing to change. Include at least one of: ${editableCsvHeaders.slice(1).join(', ')}`,
        },
      ],
      columns,
    };
  }

  const rows: LeaveSheetRow[] = [];
  const errors: ParsedLeaveSheet['errors'] = [];
  body.forEach((cellsInRow, offset) => {
    const line = offset + 2;
    const cell = (column: Column) => {
      const position = index.get(column);
      return position === undefined ? '' : (cellsInRow[position] ?? '').trim();
    };
    const code = cell('code');
    if (!code) {
      errors.push({ line, message: 'No employee code' });
      return;
    }
    const row: LeaveSheetRow = { line, employeeCode: code };
    const problems: string[] = [];

    const type = cell('employmentType');
    if (type) {
      const value = readEmploymentType(type);
      if (value) row.employmentType = value;
      else problems.push(`employment type "${type}" (use Permanent or Contract)`);
    }
    const probation = cell('probationStatus');
    if (probation) {
      const value = readProbation(probation);
      if (value) row.probationStatus = value;
      else problems.push(`probation "${probation}" (use On probation or Confirmed)`);
    }
    for (const column of ['probationEndDate', 'joiningDate'] as const) {
      const text = cell(column);
      if (!text) continue;
      if (text === '-') {
        row[column] = null;
        continue;
      }
      const value = readDate(text);
      if (value) row[column] = value;
      else problems.push(`date "${text}" (use YYYY-MM-DD or DD-MM-YYYY)`);
    }
    for (const column of ['casual', 'earned', 'comp_off'] as const) {
      const text = cell(column);
      if (!text) continue;
      const value = Number(text);
      if (!Number.isFinite(value) || value < 0 || value > 365 || !Number.isInteger(value * 4)) {
        problems.push(`balance "${text}" (use 0–365 in steps of 0.25)`);
        continue;
      }
      row.balances = { ...row.balances, [column]: value };
    }

    if (problems.length) {
      errors.push({ line, message: `${code}: unreadable ${problems.join(', ')}` });
      return;
    }
    rows.push(row);
  });
  return { rows, errors, columns };
}
