import { test, expect, Page } from '@playwright/test';

// A person types hours the way they say them (2:34, 2h 30m, 90m, 1.5). Local only (see e2e/README.md).
// The entry made here is deleted at the end.

const WEB = process.env.E2E_WEB_URL || 'http://127.0.0.1:3000';
const PASSWORD = process.env.E2E_PASSWORD || 'LocalPass#2026';

test.beforeAll(() => {
  const host = new URL(WEB).hostname;
  if (!['127.0.0.1', 'localhost'].includes(host)) throw new Error(`Refusing to run against ${host}. These checks are for a local YDesk only.`);
});

const signIn = async (page: Page, email: string) => {
  await page.goto(`${WEB}/login`, { waitUntil: 'networkidle' });
  await page.fill('#email', email);
  await page.fill('#password', PASSWORD);
  await page.click('button[type=submit]');
  await page.waitForURL(url => !url.pathname.includes('login'), { timeout: 30_000 });
  await page.waitForTimeout(800);
};

test('hours can be typed as free text, and project names carry no code in brackets', async ({ page }) => {
  await signIn(page, 'employee@example.test');
  await page.goto(`${WEB}/timesheet`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Add entry' }).click();
  await page.getByLabel('Project', { exact: false }).first().click();
  const options = await page.locator('[role=option]').allInnerTexts();
  expect(options.length).toBeGreaterThan(0);
  // the project code is not appended in brackets (a name that really has brackets, like "... (TIA)", keeps them)
  expect(options.join('\n')).not.toContain('(TYN-HR)');
  expect(options.join('\n')).not.toContain('(TVSS04)');
  await page.locator('[role=option]').first().click();
  await page.getByLabel('Activity', { exact: false }).first().click();
  await page.locator('[role=option]').first().click();

  await page.fill('#ts-hours', 'abc');
  await page.fill('#ts-description', 'free text hours check');
  await page.getByRole('button', { name: 'Save entry' }).click();
  await expect(page.getByText('Hours not understood')).toBeVisible();

  await page.fill('#ts-hours', '2:34 min');
  await page.getByRole('button', { name: 'Save entry' }).click();
  await expect(page.getByText('Entry added')).toBeVisible();
  await expect(page.getByText('2h 34m').first()).toBeVisible();
  await expect(page.getByText('Copy last day')).toHaveCount(0);

  // clean up
  await page.getByRole('button', { name: /Delete entry/ }).first().click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText('Entry deleted')).toBeVisible();
});
