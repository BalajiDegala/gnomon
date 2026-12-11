import { ImportSitePreferencesRequestSchema } from '@gnomon/shared';
import { Router } from 'express';

import { requireAuth, requirePermission } from '../../middleware/auth.js';
import { exportSitePreferences, importSitePreferences } from './site-preferences.service.js';

/** Download / upload every site preference as JSON (passwords are never included). */
export const sitePreferencesAdministrationRouter = Router();
sitePreferencesAdministrationRouter.use(requireAuth, requirePermission('settings:system'));

sitePreferencesAdministrationRouter.get('/export', async (_request, response) => {
  response.json({ file: await exportSitePreferences() });
});

sitePreferencesAdministrationRouter.post('/import', async (request, response) => {
  const input = ImportSitePreferencesRequestSchema.parse(request.body);
  response.json({
    result: await importSitePreferences(request.authUser!, input, request.ip ?? null),
  });
});
