import { expect, test, type Page } from '@playwright/test';

import { openNav, signIn } from './helpers';

/** Part A: Administration is one page with a grouped left-hand menu. */
const layout: Array<[group: string, pages: string[]]> = [
  ['Organisation', ['Departments & approvers', 'Locations', 'Shifts']],
  ['People & access', ['Access & roles', 'Directory (Active Directory)', 'Users CSV import']],
  ['Time & attendance', ['Attendance imports']],
  ['Leave', ['Leave policy & credits', 'Holidays & balances', 'Leave balances import']],
  ['Communication', ['Email (SMTP)', 'Tips']],
  ['System', ['Settings export / import', 'Admin guide']],
];

test.describe('Administration layout', () => {
  test('admin sees every group and can open every page', async ({ page }, testInfo) => {
    await signIn(page, 'e2e.admin');
    await openNav(page, 'Administration');
    await expect(page).toHaveURL(/\/administration/);

    const mobile = testInfo.project.name === 'mobile';
    const menu = page.getByRole('navigation', { name: 'Administration sections' });
    if (!mobile) {
      for (const [group] of layout)
        await expect(menu.getByText(group, { exact: true })).toBeVisible();
    }

    for (const [, pages] of layout) {
      for (const label of pages) {
        if (mobile) {
          await page.getByRole('combobox', { name: 'Section' }).click();
          await page.getByRole('option', { name: new RegExp(`· ${escape(label)}$`) }).click();
        } else {
          await menu.getByRole('button', { name: label, exact: true }).click();
        }
        await expect(pageTitle(page, label)).toBeVisible();
      }
    }
    await page.screenshot({ path: testInfo.outputPath('administration.png'), fullPage: true });
  });

  test('the old Leave policy menu item is gone and old links still work', async ({ page }) => {
    await signIn(page, 'e2e.admin');
    await expect(page.getByRole('link', { name: 'Leave policy', exact: true })).toHaveCount(0);

    await page.goto('/leave-policy');
    await expect(page).toHaveURL(/\/administration\?.*section=leave-policy/);
    await expect(pageTitle(page, 'Leave policy & credits')).toBeVisible();

    // Links from the old tabbed layout open the matching new page.
    await page.goto('/administration?section=site_preferences');
    await expect(pageTitle(page, 'Departments & approvers')).toBeVisible();
    await page.goto('/administration?section=security');
    await expect(pageTitle(page, 'Access & roles')).toBeVisible();
  });

  test('an employee does not see Administration', async ({ page }) => {
    await signIn(page, 'e2e.notstarted');
    await expect(page.getByRole('link', { name: 'Administration', exact: true })).toHaveCount(0);
  });
});

/** The title of the open Administration page. */
function pageTitle(page: Page, label: string) {
  return page.getByRole('heading', { level: 2, name: label, exact: true });
}

function escape(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
