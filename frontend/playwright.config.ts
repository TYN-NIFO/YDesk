import { defineConfig } from '@playwright/test';

// End-to-end checks run against a LOCAL YDesk (website on 127.0.0.1:3000, API on 127.0.0.1:8000). See e2e/README.md.
// They use the Chrome that is already installed (no browser download) and run one at a time, because they share one database.
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_WEB_URL || 'http://127.0.0.1:3000',
    channel: 'chrome',
    headless: process.env.E2E_HEADED ? false : true,
    viewport: { width: 1366, height: 1000 },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  outputDir: 'e2e/.results',
});
