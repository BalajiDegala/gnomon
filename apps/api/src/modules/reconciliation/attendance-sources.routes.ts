import { Router } from 'express';

import { requireAuth, requirePermission } from '../../middleware/auth.js';
import { getAttendanceSources, updateAttendanceSources } from './attendance-sources.service.js';
import { DailyTimecard } from './daily-timecard.model.js';
import { reconcileDailyTimecard } from './reconciliation.service.js';

export const attendanceSourcesRouter = Router();

attendanceSourcesRouter.use(requireAuth);

attendanceSourcesRouter.get('/', async (_request, response) => {
  response.json(await getAttendanceSources());
});

attendanceSourcesRouter.put('/', requirePermission('policy:manage'), async (request, response) => {
  const now = new Date();
  const result = await updateAttendanceSources(request.body, request.authUser!, now);
  let recalculated = 0;
  if (result.changed) {
    // Today is worked out again with the new rule; earlier days keep theirs.
    const employeeIds = await DailyTimecard.distinct('employeeId', { workDate: result.today });
    for (let index = 0; index < employeeIds.length; index += 8) {
      const batch = employeeIds.slice(index, index + 8);
      const done = await Promise.allSettled(
        batch.map((employeeId) => reconcileDailyTimecard(String(employeeId), result.today, now)),
      );
      recalculated += done.filter((item) => item.status === 'fulfilled').length;
    }
  }
  response.json({ ...(await getAttendanceSources(now)), recalculated });
});
