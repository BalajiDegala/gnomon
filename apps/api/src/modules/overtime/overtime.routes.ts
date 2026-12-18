import {
  CompOffDecisionRequestSchema,
  OvertimeAdminActionSchema,
  OvertimeListQuerySchema,
  MyOvertimeQuerySchema,
  RequestCompOffSchema,
  SendCarryForwardSchema,
} from '@gnomon/shared';
import { Router } from 'express';
import { z } from 'zod';

import { requireAuth, requirePermission } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import {
  decideCompOff,
  getOvertimeSettings,
  listCompOffApprovals,
  listCompOffDecisionHistory,
  listMyOvertime,
  listOvertime,
  overtimeAdminAction,
  requestCompOff,
  sendCarryForward,
  updateOvertimeSettings,
} from './overtime.service.js';

const IdParamsSchema = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i) });

/** Long days, comp off requests and carry-forward. */
export const overtimeRouter = Router();
overtimeRouter.use(requireAuth);

// Employee (Catch-up)
overtimeRouter.get(
  '/mine',
  requirePermission('attendance:self:read'),
  async (request, response) => {
    const period = MyOvertimeQuerySchema.parse(request.query);
    response.json(await listMyOvertime(request.authUser!, new Date(), period));
  },
);
overtimeRouter.post(
  '/mine/request',
  requirePermission('leave:create'),
  async (request, response) => {
    const input = RequestCompOffSchema.parse(request.body);
    response.status(201).json(await requestCompOff(request.authUser!, input));
  },
);
overtimeRouter.post(
  '/mine/carry-forward',
  requirePermission('regularisation:create'),
  async (request, response) => {
    const input = SendCarryForwardSchema.parse(request.body);
    response.status(201).json({ day: await sendCarryForward(request.authUser!, input) });
  },
);

// Approvers (same people as leave)
overtimeRouter.get('/approvals', requirePermission('leave:approve'), async (request, response) => {
  response.json({ requests: await listCompOffApprovals(request.authUser!) });
});
overtimeRouter.get(
  '/approvals/history',
  requirePermission('leave:approve'),
  async (request, response) => {
    response.json({ requests: await listCompOffDecisionHistory(request.authUser!) });
  },
);
overtimeRouter.post(
  '/approvals/:id/decision',
  requirePermission('leave:approve'),
  async (request, response) => {
    const { id } = IdParamsSchema.parse(request.params);
    const input = CompOffDecisionRequestSchema.parse(request.body);
    response.json({ request: await decideCompOff(request.authUser!, id, input) });
  },
);

// Settings
overtimeRouter.get('/settings', async (request, response) => {
  const permissions = request.authUser!.permissions;
  if (!permissions.includes('overtime:read') && !permissions.includes('overtime:manage')) {
    throw new HttpError(403, 'You do not have permission for this action', 'FORBIDDEN');
  }
  response.json(await getOvertimeSettings());
});
overtimeRouter.put('/settings', requirePermission('overtime:manage'), async (request, response) => {
  response.json(await updateOvertimeSettings(request.body, request.authUser!));
});

// Admin Overtime page
overtimeRouter.get('/', requirePermission('overtime:read'), async (request, response) => {
  const query = OvertimeListQuerySchema.parse(request.query);
  response.json(await listOvertime(request.authUser!, query));
});
overtimeRouter.post(
  '/admin-action',
  requirePermission('overtime:manage'),
  async (request, response) => {
    const input = OvertimeAdminActionSchema.parse(request.body);
    response.json(await overtimeAdminAction(request.authUser!, input));
  },
);
