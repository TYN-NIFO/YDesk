import { test, expect } from '@playwright/test';

// Error codes (BRD 5.8): people see "CODE: message". There is no screen to manage them.
// Local only (see e2e/README.md).

const WEB = process.env.E2E_WEB_URL || 'http://127.0.0.1:3000';
const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api';

test.beforeAll(() => {
  for (const address of [WEB, API]) {
    const host = new URL(address).hostname;
    if (!['127.0.0.1', 'localhost'].includes(host)) throw new Error(`Refusing to run against ${host}. These checks are for a local YDesk only.`);
  }
});

test('a wrong password shows the code and the message', async ({ page }) => {
  await page.goto(`${WEB}/login`, { waitUntil: 'networkidle' });
  await page.fill('#email', 'employee@example.test');
  await page.fill('#password', 'Not-the-password-1');
  await page.click('button[type=submit]');
  await expect(page.getByText('AUTH-001: Email or password is not correct.')).toBeVisible();
});
