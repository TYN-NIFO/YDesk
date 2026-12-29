import { test, expect, Page } from '@playwright/test';

// The Finance claims list keeps its place: page, page size, filters and row, after opening or editing a claim and coming back.
//
// Runs against a LOCAL YDesk only (see e2e/README.md). It signs in for real, but the claims are made up and served inside
// the browser, so nothing is read from or written to the database.

const WEB = process.env.E2E_WEB_URL || 'http://127.0.0.1:3000';
const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api';
const PASSWORD = process.env.E2E_PASSWORD || 'LocalPass#2026';

test.beforeAll(() => {
  for (const address of [WEB, API]) {
    const host = new URL(address).hostname;
    if (!['127.0.0.1', 'localhost'].includes(host)) throw new Error(`Refusing to run against ${host}. These checks are for a local YDesk only.`);
  }
});

const claimNo = (n: number) => `CLM-${String(n).padStart(3, '0')}`;
const makeClaim = (n: number) => ({
  _id: n.toString(16).padStart(24, '0'), claimId: claimNo(n), category: 'Travel', businessUnit: 'Internal', status: 'submitted',
  employeeId: { _id: 'f'.repeat(24), name: n % 2 ? 'Asha Test' : 'Ben Test', email: 'made-up@example.test' },
  lineItems: [{ _id: `line-${n}`, date: '2026-12-01', subCategory: 'Taxi', description: 'Made-up trip', currency: 'INR', amount: 100, gstTotal: 0, amountInINR: 100, attachments: [] }],
  advances: [], attachments: [], violations: [], grandTotal: 100, netPayable: 100,
  createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
});

async function openFinance(page: Page, account = 'finance_manager') {
  const claims = Array.from({ length: 45 }, (_, i) => makeClaim(i + 1));
  await page.route(url => /\/api\/claims(\/|$)/.test(url.pathname), async route => {
    const request = route.request();
    const headers = { 'access-control-allow-origin': WEB, 'access-control-allow-credentials': 'true', 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': '*' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const [id, action] = new URL(request.url()).pathname.split('/api/claims')[1].split('/').filter(Boolean);
    const claim = claims.find(item => item._id === id);
    if (action === 'finance-approve' && claim) claim.status = 'finance_approved';
    if (id === 'stats') return route.fulfill({ headers, json: { stats: { totalClaims: claims.length, statusStats: [] } } });
    if (id) return route.fulfill({ headers, json: { claim } });
    return route.fulfill({ headers, json: { claims, pagination: { total: claims.length } } });
  });
  await page.goto(`${WEB}/login`, { waitUntil: 'networkidle' });
  await page.fill('#email', `${account}@example.test`);
  await page.fill('#password', PASSWORD);
  await page.click('button[type=submit]');
  await page.waitForURL(url => !url.pathname.includes('login'), { timeout: 30_000 });
  if (!page.url().endsWith('/finance')) await page.goto(`${WEB}/finance`);
  await expect(page.getByText('Page 1 of 3')).toBeVisible();
  return claims;
}

const next = (page: Page) => page.getByRole('button', { name: 'Next', exact: true }).click();
const row = (page: Page, n: number) => page.getByRole('row').filter({ hasText: claimNo(n) });
const view = (page: Page, n: number) => page.getByRole('button', { name: `View ${claimNo(n)}` }).click();
const opened = (page: Page, n: number) => expect(page.getByRole('heading', { name: claimNo(n) })).toBeVisible();

test('Back from a claim returns to the same page and row', async ({ page }) => {
  await openFinance(page);
  await next(page);
  await view(page, 38);
  await opened(page, 38);
  await page.getByRole('button', { name: /^Back to/ }).click();
  await expect(page.getByText('Page 2 of 3')).toBeVisible();
  await expect(row(page, 38)).toHaveAttribute('aria-current', 'true');
  await expect(row(page, 38)).toBeInViewport();
});

test("the browser's own Back button does the same", async ({ page }) => {
  await openFinance(page);
  await next(page);
  await next(page);
  await view(page, 44);
  await opened(page, 44);
  await page.goBack();
  await expect(page.getByText('Page 3 of 3')).toBeVisible();
  await expect(row(page, 44)).toBeInViewport();
});

test('approving keeps the page, and marks the claim just approved', async ({ page }) => {
  await openFinance(page);
  await next(page);
  await view(page, 30);
  await opened(page, 30);
  await page.getByRole('button', { name: /^Back to/ }).click();
  await page.getByRole('button', { name: `Approve or reject ${claimNo(31)}` }).click();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm Approval' }).click();
  await expect(row(page, 31)).toContainText('Approved by finance');
  await expect(page.getByText('Page 2 of 3')).toBeVisible();
  await expect(row(page, 31)).toHaveAttribute('aria-current', 'true');
});

test('filters and page size are kept too', async ({ page }) => {
  await openFinance(page);
  await page.getByRole('button', { name: 'Show Filters' }).click();
  await page.getByLabel('Search', { exact: true }).fill('asha');
  await page.getByLabel('Items per page').selectOption('10');
  await next(page);
  await view(page, 39);
  await opened(page, 39);
  await page.getByRole('button', { name: /^Back to/ }).click();
  await expect(page.getByText('Page 2 of 3')).toBeVisible();
  await expect(page.getByText('of 23 claims')).toBeVisible();
  await expect(page.getByLabel('Search', { exact: true })).toHaveValue('asha');
});

test('new claims arriving do not lose the row', async ({ page }) => {
  const claims = await openFinance(page);
  await next(page);
  await view(page, 38);
  await opened(page, 38);
  claims.unshift(...Array.from({ length: 5 }, (_, i) => makeClaim(100 + i)));
  await page.reload();
  await opened(page, 38);
  await page.goBack();
  await expect(page.getByText('Page 3 of 3')).toBeVisible();
  await expect(row(page, 38)).toBeInViewport();
});

test('cancelling an edit returns to the list position', async ({ page }) => {
  await openFinance(page);
  await next(page);
  await page.getByRole('button', { name: `Edit ${claimNo(25)}` }).click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByText('Page 2 of 3')).toBeVisible();
  await expect(row(page, 25)).toHaveAttribute('aria-current', 'true');
});

test('signing out forgets the position', async ({ page }) => {
  await openFinance(page);
  await next(page);
  await view(page, 38);
  await opened(page, 38);
  await page.getByRole('button', { name: 'Sign out of all sessions' }).click();
  await page.waitForURL(/login/);
  expect(await page.evaluate(() => sessionStorage.getItem('ydesk.financeClaims'))).toBeNull();
});
