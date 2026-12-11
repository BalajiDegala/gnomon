import { expect, test, type Page } from '@playwright/test';

import { openNav, signIn } from './helpers';

/** People & access → Roles & permissions: roles, automatic rules, check access. */
async function openRolesPage(page: Page) {
  await signIn(page, 'e2e.admin');
  await openNav(page, 'Administration');
  await page
    .getByRole('navigation', { name: 'Administration sections' })
    .getByRole('button', { name: 'Roles & permissions' })
    .click();
  await expect(page.getByRole('heading', { level: 2, name: 'Roles & permissions' })).toBeVisible();
}

test('lists the built-in roles and automatic rules', async ({ page }) => {
  await openRolesPage(page);
  await expect(page.getByTestId('role-SYSTEM_ADMIN')).toBeVisible();
  await expect(page.getByTestId('role-EMPLOYEE')).toContainText('Built-in');

  await page.getByRole('tab', { name: /Automatic rules/ }).click();
  for (const name of [
    'Everyone is an Employee',
    'Approver 1 manages their people',
    'Approver 2 pool approves leave',
  ]) {
    await expect(page.getByTestId(`rule-${name}`)).toBeVisible();
  }
  // Eva manages Farhan (e2e.forgot), so the Approver 1 rule gives her the role.
  await expect(page.getByTestId('rule-Approver 1 manages their people')).toContainText(
    /Gives the role to [1-9]\d* people/,
  );
});

test('creates a custom role with chosen permissions', async ({ page }) => {
  await openRolesPage(page);
  const code = `E2E_VIEWER_${Date.now().toString().slice(-6)}`;
  await page.getByRole('button', { name: 'New role' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('E2E viewer');
  await dialog.getByLabel('Code').fill(code);
  await dialog.getByLabel(/See people/).check();
  await dialog.getByLabel(/See everyone’s attendance/).check();
  await dialog.getByRole('button', { name: 'Save role' }).click();
  await expect(dialog).toBeHidden();
  const card = page.getByTestId(`role-${code}`);
  await expect(card).toContainText('Custom');
  await expect(card).toContainText('2 permissions');
});

test('explains what a person can do and who can do something', async ({ page }) => {
  await openRolesPage(page);
  await page.getByRole('tab', { name: 'Check access' }).click();

  await page.getByRole('combobox', { name: 'Person' }).fill('Farhan');
  await page.getByRole('option', { name: /Farhan Forgot/ }).click();
  await expect(page.getByTestId('person-access')).toContainText('Rule: Everyone is an Employee');

  await page.getByRole('combobox', { name: 'Person' }).fill('Eva');
  await page.getByRole('option', { name: /Eva Admin/ }).click();
  await expect(page.getByTestId('person-access')).toContainText('System Administrator');
  await expect(page.getByTestId('person-access')).toContainText('Approver 1 manages their people');

  await page.getByLabel('Permission').click();
  await page.getByRole('option', { name: 'Settings: Roles & permissions' }).click();
  await expect(page.getByTestId('who-can')).toContainText('Eva Admin');
});
