import { test, expect, Page } from '@playwright/test';

// HR screens (BRD 5.7): HR onboards people, activates and deactivates them, creates projects and extracts timesheets.
// Local only (see e2e/README.md). The test creates one person and removes them again at the end.

const WEB = process.env.E2E_WEB_URL || 'http://127.0.0.1:3000';
const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api';
const PASSWORD = process.env.E2E_PASSWORD || 'LocalPass#2026';

test.beforeAll(() => {
  for (const address of [WEB, API]) {
    const host = new URL(address).hostname;
    if (!['127.0.0.1', 'localhost'].includes(host)) throw new Error(`Refusing to run against ${host}. These checks are for a local YDesk only.`);
  }
});

const signIn = async (page: Page, email: string) => {
  await page.goto(`${WEB}/login`, { waitUntil: 'networkidle' });
  await page.fill('#email', email);
  await page.fill('#password', PASSWORD);
  await page.click('button[type=submit]');
  await page.waitForURL(url => !url.pathname.includes('login'), { timeout: 30_000 });
  await page.waitForTimeout(1000);
};
// HR opens in My workspace like everyone; the HR menu is one click away.
const openHr = async (page: Page) => {
  await page.getByRole('button', { name: 'HR', exact: true }).click();
  await page.waitForURL(/leave-approvals/);
};

test('HR has the people, project and timesheet screens in their menu', async ({ page }) => {
  await signIn(page, 'hr@example.test');
  await openHr(page);
  for (const name of ['Leave approvals', 'People', 'Clients & projects', 'Projects', 'Timesheets', 'Team reports']) {
    await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
  }
  // Team and Insights are not in HR's menu
  for (const name of ['Team', 'Insights']) await expect(page.getByRole('link', { name, exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'Timesheets', exact: true }).click();
  await page.waitForURL(/\/timesheet\/overview$/);
  await expect(page.getByRole('button', { name: /Export|Download/i }).first()).toBeVisible();
  await page.getByRole('link', { name: 'Clients & projects', exact: true }).click();
  await page.waitForURL(/\/admin\/projects$/);
  await expect(page.getByRole('heading', { name: 'Clients, projects and activities' })).toBeVisible();
});

test('HR onboards, deactivates and reactivates a person, and never sees the Admin-only controls', async ({ page, request }) => {
  const email = `e2e-joiner-${Date.now()}@example.test`;
  await signIn(page, 'hr@example.test');
  await openHr(page);
  await page.getByRole('link', { name: 'People', exact: true }).click();
  await page.waitForURL(/\/admin\/users$/);

  // The roles list has no Admin box for HR
  await page.getByRole('button', { name: 'Add User' }).click();
  await expect(page.getByLabel('Manager', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Administrator', { exact: true })).toHaveCount(0);
  await page.getByPlaceholder('Enter full name').fill('E2E Joiner');
  await page.getByPlaceholder('Enter email address').fill(email);
  await page.getByPlaceholder('Minimum 8 characters').fill('Joiner#Pass2026');
  await page.getByPlaceholder('Confirm password').fill('Joiner#Pass2026');
  await page.getByPlaceholder('Enter department').fill('Delivery');
  await page.getByRole('button', { name: 'Create User' }).click();

  try {
    const row = (text: string) => page.locator('tr', { hasText: text });
    await page.getByLabel('Search people').fill(email);
    await expect(row(email)).toBeVisible();
    // HR has no reset-password or delete for anyone
    await expect(row(email).getByRole('button', { name: 'Reset Password' })).toHaveCount(0);
    await expect(row(email).getByRole('button', { name: 'Delete User Permanently' })).toHaveCount(0);

    await row(email).getByRole('button', { name: 'Deactivate User' }).click();
    await page.getByRole('button', { name: 'Deactivate', exact: true }).click();
    await expect(row(email)).toContainText('Inactive');
    await row(email).getByRole('button', { name: 'Activate User' }).click();
    await expect(row(email)).toContainText('Active');
    await expect(row(email).getByRole('button', { name: 'Deactivate User' })).toBeVisible();

    // An administrator's account cannot be changed by HR, and HR cannot deactivate themselves
    await page.getByLabel('Search people').fill('admin@example.test');
    await expect(row('admin@example.test')).toBeVisible();
    await expect(row('admin@example.test').getByRole('button', { name: 'Edit User' })).toHaveCount(0);
    await expect(row('admin@example.test').getByRole('button', { name: 'Deactivate User' })).toHaveCount(0);
    await page.getByLabel('Search people').fill('hr@example.test');
    await expect(row('hr@example.test').getByRole('button', { name: 'Deactivate User' })).toHaveCount(0);
    // Own roles are locked
    await row('hr@example.test').getByRole('button', { name: 'Edit User' }).click();
    await expect(page.getByText('You cannot change your own roles')).toBeVisible();
  } finally {
    // Remove the test person (only an administrator can delete)
    const login = await request.post(`${API}/auth/token/`, { data: { email: 'admin@example.test', password: PASSWORD } });
    const { accessToken } = await login.json();
    const headers = { authorization: `Bearer ${accessToken}` };
    const people = await (await request.get(`${API}/users`, { headers })).json();
    const found = people.find((person: any) => person.email === email);
    if (found) await request.delete(`${API}/users/${found._id}`, { headers });
  }
});

test('HR can open Insights (company-wide hours), and /team no longer exists', async ({ page }) => {
  await signIn(page, 'hr@example.test');
  await page.goto(`${WEB}/insights`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);
  expect(page.url().includes('unauthorized') || /Access Denied/i.test(await page.locator('body').innerText())).toBe(false);
  await page.goto(`${WEB}/team`, { waitUntil: 'networkidle' });
  await expect(page.getByText(/could not find that page/i)).toBeVisible();
});

test('a Manager cannot open the people screen', async ({ page }) => {
  await signIn(page, 'supervisor@example.test');
  await page.goto(`${WEB}/admin/users`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);
  expect(page.url().includes('unauthorized') || /Access Denied/i.test(await page.locator('body').innerText())).toBe(true);
});

test('the people list still opens when an account has no role (the removed Executive)', async ({ page }) => {
  await signIn(page, 'admin@example.test');
  await page.goto(`${WEB}/admin/users`, { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: 'People' })).toBeVisible();
  await expect(page.getByText('Unhandled Runtime Error')).toHaveCount(0);
  await expect(page.locator('tr', { hasText: 'executive@example.test' })).toContainText('NO ROLE');
});

test('HR can give someone the Manager role without touching the Manager level (it starts at Level 1)', async ({ page, request }) => {
  const email = `e2e-mgr-${Date.now()}@example.test`;
  await signIn(page, 'hr@example.test');
  await openHr(page);
  await page.getByRole('link', { name: 'People', exact: true }).click();
  await page.waitForURL(/\/admin\/users$/);
  await page.getByRole('button', { name: 'Add User' }).click();
  await page.getByPlaceholder('Enter full name').fill('E2E Future Manager');
  await page.getByPlaceholder('Enter email address').fill(email);
  await page.getByPlaceholder('Minimum 8 characters').fill('Joiner#Pass2026');
  await page.getByPlaceholder('Confirm password').fill('Joiner#Pass2026');
  await page.getByPlaceholder('Enter department').fill('Delivery');
  await page.getByRole('button', { name: 'Create User' }).click();
  try {
    const row = page.locator('tr', { hasText: email });
    await page.getByLabel('Search people').fill(email);
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: 'Edit User' }).click();
    await page.getByLabel('Manager', { exact: true }).check();
    await page.getByRole('button', { name: 'Update User' }).click();
    await expect(page.getByText('Manager level must be 1 or 2')).toHaveCount(0);
    await expect(row).toContainText('MANAGER');
  } finally {
    const login = await request.post(`${API}/auth/token/`, { data: { email: 'admin@example.test', password: PASSWORD } });
    const { accessToken } = await login.json();
    const headers = { authorization: `Bearer ${accessToken}` };
    const people = await (await request.get(`${API}/users`, { headers })).json();
    const found = people.find((person: any) => person.email === email);
    if (found) await request.delete(`${API}/users/${found._id}`, { headers });
  }
});
