import { expect, type Page } from '@playwright/test';
import mongoose from 'mongoose';

export const password = process.env.E2E_PASSWORD ?? 'E2e-Test-Password-123';

/** Signs in with a seeded test account's login ID (e.g. "e2e.admin"). */
export async function signIn(page: Page, login: string) {
  await page.goto('/');
  await page.getByLabel('User ID').fill(login);
  await page.locator('input[autocomplete="current-password"]').fill(password);
  await page.getByRole('button', { name: 'Sign in to Gnomon' }).click();
  await expect(
    page.getByRole('heading', { name: /Good (morning|afternoon|evening),/ }),
  ).toBeVisible();
}

/** India work date (the workday starts at 07:00 India time). */
export function indiaWorkDate(offsetDays = 0): string {
  const shifted = new Date(Date.now() + 330 * 60_000 - 7 * 60 * 60_000);
  shifted.setUTCDate(shifted.getUTCDate() + offsetDays);
  return shifted.toISOString().slice(0, 10);
}

/** 07:00 India time at the start of a work date, as an ISO instant. */
export function sevenAm(workDate: string): string {
  return new Date(`${workDate}T07:00:00+05:30`).toISOString();
}

let connected: Promise<typeof mongoose> | null = null;

/** Read-only access to the e2e database, to cross-check what the website saved. */
export async function db() {
  const uri = process.env.E2E_MONGODB_URI ?? 'mongodb://127.0.0.1:27017/gnomon_e2e';
  if (!/_e2e$/.test(new URL(uri).pathname)) throw new Error('Not an _e2e database');
  connected ??= mongoose.connect(uri);
  await connected;
  return mongoose.connection.db!;
}

export async function sessionsOf(login: string, workDate: string) {
  const database = await db();
  const employee = await database.collection('employees').findOne({ 'hrProfile.userId': login });
  if (!employee) throw new Error(`No seeded person ${login}`);
  return database
    .collection('worksessions')
    .find({ employeeId: employee._id, workDate })
    .sort({ startedAt: 1 })
    .toArray();
}

export async function closeDb() {
  if (connected) await mongoose.disconnect();
  connected = null;
}

/** Opens a page in the app's left navigation (on phones via the menu button). */
export async function openNav(page: Page, name: string) {
  const menu = page.getByRole('button', { name: 'Open navigation' });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole('link', { name, exact: true }).click();
}
