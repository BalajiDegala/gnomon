import { WorkforceTodayQuerySchema } from '@gnomon/shared';
import { Router } from 'express';

import { requireAuth, requirePermission } from '../../middleware/auth.js';
import { buildSystemHealth } from './system-health.service.js';
import { buildWorkforceToday } from './workforce.service.js';

export const monitoringRouter = Router();
monitoringRouter.use(requireAuth);

/** Green / amber / red status of jobs, imports, directory, email and errors. */
monitoringRouter.get(
  '/health',
  requirePermission('system:events:read'),
  async (_request, response) => {
    response.json({ health: await buildSystemHealth() });
  },
);

/** Who is in today (or on a past day), for the people the user may see. */
monitoringRouter.get('/workforce', async (request, response) => {
  const input = WorkforceTodayQuerySchema.parse(request.query);
  response.json({ workforce: await buildWorkforceToday(request.authUser!, input) });
});
