import type { GridSortRule } from '../data-view/DataGrid';

/** Click: sort by this column (toggling direction); Shift+click: add or toggle a sort level. */
export function nextSort<Key extends string>(
  rules: readonly GridSortRule<Key>[],
  key: Key,
  additive: boolean,
): GridSortRule<Key>[] {
  const existing = rules.find((rule) => rule.key === key);
  if (!additive) {
    if (rules.length === 1 && existing) {
      return [{ key, direction: existing.direction === 'asc' ? 'desc' : 'asc' }];
    }
    return [{ key, direction: 'asc' }];
  }
  if (!existing) return [...rules, { key, direction: 'asc' }];
  if (existing.direction === 'asc') {
    return rules.map((rule) => (rule.key === key ? { key, direction: 'desc' } : rule));
  }
  const remaining = rules.filter((rule) => rule.key !== key);
  return remaining.length ? remaining : [{ key, direction: 'asc' }];
}

type Comparable = string | number | null | undefined;

/** Multi-level sort; empty values always sort last. */
export function sortRows<Row, Key extends string>(
  rows: readonly Row[],
  rules: readonly GridSortRule<Key>[],
  value: (row: Row, key: Key) => Comparable,
): Row[] {
  return [...rows].sort((left, right) => {
    for (const rule of rules) {
      const a = value(left, rule.key);
      const b = value(right, rule.key);
      if (a === b) continue;
      if (a === null || a === undefined || a === '') return 1;
      if (b === null || b === undefined || b === '') return -1;
      const order =
        typeof a === 'number' && typeof b === 'number'
          ? a - b
          : String(a).localeCompare(String(b), 'en', { numeric: true, sensitivity: 'base' });
      if (order !== 0) return rule.direction === 'asc' ? order : -order;
    }
    return 0;
  });
}

export function toggleInSet<T>(set: ReadonlySet<T>, value: T): Set<T> {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
}

export const indiaToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

export function formatDays(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0$/, '');
}

export function monthName(month: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${month}-01T00:00:00Z`));
}
