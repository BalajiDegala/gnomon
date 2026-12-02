import {
  ApplyLeaveSheetRequestSchema,
  BulkLeaveCreditRequestSchema,
  GrantCompOffRequestSchema,
  LeaveLedgerKindSchema,
  LeavePolicySettingsSchema,
  RunMonthlyCreditRequestSchema,
  UpdateEmploymentRequestSchema,
} from '@gnomon/shared';
import { Router, type Request } from 'express';
import { z } from 'zod';

import { requireAuth, requirePermission } from '../../middleware/auth.js';
import {
  applyLeaveSheet,
  bulkCredit,
  getLeavePolicy,
  grantCompOff,
  indiaDate,
  leavePolicyOverview,
  listLedger,
  runMonthlyCredit,
  updateEmployment,
  updateLeavePolicy,
  type Actor,
} from './leave-policy.service.js';

const LedgerQuerySchema = z.object({
  employeeId: z
    .string()
    .regex(/^[a-f\d]{24}$/i)
    .optional(),
  kind: LeaveLedgerKindSchema.optional(),
  year: z.coerce.number().int().min(2000).max(2200).optional(),
  limit: z.coerce.number().int().min(1).max(2_000).default(50),
});

const actorOf = (request: Request): Actor => ({
  userId: request.authUser!.id,
  name: request.authUser!.displayName,
});

/** Leave policy, monthly credits, group credits and comp off: Site preferences (policy:manage). */
export const leavePolicyAdministrationRouter = Router();
leavePolicyAdministrationRouter.use(requireAuth, requirePermission('policy:manage'));

leavePolicyAdministrationRouter.get('/', async (_request, response) => {
  response.json({ policy: await getLeavePolicy() });
});

leavePolicyAdministrationRouter.put('/', async (request, response) => {
  const input = LeavePolicySettingsSchema.parse(request.body);
  response.json({ policy: await updateLeavePolicy(request.authUser!.id, input) });
});

leavePolicyAdministrationRouter.post('/monthly-credit', async (request, response) => {
  const input = RunMonthlyCreditRequestSchema.parse(request.body);
  response.json({ result: await runMonthlyCredit(input, actorOf(request)) });
});

leavePolicyAdministrationRouter.post('/credits', async (request, response) => {
  const input = BulkLeaveCreditRequestSchema.parse(request.body);
  response.json({ result: await bulkCredit(input, actorOf(request)) });
});

leavePolicyAdministrationRouter.post('/comp-off', async (request, response) => {
  const input = GrantCompOffRequestSchema.parse(request.body);
  response.status(201).json({ entry: await grantCompOff(input, actorOf(request)) });
});

leavePolicyAdministrationRouter.get('/ledger', async (request, response) => {
  const query = LedgerQuerySchema.parse(request.query);
  response.json({
    entries: await listLedger({
      employeeId: query.employeeId,
      year: query.year,
      kinds: query.kind ? [query.kind] : undefined,
      limit: query.limit,
    }),
  });
});

const OverviewQuerySchema = z.object({
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
});

leavePolicyAdministrationRouter.get('/overview', async (request, response) => {
  const { month } = OverviewQuerySchema.parse(request.query);
  response.json({
    overview: await leavePolicyOverview(month ?? indiaDate(new Date()).slice(0, 7)),
  });
});

leavePolicyAdministrationRouter.put('/employees', async (request, response) => {
  const input = UpdateEmploymentRequestSchema.parse(request.body);
  response.json(await updateEmployment(input, request.authUser!.id));
});

/** Grid edits and CSV import: employment details and balances for many people. */
leavePolicyAdministrationRouter.post('/sheet', async (request, response) => {
  const input = ApplyLeaveSheetRequestSchema.parse(request.body);
  response.json({ result: await applyLeaveSheet(input, actorOf(request)) });
});
