import type { Logger } from 'pino';

import { syncDirectory } from '../auth/ldap-accounts.service.js';
import { indiaDate, runDailyLeaveMaintenance } from '../leave-policy/leave-policy.service.js';
import { runDailyOvertime } from '../overtime/overtime.service.js';
import { storedLdapSettings } from '../settings/ldap.service.js';
import { recordEvent } from '../system-events/system-event.service.js';
import { claimJobRun, finishJobRun } from './job-run.model.js';

const CHECK_INTERVAL_MS = 15 * 60_000;
const IST_OFFSET_MS = 330 * 60_000;
/** Leave housekeeping runs from 00:30 India time, the directory sync from 02:00. */
export const LEAVE_FROM_MINUTE = 30;
export const LDAP_FROM_MINUTE = 120;
/** Long days are counted after the 07:00 workday boundary has closed the previous day. */
export const OVERTIME_FROM_MINUTE = 450;

function indiaMinuteOfDay(now: Date): number {
  const india = new Date(now.getTime() + IST_OFFSET_MS);
  return india.getUTCHours() * 60 + india.getUTCMinutes();
}

async function runOnce(job: string, now: Date, logger: Logger, work: () => Promise<object>) {
  const runKey = indiaDate(now);
  if (!(await claimJobRun(job, runKey, now))) return;
  try {
    const summary = await work();
    await finishJobRun(job, runKey, true, { ...summary });
    logger.info({ job, ...summary }, 'Daily job finished');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await finishJobRun(job, runKey, false, { error: message });
    logger.error({ job, error }, 'Daily job failed');
    recordEvent({
      category: 'job',
      action: `job.${job}`,
      severity: 'error',
      outcome: 'failure',
      message: `Daily job ${job} failed: ${message}`.slice(0, 500),
      metadata: { error: message },
    });
  }
}

/**
 * Checks every 15 minutes and runs each daily job once per India date (across
 * all API replicas): leave housekeeping (probation, comp off expiry, monthly
 * credit, year end), counting long days for overtime and, when switched on, the directory sync.
 */
export function startDailyMaintenanceScheduler(logger: Logger): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const now = new Date();
      const minute = indiaMinuteOfDay(now);
      if (minute >= LEAVE_FROM_MINUTE) {
        await runOnce('daily-leave', now, logger, () => runDailyLeaveMaintenance(now));
      }
      if (minute >= OVERTIME_FROM_MINUTE) {
        await runOnce('daily-overtime', now, logger, () => runDailyOvertime(now));
      }
      if (minute >= LDAP_FROM_MINUTE) {
        const settings = await storedLdapSettings();
        if (settings?.sync?.enabled) {
          await runOnce('ldap-sync', now, logger, async () => {
            const result = await syncDirectory({ dryRun: false }, now);
            recordEvent({
              category: 'job',
              action: 'job.ldap_sync',
              severity: result.ok ? (result.heldBack ? 'warn' : 'info') : 'error',
              outcome: result.ok ? 'success' : 'failure',
              message: `Directory sync: ${result.message}`.slice(0, 500),
              metadata: {
                directoryUsers: result.directoryUsers,
                created: result.created,
                linked: result.linked,
                deactivated: result.deactivated,
                reactivated: result.reactivated,
                heldBack: result.heldBack,
              },
            });
            if (!result.ok) throw new Error(result.message);
            return { message: result.message };
          });
        }
      }
    } catch (error) {
      logger.error({ error }, 'Daily maintenance check failed');
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), CHECK_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
