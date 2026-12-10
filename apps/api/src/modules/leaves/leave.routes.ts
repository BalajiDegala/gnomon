import {
  CreateLeaveRequestSchema,
  LeaveBalanceQuerySchema,
  LeaveDecisionRequestSchema,
  LeaveWorkCheckQuerySchema,
} from '@gnomon/shared';
import { raw, Router } from 'express';
import { z } from 'zod';

import { requireAuth, requirePermission } from '../../middleware/auth.js';
import {
  cancelLeave,
  createLeave,
  decideLeave,
  listLeaveApprovals,
  listLeaveDecisionHistory,
  listMyLeaves,
} from './leave.service.js';
import { getRecordedWorkDays } from '../timecard/timecard.service.js';
import {
  addLeaveAttachment,
  getLeaveAttachment,
  MAX_ATTACHMENT_BYTES,
  removeLeaveAttachment,
} from './leave-attachment.service.js';

const RequestParamsSchema = z.object({ requestId: z.string().regex(/^[a-f\d]{24}$/i) });

export const leaveRouter = Router();
leaveRouter.use(requireAuth, requirePermission('leave:create'));

leaveRouter.get('/mine', async (request, response) => {
  const { year } = LeaveBalanceQuerySchema.parse(request.query);
  response.json(await listMyLeaves(request.authUser!, year));
});

leaveRouter.get('/work-check', async (request, response) => {
  const { startDate, endDate } = LeaveWorkCheckQuerySchema.parse(request.query);
  response.json({
    days: await getRecordedWorkDays(request.authUser!.employeeId, startDate, endDate),
  });
});

leaveRouter.post('/', async (request, response) => {
  const input = CreateLeaveRequestSchema.parse(request.body);
  response.status(201).json({ request: await createLeave(request.authUser!, input) });
});

leaveRouter.post('/:requestId/cancel', async (request, response) => {
  const { requestId } = RequestParamsSchema.parse(request.params);
  response.json({ request: await cancelLeave(request.authUser!, requestId) });
});

const AttachmentParamsSchema = RequestParamsSchema.extend({
  attachmentId: z.string().regex(/^[a-f\d]{24}$/i),
});

function readFileName(header: string | undefined): string {
  if (!header) return 'document';
  try {
    return decodeURIComponent(header);
  } catch {
    return header;
  }
}

/**
 * Documents on a leave request (e.g. medical certificates). Mounted before the
 * leave router: approvers and HR may view documents without leave:create, and
 * the service decides who may see each request's files.
 */
export const leaveAttachmentRouter = Router();
leaveAttachmentRouter.use(requireAuth);

leaveAttachmentRouter.post(
  '/:requestId/attachments',
  raw({
    type: ['application/pdf', 'image/jpeg', 'image/png', 'application/octet-stream'],
    limit: MAX_ATTACHMENT_BYTES,
  }),
  async (request, response) => {
    const { requestId } = RequestParamsSchema.parse(request.params);
    const data = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    response.status(201).json({
      request: await addLeaveAttachment(request.authUser!, requestId, {
        fileName: readFileName(request.get('x-file-name')),
        data,
      }),
    });
  },
);

leaveAttachmentRouter.get('/:requestId/attachments/:attachmentId', async (request, response) => {
  const { requestId, attachmentId } = AttachmentParamsSchema.parse(request.params);
  response.setHeader('cache-control', 'no-store');
  response.json({
    attachment: await getLeaveAttachment(request.authUser!, requestId, attachmentId),
  });
});

leaveAttachmentRouter.delete('/:requestId/attachments/:attachmentId', async (request, response) => {
  const { requestId, attachmentId } = AttachmentParamsSchema.parse(request.params);
  response.json({
    request: await removeLeaveAttachment(request.authUser!, requestId, attachmentId),
  });
});

export const leaveApprovalRouter = Router();
leaveApprovalRouter.use(requireAuth, requirePermission('leave:approve'));

leaveApprovalRouter.get('/', async (request, response) => {
  response.json({ requests: await listLeaveApprovals(request.authUser!) });
});

leaveApprovalRouter.get('/history', async (request, response) => {
  response.json({ requests: await listLeaveDecisionHistory(request.authUser!) });
});

leaveApprovalRouter.post('/:requestId/decision', async (request, response) => {
  const { requestId } = RequestParamsSchema.parse(request.params);
  const input = LeaveDecisionRequestSchema.parse(request.body);
  response.json({ request: await decideLeave(request.authUser!, requestId, input) });
});
