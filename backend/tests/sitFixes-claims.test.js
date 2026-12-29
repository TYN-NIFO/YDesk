// SIT fixes for the claims group (29 Dec 2026 system test):
// YD-BUG-005 stale claim edits are refused, YD-BUG-013 the finance export honours the screen's filters,
// YD-BUG-025 categories can be disabled / exchange rates set / history read through the policy API,
// YD-BUG-026 the claim form can read the same exchange rates the server saves with.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import ExcelJS from 'exceljs';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-tests-only-secret-not-for-deployment';
process.env.RATE_LIMIT_MAX_REQUESTS = '5000';
delete process.env.RESEND_API_KEY;
delete process.env.RESEND_FROM;

const { app } = await import('../server.js');
const { generateAccessToken } = await import('../controllers/authController.js');
const { default: User } = await import('../models/User.js');
const { default: Claim } = await import('../models/Claim.js');
const { default: Policy } = await import('../models/Policy.js');
const { default: smtpService } = await import('../services/emailService.js');
const { default: gridService } = await import('../services/sendgridEmailService.js');
const { validCategories, categoryMaster } = await import('../lib/categoryMaster.js');

let database, server, base, employee, other, finance, admin;

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const makeUser = async (role, name) => {
    const user = new User({ _id: new mongoose.Types.ObjectId(), name, email: `${name.replaceAll(' ', '.')}@example.test`, role });
    user.createdBy = user._id;
    user.password = 'TestPassword123!';
    return user.save();
  };
  employee = await makeUser('employee', 'Sitfix Asha');
  other = await makeUser('employee', 'Sitfix Bala');
  finance = await makeUser('finance_manager', 'Sitfix Finance');
  admin = await makeUser('admin', 'Sitfix Admin');
  smtpService.sendEmail = async () => ({ success: true });
  gridService.sendEmail = async () => ({ success: true });
  await Policy.create({ claimCategories: validCategories, requiredDocuments: { default: [] }, exchangeRates: { USD: 80, EUR: 90 } });
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

const token = async user => generateAccessToken(await User.findById(user._id));
async function request(path, { user, method = 'GET', body } = {}) {
  const headers = {};
  if (user) headers.Authorization = `Bearer ${await token(user)}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(`${base}${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
}
const item = (over = {}) => ({ date: '2026-01-05', subCategory: 'Stationery & Office Supplies', description: 'Office supplies for the project', currency: 'INR', amount: 100, gstTotal: 18, ...over });
const data = (over = {}) => ({ businessUnit: 'General', category: 'Office & Admin', lineItems: [item()], advances: [], ...over });
async function createClaim(user, payload) {
  const form = new FormData();
  form.set('claimData', JSON.stringify(payload));
  form.set('fileMapping', '{}');
  return fetch(`${base}/api/claims`, { method: 'POST', headers: { Authorization: `Bearer ${await token(user)}` }, body: form });
}
async function makeClaim(user = employee, over = {}) {
  return Claim.create({ ...data(), lineItems: [{ ...item(), amountInINR: 118 }], employeeId: user._id, createdBy: user._id, grandTotal: 118, netPayable: 118, status: 'submitted', ...over });
}
async function exportRows(user, query) {
  const response = await request(`/api/claims/export?${new URLSearchParams(query)}`, { user });
  assert.equal(response.status, 200, await response.clone().text());
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(await response.arrayBuffer()));
  const rows = [];
  workbook.getWorksheet('Claims').eachRow((row, number) => { if (number > 1) rows.push(row.getCell(1).value); });
  return rows;
}

// --- YD-BUG-005 ------------------------------------------------------------------

test('YD-BUG-005: a save made from an out-of-date copy of the claim is refused with 409 and changes nothing', async () => {
  const claim = await makeClaim();
  const loaded = (await (await request(`/api/claims/${claim._id}`, { user: employee })).json());
  const loadedAt = (loaded.claim || loaded).updatedAt;

  // Tab 1 saves with the version it loaded.
  const first = await request(`/api/claims/${claim._id}`, { user: employee, method: 'PATCH', body: { lineItems: [item({ amount: 1600, gstTotal: 0 })], updatedAt: loadedAt } });
  assert.equal(first.status, 200);

  // Tab 2 still holds the old version.
  const second = await request(`/api/claims/${claim._id}`, { user: employee, method: 'PATCH', body: { lineItems: [item({ amount: 1700, gstTotal: 0 })], updatedAt: loadedAt } });
  assert.equal(second.status, 409);
  const body = await second.json();
  assert.equal(body.code, 'VERSION_CONFLICT');
  assert.match(body.error, /changed while you were editing/);
  assert.equal((await Claim.findById(claim._id)).grandTotal, 1600);
});

test('YD-BUG-005: the version is also checked for multipart (with receipts) saves, and the current version is accepted', async () => {
  const claim = await makeClaim();
  const stale = new Date(claim.updatedAt.getTime() - 60000).toISOString();
  const form = new FormData();
  form.set('claimData', JSON.stringify({ ...data({ lineItems: [item({ amount: 300, gstTotal: 0 })] }), updatedAt: stale }));
  form.set('fileMapping', JSON.stringify({ 'r.pdf': { lineItemIndex: 0, label: 'supporting_doc' } }));
  form.append('files', new Blob(['bytes'], { type: 'application/pdf' }), 'r.pdf');
  const refused = await fetch(`${base}/api/claims/${claim._id}`, { method: 'PATCH', headers: { Authorization: `Bearer ${await token(employee)}` }, body: form });
  assert.equal(refused.status, 409);
  assert.equal((await Claim.findById(claim._id)).grandTotal, 118);

  const current = await request(`/api/claims/${claim._id}`, { user: employee, method: 'PATCH', body: { lineItems: [item({ amount: 300, gstTotal: 0 })], updatedAt: claim.updatedAt.toISOString() } });
  assert.equal(current.status, 200);
  assert.equal((await current.json()).grandTotal, 300);
});

test('YD-BUG-005: an unreadable version is a 400, and clients that send no version keep working', async () => {
  const claim = await makeClaim();
  assert.equal((await request(`/api/claims/${claim._id}`, { user: employee, method: 'PATCH', body: { businessUnit: 'General', updatedAt: 'not-a-date' } })).status, 400);
  assert.equal((await request(`/api/claims/${claim._id}`, { user: employee, method: 'PATCH', body: { businessUnit: 'General' } })).status, 200);
});

// --- YD-BUG-013 ------------------------------------------------------------------

test('YD-BUG-013: the export applies the employee, date and search filters, and keeps role scoping', async () => {
  await Claim.deleteMany({});
  const a1 = await makeClaim(employee, { claimId: 'claim_2026_90001' });
  const a2 = await makeClaim(employee, { claimId: 'claim_2026_90002', category: 'IT & Software', lineItems: [{ ...item({ subCategory: 'Software Licenses' }), amountInINR: 118 }] });
  const b1 = await makeClaim(other, { claimId: 'claim_2026_90003' });
  // Created on 10 Dec (00:15 IST = 9 Dec 18:45 UTC), 20 Dec and 31 Dec.
  await Claim.collection.updateOne({ _id: a1._id }, { $set: { createdAt: new Date('2026-12-09T18:45:00Z') } });
  await Claim.collection.updateOne({ _id: a2._id }, { $set: { createdAt: new Date('2026-12-20T06:00:00Z') } });
  await Claim.collection.updateOne({ _id: b1._id }, { $set: { createdAt: new Date('2026-12-31T06:00:00Z') } });

  assert.equal((await exportRows(finance, {})).length, 3);
  assert.deepEqual((await exportRows(finance, { employeeId: String(employee._id) })).sort(), ['claim_2026_90001', 'claim_2026_90002']);
  // Days are India days: the 00:15 IST claim belongs to 10 Dec.
  assert.deepEqual(await exportRows(finance, { startDate: '2026-12-10', endDate: '2026-12-10' }), ['claim_2026_90001']);
  assert.deepEqual((await exportRows(finance, { startDate: '2026-12-15' })).sort(), ['claim_2026_90002', 'claim_2026_90003']);
  assert.deepEqual(await exportRows(finance, { endDate: '2026-12-09' }), []);
  // Search: employee name, claim number, category and id, case-insensitive.
  assert.deepEqual(await exportRows(finance, { search: 'bala' }), ['claim_2026_90003']);
  assert.deepEqual(await exportRows(finance, { search: '90002' }), ['claim_2026_90002']);
  assert.deepEqual(await exportRows(finance, { search: 'it & soft' }), ['claim_2026_90002']);
  assert.deepEqual(await exportRows(finance, { search: String(b1._id).slice(-6) }), ['claim_2026_90003']);
  assert.deepEqual(await exportRows(finance, { search: '.*' }), []);
  // Combined with status and category.
  assert.deepEqual(await exportRows(finance, { employeeId: String(employee._id), category: 'Office & Admin', status: 'submitted' }), ['claim_2026_90001']);
  // An employee asking for someone else's claims still gets only their own (none here).
  assert.deepEqual(await exportRows(employee, { employeeId: String(other._id) }), []);

  assert.equal((await request('/api/claims/export?employeeId=nope', { user: finance })).status, 400);
  assert.equal((await request('/api/claims/export?startDate=10-12-2026', { user: finance })).status, 400);
});

// --- YD-BUG-025 / YD-BUG-026 -------------------------------------------------------

test('YD-BUG-025: a disabled category is kept in the policy but can no longer be claimed against', async () => {
  const definitions = categoryMaster.map(category => ({ name: category.name, subCategories: category.subCategories.map(sub => ({ name: sub.name })) }));
  const office = definitions.find(category => category.name === 'Office & Admin');
  const payload = { version: 'sitfix-1', requiredDocuments: { default: [] }, exchangeRates: { USD: 80, EUR: 90 }, categoryDefinitions: [...definitions.filter(category => category !== office), { ...office, active: false }, { name: 'Sitfix Visits', active: true, subCategories: [{ name: 'Site visit' }] }] };
  const saved = await request('/api/policy', { user: admin, method: 'PUT', body: payload });
  assert.equal(saved.status, 200, await saved.clone().text());
  const policy = (await saved.json()).policy;
  assert.ok(!policy.claimCategories.includes('Office & Admin'));
  assert.ok(policy.claimCategories.includes('Sitfix Visits'));
  assert.equal(policy.categoryDefinitions.find(category => category.name === 'Office & Admin').active, false);

  const refused = await createClaim(employee, data());
  assert.equal(refused.status, 400);
  assert.match(JSON.stringify(await refused.json()), /active expense category/);
  const accepted = await createClaim(employee, data({ category: 'Sitfix Visits', lineItems: [item({ subCategory: 'Site visit' })] }));
  assert.equal(accepted.status, 201, await accepted.clone().text());

  const allOff = await request('/api/policy', { user: admin, method: 'PUT', body: { ...payload, version: 'sitfix-x', categoryDefinitions: payload.categoryDefinitions.map(category => ({ ...category, active: false })) } });
  assert.equal(allOff.status, 400);
});

test('YD-BUG-025: exchange rates must be set as a pair, and the history lists each version with who saved it', async () => {
  const policy = (await (await request('/api/policy/current', { user: admin })).json()).policy;
  const { _id, createdAt, updatedAt, __v, updatedBy, ...current } = policy;
  assert.equal((await request('/api/policy', { user: admin, method: 'PUT', body: { ...current, version: 'sitfix-half', exchangeRates: { USD: 90 } } })).status, 400);
  assert.equal((await request('/api/policy', { user: admin, method: 'PUT', body: { ...current, version: 'sitfix-gbp', exchangeRates: { USD: 90, EUR: 100, GBP: 110 } } })).status, 400);
  assert.equal((await request('/api/policy', { user: admin, method: 'PUT', body: { ...current, version: 'sitfix-2', exchangeRates: { USD: 90, EUR: 100 } } })).status, 200);

  const history = await (await request('/api/policy/history', { user: admin })).json();
  assert.equal(history.policies[0].version, 'sitfix-2');
  assert.equal(history.policies[0].updatedBy.name, 'Sitfix Admin');
  assert.equal((await request('/api/policy/history', { user: employee })).status, 403);
});

test('YD-BUG-026: the exchange rates the form reads are the ones the server saves with', async () => {
  const rates = await (await request('/api/policy/exchange-rates', { user: employee })).json();
  assert.deepEqual(rates.rates, { INR: 1, USD: 90, EUR: 100 });
  assert.equal(rates.source, 'policy');
  const response = await createClaim(employee, data({ category: 'Sitfix Visits', lineItems: [item({ subCategory: 'Site visit', currency: 'USD', amount: 10, gstTotal: 0 }), item({ subCategory: 'Site visit', amount: 250, gstTotal: 0 })] }));
  assert.equal(response.status, 201);
  const claim = await response.json();
  assert.equal(claim.lineItems[0].amountInINR, 10 * rates.rates.USD);
  assert.equal(claim.grandTotal, 1150);
  assert.equal((await request('/api/policy/exchange-rates')).status, 401);
});
