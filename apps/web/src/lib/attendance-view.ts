import { attendanceStatusLabels, type AttendanceDetailsRow } from '@gnomon/shared';

import type { CsvValue } from './csv';

/* ------------------------------------------------------------------ types */

export const attendanceSortKeys = [
  'employee',
  'department',
  'date',
  'shift',
  'workMode',
  'timing',
  'biometricIn',
  'biometricOut',
  'biometricDuration',
  'accessEntry',
  'accessExit',
  'accessDuration',
  'website',
  'timesheets',
  'payable',
  'status',
] as const;
export type AttendanceSortKey = (typeof attendanceSortKeys)[number];

export const attendanceColumnIds = [
  'employee',
  'department',
  'date',
  'shift',
  'workMode',
  'timing',
  'biometricIn',
  'biometricOut',
  'biometricSummary',
  'accessEntry',
  'accessExit',
  'accessSummary',
  'website',
  'timesheets',
  'payable',
  'status',
] as const;
export type AttendanceColumnId = (typeof attendanceColumnIds)[number];

export const attendanceGroupOptions = [
  'none',
  'employee',
  'department',
  'date',
  'status',
  'workMode',
  'shift',
] as const;
export type AttendanceGroupBy = (typeof attendanceGroupOptions)[number];

export const attendanceSourceFilters = [
  'all',
  'biometric',
  'accessCard',
  'website',
  'timesheets',
  'noEvidence',
] as const;
export type AttendanceSourceFilter = (typeof attendanceSourceFilters)[number];

export const workModeFilters = ['all', 'office', 'home', 'undeclared'] as const;
export type WorkModeFilter = (typeof workModeFilters)[number];

export type AttendanceStatus = AttendanceDetailsRow['status'];
export const attendanceStatusOrder: readonly AttendanceStatus[] = [
  'absent',
  'partial',
  'present',
  'pending_regularisation',
  'leave',
  'holiday',
  'weekend',
];
export const attendanceStatusFilters = ['all', ...attendanceStatusOrder] as const;
export type AttendanceStatusFilter = (typeof attendanceStatusFilters)[number];

export interface SortRule {
  key: AttendanceSortKey;
  direction: 'asc' | 'desc';
}

export interface AttendanceFilters {
  search: string;
  status: AttendanceStatusFilter;
  workMode: WorkModeFilter;
  source: AttendanceSourceFilter;
  /** People filters: values as shown, or NO_VALUE for "none". Empty = everyone. */
  departments?: readonly string[];
  locations?: readonly string[];
  designations?: readonly string[];
  employmentTypes?: readonly string[];
  managers?: readonly string[];
  shifts?: readonly string[];
  /** Day issues: a row must have at least one of them. */
  flags?: readonly AttendanceFlag[];
}

/** Filter value for "no department / location / …". */
export const NO_VALUE = '__none__';

/** Minutes of grace before a day counts as a late start or an early finish. */
export const LATE_GRACE_MINUTES = 15;

export const attendanceFlags = [
  'late',
  'early',
  'short',
  'review',
  'lop',
  'pending',
  'overridden',
] as const;
export type AttendanceFlag = (typeof attendanceFlags)[number];
export const attendanceFlagLabels: Record<AttendanceFlag, string> = {
  late: `Late in (over ${LATE_GRACE_MINUTES} min)`,
  early: `Early out (over ${LATE_GRACE_MINUTES} min)`,
  short: 'Short hours',
  review: 'Needs review',
  lop: 'LOP',
  pending: 'Waiting for a request',
  overridden: 'Corrected by HR',
};

function hasEvidence(row: AttendanceDetailsRow): boolean {
  return (
    row.biometric.eventCount > 0 || row.accessCard.eventCount > 0 || row.website.sessionCount > 0
  );
}

/** The issues of a day, for the Issues filter and the day panel. */
export function rowFlags(row: AttendanceDetailsRow): Set<AttendanceFlag> {
  const flags = new Set<AttendanceFlag>();
  if ((row.lateMinutes ?? 0) > LATE_GRACE_MINUTES) flags.add('late');
  if ((row.earlyMinutes ?? 0) > LATE_GRACE_MINUTES) flags.add('early');
  if (
    hasEvidence(row) &&
    ['present', 'partial'].includes(row.status) &&
    row.payableMinutes < (row.requiredMinutes ?? 540)
  ) {
    flags.add('short');
  }
  if (row.requiresReview) flags.add('review');
  if (row.status === 'absent') flags.add('lop');
  if (row.status === 'pending_regularisation') flags.add('pending');
  if (row.finalSource === 'hr_override') flags.add('overridden');
  return flags;
}

/** The value a row has for a people filter. */
export function personValue(
  row: Pick<
    AttendanceDetailsRow,
    'departmentName' | 'locationName' | 'designation' | 'employmentType' | 'reportingManagerName'
  >,
  key: 'departments' | 'locations' | 'designations' | 'employmentTypes' | 'managers',
): string {
  const value = {
    departments: row.departmentName,
    locations: row.locationName,
    designations: row.designation,
    employmentTypes: row.employmentType,
    managers: row.reportingManagerName,
  }[key];
  return value || NO_VALUE;
}

const personFilterKeys = [
  'departments',
  'locations',
  'designations',
  'employmentTypes',
  'managers',
] as const;

/** Whether a person (or a row's person) matches the people filters. */
export function matchesPeopleFilters(
  person: Parameters<typeof personValue>[0],
  filters: Pick<AttendanceFilters, (typeof personFilterKeys)[number]>,
): boolean {
  return personFilterKeys.every((key) => {
    const wanted = filters[key];
    return !wanted?.length || wanted.includes(personValue(person, key));
  });
}

/* ------------------------------------------------------------ formatting */

export function formatMinutes(minutes: number): string {
  if (!minutes) return '0h 00m';
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

export function formatTime(value: string | null): string {
  if (!value) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: 'Asia/Kolkata',
  }).format(new Date(value));
}

export function formatWorkDate(workDate: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${workDate}T00:00:00.000Z`));
}

export function humanize(value: string): string {
  return value.replaceAll('_', ' ').replace(/\b\w/g, (character) => character.toUpperCase());
}

/** Work modes used on the day, in order; older rows only have the single mode. */
export function dayWorkModes(row: AttendanceDetailsRow): Array<'office' | 'home'> {
  if (row.workContext.workModes?.length) return row.workContext.workModes;
  return row.workContext.workMode ? [row.workContext.workMode] : [];
}

/** "WFO", "WFH" or "WFO → WFH" for a day that moved from office to home. */
export function workModeShortLabel(row: AttendanceDetailsRow): string {
  return dayWorkModes(row)
    .map((mode) => (mode === 'home' ? 'WFH' : 'WFO'))
    .join(' → ');
}

/** Minutes late in plus minutes early out; null for a day with no in or out. */
export function lateEarlyMinutes(row: AttendanceDetailsRow): number | null {
  if (!row.attendanceStart && !row.attendanceEnd) return null;
  return (row.lateMinutes ?? 0) + (row.earlyMinutes ?? 0);
}

function shortMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}h ${String(minutes % 60).padStart(2, '0')}m` : `${minutes}m`;
}

/** "Late 25m · Early 1h 10m", "On time", or "" with no in or out (grace applies). */
export function lateEarlyLabel(row: AttendanceDetailsRow): string {
  if (lateEarlyMinutes(row) === null) return '';
  const parts: string[] = [];
  if ((row.lateMinutes ?? 0) > LATE_GRACE_MINUTES)
    parts.push(`Late ${shortMinutes(row.lateMinutes ?? 0)}`);
  if ((row.earlyMinutes ?? 0) > LATE_GRACE_MINUTES)
    parts.push(`Early ${shortMinutes(row.earlyMinutes ?? 0)}`);
  return parts.join(' · ') || 'On time';
}

/* ---------------------------------------------------------------- sorting */

export const defaultSort: readonly SortRule[] = [{ key: 'date', direction: 'desc' }];

/** Default direction when a column is first sorted: newest dates and largest totals first. */
export function initialDirection(key: AttendanceSortKey): 'asc' | 'desc' {
  return [
    'date',
    'biometricDuration',
    'accessDuration',
    'website',
    'timesheets',
    'payable',
    'timing',
  ].includes(key)
    ? 'desc'
    : 'asc';
}

export function serializeSort(rules: readonly SortRule[]): string {
  return rules.map((rule) => `${rule.key}:${rule.direction}`).join(',');
}

export function parseSort(value: string): SortRule[] | null {
  const rules: SortRule[] = [];
  for (const part of value.split(',')) {
    const [key, direction] = part.split(':');
    if (!attendanceSortKeys.includes(key as AttendanceSortKey)) return null;
    if (direction !== 'asc' && direction !== 'desc') return null;
    if (rules.some((rule) => rule.key === key)) return null;
    rules.push({ key: key as AttendanceSortKey, direction });
  }
  return rules.length > 0 && rules.length <= 3 ? rules : null;
}

/**
 * Click sorts by one column (clicking the only sorted column flips it).
 * Shift+click adds the column as another level, or flips it if present.
 */
export function nextSort(
  rules: readonly SortRule[],
  key: AttendanceSortKey,
  additive: boolean,
): SortRule[] {
  const existing = rules.find((rule) => rule.key === key);
  const flipped = (rule: SortRule): SortRule => ({
    ...rule,
    direction: rule.direction === 'asc' ? 'desc' : 'asc',
  });
  if (additive) {
    if (existing) return rules.map((rule) => (rule.key === key ? flipped(rule) : rule));
    return [...rules, { key, direction: initialDirection(key) }].slice(-3);
  }
  if (existing && rules.length === 1) return [flipped(existing)];
  return [{ key, direction: existing?.direction ?? initialDirection(key) }];
}

const statusRank = new Map(attendanceStatusOrder.map((status, index) => [status, index]));

export function sortValue(
  row: AttendanceDetailsRow,
  key: AttendanceSortKey,
): string | number | null {
  switch (key) {
    case 'employee':
      return `${row.employeeDisplayName} ${row.employeeCode}`;
    case 'department':
      return row.departmentName;
    case 'date':
      return row.workDate;
    case 'shift':
      return row.workContext.shiftName;
    case 'workMode':
      return workModeShortLabel(row) || null;
    case 'timing':
      return lateEarlyMinutes(row);
    case 'biometricIn':
      return row.biometric.firstAt;
    case 'biometricOut':
      return row.biometric.lastAt;
    case 'biometricDuration':
      return row.biometric.workedMinutes;
    case 'accessEntry':
      return row.accessCard.firstAt;
    case 'accessExit':
      return row.accessCard.lastAt;
    case 'accessDuration':
      return row.accessCard.workedMinutes;
    case 'website':
      return row.website.workedMinutes;
    case 'timesheets':
      return row.timesheets.totalMinutes;
    case 'payable':
      return row.payableMinutes;
    case 'status':
      return statusRank.get(row.status) ?? 99;
  }
}

/**
 * One shared collator: localeCompare with options builds a new one on every
 * call, which makes sorting tens of thousands of rows take seconds.
 */
const textOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const groupOrder = new Intl.Collator(undefined, { numeric: true });
const plainOrder = new Intl.Collator();

/** Empty values always sort last, whichever the direction. */
function compareValues(
  left: string | number | null,
  right: string | number | null,
  direction: 'asc' | 'desc',
): number {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  const sign = direction === 'asc' ? 1 : -1;
  if (typeof left === 'number' && typeof right === 'number') return (left - right) * sign;
  return textOrder.compare(String(left), String(right)) * sign;
}

export function compareRows(
  left: AttendanceDetailsRow,
  right: AttendanceDetailsRow,
  rules: readonly SortRule[],
): number {
  for (const rule of rules) {
    const result = compareValues(
      sortValue(left, rule.key),
      sortValue(right, rule.key),
      rule.direction,
    );
    if (result) return result;
  }
  return (
    plainOrder.compare(left.employeeDisplayName, right.employeeDisplayName) ||
    (left.workDate < right.workDate ? 1 : left.workDate > right.workDate ? -1 : 0)
  );
}

/* ---------------------------------------------------------------- filters */

function matchesSource(row: AttendanceDetailsRow, source: AttendanceSourceFilter): boolean {
  switch (source) {
    case 'all':
      return true;
    case 'biometric':
      return row.biometric.eventCount > 0;
    case 'accessCard':
      return row.accessCard.eventCount > 0;
    case 'website':
      return row.website.sessionCount > 0;
    case 'timesheets':
      return row.timesheets.entryCount > 0;
    case 'noEvidence':
      return (
        row.biometric.eventCount === 0 &&
        row.accessCard.eventCount === 0 &&
        row.website.sessionCount === 0
      );
  }
}

function matchesWorkMode(row: AttendanceDetailsRow, workMode: WorkModeFilter): boolean {
  if (workMode === 'all') return true;
  const modes = dayWorkModes(row);
  if (workMode === 'undeclared') return modes.length === 0;
  // A day that moved from office to home matches both filters.
  return modes.includes(workMode);
}

function matchesSearch(row: AttendanceDetailsRow, term: string): boolean {
  if (!term) return true;
  return [
    row.employeeCode,
    row.employeeDisplayName,
    row.departmentName ?? '',
    row.workDate,
    attendanceStatusLabels[row.status],
    row.workContext.shiftName ?? '',
    workModeShortLabel(row),
  ]
    .join(' ')
    .toLowerCase()
    .includes(term);
}

/** Applies every filter except status; status chips show counts over this set. */
export function filterRowsExceptStatus(
  rows: readonly AttendanceDetailsRow[],
  filters: Omit<AttendanceFilters, 'status'>,
): AttendanceDetailsRow[] {
  const term = filters.search.trim().toLowerCase();
  return rows.filter(
    (row) =>
      matchesSource(row, filters.source) &&
      matchesWorkMode(row, filters.workMode) &&
      matchesSearch(row, term) &&
      matchesPeopleFilters(row, filters) &&
      (!filters.shifts?.length || filters.shifts.includes(row.workContext.shiftName || NO_VALUE)) &&
      (!filters.flags?.length ||
        (() => {
          const flags = rowFlags(row);
          return filters.flags.some((flag) => flags.has(flag));
        })()),
  );
}

/* ------------------------------------------------------------- date range */

export const rangePresets = [
  'today',
  'yesterday',
  'this_week',
  'last_week',
  'this_month',
  'last_month',
] as const;
export type RangePreset = (typeof rangePresets)[number];
export const rangePresetLabels: Record<RangePreset, string> = {
  today: 'Today',
  yesterday: 'Yesterday',
  this_week: 'This week',
  last_week: 'Last week',
  this_month: 'This month',
  last_month: 'Last month',
};

function isWorkDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00.000Z`));
}

export function shiftDate(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** Today's work date in India (the workday starts at 07:00). */
export function todayWorkDate(now = new Date()): string {
  return new Date(now.getTime() + (330 - 420) * 60_000).toISOString().slice(0, 10);
}

function monthEnd(date: string): string {
  const value = new Date(`${date.slice(0, 7)}-01T00:00:00.000Z`);
  value.setUTCMonth(value.getUTCMonth() + 1, 0);
  return value.toISOString().slice(0, 10);
}

/** From–to work dates of a preset (weeks start on Monday). */
export function presetRange(preset: RangePreset, today: string): { from: string; to: string } {
  const weekday = new Date(`${today}T00:00:00.000Z`).getUTCDay() || 7;
  const monday = shiftDate(today, 1 - weekday);
  switch (preset) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday':
      return { from: shiftDate(today, -1), to: shiftDate(today, -1) };
    case 'this_week':
      return { from: monday, to: today };
    case 'last_week':
      return { from: shiftDate(monday, -7), to: shiftDate(monday, -1) };
    case 'this_month':
      return { from: `${today.slice(0, 7)}-01`, to: today };
    case 'last_month': {
      const lastDay = shiftDate(`${today.slice(0, 7)}-01`, -1);
      return { from: `${lastDay.slice(0, 7)}-01`, to: lastDay };
    }
  }
}

/** The whole month of a YYYY-MM. */
export function monthRange(month: string): { from: string; to: string } {
  return { from: `${month}-01`, to: monthEnd(`${month}-01`) };
}

/** Every date from–to (inclusive). */
export function datesBetween(from: string, to: string): string[] {
  const dates: string[] = [];
  if (!isWorkDate(from) || !isWorkDate(to)) return dates;
  for (let date = from; date <= to && dates.length < 400; date = shiftDate(date, 1)) {
    dates.push(date);
  }
  return dates;
}

export function isWeekend(date: string): boolean {
  const weekday = new Date(`${date}T00:00:00.000Z`).getUTCDay();
  return weekday === 0 || weekday === 6;
}

/* ------------------------------------------------------------ muster grid */

export type MusterCode = 'P' | 'HD' | 'PT' | 'LOP' | 'L' | 'H' | 'WO' | 'PR' | '';
export const musterCodeLabels: Record<Exclude<MusterCode, ''>, string> = {
  P: 'Present',
  HD: 'Half day',
  PT: 'Partial (incomplete or short)',
  LOP: 'LOP (no attendance)',
  L: 'Leave',
  H: 'Holiday',
  WO: 'Week off',
  PR: 'Waiting for a regularisation',
};

/** The code shown for a day; days without a row are week offs or blank. */
export function musterCode(row: AttendanceDetailsRow | undefined, date: string): MusterCode {
  if (!row) return isWeekend(date) ? 'WO' : '';
  if (row.override) {
    return row.override.status === 'present'
      ? 'P'
      : row.override.status === 'half_day'
        ? 'HD'
        : 'LOP';
  }
  switch (row.status) {
    case 'present':
      return 'P';
    case 'partial':
      return 'PT';
    case 'absent':
      return 'LOP';
    case 'leave':
      return 'L';
    case 'holiday':
      return 'H';
    case 'weekend':
      return hasEvidence(row) ? 'P' : 'WO';
    case 'pending_regularisation':
      return 'PR';
  }
}

export interface MusterPerson {
  id: string;
  employeeCode: string;
  displayName: string;
  departmentName: string | null;
  locationName?: string | null;
  designation?: string | null;
  employmentType?: string | null;
  reportingManagerName?: string | null;
}

export interface MusterTotals {
  present: number;
  partial: number;
  lop: number;
  leave: number;
  holidays: number;
  weekOffs: number;
  pending: number;
  late: number;
  payableMinutes: number;
}

export interface MusterLine {
  person: MusterPerson;
  cells: Array<{ date: string; code: MusterCode; row?: AttendanceDetailsRow }>;
  totals: MusterTotals;
}

/** One line per person with a code per date and the totals payroll needs. */
export function buildMuster(
  people: readonly MusterPerson[],
  rows: readonly AttendanceDetailsRow[],
  dates: readonly string[],
): MusterLine[] {
  const byPerson = new Map<string, Map<string, AttendanceDetailsRow>>();
  const known = new Map(people.map((person) => [person.id, person]));
  for (const row of rows) {
    const days = byPerson.get(row.employeeId) ?? new Map<string, AttendanceDetailsRow>();
    days.set(row.workDate, row);
    byPerson.set(row.employeeId, days);
    if (!known.has(row.employeeId)) {
      known.set(row.employeeId, {
        id: row.employeeId,
        employeeCode: row.employeeCode,
        displayName: row.employeeDisplayName,
        departmentName: row.departmentName,
        locationName: row.locationName ?? null,
        designation: row.designation ?? null,
      });
    }
  }
  return [...known.values()]
    .sort((left, right) => plainOrder.compare(left.displayName, right.displayName))
    .map((person) => {
      const days = byPerson.get(person.id);
      const totals: MusterTotals = {
        present: 0,
        partial: 0,
        lop: 0,
        leave: 0,
        holidays: 0,
        weekOffs: 0,
        pending: 0,
        late: 0,
        payableMinutes: 0,
      };
      const cells = dates.map((date) => {
        const row = days?.get(date);
        const code = musterCode(row, date);
        if (code === 'P') totals.present += 1;
        if (code === 'HD') {
          totals.present += 0.5;
          totals.lop += 0.5;
        }
        if (code === 'PT') totals.partial += 1;
        if (code === 'LOP') totals.lop += 1;
        if (code === 'L') totals.leave += row?.status === 'leave' ? 1 : 0;
        if (code === 'H') totals.holidays += 1;
        if (code === 'WO') totals.weekOffs += 1;
        if (code === 'PR') totals.pending += 1;
        if (row && (row.lateMinutes ?? 0) > LATE_GRACE_MINUTES) totals.late += 1;
        totals.payableMinutes += row?.payableMinutes ?? 0;
        return { date, code, ...(row ? { row } : {}) };
      });
      return { person, cells, totals };
    });
}

/** The monthly grid as a spreadsheet: one row per person, a column per day, then totals. */
export function buildMusterExport(
  lines: readonly MusterLine[],
  dates: readonly string[],
): { headers: string[]; rows: CsvValue[][] } {
  return {
    headers: [
      'Emp ID',
      'Employee',
      'Department',
      'Location',
      ...dates,
      'Present',
      'Partial',
      'LOP',
      'Leave',
      'Holidays',
      'Week offs',
      'Waiting',
      'Late days',
      'Payable hours',
    ],
    rows: lines.map((line) => [
      line.person.employeeCode,
      line.person.displayName,
      line.person.departmentName ?? '',
      line.person.locationName ?? '',
      ...line.cells.map((cell) => cell.code),
      line.totals.present,
      line.totals.partial,
      line.totals.lop,
      line.totals.leave,
      line.totals.holidays,
      line.totals.weekOffs,
      line.totals.pending,
      line.totals.late,
      Math.round((line.totals.payableMinutes / 60) * 100) / 100,
    ]),
  };
}

export function countByStatus(
  rows: readonly AttendanceDetailsRow[],
): Record<AttendanceStatus, number> {
  const counts = Object.fromEntries(attendanceStatusOrder.map((status) => [status, 0])) as Record<
    AttendanceStatus,
    number
  >;
  for (const row of rows) counts[row.status] += 1;
  return counts;
}

/* --------------------------------------------------------------- grouping */

export const groupLabels: Record<AttendanceGroupBy, string> = {
  none: 'No grouping',
  employee: 'Employee',
  department: 'Department',
  date: 'Work date',
  status: 'Attendance status',
  workMode: 'Work mode',
  shift: 'Shift',
};

export interface RowGroup {
  key: string;
  label: string;
  secondary?: string;
  /** Sort position of the group itself. */
  order: string | number;
}

export function groupFor(row: AttendanceDetailsRow, groupBy: AttendanceGroupBy): RowGroup {
  switch (groupBy) {
    case 'none':
      return { key: 'all', label: 'All', order: 0 };
    case 'employee':
      return {
        key: row.employeeId,
        label: row.employeeDisplayName,
        secondary: [row.employeeCode, row.departmentName].filter(Boolean).join(' · '),
        order: `0:${row.employeeDisplayName.toLowerCase()}`,
      };
    case 'department':
      return row.departmentName
        ? {
            key: row.departmentName,
            label: row.departmentName,
            order: `0:${row.departmentName.toLowerCase()}`,
          }
        : { key: '~unassigned', label: 'Unassigned department', order: '1:' };
    case 'date':
      // Newest first: invert the ISO date so ascending order lists recent days first.
      return {
        key: row.workDate,
        label: formatWorkDate(row.workDate),
        order: -Number(row.workDate.replaceAll('-', '')),
      };
    case 'status':
      return {
        key: row.status,
        label: attendanceStatusLabels[row.status],
        order: statusRank.get(row.status) ?? 99,
      };
    case 'workMode': {
      const modes = dayWorkModes(row);
      if (modes.length > 1) {
        return { key: 'mixed', label: `Office and home (${workModeShortLabel(row)})`, order: 2 };
      }
      return modes[0] === 'home'
        ? { key: 'home', label: 'Work from home (WFH)', order: 1 }
        : modes[0] === 'office'
          ? { key: 'office', label: 'Work from office (WFO)', order: 0 }
          : { key: 'undeclared', label: 'Work mode not declared', order: 3 };
    }
    case 'shift':
      return row.workContext.shiftName
        ? {
            key: row.workContext.shiftName,
            label: row.workContext.shiftName,
            secondary:
              row.workContext.shiftStartTime && row.workContext.shiftEndTime
                ? `${row.workContext.shiftStartTime} – ${row.workContext.shiftEndTime}`
                : undefined,
            order: `0:${row.workContext.shiftName.toLowerCase()}`,
          }
        : { key: '~none', label: 'No shift recorded', order: '1:' };
  }
}

function compareGroupOrder(left: string | number, right: string | number): number {
  if (typeof left === 'number' && typeof right === 'number') return left - right;
  return groupOrder.compare(String(left), String(right));
}

/** Sorts rows by the sort rules; when grouped, groups come first in their natural order. */
export function orderRows(
  rows: readonly AttendanceDetailsRow[],
  rules: readonly SortRule[],
  groupBy: AttendanceGroupBy,
): AttendanceDetailsRow[] {
  if (groupBy === 'none') return [...rows].sort((left, right) => compareRows(left, right, rules));
  // Work out each row's group once, not on every comparison.
  const order = new Map(rows.map((row) => [row, groupFor(row, groupBy).order]));
  return [...rows].sort(
    (left, right) =>
      compareGroupOrder(order.get(left)!, order.get(right)!) || compareRows(left, right, rules),
  );
}

/* ----------------------------------------------------------------- export */

type ExportCell = readonly [header: string, value: (row: AttendanceDetailsRow) => CsvValue];

const exportCells: Record<AttendanceColumnId, readonly ExportCell[]> = {
  employee: [
    ['Employee', (row) => row.employeeDisplayName],
    ['Employee code', (row) => row.employeeCode],
  ],
  department: [['Department', (row) => row.departmentName ?? 'Unassigned']],
  date: [['Work date', (row) => row.workDate]],
  shift: [
    ['Shift', (row) => row.workContext.shiftName ?? ''],
    [
      'Shift hours',
      (row) =>
        row.workContext.shiftStartTime && row.workContext.shiftEndTime
          ? `${row.workContext.shiftStartTime}-${row.workContext.shiftEndTime}`
          : '',
    ],
  ],
  workMode: [['Work mode', workModeShortLabel]],
  timing: [
    ['Late / early', lateEarlyLabel],
    ['Late by (min)', (row) => row.lateMinutes ?? 0],
    ['Left early by (min)', (row) => row.earlyMinutes ?? 0],
  ],
  biometricIn: [
    ['Biometric entry', (row) => (row.biometric.firstAt ? formatTime(row.biometric.firstAt) : '')],
  ],
  biometricOut: [
    ['Biometric exit', (row) => (row.biometric.lastAt ? formatTime(row.biometric.lastAt) : '')],
  ],
  biometricSummary: [
    ['Biometric duration', (row) => formatMinutes(row.biometric.workedMinutes)],
    ['Biometric punches', (row) => row.biometric.eventCount],
    ['Biometric status', (row) => humanize(row.biometric.status)],
  ],
  accessEntry: [
    [
      'Access-card entry',
      (row) => (row.accessCard.firstAt ? formatTime(row.accessCard.firstAt) : ''),
    ],
  ],
  accessExit: [
    ['Access-card exit', (row) => (row.accessCard.lastAt ? formatTime(row.accessCard.lastAt) : '')],
  ],
  accessSummary: [
    ['Access-card duration', (row) => formatMinutes(row.accessCard.workedMinutes)],
    ['Access-card events', (row) => row.accessCard.eventCount],
    ['Access-card status', (row) => humanize(row.accessCard.status)],
  ],
  website: [
    ['Website time', (row) => formatMinutes(row.website.workedMinutes)],
    ['Website sessions', (row) => row.website.sessionCount],
    ['Website status', (row) => humanize(row.website.status)],
  ],
  timesheets: [
    ['Show time', (row) => formatMinutes(row.timesheets.totalMinutes)],
    ['Show entries', (row) => row.timesheets.entryCount],
    ['Show progress %', (row) => row.timesheets.averageProgress],
  ],
  payable: [['Payable time', (row) => formatMinutes(row.payableMinutes)]],
  status: [
    ['Attendance', (row) => attendanceStatusLabels[row.status]],
    ['Review required', (row) => (row.requiresReview ? 'Yes' : 'No')],
    ['Anomalies', (row) => row.anomalies.map(humanize).join('; ')],
  ],
};

/**
 * Builds the CSV for exactly what the grid shows: the given rows in display
 * order, the visible columns in column order, and the group when grouped.
 */
export function buildAttendanceExport(
  rows: readonly AttendanceDetailsRow[],
  columnIds: readonly AttendanceColumnId[],
  groupBy: AttendanceGroupBy,
): { headers: string[]; rows: CsvValue[][] } {
  const cells = columnIds.flatMap((columnId) => exportCells[columnId]);
  const grouped = groupBy !== 'none';
  return {
    headers: [...(grouped ? [groupLabels[groupBy]] : []), ...cells.map(([header]) => header)],
    rows: rows.map((row) => [
      ...(grouped ? [groupFor(row, groupBy).label] : []),
      ...cells.map(([, value]) => value(row)),
    ]),
  };
}
