import {
  RunLdapSyncRequestSchema,
  TestLdapRequestSchema,
  UpdateLdapSettingsRequestSchema,
  UpdateLdapSyncRequestSchema,
} from '@gnomon/shared';
import { Router } from 'express';

import { requireAuth, requirePermission } from '../../middleware/auth.js';
import { syncDirectory } from '../auth/ldap-accounts.service.js';
import {
  getLdapSettings,
  testLdapSettings,
  updateLdapSettings,
  updateLdapSync,
} from './ldap.service.js';

export const ldapAdministrationRouter = Router();
ldapAdministrationRouter.use(requireAuth, requirePermission('settings:directory'));

ldapAdministrationRouter.get('/', async (_request, response) => {
  response.json({ ldap: await getLdapSettings() });
});

ldapAdministrationRouter.put('/', async (request, response) => {
  const input = UpdateLdapSettingsRequestSchema.parse(request.body);
  response.json({ ldap: await updateLdapSettings(request.authUser!.id, input) });
});

ldapAdministrationRouter.post('/test', async (request, response) => {
  const input = TestLdapRequestSchema.parse(request.body ?? {});
  response.json({ ldap: await testLdapSettings(input) });
});

ldapAdministrationRouter.put('/sync', async (request, response) => {
  const input = UpdateLdapSyncRequestSchema.parse(request.body);
  response.json({ ldap: await updateLdapSync(request.authUser!.id, input) });
});

/** Preview (dryRun, the default) or apply the directory sync now. */
ldapAdministrationRouter.post('/sync/run', async (request, response) => {
  const { dryRun } = RunLdapSyncRequestSchema.parse(request.body ?? {});
  response.json({ result: await syncDirectory({ dryRun }) });
});
