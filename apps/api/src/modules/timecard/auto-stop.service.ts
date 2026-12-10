import { getWorkDate, getWorkdayWindow } from '@gnomon/shared';
import { Types } from 'mongoose';

import { HttpError } from '../../middleware/errors.js';
import { reconcileDailyTimecard } from '../reconciliation/reconciliation.service.js';
import { recordEvent } from '../system-events/system-event.service.js';
import { WorkSession, type WorkSessionDocument } from './work-session.model.js';

export const AUTO_STOP_METADATA = {
  ipAddress: 'system',
  userAgent: 'Stopped automatically at the 07:00 workday boundary',
};

/** Start of a session that continues work carried on through the 07:00 boundary. */
export const CONTINUE_METADATA = {
  ipAddress: 'system',
  userAgent: 'Continued from the previous day (confirmed still working at 07:00)',
};

/**
 * Stops one session left running past its workday: the stop is the 07:00
 * boundary that ends that workday, and the session waits for the employee to
 * confirm it or request a corrected exit time from Catch-up. Returns false when
 * the session was already stopped (another replica or the employee got there first).
 */
export async function autoStopSession(
  session: Pick<
    WorkSessionDocument,
    '_id' | 'employeeId' | 'workDate' | 'startedAt' | 'startMetadata'
  >,
): Promise<boolean> {
  const stoppedAt = getWorkdayWindow(session.workDate).end;
  const durationMinutes = Math.max(
    0,
    Math.floor((stoppedAt.getTime() - session.startedAt.getTime()) / 60_000),
  );
  const result = await WorkSession.updateOne(
    { _id: session._id, status: 'running' },
    {
      $set: {
        status: 'auto_stopped',
        stoppedAt,
        durationMinutes,
        stopMetadata: AUTO_STOP_METADATA,
        stoppedBy: null,
      },
    },
  ).exec();
  if (result.modifiedCount === 0) return false;
  recordEvent({
    category: 'timecard',
    action: 'timecard.auto_stopped',
    severity: 'warn',
    message: `Timecard left running on ${session.workDate} was stopped at 07:00; waiting for the employee to confirm`,
    subject: {
      type: 'work_session',
      id: String(session._id),
      employeeCode: null,
      label: session.workDate,
    },
    metadata: {
      employeeId: String(session.employeeId),
      workDate: session.workDate,
      startedAt: session.startedAt,
      stoppedAt,
      durationMinutes,
      startedFrom: session.startMetadata,
    },
  });
  return true;
}

/** Stops every session still running from an earlier workday and refreshes those days. */
export async function autoStopStaleSessions(now = new Date()): Promise<{ stopped: number }> {
  const today = getWorkDate(now);
  const stale = await WorkSession.find({ status: 'running', workDate: { $lt: today } })
    .select({ employeeId: 1, workDate: 1, startedAt: 1, startMetadata: 1 })
    .lean()
    .exec();
  let stopped = 0;
  for (const session of stale) {
    if (!(await autoStopSession(session))) continue;
    stopped += 1;
    try {
      await reconcileDailyTimecard(String(session.employeeId), session.workDate, now);
    } catch {
      // The day is reconciled again when viewed or by the next run.
    }
  }
  return { stopped };
}

export interface ConfirmAutoStopResult {
  workDate: string;
  /** The next workday, which now starts at 07:00. */
  continuedOn: string;
  /**
   * started: a timecard now runs from 07:00 today;
   * extended: the first session already recorded that day now starts at 07:00;
   * stopped: that day is past, so the session from 07:00 was itself stopped at
   * the following 07:00 and waits in Catch-up for the same question.
   */
  continuation: 'started' | 'extended' | 'stopped';
}

function nextWorkDate(workDate: string): string {
  const next = new Date(`${workDate}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

/**
 * The employee confirms the automatic 07:00 stop: they were still working. The
 * day ends at 07:00 and the next workday continues from exactly 07:00 until
 * they stop: a session they already started that day is moved back to 07:00,
 * otherwise one is started at 07:00 (or, when that day is already over, recorded
 * from 07:00 to the following 07:00 and asked about again in Catch-up).
 */
export async function confirmAutoStop(
  employeeId: string,
  userId: string,
  sessionId: string,
  now = new Date(),
): Promise<ConfirmAutoStopResult> {
  const session = await WorkSession.findOneAndUpdate(
    { _id: sessionId, employeeId, status: 'auto_stopped' },
    {
      $set: {
        status: 'completed',
        stopConfirmedAt: now,
        stoppedBy: new Types.ObjectId(userId),
      },
    },
    { returnDocument: 'after' },
  )
    .lean()
    .exec();
  if (!session) {
    throw new HttpError(
      409,
      'This timecard is not waiting for confirmation (it may already be confirmed or corrected)',
      'AUTO_STOP_NOT_PENDING',
    );
  }

  const continuedOn = nextWorkDate(session.workDate);
  const boundary = getWorkdayWindow(session.workDate).end;
  const today = getWorkDate(now);
  let continuation: ConfirmAutoStopResult['continuation'];

  const first = await WorkSession.findOne({ employeeId, workDate: continuedOn })
    .sort({ startedAt: 1 })
    .exec();
  if (first) {
    // Already worked that day (e.g. pressed Start at 10:00): fill the gap from 07:00.
    if (first.startedAt > boundary) {
      first.startedAt = boundary;
      if (first.stoppedAt) {
        first.durationMinutes = Math.floor(
          (first.stoppedAt.getTime() - boundary.getTime()) / 60_000,
        );
      }
    }
    first.continuedFromSessionId = session._id;
    await first.save();
    continuation = 'extended';
  } else {
    const context = {
      employeeId: session.employeeId,
      workDate: continuedOn,
      startedAt: boundary,
      startMetadata: CONTINUE_METADATA,
      stopMetadata: null,
      stoppedBy: null,
      correctionRequestId: null,
      continuedFromSessionId: session._id,
      shiftId: session.shiftId,
      shiftName: session.shiftName,
      shiftStartTime: session.shiftStartTime,
      shiftEndTime: session.shiftEndTime,
      workMode: session.workMode,
    };
    if (continuedOn >= today) {
      // A timecard left running on an even earlier day is stopped at its own
      // 07:00 first, exactly as pressing Start does.
      const stale = await WorkSession.findOne({ employeeId, status: 'running' }).lean().exec();
      if (stale && (await autoStopSession(stale))) {
        await reconcileDailyTimecard(employeeId, stale.workDate, now).catch(() => undefined);
      }
      await WorkSession.create({
        ...context,
        status: 'running',
        stoppedAt: null,
        durationMinutes: null,
      });
      continuation = 'started';
    } else {
      // That day is over: the work ran on to its own 07:00 boundary at most,
      // and Catch-up asks about it the same way.
      const stoppedAt = getWorkdayWindow(continuedOn).end;
      await WorkSession.create({
        ...context,
        status: 'auto_stopped',
        stoppedAt,
        durationMinutes: Math.floor((stoppedAt.getTime() - boundary.getTime()) / 60_000),
        stopMetadata: AUTO_STOP_METADATA,
      });
      continuation = 'stopped';
    }
  }

  recordEvent({
    category: 'timecard',
    action: 'timecard.auto_stop_confirmed',
    severity: 'info',
    message: `Confirmed working through 07:00 on ${session.workDate}; timecard continues from 07:00 on ${continuedOn}`,
    subject: {
      type: 'work_session',
      id: String(session._id),
      employeeCode: null,
      label: session.workDate,
    },
    metadata: { employeeId, workDate: session.workDate, continuedOn, continuation },
  });

  await reconcileDailyTimecard(employeeId, session.workDate, now);
  await reconcileDailyTimecard(employeeId, continuedOn, now).catch(() => undefined);
  return { workDate: session.workDate, continuedOn, continuation };
}
