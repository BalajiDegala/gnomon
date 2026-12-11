import { expect, test } from '@playwright/test';

import { closeDb, db, openNav, password, signIn } from './helpers';

/** People page: select several people and delete them, confirmed with your password. */
test.afterAll(closeDb);

test('bulk delete asks for the password and removes only the selected people', async ({ page }) => {
  await signIn(page, 'e2e.admin');
  await openNav(page, 'People');
  await page.getByLabel('Search people').fill('Temp Person');
  await expect(page.getByText('3 people')).toBeVisible();
  await page.getByLabel('Select all people shown').check();
  await page.getByRole('button', { name: 'Delete 3' }).click();

  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Type DELETE to confirm').fill('DELETE');

  // A wrong password changes nothing.
  await dialog.getByLabel('Your password').fill('not-the-password');
  await dialog.getByRole('button', { name: 'Delete 3' }).click();
  await expect(dialog.getByText(/password is not correct/i)).toBeVisible();
  const employees = (await db()).collection('employees');
  expect(await employees.countDocuments({ employeeCode: /^E2ETMP/ })).toBe(3);

  await dialog.getByLabel('Your password').fill(password);
  await dialog.getByRole('button', { name: 'Delete 3' }).click();
  await expect(page.getByText('3 people were deleted.')).toBeVisible();
  expect(await employees.countDocuments({ employeeCode: /^E2ETMP/ })).toBe(0);
  // Nobody else was touched.
  expect(await employees.countDocuments({ employeeCode: /^E2E(ADM|EMP)/ })).toBe(5);
});
