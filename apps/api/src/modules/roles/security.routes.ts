import {
  AccessConditionSchema,
  AccessPersonQuerySchema,
  AssignSecurityRoleRequestSchema,
  SaveAccessRoleRequestSchema,
  SaveAccessRuleRequestSchema,
  ToggleAccessRuleRequestSchema,
  WhoCanQuerySchema,
  ProvisionEmployeeAccountRequestSchema,
  UpdateEmployeeAccountRequestSchema,
} from '@gnomon/shared';
import { Router } from 'express';
import { z } from 'zod';

import { requireAuth } from '../../middleware/auth.js';
import {
  createAccessRole,
  createAccessRule,
  deleteAccessRole,
  deleteAccessRule,
  explainPersonAccess,
  getAccessCatalog,
  previewAccessRule,
  resetAccessRole,
  setAccessRuleEnabled,
  updateAccessRole,
  updateAccessRule,
  whoCan,
} from './access.service.js';
import {
  assignSecurityRole,
  listSecurityDirectory,
  provisionEmployeeAccount,
  revokeSecurityRole,
  updateEmployeeAccount,
} from './security.service.js';

const UserParamsSchema = z.object({ userId: z.string().regex(/^[a-f\d]{24}$/i) });
const AssignmentParamsSchema = UserParamsSchema.extend({
  assignmentId: z.string().regex(/^[a-f\d]{24}$/i),
});

export const securityAdministrationRouter = Router();
securityAdministrationRouter.use(requireAuth);

securityAdministrationRouter.get('/', async (request, response) => {
  response.json({ directory: await listSecurityDirectory(request.authUser!) });
});

securityAdministrationRouter.post('/accounts', async (request, response) => {
  const input = ProvisionEmployeeAccountRequestSchema.parse(request.body);
  response.status(201).json({
    directory: await provisionEmployeeAccount(request.authUser!, input),
  });
});

securityAdministrationRouter.patch('/accounts/:userId', async (request, response) => {
  const { userId } = UserParamsSchema.parse(request.params);
  const input = UpdateEmployeeAccountRequestSchema.parse(request.body);
  response.json({ directory: await updateEmployeeAccount(request.authUser!, userId, input) });
});

securityAdministrationRouter.put('/accounts/:userId/roles', async (request, response) => {
  const { userId } = UserParamsSchema.parse(request.params);
  const input = AssignSecurityRoleRequestSchema.parse(request.body);
  response.json({ directory: await assignSecurityRole(request.authUser!, userId, input) });
});

securityAdministrationRouter.post(
  '/accounts/:userId/roles/:assignmentId/revoke',
  async (request, response) => {
    const { userId, assignmentId } = AssignmentParamsSchema.parse(request.params);
    response.json({
      directory: await revokeSecurityRole(request.authUser!, userId, assignmentId),
    });
  },
);

// ---------------------------------------------------------------------------
// Roles & permissions

const IdParamsSchema = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i) });

securityAdministrationRouter.get('/access', async (request, response) => {
  response.json({ catalog: await getAccessCatalog(request.authUser!) });
});

securityAdministrationRouter.post('/access/roles', async (request, response) => {
  const input = SaveAccessRoleRequestSchema.parse(request.body);
  response.status(201).json({ catalog: await createAccessRole(request.authUser!, input) });
});

securityAdministrationRouter.put('/access/roles/:id', async (request, response) => {
  const { id } = IdParamsSchema.parse(request.params);
  const input = SaveAccessRoleRequestSchema.parse(request.body);
  response.json({ catalog: await updateAccessRole(request.authUser!, id, input) });
});

securityAdministrationRouter.post('/access/roles/:id/reset', async (request, response) => {
  const { id } = IdParamsSchema.parse(request.params);
  response.json({ catalog: await resetAccessRole(request.authUser!, id) });
});

securityAdministrationRouter.delete('/access/roles/:id', async (request, response) => {
  const { id } = IdParamsSchema.parse(request.params);
  response.json({ catalog: await deleteAccessRole(request.authUser!, id) });
});

securityAdministrationRouter.post('/access/rules', async (request, response) => {
  const input = SaveAccessRuleRequestSchema.parse(request.body);
  response.status(201).json({ catalog: await createAccessRule(request.authUser!, input) });
});

securityAdministrationRouter.post('/access/rules/preview', async (request, response) => {
  const { appliesTo } = z
    .object({ appliesTo: z.array(AccessConditionSchema).max(10).default([]) })
    .parse(request.body);
  response.json({ preview: await previewAccessRule(request.authUser!, appliesTo) });
});

securityAdministrationRouter.put('/access/rules/:id', async (request, response) => {
  const { id } = IdParamsSchema.parse(request.params);
  const input = SaveAccessRuleRequestSchema.parse(request.body);
  response.json({ catalog: await updateAccessRule(request.authUser!, id, input) });
});

securityAdministrationRouter.patch('/access/rules/:id', async (request, response) => {
  const { id } = IdParamsSchema.parse(request.params);
  const { enabled } = ToggleAccessRuleRequestSchema.parse(request.body);
  response.json({ catalog: await setAccessRuleEnabled(request.authUser!, id, enabled) });
});

securityAdministrationRouter.delete('/access/rules/:id', async (request, response) => {
  const { id } = IdParamsSchema.parse(request.params);
  response.json({ catalog: await deleteAccessRule(request.authUser!, id) });
});

securityAdministrationRouter.get('/access/person', async (request, response) => {
  const { employeeId } = AccessPersonQuerySchema.parse(request.query);
  response.json({ access: await explainPersonAccess(request.authUser!, employeeId) });
});

securityAdministrationRouter.get('/access/who-can', async (request, response) => {
  const { permission } = WhoCanQuerySchema.parse(request.query);
  response.json({ whoCan: await whoCan(request.authUser!, permission) });
});
