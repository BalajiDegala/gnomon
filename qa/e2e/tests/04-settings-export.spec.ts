import { readFile } from 'node:fs/promises';

import { expect, test } from '@playwright/test';

import { openNav, signIn } from './helpers';

/** System → Settings export / import downloads a JSON file without passwords. */
test('exports settings as JSON', async ({ page }) => {
  await signIn(page, 'e2e.admin');
  await openNav(page, 'Administration');
  await page
    .getByRole('navigation', { name: 'Administration sections' })
    .getByRole('button', { name: 'Settings export / import' })
    .click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /Export JSON/ }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^gnomon-site-preferences-\d{4}-\d{2}-\d{2}\.json$/);
  const json = JSON.parse(await readFile((await file.path())!, 'utf8'));
  expect(json.format).toBe('gnomon.site-preferences');
  expect(JSON.stringify(json)).not.toMatch(/password/i);
});
