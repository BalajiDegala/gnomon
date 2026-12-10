/**
 * Leave Policy v3.0 calculations. Pure functions on YYYY-MM-DD dates so the
 * API (which enforces them) and the website (which explains them before
 * submitting) always agree.
 */

const DAY_MS = 86_400_000;

function toTime(date: string): number {
  return Date.parse(`${date}T00:00:00.000Z`);
}

export function addCalendarDays(date: string, days: number): string {
  return new Date(toTime(date) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Whole calendar days from `from` to `to` (negative when `to` is earlier). */
export function calendarDaysBetween(from: string, to: string): number {
  return Math.round((toTime(to) - toTime(from)) / DAY_MS);
}

export function daysInMonth(month: string): number {
  const [year, monthNumber] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
}

/** Saturday and Sunday are weekly offs; holidays come from the employee's calendar. */
export function isWorkingDate(date: string, holidays: ReadonlySet<string>): boolean {
  const weekday = new Date(toTime(date)).getUTCDay();
  return weekday !== 0 && weekday !== 6 && !holidays.has(date);
}

/**
 * Pro-rata credit for the month someone joins: the monthly credit times the
 * share of the month from the joining date, rounded to the nearest half day.
 * Joining on the 1st gives the full credit. Returns null when the joining
 * date is not in this month.
 */
export function proRataJoiningCredit(
  monthlyDays: number,
  joiningDate: string,
  month: string,
): number | null {
  if (joiningDate.slice(0, 7) !== month) return null;
  const total = daysInMonth(month);
  const remaining = total - Number(joiningDate.slice(8, 10)) + 1;
  return Math.round(((monthlyDays * remaining) / total) * 2) / 2;
}

/** The part of a credit that fits under the balance cap (never negative). */
export function creditUnderCap(days: number, currentBalance: number, cap: number): number {
  return Math.max(0, Math.min(days, Math.round((cap - currentBalance) * 100) / 100));
}

/** Leave applied on or after its first day is unplanned / uninformed. */
export function isUnplannedLeave(appliedOn: string, startDate: string): boolean {
  return appliedOn >= startDate;
}

/** Calendar days of notice given for leave starting on `startDate`. */
export function noticeDaysGiven(appliedOn: string, startDate: string): number {
  return calendarDaysBetween(appliedOn, startDate);
}

/**
 * Weekly offs and holidays that fall between the first and last working day
 * of a range ("sandwiched"). Days before the first or after the last working
 * day are not counted.
 */
export function sandwichedDates(
  startDate: string,
  endDate: string,
  holidays: ReadonlySet<string>,
): string[] {
  const dates: string[] = [];
  for (let date = startDate; date <= endDate; date = addCalendarDays(date, 1)) dates.push(date);
  const first = dates.findIndex((date) => isWorkingDate(date, holidays));
  let last = dates.length - 1;
  while (last >= 0 && !isWorkingDate(dates[last]!, holidays)) last -= 1;
  if (first < 0 || last <= first) return [];
  return dates.slice(first, last + 1).filter((date) => !isWorkingDate(date, holidays));
}

/**
 * Last date to apply for casual/sick leave that has already been taken:
 * `workingDays` working days after the leave ends, or the payroll cutoff on or
 * after the leave's end, whichever is earlier. The cutoff day is clamped to
 * the month's length (31 in February is the 28th/29th).
 */
export function lateApplicationDeadline(
  endDate: string,
  workingDays: number,
  payrollCutoffDay: number | null,
  holidays: ReadonlySet<string>,
): string {
  let deadline = endDate;
  for (let counted = 0; counted < workingDays;) {
    deadline = addCalendarDays(deadline, 1);
    if (isWorkingDate(deadline, holidays)) counted += 1;
  }
  if (payrollCutoffDay === null) return deadline;
  const cutoffIn = (month: string) =>
    `${month}-${String(Math.min(payrollCutoffDay, daysInMonth(month))).padStart(2, '0')}`;
  let cutoff = cutoffIn(endDate.slice(0, 7));
  if (cutoff < endDate) {
    const [year, month] = endDate.split('-').map(Number) as [number, number];
    const next = month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`;
    cutoff = cutoffIn(next);
  }
  return cutoff < deadline ? cutoff : deadline;
}

/** Sick leave longer than the threshold needs a medical certificate. */
export function needsMedicalCertificate(days: number, afterDays: number): boolean {
  return days > afterDays;
}
