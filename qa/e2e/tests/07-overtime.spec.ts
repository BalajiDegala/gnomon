import { expect, test, type Page } from '@playwright/test';

import { closeDb, db, indiaWorkDate, openNav, signIn } from './helpers';

/**
 * Overtime & comp off: Catch-up sends comp off and carry-forward in one click,
 * the approver approves it, and the admin grants a day nobody requested.
 * Seed: Omar Overtime (e2e.overtime) worked 18 h through the cutoff 6 days ago
 * (5 h the next day) and 15 h three days ago; Eva Admin is his approver.
 */
test.afterAll(closeDb);

const longDay = indiaWorkDate(-6);
const sameDay = indiaWorkDate(-3);

async function overtimeDay(workDate: string) {
  const database = await db();
  const employee = await database.collection('employees').findOne({ employeeCode: 'E2EOVT01' });
  return database.collection('overtimedays').findOne({ employeeId: employee!._id, workDate });
}

async function openAdminSection(page: Page, label: string) {
  await openNav(page, 'Administration');
  await page
    .getByRole('navigation', { name: 'Administration sections' })
    .getByRole('button', { name: label })
    .click();
}

test('comp off and carry-forward go from Catch-up to the approver, and admin grants the rest', async ({
  browser,
}) => {
  // 1. The employee sends both from Catch-up with one click.
  const employee = await browser.newPage();
  await signIn(employee, 'e2e.overtime');
  await openNav(employee, 'Catch-up');
  const extra = employee.getByTestId('overtime-catch-up');
  await expect(extra).toContainText('Extra hours');
  const long = employee.getByTestId(`overtime-day-${longDay}`);
  await expect(long).toContainText('worked 18 h');
  await expect(long).toContainText('1 day comp off');
  await expect(long).toContainText('Carry-forward 2 h');
  await expect(long).toContainText('5 h worked + 2 h = 7 h');
  await long.getByRole('button', { name: 'Send comp off & carry-forward' }).click();
  await expect(extra.getByRole('alert')).toContainText(
    'Comp off request sent to your approver, and the carry-forward sent for regularisation.',
  );
  await expect(long).toContainText('Waiting for approval');
  await expect(long).toContainText('Sent for approval');
  const short = employee.getByTestId(`overtime-day-${sameDay}`);
  await expect(short).toContainText('½ day comp off');
  await expect(short.getByRole('button', { name: 'Request comp off' })).toBeVisible();

  const applied = await overtimeDay(longDay);
  expect(applied).toMatchObject({ status: 'applied', requestedDays: 1, carryStatus: 'requested' });
  const carry = await (
    await db()
  )
    .collection('regularisationrequests')
    .findOne({ _id: applied!.carryRegularisationId });
  expect(carry).toMatchObject({
    kind: 'carry_forward',
    carriedMinutes: 120,
    requestedMinutes: 420,
  });
  await employee.close();

  // 2. Eva approves the comp off.
  const admin = await browser.newPage();
  await signIn(admin, 'e2e.admin');
  await openNav(admin, 'Comp off approvals');
  const queue = admin.getByRole('table', { name: 'Comp off approvals' });
  const request = queue.getByRole('row').filter({ hasText: 'E2EOVT01' });
  await expect(request).toContainText('18 h (9 h extra)');
  await expect(request).toContainText('2 h (Sent for approval)');
  await expect(request).toContainText('E2E Compositing');
  await admin.getByLabel('Search approvals').fill('nobody');
  await expect(request).toHaveCount(0);
  await admin.getByLabel('Search approvals').fill('Omar');
  await request.getByRole('button', { name: 'Review request' }).click();
  const review = admin.getByRole('dialog');
  await expect(review).toContainText('Comp off approval');
  await expect(review).toContainText('Worked through 07:00');
  await expect(review.getByRole('button', { name: 'Reject' })).toBeDisabled();
  await review.getByRole('button', { name: 'Approve' }).click();
  await expect(review).toHaveCount(0);
  await expect(request).toHaveCount(0);
  await admin.getByRole('tab', { name: /Decided by me/ }).click();
  await expect(request).toContainText('Approved');
  expect(await overtimeDay(longDay)).toMatchObject({ status: 'approved', grantedDays: 1 });

  // 3. The Overtime page lists the day nobody requested; Eva grants a full day for it.
  await openAdminSection(admin, 'Overtime & comp off');
  const page = admin.getByTestId('overtime-page');
  await expect(page.getByTestId(`overtime-row-E2EOVT01-${longDay}`)).toContainText('Approved');
  const row = page.getByTestId(`overtime-row-E2EOVT01-${sameDay}`);
  await expect(row).toContainText('Not requested');
  await row.getByRole('checkbox').check();
  await admin.getByRole('button', { name: 'Grant…' }).click();
  const dialog = admin.getByRole('dialog');
  await dialog.getByLabel('Comp off').click();
  await admin.getByRole('option', { name: '1 day' }).click();
  await dialog.getByLabel('Note (optional)').fill('Stayed for the client review');
  await dialog.getByRole('button', { name: 'Grant' }).click();
  await expect(dialog.getByTestId('overtime-action-result')).toContainText('1 day updated');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(row).toContainText('Granted by admin');
  await expect(row).toContainText('1 day');
  expect(await overtimeDay(sameDay)).toMatchObject({ status: 'granted_by_admin', grantedDays: 1 });

  // Export to Excel downloads the list.
  const download = admin.waitForEvent('download');
  await admin.getByRole('button', { name: 'Export to Excel' }).click();
  expect((await download).suggestedFilename()).toMatch(/^overtime-.*\.csv$/);
  await admin.close();
});

test('overtime settings are saved and show the totals', async ({ page }) => {
  await signIn(page, 'e2e.admin');
  await openAdminSection(page, 'Overtime settings');
  const settings = page.getByTestId('overtime-settings');
  await expect(settings.getByTestId('step-0')).toContainText('= 14 h worked in the day');
  await expect(settings.getByTestId('step-3')).toContainText('= 24 h worked in the day');

  await settings.getByLabel('Normal day length').click();
  await page.getByRole('option', { name: '8 hours' }).click();
  await expect(settings.getByTestId('step-1')).toContainText('= 15 h worked in the day');
  await settings.getByLabel('Grant comp off automatically').check();
  await settings.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Overtime & comp off settings saved.')).toBeVisible();

  const stored = await (await db()).collection('overtimesettings').findOne({ key: 'overtime' });
  expect(stored).toMatchObject({ normalDayHours: 8, autoGrant: true });

  // Back to the defaults so other runs start from them.
  await settings.getByRole('button', { name: 'Defaults' }).click();
  await settings.getByRole('button', { name: 'Save' }).click();
  await expect
    .poll(
      async () =>
        (await (await db()).collection('overtimesettings').findOne({ key: 'overtime' }))
          ?.normalDayHours,
    )
    .toBe(9);
});
