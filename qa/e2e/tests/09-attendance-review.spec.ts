import { expect, test } from '@playwright/test';

import { closeDb, db, indiaWorkDate, signIn } from './helpers';

/**
 * Attendance details for HR: a date range, people and issue filters, the
 * monthly muster, and a day panel to correct a day (with a reason) and remind
 * the person.
 * Seed: Ravi Review (E2EREV01) has an LOP day on the last weekday before yesterday.
 */
test.afterAll(closeDb);

function reviewDay(): string {
  let offset = -2;
  while ([0, 6].includes(new Date(`${indiaWorkDate(offset)}T00:00:00Z`).getUTCDay())) offset -= 1;
  return indiaWorkDate(offset);
}

async function ravi() {
  return (await db()).collection('employees').findOne({ employeeCode: 'E2EREV01' });
}

test('HR corrects an LOP day with a reason and reminds the person', async ({ page }) => {
  const day = reviewDay();
  await signIn(page, 'e2e.admin');
  await page.goto(`/attendance-details?from=${day}&to=${day}&issues=lop&q=Ravi`);

  const row = page.getByRole('row', { name: /Ravi Review/ });
  await expect(row).toBeVisible();
  await row.click();

  const drawer = page.getByTestId('attendance-day-drawer');
  await expect(drawer.getByText('Ravi Review')).toBeVisible();
  await expect(drawer.getByTestId('day-status')).toHaveText('LOP');

  // Remind first (only days still LOP need explaining).
  await drawer.getByTestId('day-remind').click();
  await expect(drawer.getByText(/Reminder sent|Already reminded today/)).toBeVisible();
  const person = await ravi();
  const notices = await (
    await db()
  )
    .collection('notifications')
    .find({ recipientEmployeeId: person!._id, kind: 'attendance_reminder' })
    .toArray();
  expect(notices).toHaveLength(1);

  // Correct the day as present.
  await drawer.getByTestId('override-present').click();
  await drawer.getByTestId('override-reason').fill('Biometric device was down');
  await drawer.getByTestId('override-save').click();
  await expect(drawer.getByTestId('day-status')).toHaveText('Present (corrected by HR)');
  await expect(drawer.getByText('Biometric device was down').first()).toBeVisible();
  const override = await (
    await db()
  )
    .collection('attendanceoverrides')
    .findOne({ employeeId: person!._id, workDate: day, active: true });
  expect(override).toMatchObject({ status: 'present', byName: 'Eva Admin' });
  const card = await (
    await db()
  )
    .collection('dailytimecards')
    .findOne({ employeeId: person!._id, workDate: day });
  expect(card?.finalisation?.finalSource).toBe('hr_override');
  expect(card?.calculated?.status).toBe('present');
  await page.keyboard.press('Escape');

  // No longer LOP, so the LOP filter hides it.
  await expect(page.getByRole('row', { name: /Ravi Review/ })).toHaveCount(0);
});

test('the muster shows a code per day, filters people and exports for payroll', async ({
  page,
}) => {
  const day = reviewDay();
  await signIn(page, 'e2e.admin');
  await page.goto(`/attendance-details?from=${day.slice(0, 7)}-01&to=${day}&view=muster`);

  const grid = page.getByTestId('muster-grid');
  await expect(grid).toBeVisible();
  await expect(grid.getByText('Ravi Review')).toBeVisible();
  // Corrected to present in the previous test.
  await expect(page.getByTestId(`muster-E2EREV01-${day}`)).toHaveText('P');

  // Search narrows the people.
  await page.getByLabel('Search attendance').fill('Ravi');
  await expect(grid.getByText('Eva Admin')).toHaveCount(0);
  await expect(grid.getByText('Ravi Review')).toBeVisible();

  // A cell opens the day.
  await page.getByTestId(`muster-E2EREV01-${day}`).click();
  await expect(page.getByTestId('attendance-day-drawer').getByTestId('day-status')).toHaveText(
    'Present (corrected by HR)',
  );
  await page.keyboard.press('Escape');

  // Presets change the range (kept in the address).
  await page.getByTestId('range-picker').click();
  await page.getByTestId('range-this_month').click();
  await expect(page).toHaveURL(new RegExp(`from=${indiaWorkDate().slice(0, 7)}-01`));

  const download = page.waitForEvent('download');
  await page.getByTestId('export').click();
  expect((await download).suggestedFilename()).toMatch(/^attendance-muster-.*\.csv$/);
});
