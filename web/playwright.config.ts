import { defineConfig } from '@playwright/test';

// Runs against the whole system: the API, the judge and the test mailbox. See the README.
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  workers: 1, // the files share one organiser, one mailbox and one judge
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  use: { baseURL: process.env.BASE_URL ?? 'http://localhost:4000', channel: process.env.BROWSER ?? 'chrome', trace: 'retain-on-failure' },
});
