import type { HealthLevel, PermissionCode, SystemHealth, WorkforceToday } from '@gnomon/shared';
import { useQuery } from '@tanstack/react-query';

import { useAuth } from './auth';

/** Monitoring refreshes itself every minute. */
export const MONITORING_REFRESH_MS = 60_000;

export const WORKFORCE_PERMISSIONS: PermissionCode[] = [
  'attendance:all:read',
  'attendance:team:read',
  'audit:read',
];

export function useSystemHealth(enabled: boolean) {
  const { request } = useAuth();
  return useQuery({
    queryKey: ['monitoring', 'health'],
    queryFn: () =>
      request<{ health: SystemHealth }>('/api/v1/monitoring/health').then((body) => body.health),
    refetchInterval: MONITORING_REFRESH_MS,
    enabled,
  });
}

export function useWorkforceToday(date: string, enabled: boolean) {
  const { request } = useAuth();
  return useQuery({
    queryKey: ['monitoring', 'workforce', date],
    queryFn: () =>
      request<{ workforce: WorkforceToday }>(
        `/api/v1/monitoring/workforce${date ? `?date=${date}` : ''}`,
      ).then((body) => body.workforce),
    refetchInterval: MONITORING_REFRESH_MS,
    enabled,
  });
}

export const healthLevelOrder: Record<HealthLevel, number> = { error: 0, warn: 1, ok: 2, off: 3 };
export const healthLevelLabels: Record<HealthLevel, string> = {
  error: 'Needs action',
  warn: 'Check',
  ok: 'OK',
  off: 'Not set up',
};

/** "All fine" or what needs attention, worst first. */
export function healthHeadline(health: SystemHealth): { level: HealthLevel; text: string } {
  const problems = health.checks
    .filter((check) => check.level === 'error' || check.level === 'warn')
    .sort((left, right) => healthLevelOrder[left.level] - healthLevelOrder[right.level]);
  if (!problems.length) return { level: 'ok', text: 'Everything is working' };
  return {
    level: problems[0]!.level,
    text: `${problems.length} need${problems.length === 1 ? 's' : ''} attention: ${problems
      .map((check) => check.title)
      .join(', ')}`,
  };
}

/** Share of expected people who are in (office or home), as a whole percent. */
export function presentPercent(counts: {
  expected: number;
  office: number;
  home: number;
  leave: number;
}) {
  const working = counts.expected - counts.leave;
  if (working <= 0) return null;
  return Math.round(((counts.office + counts.home) / working) * 100);
}

const clockFormat = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'Asia/Kolkata',
});
const dateClockFormat = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'Asia/Kolkata',
});

export function clock(value: string | null): string {
  return value ? clockFormat.format(new Date(value)) : '—';
}

export function dateClock(value: string | null): string {
  return value ? dateClockFormat.format(new Date(value)) : 'never';
}

/** "5 min ago", "3 h ago", "2 days ago". */
export function timeAgo(value: string | null, now = Date.now()): string {
  if (!value) return '';
  const minutes = Math.max(0, Math.round((now - new Date(value).getTime()) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/** "1h 05m" / "25m". */
export function shortDuration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}h ${String(minutes % 60).padStart(2, '0')}m` : `${minutes}m`;
}
