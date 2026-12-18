import { expect, test } from '@playwright/test';

import { closeDb, db, indiaWorkDate, signIn } from './helpers';

/**
 * users.csv: choosing the file shows a preview at once; Validate shows who is
 * new (and from which day they are counted), who exists and what changes;
 * Import applies it with the chosen date.
 */
test.afterAll(closeDb);

const header =
  'Emp ID,User ID,Mail ID,Emp name,New Designation,Dept,Leave Approver 1,Leave Approver 2,Email Triggers';
const usersCsv = [
  header,
  // Seeded as is: no change.
  'E2EEMP01,e2e.notstarted,e2e.notstarted@example.test,Nikhil Notstarted,Artist,E2E Compositing,,,',
  // Seeded with designation Artist: a change.
  'E2EEMP02,e2e.started,e2e.started@example.test,Sana Started,Lead Artist,E2E Compositing,,,',
  // Not in Gnomon yet: new.
  'E2ENEW01,e2e.newjoiner,e2e.newjoiner@example.test,Neha Newjoiner,Artist,E2E Compositing,,,',
  // Broken row: skipped.
  'bad id!,x,not-an-email,,,,,,',
].join('\n');

test('preview, validate and import users.csv with a joining date', async ({ page }) => {
  const countFrom = indiaWorkDate(-3);
  await signIn(page, 'e2e.admin');
  await page.goto('/administration?section=users-import');

  await page.getByTestId('users-csv-file').setInputFiles({
    name: 'users.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(usersCsv),
  });
  const preview = page.getByTestId('users-csv-preview');
  await expect(preview.getByText(/4 people/)).toBeVisible();
  await expect(preview.getByText('Neha Newjoiner')).toBeVisible();
  await expect(preview.getByText(/Emp ID is invalid/)).toBeVisible();
  await expect(page.getByTestId('users-import')).toBeDisabled();

  await page.getByTestId('users-count-from').fill(countFrom);
  await page.getByTestId('users-validate').click();
  const validation = page.getByTestId('users-csv-validation');
  await expect(validation).toBeVisible();
  await expect(page.getByTestId('users-result-E2ENEW01')).toHaveText('New');
  await expect(page.getByTestId('users-result-E2EEMP02')).toHaveText('Changes');
  await expect(page.getByTestId('users-result-E2EEMP01')).toHaveText('No change');
  await expect(validation.getByText(/Designation:\s*Artist → Lead Artist/)).toBeVisible();
  await expect(validation.getByText(/In Gnomon since/).first()).toBeVisible();
  await page.getByTestId('users-filter-errors').click();
  await expect(
    page.getByTestId('users-validation-errors').getByText(/Emp ID is invalid/),
  ).toBeVisible();

  // Validate changes nothing.
  const employees = (await db()).collection('employees');
  expect(await employees.findOne({ employeeCode: 'E2ENEW01' })).toBeNull();

  await page.getByTestId('users-import').click();
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByTestId('users-import-result')).toContainText('1 added');

  const joiner = await employees.findOne({ employeeCode: 'E2ENEW01' });
  expect(joiner?.attendanceCounting).toMatchObject({ counted: true, from: countFrom });
  const started = await employees.findOne({ employeeCode: 'E2EEMP02' });
  expect(started?.hrProfile?.designation).toBe('Lead Artist');
});
