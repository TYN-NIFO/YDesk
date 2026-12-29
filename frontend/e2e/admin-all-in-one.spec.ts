import { test, expect, Page } from '@playwright/test';

// One administrator runs everything (claims and payments, leave and WFH, people, projects, holidays, timesheets).
// The workspace is chosen in Settings, and the Manager screens show only leave requests and availability.
// Local only (see e2e/README.md): reads data and changes nothing.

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
  await page.waitForTimeout(1000);
};
const nav = (page: Page) => page.locator('nav[aria-label="Main navigation"]');

test('Admin has every finance, HR and leave screen in one menu', async ({ page }) => {
  await signIn(page, 'admin@example.test');
  await expect(page.locator('header [aria-label="Workspace"]')).toHaveCount(0);
  for (const name of ['Dashboard', 'Claims', 'Leave & WFH', 'People', 'Clients & projects', 'Holidays', 'Timesheets']) {
    await expect(nav(page).getByRole('link', { name, exact: true })).toBeVisible();
  }
  // One Timesheets entry, no Insights, no separate Projects or Timesheet admin, and no team availability for Admin
  for (const name of ['Insights', 'Timesheet admin', 'Projects', 'Team availability']) await expect(nav(page).getByRole('link', { name, exact: true })).toHaveCount(0);
  // Finance review: the claims list opens for Admin, with the approve action on a claim that is waiting
  await nav(page).getByRole('link', { name: 'Claims', exact: true }).click();
  await page.waitForURL(/\/finance$/);
  await expect(page.getByRole('heading', { name: 'Finance workspace' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Approve or reject claim_/ }).first()).toBeVisible();
  // The dashboard is the leave and WFH month calendar, nothing else
  await nav(page).getByRole('link', { name: 'Dashboard', exact: true }).click();
  await expect(page.getByText('Employees on Leave')).toHaveCount(0); // no figures on the dashboard, only the calendar
  await expect(page.getByText('Bulk Upload Leave Data')).toHaveCount(0);
  await expect(page.getByText('Choose a day to see every request')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Projects & activities' })).toHaveCount(0);
  await expect(page.getByText('Access Denied')).toHaveCount(0);
});

test('the workspace is chosen in Settings, and the header only names it', async ({ page }) => {
  await signIn(page, 'supervisor@example.test');
  await expect(page.locator('header [aria-label="Workspace"]')).toHaveCount(0);
  await expect(page.getByLabel('Current workspace')).toHaveText('My workspace');
  await page.goto(`${WEB}/settings`, { waitUntil: 'networkidle' });
  const choices = page.getByRole('group', { name: 'Workspace' });
  await expect(choices.getByRole('button', { name: 'My workspace' })).toHaveAttribute('aria-pressed', 'true');
  await choices.getByRole('button', { name: 'Manager', exact: true }).click();
  await page.waitForURL(/\/manager$/);
  await expect(page.getByLabel('Current workspace')).toHaveText('Manager');
});

test('the Manager overview has no claims, and Team availability shows who is around', async ({ page }) => {
  await signIn(page, 'supervisor@example.test');
  await page.goto(`${WEB}/settings`, { waitUntil: 'networkidle' });
  await page.getByRole('group', { name: 'Workspace' }).getByRole('button', { name: 'Manager', exact: true }).click();
  await page.waitForURL(/\/manager$/);
  await expect(page.getByText('Leave requests waiting').or(page.getByText('Leave request waiting'))).toBeVisible();
  await expect(page.getByText('Available today').first()).toBeVisible();
  await expect(page.getByText('Team claims')).toHaveCount(0);
  await nav(page).getByRole('link', { name: 'Team availability', exact: true }).click();
  await page.waitForURL(/\/team\/reports$/);
  await expect(page.getByRole('heading', { name: 'Team availability' })).toBeVisible();
  await expect(page.getByText('Not reported')).toHaveCount(0);
  await expect(page.getByText('Reported', { exact: true })).toHaveCount(0);
  await expect(page.locator('li span', { hasText: /^Available$/ }).first()).toBeVisible();
});

test('Timesheets is one screen for Admin, with the rules and corrections in tabs', async ({ page }) => {
  await signIn(page, 'admin@example.test');
  await nav(page).getByRole('link', { name: 'Timesheets', exact: true }).click();
  await page.waitForURL(/\/timesheet\/overview$/);
  const tabs = page.getByRole('navigation', { name: 'Timesheet sections' });
  for (const name of ['Timesheets', 'Compliance', 'Corrections', 'Import', 'History', 'Settings']) await expect(tabs.getByRole('button', { name, exact: true })).toBeVisible();
  await expect(tabs.getByRole('button', { name: 'Project access' })).toHaveCount(0);
  await tabs.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByText('Timesheet rules')).toBeVisible();
});

test('Clients & projects holds the lists and the progress view, and Groups in People holds the teams', async ({ page }) => {
  await signIn(page, 'admin@example.test');
  await nav(page).getByRole('link', { name: 'Clients & projects', exact: true }).click();
  const lists = page.getByRole('navigation', { name: 'Lists' });
  for (const name of ['Clients', 'Projects', 'Activities', 'Progress']) await expect(lists.getByRole('button', { name, exact: true })).toBeVisible();
  // The project form no longer carries the team: people are put on projects in People > Groups
  await page.getByRole('button', { name: 'Add project' }).click();
  await expect(page.getByLabel('Team members')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await lists.getByRole('button', { name: 'Progress', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Period' })).toBeVisible();

  await nav(page).getByRole('link', { name: 'People', exact: true }).click();
  await page.getByRole('button', { name: 'Groups', exact: true }).click();
  const group = page.getByRole('listitem', { name: 'NIFO-Platform group' });
  await expect(group).toContainText('Manager: Anand');
  await expect(group).toContainText('4 members');
  await group.getByRole('button', { name: /Add or remove people/ }).click();
  const people = page.getByRole('list', { name: 'People' });
  await expect(people.getByLabel('Lavanya')).toBeChecked();
  await expect(people.getByLabel('Admin')).toHaveCount(0); // Admin, HR and Finance are not project staff
  await page.getByRole('button', { name: 'Cancel' }).click();
});

test('Admin can review any open leave request, marked pending or approved by the Manager', async ({ page }) => {
  await signIn(page, 'admin@example.test');
  await nav(page).getByRole('link', { name: 'Leave & WFH', exact: true }).click();
  await page.waitForURL(/\/leave-approvals$/);
  await expect(page.getByText('Pending manager approval').first()).toBeVisible();
  await expect(page.getByText('You can decide after the Manager')).toHaveCount(0);
  await page.getByRole('button', { name: 'Review' }).first().click();
  // Reject needs a reason; nothing is submitted here
  await page.getByText('Reject', { exact: true }).click();
  await expect(page.getByLabel(/Rejection Reason/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reject Leave' })).toBeDisabled();
  await page.keyboard.press('Escape');
});

test('the Manager overview lists the waiting leave and the timesheets to chase, with no hours beside a request', async ({ page }) => {
  await signIn(page, 'supervisor@example.test');
  await page.goto(`${WEB}/settings`, { waitUntil: 'networkidle' });
  await page.getByRole('group', { name: 'Workspace' }).getByRole('button', { name: 'Manager', exact: true }).click();
  await page.waitForURL(/\/manager$/);
  await expect(page.getByRole('heading', { name: 'Waiting for your approval' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Timesheets to chase' })).toBeVisible();
  await page.getByRole('button', { name: 'Review' }).first().click();
  await expect(page.getByText('Hours logged in the 7 days before')).toHaveCount(0);
  await expect(page.getByText('Reject', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
});
