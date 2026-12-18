import type { HealthCheck, HealthLevel, SystemHealth } from '@gnomon/shared';
import mongoose from 'mongoose';

import { LoginAttempt } from '../auth/login-throttle.js';
import { Employee } from '../employees/employee.model.js';
import { ImportBatch } from '../imports/import-batch.model.js';
import {
  LDAP_FROM_MINUTE,
  LEAVE_FROM_MINUTE,
  OVERTIME_FROM_MINUTE,
} from '../jobs/daily-maintenance.job.js';
import { JobRun } from '../jobs/job-run.model.js';
import { indiaDate } from '../leave-policy/leave-policy.service.js';
import { attendanceSourcesFor } from '../reconciliation/attendance-sources.service.js';
import { ATTENDANCE_JOB } from '../reconciliation/daily-attendance.job.js';
import { isWorkingDay } from '../reconciliation/reconciliation.service.js';
import { LdapSettings } from '../settings/ldap-settings.model.js';
import { SmtpSettings } from '../settings/smtp-settings.model.js';
import { SystemEvent } from '../system-events/system-event.model.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const IST_OFFSET_MS = 330 * MINUTE;
/** The 15-minute run: amber after a missed run, red after three. */
const ATTENDANCE_RUN_WARN_MINUTES = 25;
const ATTENDANCE_RUN_ERROR_MINUTES = 45;
/** The daily scheduler checks every 15 minutes; a job is late 30 minutes after it is due. */
const DAILY_JOB_SLACK_MINUTES = 30;

const iso = (value: Date | null | undefined) => (value ? value.toISOString() : null);
const worst = (levels: HealthLevel[]): HealthLevel =>
  levels.includes('error')
    ? 'error'
    : levels.includes('warn')
      ? 'warn'
      : levels.includes('ok')
        ? 'ok'
        : 'off';

/** "5 min ago", "3 h ago", "2 days ago". */
export function ago(at: Date, now: Date): string {
  const minutes = Math.max(0, Math.round((now.getTime() - at.getTime()) / MINUTE));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

function indiaMinuteOfDay(now: Date): number {
  const india = new Date(now.getTime() + IST_OFFSET_MS);
  return india.getUTCHours() * 60 + india.getUTCMinutes();
}

function shiftDate(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** Working days (Mon–Fri) strictly between an import's date and today. */
export function workingDaysSince(date: string, today: string): number {
  let count = 0;
  for (let day = shiftDate(date, 1); day < today && count < 30; day = shiftDate(day, 1)) {
    if (isWorkingDay(day)) count += 1;
  }
  return count;
}

async function serverCheck(now: Date): Promise<HealthCheck> {
  const started = Date.now();
  let level: HealthLevel = 'ok';
  let summary: string;
  try {
    await mongoose.connection.db!.admin().ping();
    const milliseconds = Date.now() - started;
    level = milliseconds > 1_000 ? 'warn' : 'ok';
    summary = `Database answering in ${milliseconds} ms`;
  } catch {
    level = 'error';
    summary = 'The database is not answering';
  }
  const uptimeHours = process.uptime() / 3600;
  return {
    id: 'server',
    title: 'Server & database',
    level,
    summary,
    details: [
      `Server running for ${uptimeHours < 48 ? `${uptimeHours.toFixed(1)} h` : `${Math.round(uptimeHours / 24)} days`}`,
    ],
    lastAt: now.toISOString(),
    href: null,
  };
}

async function attendanceRunCheck(now: Date): Promise<HealthCheck> {
  const run = await JobRun.findOne({ job: ATTENDANCE_JOB, runKey: 'latest' }).lean().exec();
  const base = {
    id: 'attendance-run',
    title: '15-minute attendance run',
    href: '/system-events?range=24h&category=job',
  };
  if (!run?.finishedAt) {
    return {
      ...base,
      level: 'warn',
      summary: 'No run recorded yet',
      details: [
        'It runs every 15 minutes: stops timecards left running past 07:00 and adds each day’s attendance rows.',
      ],
      lastAt: null,
    };
  }
  const minutes = (now.getTime() - run.finishedAt.getTime()) / MINUTE;
  const summary = run.summary ?? {};
  const level: HealthLevel = !run.ok
    ? 'error'
    : minutes > ATTENDANCE_RUN_ERROR_MINUTES
      ? 'error'
      : minutes > ATTENDANCE_RUN_WARN_MINUTES
        ? 'warn'
        : 'ok';
  return {
    ...base,
    level,
    summary: !run.ok
      ? `Last run failed ${ago(run.finishedAt, now)}`
      : minutes > ATTENDANCE_RUN_WARN_MINUTES
        ? `Not run for ${ago(run.finishedAt, now).replace(' ago', '')}: is the server busy or stopped?`
        : `Ran ${ago(run.finishedAt, now)}`,
    details: [
      `Timecards stopped: ${Number(summary.autoStopped ?? 0)}`,
      `Attendance rows added: ${Number(summary.rowsCreated ?? 0)}${Number(summary.rowsFailed ?? 0) ? `, ${Number(summary.rowsFailed)} failed` : ''}`,
      ...(summary.error ? [`Error: ${String(summary.error).slice(0, 200)}`] : []),
    ],
    lastAt: iso(run.finishedAt),
  };
}

/** Not shown on Monitoring for now (to be decided); the jobs themselves still run. */
export async function dailyJobsCheck(now: Date): Promise<HealthCheck> {
  const today = indiaDate(now);
  const minute = indiaMinuteOfDay(now);
  const jobs = [
    { job: 'daily-leave', label: 'Leave housekeeping', from: LEAVE_FROM_MINUTE },
    { job: 'daily-overtime', label: 'Overtime (long days)', from: OVERTIME_FROM_MINUTE },
  ];
  const runs = await JobRun.find({ job: { $in: jobs.map((item) => item.job) } })
    .sort({ startedAt: -1 })
    .limit(20)
    .lean()
    .exec();
  const levels: HealthLevel[] = [];
  const details: string[] = [];
  let lastAt: Date | null = null;
  for (const item of jobs) {
    const due = `${String(Math.floor(item.from / 60)).padStart(2, '0')}:${String(item.from % 60).padStart(2, '0')}`;
    const latest = runs.find((run) => run.job === item.job) ?? null;
    const todayRun = runs.find((run) => run.job === item.job && run.runKey === today) ?? null;
    if (latest?.finishedAt && (!lastAt || latest.finishedAt > lastAt)) lastAt = latest.finishedAt;
    if (todayRun?.ok === false) {
      levels.push('error');
      details.push(
        `${item.label}: failed today — ${String(todayRun.summary?.error ?? '').slice(0, 160)}`,
      );
    } else if (todayRun && !todayRun.finishedAt) {
      const stuck = now.getTime() - todayRun.startedAt.getTime() > HOUR;
      levels.push(stuck ? 'warn' : 'ok');
      details.push(`${item.label}: ${stuck ? 'still running after an hour' : 'running now'}`);
    } else if (todayRun) {
      levels.push('ok');
      details.push(`${item.label}: done today at ${clock(todayRun.finishedAt!)}`);
    } else if (minute >= item.from + DAILY_JOB_SLACK_MINUTES) {
      levels.push('error');
      details.push(`${item.label}: due at ${due} but has not run today`);
    } else {
      levels.push('ok');
      details.push(
        `${item.label}: runs after ${due}${latest?.finishedAt ? ` (last ${ago(latest.finishedAt, now)})` : ''}`,
      );
    }
  }
  const level = worst(levels);
  return {
    id: 'daily-jobs',
    title: 'Daily jobs',
    level,
    summary:
      level === 'error'
        ? 'A daily job failed or did not run'
        : level === 'warn'
          ? 'A daily job is taking long'
          : 'Daily jobs on time',
    details,
    lastAt: iso(lastAt),
    href: '/system-events?range=7d&category=job',
  };
}

function clock(at: Date): string {
  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'Asia/Kolkata',
  }).format(at);
}

async function attendanceImportsCheck(now: Date): Promise<HealthCheck> {
  const today = indiaDate(now);
  // A source turned off in Administration → Attendance sources is not expected to arrive.
  const inUse = await attendanceSourcesFor(today);
  const sources = (
    [
      { source: 'biometric', label: 'Biometric', on: inUse.biometric },
      { source: 'access_card', label: 'Access card', on: inUse.accessCard },
    ] as const
  ).filter((item) => item.on);
  if (sources.length === 0) {
    return {
      id: 'attendance-imports',
      title: 'Attendance imports',
      level: 'off',
      summary: 'Not used: biometric and access card are turned off',
      details: ['Attendance comes from website timecards only'],
      lastAt: null,
      href: '/administration?section=attendance-sources',
    };
  }
  const latest = await Promise.all(
    sources.map((item) =>
      ImportBatch.findOne({ source: item.source, status: { $ne: 'deleted' }, removedAt: null })
        .sort({ createdAt: -1 })
        .select({ createdAt: 1, status: 1, failedRows: 1, totalRows: 1, fileName: 1 })
        .lean()
        .exec(),
    ),
  );
  const levels: HealthLevel[] = [];
  const details: string[] = [];
  let lastAt: Date | null = null;
  sources.forEach((item, index) => {
    const batch = latest[index];
    if (!batch) {
      levels.push('off');
      details.push(`${item.label}: never imported`);
      return;
    }
    if (!lastAt || batch.createdAt > lastAt) lastAt = batch.createdAt;
    const behind = workingDaysSince(indiaDate(batch.createdAt), today);
    const problems: string[] = [];
    if (batch.status === 'failed') {
      levels.push('error');
      problems.push('the import failed');
    } else if (batch.failedRows > 0) {
      levels.push('warn');
      problems.push(`${batch.failedRows} of ${batch.totalRows} rows rejected`);
    }
    if (behind > 3) levels.push('error');
    else if (behind >= 1) levels.push('warn');
    else levels.push('ok');
    details.push(
      `${item.label}: ${ago(batch.createdAt, now)}${behind >= 1 ? ` (${behind} working day${behind === 1 ? '' : 's'} missed)` : ''}${problems.length ? ` — ${problems.join(', ')}` : ''}`,
    );
  });
  const level = worst(levels);
  return {
    id: 'attendance-imports',
    title: 'Attendance imports',
    level,
    summary:
      level === 'off'
        ? 'No punches imported yet'
        : level === 'error'
          ? 'Punches are out of date or an import failed'
          : level === 'warn'
            ? 'Punches are behind or some rows were rejected'
            : 'Punches up to date',
    details,
    lastAt: iso(lastAt),
    href: '/administration?section=attendance-imports',
  };
}

async function usersCsvCheck(now: Date): Promise<HealthCheck> {
  const [latest, people] = await Promise.all([
    Employee.findOne({ 'hrProfile.source': 'users_csv' })
      .sort({ 'hrProfile.importedAt': -1 })
      .select({ 'hrProfile.importedAt': 1 })
      .lean()
      .exec(),
    Employee.countDocuments({ status: 'active', 'hrProfile.source': 'users_csv' }).exec(),
  ]);
  const at = latest?.hrProfile?.importedAt ?? null;
  return {
    id: 'users-csv',
    title: 'Users CSV',
    level: at ? 'ok' : 'off',
    summary: at ? `Last imported ${ago(at, now)}` : 'Not imported yet',
    details: [`${people} active people from users.csv`],
    lastAt: iso(at),
    href: '/administration?section=users-import',
  };
}

async function directoryCheck(now: Date): Promise<HealthCheck> {
  const settings = await LdapSettings.findOne({ key: 'ldap' })
    .select({ enabled: 1, lastTest: 1, sync: 1 })
    .lean()
    .exec();
  const base = {
    id: 'directory',
    title: 'Active Directory',
    href: '/administration?section=directory',
  };
  if (!settings?.enabled) {
    return { ...base, level: 'off', summary: 'Not switched on', details: [], lastAt: null };
  }
  const levels: HealthLevel[] = [];
  const details: string[] = [];
  if (settings.lastTest) {
    if (!settings.lastTest.ok) levels.push('warn');
    details.push(
      `Connection test ${ago(settings.lastTest.at, now)}: ${settings.lastTest.ok ? 'passed' : settings.lastTest.message.slice(0, 160)}`,
    );
  }
  const sync = settings.sync;
  const last = sync?.lastRun ?? null;
  if (!sync?.enabled) {
    details.push('Daily sync is off (sign-in only)');
    levels.push('ok');
  } else if (!last) {
    levels.push(
      indiaMinuteOfDay(now) >= LDAP_FROM_MINUTE + DAILY_JOB_SLACK_MINUTES ? 'warn' : 'ok',
    );
    details.push('Daily sync has not run yet');
  } else {
    const hours = (now.getTime() - new Date(last.at).getTime()) / HOUR;
    if (!last.ok) levels.push('error');
    else if (last.heldBack > 0 || hours > 26) levels.push('warn');
    else levels.push('ok');
    details.push(`Last sync ${ago(new Date(last.at), now)}: ${last.message.slice(0, 200)}`);
    if (last.heldBack > 0) {
      details.push(
        `${last.heldBack} removals held back (too many at once): review them in Directory`,
      );
    }
    if (hours > 26) details.push('The daily sync is overdue');
  }
  const level = worst(levels);
  return {
    ...base,
    level,
    summary:
      level === 'error'
        ? 'The last sync failed'
        : level === 'warn'
          ? 'Needs a look'
          : sync?.enabled
            ? 'Syncing daily'
            : 'Connected',
    details,
    lastAt: last ? new Date(last.at).toISOString() : iso(settings.lastTest?.at),
  };
}

async function emailCheck(now: Date): Promise<HealthCheck> {
  const [settings, failures] = await Promise.all([
    SmtpSettings.findOne({ key: 'smtp' })
      .select({ enabled: 1, lastTest: 1, delivery: 1 })
      .lean()
      .exec(),
    SystemEvent.countDocuments({
      action: 'email.failed',
      createdAt: { $gte: new Date(now.getTime() - DAY) },
    }).exec(),
  ]);
  const base = { id: 'email', title: 'Email', href: '/administration?section=email' };
  if (!settings?.enabled) {
    return {
      ...base,
      level: 'off',
      summary: 'Email is off: no leave, approval or sync emails are sent',
      details: [],
      lastAt: null,
    };
  }
  const delivery = settings.delivery ?? null;
  const sentAt = delivery?.lastSentAt ?? null;
  const failedAt = delivery?.lastFailedAt ?? null;
  const failingNow = Boolean(failedAt && (!sentAt || failedAt > sentAt));
  const details: string[] = [];
  if (sentAt) details.push(`Last email sent ${ago(sentAt, now)}`);
  if (failedAt) {
    details.push(
      `Last failure ${ago(failedAt, now)}: ${delivery?.lastFailure ?? ''}`.slice(0, 260),
    );
  }
  if (failures)
    details.push(`${failures} email${failures === 1 ? '' : 's'} failed in the last 24 h`);
  if (settings.lastTest) {
    details.push(
      `Test email ${ago(settings.lastTest.at, now)}: ${settings.lastTest.ok ? 'sent' : 'failed'}`,
    );
  }
  const level: HealthLevel = failingNow ? 'error' : failures ? 'warn' : 'ok';
  return {
    ...base,
    level,
    summary: failingNow
      ? 'Emails are failing'
      : failures
        ? 'Some emails failed recently'
        : sentAt
          ? 'Emails going out'
          : 'Switched on; no emails sent yet',
    details,
    lastAt: iso(failingNow ? failedAt : (sentAt ?? failedAt)),
  };
}

async function errorsCheck(now: Date): Promise<HealthCheck> {
  const since = new Date(now.getTime() - DAY);
  const [count, latest] = await Promise.all([
    SystemEvent.countDocuments({ severity: 'error', createdAt: { $gte: since } }).exec(),
    SystemEvent.findOne({ severity: 'error', createdAt: { $gte: since } })
      .sort({ createdAt: -1 })
      .select({ createdAt: 1, message: 1 })
      .lean()
      .exec(),
  ]);
  return {
    id: 'errors',
    title: 'Errors',
    level: count >= 10 ? 'error' : count > 0 ? 'warn' : 'ok',
    summary: count
      ? `${count} error${count === 1 ? '' : 's'} in the last 24 h`
      : 'No errors in the last 24 h',
    details: latest
      ? [`Latest ${ago(latest.createdAt, now)}: ${latest.message.slice(0, 200)}`]
      : [],
    lastAt: iso(latest?.createdAt),
    href: '/system-events?range=24h&severity=error',
  };
}

async function signInCheck(now: Date): Promise<HealthCheck> {
  const since = new Date(now.getTime() - DAY);
  const [failures, locked] = await Promise.all([
    SystemEvent.countDocuments({
      action: 'auth.login',
      outcome: 'failure',
      createdAt: { $gte: since },
    }).exec(),
    LoginAttempt.countDocuments({ _id: /^user:/, lockedUntil: { $gt: now } }).exec(),
  ]);
  const level: HealthLevel = locked > 0 || failures >= 20 ? 'warn' : 'ok';
  return {
    id: 'sign-in',
    title: 'Sign-ins',
    level,
    summary: `${failures} failed sign-in${failures === 1 ? '' : 's'} in the last 24 h`,
    details: locked
      ? [
          `${locked} login ID${locked === 1 ? ' is' : 's are'} locked for 15 minutes after repeated wrong passwords`,
        ]
      : [],
    lastAt: null,
    href: '/system-events?range=24h&category=auth&outcome=failure',
  };
}

/** Green / amber / red status of everything Gnomon depends on. */
export async function buildSystemHealth(now = new Date()): Promise<SystemHealth> {
  const checks = await Promise.all([
    serverCheck(now),
    attendanceRunCheck(now),
    attendanceImportsCheck(now),
    usersCsvCheck(now),
    directoryCheck(now),
    emailCheck(now),
    errorsCheck(now),
    signInCheck(now),
  ]);
  return {
    checkedAt: now.toISOString(),
    version: process.env.GNOMON_VERSION ?? process.env.npm_package_version ?? null,
    checks,
  };
}
