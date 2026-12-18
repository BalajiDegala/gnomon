import { expect, test } from '@playwright/test';

import { indiaWorkDate, openNav, signIn } from './helpers';

/**
 * Monitoring: who is in on a day (tiles open Attendance details filtered) and the
 * system health cards, each linking to where it is fixed.
 * Seed: some people have no attendance on the last weekday before yesterday.
 */
function reviewDay(): string {
  let offset = -2;
  while ([0, 6].includes(new Date(`${indiaWorkDate(offset)}T00:00:00Z`).getUTCDay())) offset -= 1;
  return indiaWorkDate(offset);
}

test('workforce tiles open Attendance details, and health cards link to their settings', async ({
  page,
}) => {
  await signIn(page, 'e2e.admin');
  await openNav(page, 'Monitoring');
  await expect(page.getByRole('heading', { name: 'Monitoring' })).toBeVisible();
  const workforce = page.getByTestId('workforce-today');
  await expect(workforce.getByTestId('workforce-freshness')).toContainText(
    'Website timecards are live',
  );

  // A past day: Ravi was not in.
  const day = reviewDay();
  await workforce.getByTestId('workforce-date').fill(day);
  await expect(workforce.getByRole('table', { name: 'By department' })).toBeVisible();
  await expect(page.getByRole('grid', { name: 'People' })).toHaveCount(0);
  await workforce.getByRole('link', { name: /Not in yet/ }).click();
  await expect(page).toHaveURL(
    new RegExp(`/attendance-details\\?from=${day}&to=${day}&status=absent`),
  );
  await expect(page.getByRole('button', { name: /^LOP \d+$/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await page.goBack();

  // System health.
  await page.getByRole('tab', { name: /System health/ }).click();
  const health = page.getByTestId('system-health');
  await expect(health.getByTestId('health-server')).toHaveAttribute('data-level', 'ok');
  await expect(health.getByTestId('health-attendance-run')).toBeVisible();
  const email = health.getByTestId('health-email');
  await expect(email).toContainText('Email');
  await email.getByRole('link', { name: 'Open' }).click();
  await expect(page).toHaveURL(/\/administration\?section=email/);
});
