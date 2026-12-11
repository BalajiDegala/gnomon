import { expect, test, type Page } from '@playwright/test';

import { closeDb, db, indiaWorkDate, openNav, password, signIn } from './helpers';

/**
 * People lifecycle: attendance (LOP) is counted only once ticked, status and
 * location change for several people at once, and departments are created and
 * renamed in Departments & approvers, then chosen for a person.
 * Seed: Lina Lifecycle (E2ELIF01) came from Active Directory and is not counted
 * yet; the office "E2E Studio" exists.
 */
test.afterAll(closeDb);

const row = (page: Page, name: string) => page.getByRole('row', { name: new RegExp(name) });

async function lina() {
  return (await db()).collection('employees').findOne({ employeeCode: 'E2ELIF01' });
}

async function chooseBulk(page: Page, action: string) {
  await page.getByTestId('bulk-change').click();
  await page.getByTestId(`bulk-${action}`).click();
}

test('attendance (LOP), status and location change for ticked people', async ({ page }) => {
  await signIn(page, 'e2e.admin');
  await openNav(page, 'People');

  // Not counted yet: shown on the People page and in the filter.
  await expect(page.getByTestId('attendance-E2ELIF01')).toHaveText('Not counted');
  await page.getByLabel('Attendance (LOP)').click();
  await page.getByRole('option', { name: /Not counted/ }).click();
  await page.keyboard.press('Escape');
  await expect(row(page, 'Lina Lifecycle')).toBeVisible();
  await expect(row(page, 'Eva Admin')).toHaveCount(0);

  // Start counting from today.
  await page.getByLabel('Select Lina Lifecycle').check();
  await chooseBulk(page, 'count_attendance');
  const change = page.getByTestId('bulk-change-dialog');
  await expect(change.getByLabel('Count from')).toHaveValue(indiaWorkDate());
  await change.getByRole('button', { name: 'Start counting attendance (LOP)' }).click();
  await expect(page.getByText('1 person was now counted for attendance (LOP).')).toBeVisible();
  expect((await lina())?.attendanceCounting).toMatchObject({
    counted: true,
    from: indiaWorkDate(),
  });
  await page.getByRole('button', { name: 'Clear', exact: true }).last().click();

  // Move to the studio.
  await page.getByLabel('Search people').fill('Lina');
  await page.getByLabel('Select Lina Lifecycle').check();
  await chooseBulk(page, 'set_location');
  await change.getByLabel('Location').click();
  await page.getByRole('option', { name: 'E2E Studio' }).click();
  await change.getByRole('button', { name: 'Set location' }).click();
  await expect(page.getByText('1 person was moved to the new location.')).toBeVisible();
  const studio = await (await db()).collection('locations').findOne({ code: 'E2ESTU' });
  expect(String((await lina())?.locationId)).toBe(String(studio!._id));

  // Set Inactive (needs the password), then Activate again (does not).
  await page.getByLabel('Select Lina Lifecycle').check();
  await chooseBulk(page, 'deactivate');
  const confirm = page.getByRole('dialog');
  await confirm.getByLabel('Type DEACTIVATE to confirm').fill('DEACTIVATE');
  await confirm.getByLabel('Your password').fill(password);
  await confirm.getByRole('button', { name: 'Set 1 Inactive' }).click();
  await expect(page.getByText('1 person was set to Inactive.')).toBeVisible();
  expect(await lina()).toMatchObject({ status: 'inactive', deactivatedOn: indiaWorkDate() });

  await page.getByRole('tab', { name: /Inactive/ }).click();
  await page.getByLabel('Select Lina Lifecycle').check();
  await chooseBulk(page, 'activate');
  await change.getByRole('button', { name: 'Activate' }).click();
  await expect(page.getByText('1 person was made Active.')).toBeVisible();
  expect(await lina()).toMatchObject({ status: 'active', deactivatedOn: null });
});

test('departments are added and renamed, and people are placed in them', async ({ page }) => {
  await signIn(page, 'e2e.admin');
  await openNav(page, 'Administration');
  await page
    .getByRole('navigation', { name: 'Administration sections' })
    .getByRole('button', { name: 'Departments & approvers' })
    .click();

  await page.getByTestId('add-department').click();
  const dialog = page.getByTestId('department-dialog');
  await dialog.getByLabel('Department name').fill('E2E Paint');
  await page.getByRole('button', { name: 'Add department' }).last().click();
  await expect(page.getByText('E2E Paint was added.', { exact: false })).toBeVisible();

  await page.getByTestId('department-E2E Paint').getByRole('button', { name: 'Rename' }).click();
  await dialog.getByLabel('Department name').fill('E2E Paint & Roto');
  await page.getByRole('button', { name: 'Rename', exact: true }).last().click();
  await expect(page.getByText('E2E Paint is now E2E Paint & Roto', { exact: false })).toBeVisible();
  const policies = (await db()).collection('departmentapprovalpolicies');
  expect(await policies.countDocuments({ departmentName: 'E2E Paint & Roto' })).toBe(1);

  // Put Lina in it from People → Edit; only existing departments can be chosen.
  await openNav(page, 'People');
  await page.getByLabel('Search people').fill('Lina');
  await page.getByRole('button', { name: 'Edit Lina Lifecycle' }).click();
  const edit = page.getByRole('dialog');
  await edit.getByLabel('Department').fill('E2E Paint');
  await page.getByRole('option', { name: 'E2E Paint & Roto' }).click();
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('E2ELIF01 was updated.')).toBeVisible();
  expect((await lina())?.hrProfile?.departmentName).toBe('E2E Paint & Roto');
});
