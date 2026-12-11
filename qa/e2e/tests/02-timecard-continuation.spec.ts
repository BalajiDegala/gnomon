import { expect, test, type Page } from '@playwright/test';

import { closeDb, db, indiaWorkDate, openNav, sessionsOf, sevenAm, signIn } from './helpers';

/**
 * Part D: a timecard left running is stopped at 07:00 and asked about in
 * Catch-up. "It's correct – I kept working" continues it from 07:00 the next
 * day; "Change exit time" sends a regularisation.
 */
const keptWorking = "It's correct – I kept working";

async function openCatchUp(page: Page) {
  await openNav(page, 'Catch-up');
  await expect(page.getByRole('heading', { name: 'Catch-up' })).toBeVisible();
}

function stoppedCard(page: Page) {
  return page.getByText('Timecard stopped automatically', { exact: true });
}

test.afterAll(closeDb);

test('not started yet: the timecard now runs from 07:00 today', async ({ page }) => {
  const today = indiaWorkDate();
  const yesterday = indiaWorkDate(-1);
  await signIn(page, 'e2e.notstarted');
  await openCatchUp(page);
  await expect(stoppedCard(page)).toBeVisible();
  await page.getByRole('button', { name: keptWorking }).click();
  await expect(stoppedCard(page)).toHaveCount(0);

  const [before] = await sessionsOf('e2e.notstarted', yesterday);
  expect(before?.status).toBe('completed');
  expect(before?.stoppedAt.toISOString()).toBe(sevenAm(today));

  const todays = await sessionsOf('e2e.notstarted', today);
  expect(todays).toHaveLength(1);
  expect(todays[0]?.status).toBe('running');
  expect(todays[0]?.startedAt.toISOString()).toBe(sevenAm(today));
  expect(String(todays[0]?.continuedFromSessionId)).toBe(String(before?._id));
});

test('already pressed Start today: that session is moved back to 07:00', async ({ page }) => {
  const today = indiaWorkDate();
  const before = await sessionsOf('e2e.started', today);
  expect(before).toHaveLength(1);
  expect(before[0]?.startedAt.toISOString()).not.toBe(sevenAm(today));

  await signIn(page, 'e2e.started');
  await openCatchUp(page);
  await page.getByRole('button', { name: keptWorking }).click();
  await expect(stoppedCard(page)).toHaveCount(0);

  const after = await sessionsOf('e2e.started', today);
  expect(after).toHaveLength(1);
  expect(after[0]?.status).toBe('running');
  expect(after[0]?.startedAt.toISOString()).toBe(sevenAm(today));
});

test('answered days later: the next day is asked about in turn', async ({ page }) => {
  const lateDay = indiaWorkDate(-4);
  const nextDay = indiaWorkDate(-3);
  await signIn(page, 'e2e.late');
  await openCatchUp(page);
  await expect(page.getByRole('button', { name: keptWorking })).toHaveCount(1);
  await page.getByRole('button', { name: keptWorking }).click();

  // The next day now waits in Catch-up: 07:00 to the following 07:00.
  await expect(page.getByRole('button', { name: keptWorking })).toHaveCount(1);
  const [next] = await sessionsOf('e2e.late', nextDay);
  expect(next?.status).toBe('auto_stopped');
  expect(next?.startedAt.toISOString()).toBe(sevenAm(nextDay));
  expect(next?.stoppedAt.toISOString()).toBe(sevenAm(indiaWorkDate(-2)));
  const [first] = await sessionsOf('e2e.late', lateDay);
  expect(first?.status).toBe('completed');
});

test('left earlier: Change exit time sends a regularisation for approval', async ({ page }) => {
  const yesterday = indiaWorkDate(-1);
  await signIn(page, 'e2e.forgot');
  await openCatchUp(page);
  await page.getByRole('button', { name: 'Change exit time' }).click();
  await page.getByLabel('Actual exit time').fill('19:00');
  await page.getByLabel('Reason').fill('Forgot to stop the timecard when leaving');
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await expect(stoppedCard(page)).toHaveCount(0);

  const employee = await (
    await db()
  )
    .collection('employees')
    .findOne({ 'hrProfile.userId': 'e2e.forgot' });
  const request = await (
    await db()
  )
    .collection('regularisationrequests')
    .findOne({ employeeId: employee!._id, workDate: yesterday });
  expect(request?.status).toMatch(/pending/);
  expect(new Date(request!.requestedEnd).toISOString()).toBe(
    new Date(`${yesterday}T19:00:00+05:30`).toISOString(),
  );
});
