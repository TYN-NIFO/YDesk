import { test, expect, Browser, Page } from '@playwright/test';

// One account, several roles: sign-in, workspace switcher, role guards and the memory-only session.
//
// Runs against a LOCAL YDesk only (see e2e/README.md). It creates and changes no data: it only signs in and looks.
// The accounts are the local test accounts, all with the password below:
//   employee@example.test         roles: employee
//   supervisor@example.test       roles: employee + manager
//   admin@example.test            roles: employee + admin
//   finance_manager@example.test  roles: employee + finance_manager
//   executive@example.test        no roles (the removed Executive role): sign-in is refused

const WEB = process.env.E2E_WEB_URL || 'http://127.0.0.1:3000';
const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api';
const PASSWORD = process.env.E2E_PASSWORD || 'LocalPass#2026';

// Safety: never point this at the live site. The test accounts and password only exist locally.
test.beforeAll(() => {
  for (const address of [WEB, API]) {
    const host = new URL(address).hostname;
    if (!['127.0.0.1', 'localhost'].includes(host)) throw new Error(`Refusing to run against ${host}. These checks are for a local YDesk only.`);
  }
});

const text = (page: Page) => page.locator('body').innerText();
const menu = async (page: Page) => (await page.locator('nav[aria-label="Main navigation"]').innerText()).replace(/\s+/g, ' ');
// The workspace is chosen in Settings (the header only shows which one is open).
const switcher = async (page: Page) => {
  await page.goto(`${WEB}/settings`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  await expect(page.locator('header [aria-label="Workspace"]')).toHaveCount(0);
  return (await page.locator('[aria-label="Workspace"]').allInnerTexts()).join('|').replace(/\s+/g, ' ');
};
const switchTo = async (page: Page, name: string) => {
  await page.goto(`${WEB}/settings`, { waitUntil: 'networkidle' });
  await page.getByRole('group', { name: 'Workspace' }).getByRole('button', { name, exact: true }).click();
};

async function signIn(browser: Browser, email: string) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 1000 } });
  const page = await context.newPage();
  await page.goto(`${WEB}/login`, { waitUntil: 'networkidle' });
  await page.fill('#email', email);
  await page.fill('#password', PASSWORD);
  await page.click('button[type=submit]');
  await page.waitForURL(url => !url.pathname.includes('login'), { timeout: 30_000 });
  await page.waitForTimeout(1200);
  return { page, context };
}

test.describe('Employee + Manager', () => {
  test('uses their own screens and the Manager workspace with one account', async ({ browser }) => {
    const { page, context } = await signIn(browser, 'supervisor@example.test');

    // Lands on My workspace, with both roles shown and a switcher
    expect(page.url()).toMatch(/\/employee$/);
    expect(await switcher(page)).toMatch(/My workspace.*Manager/);
    await expect(page.getByText('Employee · Manager').first()).toBeVisible();
    const mine = await menu(page);
    for (const item of ['New expense', 'Time off', 'Timesheet']) expect(mine).toContain(item);

    // Every account is an employee: own leave, expense and timesheet screens are open to a Manager
    for (const path of ['/submit-leave', '/submit-claim', '/timesheet']) {
      await page.goto(`${WEB}${path}`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(800);
      expect(await text(page), path).not.toContain('Access Denied');
    }

    // Manager workspace
    await switchTo(page, 'Manager');
    await page.waitForURL(/\/manager$/);
    const manager = await menu(page);
    for (const item of ['Leave approvals', 'Team availability', 'Team timesheets']) expect(manager).toContain(item);
    // The old Team screen is gone: no menu link, and its address is not found
    await expect(page.getByRole('link', { name: 'Team', exact: true })).toHaveCount(0);
    await page.goto(`${WEB}/team`, { waitUntil: 'networkidle' });
    expect(await text(page)).toContain('We could not find that page');
    await page.goBack({ waitUntil: 'networkidle' });
    await page.getByRole('link', { name: 'Leave approvals' }).click();
    await page.waitForURL(/\/leave-approvals$/);
    expect(await text(page)).not.toContain('Access Denied');

    // The access token is in memory only
    const storage = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    expect(storage).not.toMatch(/eyJ|accessToken/);

    // A reload restores the session from the httpOnly cookie and keeps the workspace
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(1500);
    expect(page.url()).toMatch(/\/leave-approvals$/);
    expect(await text(page)).not.toContain('Authentication Required');
    expect(await menu(page)).toContain('Leave approvals');

    // A Manager is not an admin
    await page.goto(`${WEB}/admin/users`, { waitUntil: 'networkidle' });
    await page.waitForURL(url => !/\/admin\/users$/.test(url.pathname), { timeout: 15_000 });
    await context.close();
  });
});

test.describe('Employee + Admin', () => {
  test('switches between Admin and My workspace and edits roles with checkboxes', async ({ browser }) => {
    const { page, context } = await signIn(browser, 'admin@example.test');
    expect(page.url()).toMatch(/\/admin$/);
    expect(await switcher(page)).toMatch(/My workspace.*Admin/);

    await page.goto(`${WEB}/admin/users`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1500);
    expect(await text(page)).toMatch(/ADMIN/);
    await page.getByRole('button', { name: /Add|New|Create/i }).first().click();
    await expect(page.locator('fieldset input[type=checkbox]')).toHaveCount(5); // employee, manager, hr, finance, admin
    await expect(page.locator('fieldset input[type=checkbox]').first()).toBeDisabled(); // employee is always on
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    if (await page.locator('.ui-dialog-backdrop').count()) await page.locator('.ui-dialog-backdrop').click({ position: { x: 5, y: 5 } });

    await switchTo(page, 'My workspace');
    await page.waitForURL(/\/employee$/);
    expect(await text(page)).toContain('My workspace');
    await context.close();
  });
});

test.describe('Other accounts', () => {
  test('a plain employee has no switcher and is turned away from approvals', async ({ browser }) => {
    const { page, context } = await signIn(browser, 'employee@example.test');
    expect(await switcher(page)).toBe('');
    await page.goto(`${WEB}/leave-approvals`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1500);
    expect(page.url().includes('unauthorized') || /Access Denied/i.test(await text(page))).toBe(true);
    await context.close();
  });

  test('signing out ends the session for good', async ({ browser }) => {
    const { page, context } = await signIn(browser, 'finance_manager@example.test');
    expect(page.url()).toMatch(/\/finance$/);
    expect(await switcher(page)).toMatch(/Finance/);
    await page.locator('button[aria-label="Sign out of all sessions"]').click();
    await page.waitForTimeout(1500);
    await page.goto(`${WEB}/employee`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1500);
    expect(page.url()).toMatch(/login/);
    await context.close();
  });

  test('an account with no current role (the removed Executive) is refused', async ({ request }) => {
    const response = await request.post(`${API}/auth/token/`, { data: { email: 'executive@example.test', password: PASSWORD } });
    expect(response.status()).toBeGreaterThanOrEqual(400);
  });
});
