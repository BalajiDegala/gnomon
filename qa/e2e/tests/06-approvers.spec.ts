import { expect, test, type Page } from '@playwright/test';

import { closeDb, db, openNav, signIn } from './helpers';

/** People page: Approver 1/2 columns with their source, set by hand, keep, reset. */
test.afterAll(closeDb);

const row = (page: Page, name: string) => page.getByRole('row', { name: new RegExp(name) });

async function managerCodeOf(code: string): Promise<string | null> {
  const employees = (await db()).collection('employees');
  const person = await employees.findOne({ employeeCode: code });
  if (!person?.reportingManagerId) return null;
  return (await employees.findOne({ _id: person.reportingManagerId }))?.employeeCode ?? null;
}

test('approvers can be set by hand, kept, filtered and reset to the department', async ({
  page,
}) => {
  await signIn(page, 'e2e.admin');
  await openNav(page, 'People');

  // Farhan reports to Eva: shown as Approver 1, from the department setting.
  await expect(row(page, 'Farhan Forgot')).toContainText('Eva Admin');
  await expect(row(page, 'Farhan Forgot')).toContainText('Dept');

  // Set Farhan and Nikhil to Lata by hand, and keep them as they are.
  await page.getByLabel('Select Farhan Forgot').check();
  await page.getByLabel('Select Nikhil Notstarted').check();
  await page.getByRole('button', { name: 'Approvers…' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Approver 1').fill('Lata');
  await page.getByRole('option', { name: /Lata Late/ }).click();
  await dialog.getByLabel('Also keep as it is').check();
  await dialog.getByRole('button', { name: 'Apply to 2' }).click();
  await expect(dialog.getByText('Updated 2 people.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();

  await expect(row(page, 'Farhan Forgot')).toContainText('Lata Late');
  await expect(row(page, 'Farhan Forgot')).toContainText('Manual');
  await expect(
    row(page, 'Farhan Forgot').getByLabel('Kept as it is', { exact: true }),
  ).toBeVisible();
  // Approver 1 is now also the reporting manager.
  expect(await managerCodeOf('E2EEMP04')).toBe('E2EEMP03');

  // Filter: only the people kept as they are.
  await page.getByLabel('Approvers from').click();
  await page.getByRole('option', { name: /Kept as it is/ }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toBeHidden();
  await expect(row(page, 'Farhan Forgot')).toBeVisible();
  await expect(row(page, 'Nikhil Notstarted')).toBeVisible();
  await expect(row(page, 'Sana Started')).toHaveCount(0);
  await expect(row(page, 'Eva Admin')).toHaveCount(0);

  // Back to the department for both.
  await page.getByLabel('Select all people shown').check();
  await page.getByRole('button', { name: 'Approvers…' }).click();
  await dialog.getByLabel("Back to the department's approvers").check();
  await expect(dialog.getByText(/2 of them are kept as they are/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Apply to 2' }).click();
  await expect(dialog.getByText('Updated 2 people.')).toBeVisible();
  const employees = (await db()).collection('employees');
  const farhan = await employees.findOne({ employeeCode: 'E2EEMP04' });
  expect(farhan?.approverSetup).toMatchObject({ source: 'department', locked: false });
});
