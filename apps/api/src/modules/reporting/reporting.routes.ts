import {
  AttendanceDayQuerySchema,
  AttendanceDetailsQuerySchema,
  AttendanceOverrideRequestSchema,
  AttendanceReminderRequestSchema,
  TeamTimesheetQuerySchema,
  WorkforceReportQuerySchema,
} from '@gnomon/shared';
import { Router } from 'express';

import { requireAuth, requirePermission } from '../../middleware/auth.js';
import {
  getAttendanceDay,
  overrideAttendanceDay,
  sendAttendanceReminders,
} from './attendance-review.service.js';
import { buildAttendanceDetails, buildWorkforceReport } from './reporting.service.js';
import { buildTeamTimesheets } from './team-timesheet.service.js';

export const reportingRouter = Router();
reportingRouter.use(requireAuth);

reportingRouter.get('/workforce', async (request, response) => {
  const input = WorkforceReportQuerySchema.parse(request.query);
  response.json({ report: await buildWorkforceReport(request.authUser!, input) });
});

reportingRouter.get('/attendance-details', async (request, response) => {
  const input = AttendanceDetailsQuerySchema.parse(request.query);
  response.json({ attendance: await buildAttendanceDetails(request.authUser!, input) });
});

/** One person's day: punches, sessions, requests and HR corrections. */
reportingRouter.get('/attendance-day', async (request, response) => {
  const { employeeId, workDate } = AttendanceDayQuerySchema.parse(request.query);
  response.json({ day: await getAttendanceDay(request.authUser!, employeeId, workDate) });
});

/** HR: mark a day present / half day / LOP, or clear the correction. */
reportingRouter.put(
  '/attendance-day/override',
  requirePermission('attendance:override'),
  async (request, response) => {
    const input = AttendanceOverrideRequestSchema.parse(request.body);
    response.json({ day: await overrideAttendanceDay(request.authUser!, input) });
  },
);

/** HR: remind people to explain days in Catch-up. */
reportingRouter.post(
  '/attendance-reminders',
  requirePermission('attendance:override'),
  async (request, response) => {
    const input = AttendanceReminderRequestSchema.parse(request.body);
    response.json({ result: await sendAttendanceReminders(request.authUser!, input) });
  },
);

reportingRouter.get('/timesheets', async (request, response) => {
  const input = TeamTimesheetQuerySchema.parse(request.query);
  response.json({ timesheets: await buildTeamTimesheets(request.authUser!, input) });
});
