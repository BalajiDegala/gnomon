import { getWorkDate } from '@gnomon/shared';
import type { Logger } from 'pino';

import { countedRosterFilter } from '../employees/attendance-counting.service.js';
import { Employee } from '../employees/employee.model.js';
import { JobRun } from '../jobs/job-run.model.js';
import { DailyTimecard } from './daily-timecard.model.js';
import { isWorkingDay, reconcileDailyTimecard } from './reconciliation.service.js';
import { recordEvent } from '../system-events/system-event.service.js';
import { autoStopStaleSessions } from '../timecard/auto-stop.service.js';

const RUN_INTERVAL_MS = 15 * 60_000;
/** JobRun name of the 15-minute attendance run (its latest run only). */
export const ATTENDANCE_JOB = 'attendance-15min';
const CONCURRENCY = 10;
const DAY_MS = 24 * 60 * 60_000;

/**
 * Employees who should have an attendance row every working day: active people
 * with "Count attendance (LOP)" on. Profiles auto-created from door or biometric
 * imports are never counted because they are usually unlinked duplicates of
 * directory people.
 */
const rosterFilter = countedRosterFilter;

async function runWithConcurrency<T>(
  items: readonly T[],
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const lanes = Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await worker(item);
    }
  });
  await Promise.all(lanes);
}

/**
 * Creates the default LOP row for every rostered employee who has no daily
 * record yet. Existing rows are left untouched; evidence arriving later
 * (imports, timecard starts) re-reconciles them to partial or present.
 * Leave and holidays are applied by reconciliation itself.
 */
export async function ensureDailyAttendanceRecords(
  workDate: string,
  now = new Date(),
): Promise<{ created: number; failed: number }> {
  if (!isWorkingDay(workDate) || workDate > getWorkDate(now)) return { created: 0, failed: 0 };

  // Only days on or after counting started: a newly imported person must not
  // be back-filled as LOP for days before they were counted.
  const employees = (
    await Employee.find(rosterFilter)
      .select({ _id: 1, createdAt: 1, attendanceCounting: 1 })
      .lean()
      .exec()
  ).filter((employee) => {
    const from =
      employee.attendanceCounting?.from ??
      (employee.createdAt ? getWorkDate(employee.createdAt) : null);
    return !from || from <= workDate;
  });
  const existing = new Set(
    (
      await DailyTimecard.find({
        workDate,
        employeeId: { $in: employees.map((employee) => employee._id) },
      })
        .select({ employeeId: 1 })
        .lean()
        .exec()
    ).map((record) => String(record.employeeId)),
  );
  const missing = employees
    .map((employee) => String(employee._id))
    .filter((employeeId) => !existing.has(employeeId));

  let failed = 0;
  await runWithConcurrency(missing, async (employeeId) => {
    try {
      await reconcileDailyTimecard(employeeId, workDate, now);
    } catch {
      failed += 1;
    }
  });
  return { created: missing.length - failed, failed };
}

/**
 * Runs at startup and every 15 minutes so rows appear (and timecards left
 * running are stopped) shortly after the 07:00
 * workday boundary. Yesterday is included to fill gaps after downtime. The work
 * is idempotent, so several API replicas can run it safely.
 */
export function startDailyAttendanceScheduler(logger: Logger): () => void {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    const started = new Date();
    let failed = false;
    const summary: Record<string, unknown> = {};
    try {
      const now = started;
      // Timecards left running past 07:00 are stopped first, so their day is
      // reconciled as waiting for confirmation before rows are generated.
      const autoStopped = await autoStopStaleSessions(now);
      summary.autoStopped = autoStopped.stopped;
      if (autoStopped.stopped > 0) {
        logger.info(autoStopped, 'Stopped timecards left running past 07:00');
      }
      const workDates = [
        ...new Set([getWorkDate(new Date(now.getTime() - DAY_MS)), getWorkDate(now)]),
      ];
      for (const workDate of workDates) {
        const result = await ensureDailyAttendanceRecords(workDate, now);
        summary.rowsCreated = Number(summary.rowsCreated ?? 0) + result.created;
        summary.rowsFailed = Number(summary.rowsFailed ?? 0) + result.failed;
        if (result.failed) failed = true;
        if (result.created || result.failed) {
          logger.info({ workDate, ...result }, 'Default LOP attendance rows created');
          recordEvent({
            category: 'job',
            action: 'job.daily_attendance',
            severity: result.failed ? 'warn' : 'info',
            outcome: result.failed ? 'failure' : 'success',
            message: `Daily attendance for ${workDate}: ${result.created} rows created, ${result.failed} failed`,
            metadata: { workDate, ...result },
          });
        }
      }
    } catch (error) {
      failed = true;
      summary.error = error instanceof Error ? error.message : String(error);
      logger.error({ error }, 'Default LOP attendance generation failed');
      recordEvent({
        category: 'job',
        action: 'job.daily_attendance',
        severity: 'error',
        outcome: 'failure',
        message: 'Daily attendance generation failed',
        metadata: {
          error: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack?.slice(0, 4_000) : null,
        },
      });
    } finally {
      running = false;
      // Last run, for Monitoring (one record, replaced each run).
      await JobRun.updateOne(
        { job: ATTENDANCE_JOB, runKey: 'latest' },
        { $set: { startedAt: started, finishedAt: new Date(), ok: !failed, summary } },
        { upsert: true },
      )
        .exec()
        .catch((error: unknown) => logger.warn({ error }, 'Could not note the attendance run'));
    }
  };
  void run();
  const timer = setInterval(() => void run(), RUN_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
