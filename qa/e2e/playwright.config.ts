import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end checks against the isolated test stack (see RUNBOOK.md).
 * Tests run one at a time because they share one seeded database.
 */
export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  outputDir: './.run/results',
  reporter: [['list'], ['html', { outputFolder: './.run/report', open: 'never' }]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:5174',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } },
    },
    {
      name: 'mobile',
      use: { ...devices['Pixel 7'] },
      // Only the layout checks run on a phone-sized screen.
      testMatch: /01-administration-layout/,
    },
  ],
});
