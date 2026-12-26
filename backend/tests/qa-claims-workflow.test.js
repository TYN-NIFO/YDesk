// QA regression suite (qa02-claims-workflow): claim approval, payment, lists, stats and export.
// Each test asserts the CORRECT behaviour; a failing test is evidence of a defect.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import ExcelJS from 'exceljs';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-tests-only-secret-not-for-deployment';
process.env.AWS_S3_BUCKET_NAME = 'test-receipts';
process.env.AWS_REGION = 'us-east-1';
process.env.RATE_LIMIT_MAX_REQUESTS = '5000';
delete process.env.RESEND_API_KEY;
delete process.env.RESEND_FROM;

const { app } = await import('../server.js');
const { generateAccessToken } = await import('../controllers/authController.js');
const { default: User } = await import('../models/User.js');
const { default: Claim } = await import('../models/Claim.js');
const { default: Policy } = await import('../models/Policy.js');
const { default: AuditLog } = await import('../models/AuditLog.js');
const { default: storage } = await import('../services/storage.js');
const { validCategories } = await import('../lib/categoryMaster.js');
const { default: smtpService } = await import('../services/emailService.js');
const { default: gridService } = await import('../services/sendgridEmailService.js');

let database, server, base;
let employee, other, sub1, sub2, supervisor, otherSupervisor, finance, finance2, admin, executive;

before(async () => {
  database = await MongoMemoryServer.create({ instance: { launchTimeout: 60000 } });
  await mongoose.connect(database.getUri());
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const makeUser = async (role, name, extra = {}) => {
    const user = new User({ _id: new mongoose.Types.ObjectId(), name, email: `${name}@example.test`, role, department: 'QA', ...extra });
    user.createdBy = user._id;
    user.password = 'TestPassword123!';
    return user.save();
  };
  supervisor = await makeUser('manager', 'qa02-supervisor');
  otherSupervisor = await makeUser('manager', 'qa02-supervisor-b');
  employee = await makeUser('employee', 'qa02-employee');
  other = await makeUser('employee', 'qa02-other');
  sub1 = await makeUser('employee', 'qa02-sub-one', { assignedSupervisor1: supervisor._id });
  sub2 = await makeUser('employee', 'qa02-sub-two', { assignedSupervisor2: supervisor._id });
  finance = await makeUser('finance_manager', 'qa02-finance');
  finance2 = await makeUser('finance_manager', 'qa02-finance-b');
  admin = await makeUser('admin', 'qa02-admin');
  executive = await makeUser('hr', 'qa02-executive');
  smtpService.sendEmail = async () => ({ success: true });
  gridService.sendEmail = async () => ({ success: true });
  await Policy.create({ claimCategories: validCategories, requiredDocuments: { default: [] }, exchangeRates: { USD: 80, EUR: 90 } });
  storage.save = async file => ({ fileId: 'qa02-file', storageKey: 'qa02-file.pdf', name: file.originalname, size: file.size, mime: file.mimetype, url: 'https://test-receipts.s3.us-east-1.amazonaws.com/qa02-file.pdf' });
  storage.remove = async () => {};
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

async function token(user) {
  return generateAccessToken(await User.findById(user._id));
}

async function api(path, { user, method = 'GET', body } = {}) {
  const headers = {};
  if (user) headers.Authorization = `Bearer ${await token(user)}`;
  if (body) headers['Content-Type'] = 'application/json';
  return fetch(`${base}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
}

const lineItem = (amount = 100, gst = 18) => ({ date: '2026-11-02', subCategory: 'Supplies', description: 'qa02 office supplies for review', currency: 'INR', amount, gstTotal: gst, amountInINR: amount + gst, attachments: [] });
const claimBody = (overrides = {}) => ({ businessUnit: 'General', category: validCategories[0], lineItems: [lineItem()], advances: [], ...overrides });

async function makeClaim(owner = employee, status = 'submitted', amount = 118, extra = {}) {
  return Claim.create({ ...claimBody(), employeeId: owner._id, createdBy: owner._id, grandTotal: amount, netPayable: amount, status, ...extra });
}

async function submitAs(user, payload) {
  const form = new FormData();
  form.set('claimData', JSON.stringify(payload));
  return fetch(`${base}/api/claims`, { method: 'POST', headers: { Authorization: `Bearer ${await token(user)}` }, body: form });
}

const approve = (id, user, body = { action: 'approve' }) => api(`/api/claims/${id}/finance-approve`, { user, method: 'POST', body });
const pay = (id, user, body = { channel: 'Bank Transfer', reference: 'qa02-UTR' }) => api(`/api/claims/${id}/mark-paid`, { user, method: 'POST', body });

async function readWorkbook(response) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(await response.arrayBuffer()));
  const sheet = workbook.worksheets[0];
  const headers = sheet.getRow(1).values.slice(1);
  const rows = [];
  sheet.eachRow((row, index) => {
    if (index === 1) return;
    const values = row.values.slice(1);
    rows.push(Object.fromEntries(headers.map((header, i) => [header, values[i]])));
  });
  return { headers, rows };
}

// ---------------------------------------------------------------------------
// Status transitions: submitted -> finance_approved -> paid, submitted -> rejected
// ---------------------------------------------------------------------------

test('finance manager approves a submitted claim and the approval is recorded', async () => {
  const created = await makeClaim();
  const response = await approve(created._id, finance, { action: 'approve', notes: 'qa02 looks fine' });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, 'finance_approved');
  assert.equal(body.financeApproval.status, 'approved');
  assert.equal(String(body.financeApproval.approvedBy), String(finance._id));
  assert.ok(body.financeApproval.approvedAt);
  assert.equal(body.financeApproval.notes, 'qa02 looks fine');
  const audit = await AuditLog.findOne({ action: 'FINANCE_APPROVE', 'details.claimId': created._id });
  assert.ok(audit, 'finance approval must be audited');
});

test('finance manager rejects with a reason and a default reason is stored when none is given', async () => {
  const withReason = await makeClaim();
  const rejected = await approve(withReason._id, finance, { action: 'reject', reason: 'qa02 missing receipt' });
  assert.equal(rejected.status, 200);
  const body = await rejected.json();
  assert.equal(body.status, 'rejected');
  assert.equal(body.financeApproval.status, 'rejected');
  assert.equal(body.financeApproval.reason, 'qa02 missing receipt');

  const withoutReason = await makeClaim();
  const second = await (await approve(withoutReason._id, finance, { action: 'reject' })).json();
  assert.equal(second.status, 'rejected');
  assert.ok(second.financeApproval.reason && second.financeApproval.reason.length > 0);
});

test('administrator can perform finance approval and payment', async () => {
  const created = await makeClaim();
  assert.equal((await approve(created._id, admin)).status, 200);
  const paid = await pay(created._id, admin);
  assert.equal(paid.status, 200);
  const body = await paid.json();
  assert.equal(body.status, 'paid');
  assert.equal(String(body.payment.paidBy), String(admin._id));
  assert.equal(body.payment.channel, 'Bank Transfer');
  assert.ok(body.payment.paidAt);
});

test('full lifecycle keeps the finance approval record after payment', async () => {
  const created = await makeClaim();
  await approve(created._id, finance, { action: 'approve', notes: 'qa02 ok' });
  await pay(created._id, finance2);
  const stored = await Claim.findById(created._id);
  assert.equal(stored.status, 'paid');
  assert.equal(stored.financeApproval.status, 'approved');
  assert.equal(String(stored.financeApproval.approvedBy), String(finance._id));
  assert.equal(String(stored.payment.paidBy), String(finance2._id));
  assert.ok(await AuditLog.findOne({ action: 'MARK_PAID', 'details.claimId': created._id }));
});

test('employee, supervisor and executive cannot finance-approve claims', async () => {
  const subClaim = await makeClaim(sub1);
  for (const user of [employee, supervisor, executive]) {
    const response = await approve(subClaim._id, user);
    assert.equal(response.status, 403, `${user.role} must not approve`);
  }
  assert.equal((await Claim.findById(subClaim._id)).status, 'submitted');
});

test('employee, supervisor and executive cannot mark claims as paid', async () => {
  const approved = await makeClaim(sub1, 'finance_approved');
  for (const user of [employee, sub1, supervisor, executive]) {
    assert.equal((await pay(approved._id, user)).status, 403, `${user.role} must not pay`);
  }
  assert.equal((await Claim.findById(approved._id)).status, 'finance_approved');
});

test('unauthenticated approval and payment calls are rejected', async () => {
  const created = await makeClaim();
  assert.equal((await approve(created._id, null)).status, 401);
  assert.equal((await pay(created._id, null)).status, 401);
});

test('approval is only possible from submitted status (no double approval, no reopening)', async () => {
  for (const status of ['finance_approved', 'paid', 'rejected', 'done']) {
    const created = await makeClaim(employee, status);
    const response = await approve(created._id, finance);
    assert.equal(response.status, 400, `approving a ${status} claim must fail`);
    assert.equal((await Claim.findById(created._id)).status, status);
  }
});

test('second approval attempt on the same claim fails and keeps the first approver', async () => {
  const created = await makeClaim();
  assert.equal((await approve(created._id, finance)).status, 200);
  assert.equal((await approve(created._id, finance2, { action: 'reject', reason: 'qa02 late' })).status, 400);
  const stored = await Claim.findById(created._id);
  assert.equal(stored.status, 'finance_approved');
  assert.equal(String(stored.financeApproval.approvedBy), String(finance._id));
});

test('concurrent approve and reject by two finance managers: exactly one wins', async () => {
  const created = await makeClaim();
  const responses = await Promise.all([
    approve(created._id, finance, { action: 'approve' }),
    approve(created._id, finance2, { action: 'reject', reason: 'qa02 race' }),
  ]);
  assert.equal(responses.filter(r => r.status === 200).length, 1);
  assert.ok(responses.some(r => [400, 409].includes(r.status)));
});

test('invalid or missing approval action is rejected', async () => {
  const created = await makeClaim();
  for (const body of [{}, { action: 'APPROVE' }, { action: 'paid' }, { action: ['approve'] }]) {
    assert.equal((await approve(created._id, finance, body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await Claim.findById(created._id)).status, 'submitted');
});

test('finance manager and administrator cannot approve their own claims', async () => {
  for (const user of [finance, admin]) {
    const own = await makeClaim(user);
    assert.equal((await approve(own._id, user)).status, 403);
  }
});

test('a finance manager cannot record payment of their own claim (segregation of duties)', async () => {
  // The claim was approved by a second finance manager; the claimant must still not settle it themselves.
  const own = await makeClaim(finance, 'finance_approved', 5000);
  const response = await pay(own._id, finance);
  assert.equal(response.status, 403, 'self-payment must be blocked like self-approval');
  assert.equal((await Claim.findById(own._id)).status, 'finance_approved');
});

test('an administrator cannot record payment of their own claim', async () => {
  const own = await makeClaim(admin, 'finance_approved', 5000);
  const response = await pay(own._id, admin);
  assert.equal(response.status, 403);
});

test('payment requires a finance-approved claim', async () => {
  for (const status of ['submitted', 'rejected', 'paid', 'done', 'approved']) {
    const created = await makeClaim(employee, status);
    assert.equal((await pay(created._id, finance)).status, 400, `paying a ${status} claim must fail`);
    assert.equal((await Claim.findById(created._id)).status, status);
  }
});

test('payment channel must be one of the configured payout channels', async () => {
  const created = await makeClaim(employee, 'finance_approved');
  for (const body of [{}, { channel: 'Crypto' }, { channel: '' }, { channel: ['Cash'] }]) {
    assert.equal((await pay(created._id, finance, body)).status, 400, JSON.stringify(body));
  }
  const ok = await pay(created._id, finance, { channel: 'Cash', reference: '  qa02-cash-1  ' });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).payment.reference, 'qa02-cash-1');
});

test('a paid claim cannot be paid twice', async () => {
  const created = await makeClaim(employee, 'finance_approved');
  assert.equal((await pay(created._id, finance)).status, 200);
  const again = await pay(created._id, finance2, { channel: 'Cash', reference: 'qa02-dup' });
  assert.equal(again.status, 400);
  const stored = await Claim.findById(created._id);
  assert.equal(stored.payment.reference, 'qa02-UTR');
  assert.equal(String(stored.payment.paidBy), String(finance._id));
});

test('concurrent payments by two finance managers: exactly one wins', async () => {
  const created = await makeClaim(employee, 'finance_approved');
  const responses = await Promise.all([pay(created._id, finance), pay(created._id, finance2)]);
  assert.equal(responses.filter(r => r.status === 200).length, 1);
});

test('approval and payment of an unknown claim return 404', async () => {
  const missing = new mongoose.Types.ObjectId();
  assert.equal((await approve(missing, finance)).status, 404);
  assert.equal((await pay(missing, finance)).status, 404);
});

test('malformed claim ids return a client error, not a server error', async () => {
  for (const [path, method, body] of [
    ['/api/claims/not-an-id', 'GET'],
    ['/api/claims/not-an-id/finance-approve', 'POST', { action: 'approve' }],
    ['/api/claims/not-an-id/mark-paid', 'POST', { channel: 'Cash' }],
    ['/api/claims/not-an-id', 'DELETE'],
  ]) {
    const response = await api(path, { user: finance, method, body });
    assert.ok([400, 404].includes(response.status), `${method} ${path} returned ${response.status}`);
  }
});

test('non-string approval notes are rejected instead of crashing', async () => {
  const created = await makeClaim();
  const response = await approve(created._id, finance, { action: 'approve', notes: { $gt: '' } });
  assert.ok([200, 400].includes(response.status), `returned ${response.status}`);
});

// ---------------------------------------------------------------------------
// Rejection and resubmission
// ---------------------------------------------------------------------------

test('owner can resubmit a rejected claim and approvals reset to pending', async () => {
  const created = await makeClaim(employee, 'submitted');
  await approve(created._id, finance, { action: 'reject', reason: 'qa02 fix amount' });
  const response = await api(`/api/claims/${created._id}`, { user: employee, method: 'PATCH', body: { ...claimBody({ lineItems: [lineItem(90, 10)] }), status: 'submitted' } });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, 'submitted');
  assert.equal(body.financeApproval.status, 'pending');
  assert.equal(body.grandTotal, 100);
  // and it can now be approved again
  assert.equal((await approve(created._id, finance)).status, 200);
});

test('owner cannot edit a finance-approved or paid claim', async () => {
  for (const status of ['finance_approved', 'paid']) {
    const created = await makeClaim(employee, status);
    const response = await api(`/api/claims/${created._id}`, { user: employee, method: 'PATCH', body: claimBody() });
    assert.equal(response.status, 403);
    assert.equal((await Claim.findById(created._id)).status, status);
  }
});

test('owner cannot set their own claim to approved or paid through edit', async () => {
  const created = await makeClaim();
  for (const status of ['finance_approved', 'paid', 'approved']) {
    const response = await api(`/api/claims/${created._id}`, { user: employee, method: 'PATCH', body: { ...claimBody(), status } });
    assert.equal(response.status, 400);
  }
  assert.equal((await Claim.findById(created._id)).status, 'submitted');
});

test('supervisor cannot edit a subordinate claim', async () => {
  const created = await makeClaim(sub1);
  const response = await api(`/api/claims/${created._id}`, { user: supervisor, method: 'PATCH', body: claimBody({ lineItems: [lineItem(5000, 0)] }) });
  assert.equal(response.status, 403);
  assert.equal((await Claim.findById(created._id)).grandTotal, 118);
});

test('a finance manager who changes a claim amount cannot also approve it', async () => {
  // Segregation of duties: the reviewer edits the amount to a higher value and approves it themselves.
  const created = await makeClaim(employee, 'submitted');
  const edit = await api(`/api/claims/${created._id}`, { user: finance, method: 'PATCH', body: claimBody({ lineItems: [lineItem(90000, 0)] }) });
  assert.equal(edit.status, 200);
  const response = await approve(created._id, finance);
  assert.equal(response.status, 403, 'the approver of a claim should not be the person who last changed its amounts');
});

// ---------------------------------------------------------------------------
// Claim visibility (detail)
// ---------------------------------------------------------------------------

test('claim detail visibility follows the role rules', async () => {
  const subClaim = await makeClaim(sub2);
  const otherClaim = await makeClaim(other);
  assert.equal((await api(`/api/claims/${subClaim._id}`, { user: sub2 })).status, 200);
  assert.equal((await api(`/api/claims/${subClaim._id}`, { user: supervisor })).status, 200, 'assignedSupervisor2 can view');
  assert.equal((await api(`/api/claims/${subClaim._id}`, { user: otherSupervisor })).status, 403);
  assert.equal((await api(`/api/claims/${otherClaim._id}`, { user: supervisor })).status, 403);
  assert.equal((await api(`/api/claims/${otherClaim._id}`, { user: employee })).status, 403);
  for (const user of [finance, admin]) {
    assert.equal((await api(`/api/claims/${otherClaim._id}`, { user })).status, 200);
  }
  assert.equal((await api(`/api/claims/${otherClaim._id}`, { user: executive })).status, 403, 'HR (the retired executive role) does not see other people\'s claims');
  const detail = await (await api(`/api/claims/${otherClaim._id}`, { user: finance })).json();
  assert.equal(detail.employeeId.name, 'qa02-other');
  assert.equal(detail.employeeId.passwordHash, undefined);
});

// ---------------------------------------------------------------------------
// Deletion
// ---------------------------------------------------------------------------

test('approved and settled claims can never be deleted, even by an administrator', async () => {
  for (const status of ['finance_approved', 'paid']) {
    const created = await makeClaim(employee, status);
    for (const user of [employee, finance, executive, admin]) {
      assert.equal((await api(`/api/claims/${created._id}`, { user, method: 'DELETE' })).status, 403);
    }
    assert.ok(await Claim.findById(created._id));
  }
});

test('employees and supervisors can delete only their own unapproved claims', async () => {
  const otherClaim = await makeClaim(other);
  assert.equal((await api(`/api/claims/${otherClaim._id}`, { user: employee, method: 'DELETE' })).status, 403);
  const subClaim = await makeClaim(sub1);
  assert.equal((await api(`/api/claims/${subClaim._id}`, { user: supervisor, method: 'DELETE' })).status, 403);
  const own = await makeClaim(employee, 'rejected');
  const response = await api(`/api/claims/${own._id}`, { user: employee, method: 'DELETE' });
  assert.equal(response.status, 200);
  assert.equal(await Claim.findById(own._id), null);
  assert.ok(await AuditLog.findOne({ action: 'DELETE_CLAIM', 'details.claimId': String(own._id) }) || await AuditLog.findOne({ action: 'DELETE_CLAIM' }));
});

test('deleting an unknown claim returns 404', async () => {
  assert.equal((await api(`/api/claims/${new mongoose.Types.ObjectId()}`, { user: admin, method: 'DELETE' })).status, 404);
});

// ---------------------------------------------------------------------------
// Claim lists: scoping, filters, pagination
// ---------------------------------------------------------------------------

test('claim lists are scoped by role', async () => {
  await Claim.deleteMany({});
  await makeClaim(employee); await makeClaim(employee, 'paid');
  await makeClaim(other);
  await makeClaim(sub1); await makeClaim(sub2, 'rejected');
  await makeClaim(supervisor);
  const ids = async user => (await (await api('/api/claims?limit=100', { user })).json()).claims.map(c => c.employeeId._id);
  const own = await ids(employee);
  assert.equal(own.length, 2);
  assert.ok(own.every(id => id === String(employee._id)));
  const team = await ids(supervisor);
  assert.equal(team.length, 3);
  assert.deepEqual(new Set(team), new Set([String(sub1._id), String(sub2._id), String(supervisor._id)]));
  assert.equal((await ids(otherSupervisor)).length, 0);
  for (const user of [finance, admin]) assert.equal((await ids(user)).length, 6);
  assert.equal((await ids(executive)).length, 0, 'HR sees only their own claims');
});

test('status and category filters narrow the list and the total', async () => {
  const response = await api('/api/claims?status=paid', { user: finance });
  const body = await response.json();
  assert.equal(body.total, 1);
  assert.ok(body.claims.every(c => c.status === 'paid'));
  const none = await (await api('/api/claims?category=qa02-no-such-category', { user: finance })).json();
  assert.equal(none.total, 0);
  assert.deepEqual(none.claims, []);
});

test('query operators in filters cannot widen an employee list beyond their own claims', async () => {
  const body = await (await api('/api/claims?status[$ne]=qa02&limit=100', { user: employee })).json();
  assert.ok(body.claims.every(c => c.employeeId._id === String(employee._id)));
});

test('pagination returns consistent pages, totals and page counts', async () => {
  await Claim.deleteMany({});
  for (let i = 0; i < 7; i++) await makeClaim(employee, 'submitted', 100 + i);
  const page1 = await (await api('/api/claims?page=1&limit=3', { user: finance })).json();
  const page3 = await (await api('/api/claims?page=3&limit=3', { user: finance })).json();
  assert.equal(page1.total, 7);
  assert.equal(page1.totalPages, 3);
  assert.equal(page1.page, 1);
  assert.equal(page1.limit, 3);
  assert.equal(page1.claims.length, 3);
  assert.equal(page3.claims.length, 1);
  const all = [...page1.claims, ...(await (await api('/api/claims?page=2&limit=3', { user: finance })).json()).claims, ...page3.claims];
  assert.equal(new Set(all.map(c => c._id)).size, 7, 'pages must not overlap');
  // newest first
  assert.ok(new Date(page1.claims[0].createdAt) >= new Date(page1.claims[2].createdAt));
});

test('invalid pagination parameters do not cause server errors', async () => {
  for (const query of ['page=0', 'page=-1', 'limit=-5', 'limit=abc', 'page=abc']) {
    const response = await api(`/api/claims?${query}`, { user: finance });
    assert.ok([200, 400].includes(response.status), `${query} returned ${response.status}`);
    if (response.status === 200) {
      const body = await response.json();
      assert.ok(Number.isFinite(body.totalPages), `${query} returned totalPages=${body.totalPages}`);
    }
  }
});

test('page size is bounded so a single request cannot pull the entire ledger', async () => {
  const body = await (await api('/api/claims?limit=0', { user: finance })).json();
  assert.ok(Number.isFinite(body.totalPages), `limit=0 returned totalPages=${body.totalPages}`);
});

// ---------------------------------------------------------------------------
// Dashboard statistics
// ---------------------------------------------------------------------------

test('organisation statistics add up per status and in total', async () => {
  await Claim.deleteMany({});
  await makeClaim(employee, 'submitted', 100.1);
  await makeClaim(employee, 'submitted', 200.2);
  await makeClaim(other, 'finance_approved', 1000);
  await makeClaim(sub1, 'paid', 2500.55);
  await makeClaim(sub2, 'rejected', 40);
  const stats = await (await api('/api/claims/stats', { user: finance })).json();
  assert.equal(stats.totalClaims, 5);
  assert.equal(stats.totalAmount, 3840.85);
  assert.deepEqual(stats.amountSummary, { totalClaimed: 3840.85, awaitingReview: 300.3, approvedByFinance: 1000, paid: 2500.55, rejected: 40, done: 0 });
  const counts = Object.fromEntries(stats.statusStats.map(s => [s._id, s.count]));
  assert.deepEqual(counts, { submitted: 2, finance_approved: 1, paid: 1, rejected: 1 });
  assert.equal((await (await api('/api/claims/stats', { user: admin })).json()).totalAmount, 3840.85);
  assert.equal((await (await api('/api/claims/stats', { user: executive })).json()).totalAmount, 0, 'HR gets their own (empty) statistics');
});

test('stats are scoped: employee own, supervisor team, scope=own for everyone', async () => {
  const mine = await (await api('/api/claims/stats', { user: employee })).json();
  assert.equal(mine.totalClaims, 2);
  assert.equal(mine.totalAmount, 300.3);
  const team = await (await api('/api/claims/stats', { user: supervisor })).json();
  assert.equal(team.totalClaims, 2, 'both assignedSupervisor1 and assignedSupervisor2 reports are counted');
  assert.equal(team.totalAmount, 2540.55);
  const financeOwn = await (await api('/api/claims/stats?scope=own', { user: finance })).json();
  assert.equal(financeOwn.totalClaims, 0);
  assert.equal(financeOwn.totalAmount, 0);
});

test('stats move with the workflow: approve then pay updates the amounts', async () => {
  const created = await makeClaim(other, 'submitted', 500);
  const before = await (await api('/api/claims/stats', { user: finance })).json();
  await approve(created._id, finance);
  const mid = await (await api('/api/claims/stats', { user: finance })).json();
  assert.equal(mid.amountSummary.awaitingReview, Math.round((before.amountSummary.awaitingReview - 500) * 100) / 100);
  assert.equal(mid.amountSummary.approvedByFinance, before.amountSummary.approvedByFinance + 500);
  await pay(created._id, finance2);
  const after = await (await api('/api/claims/stats', { user: finance })).json();
  assert.equal(after.amountSummary.approvedByFinance, before.amountSummary.approvedByFinance);
  assert.equal(after.amountSummary.paid, Math.round((before.amountSummary.paid + 500) * 100) / 100);
  assert.equal(after.totalAmount, before.totalAmount);
});

test('stats require authentication', async () => {
  assert.equal((await api('/api/claims/stats')).status, 401);
});

// ---------------------------------------------------------------------------
// Money: advances and net payable
// ---------------------------------------------------------------------------

test('advances larger than the expense total never produce a negative net payable', async () => {
  const response = await submitAs(employee, claimBody({ lineItems: [lineItem(100, 0)], advances: [{ date: '2026-11-01', refNo: 'qa02-ADV', amount: 5000 }] }));
  if (response.status === 201) {
    const body = await response.json();
    assert.ok(body.netPayable >= 0, `net payable stored as ${body.netPayable}`);
  } else {
    assert.equal(response.status, 400);
  }
});

test('claims are always created as submitted for the caller regardless of payload', async () => {
  const response = await submitAs(finance, { ...claimBody(), status: 'paid', employeeId: other._id, financeApproval: { status: 'approved' } });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.status, 'submitted');
  assert.equal(String(body.employeeId), String(finance._id));
  assert.equal(body.financeApproval.status, 'pending');
  assert.match(body.claimId, /^claim_\d{4}_\d{5}$/);
});

// ---------------------------------------------------------------------------
// Excel exports
// ---------------------------------------------------------------------------

test('claims export is an xlsx scoped to the caller with numeric amounts', async () => {
  await Claim.deleteMany({});
  await makeClaim(employee, 'submitted', 118);
  await makeClaim(employee, 'finance_approved', 236);
  await makeClaim(other, 'paid', 999);
  const response = await api('/api/claims/export', { user: employee });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /spreadsheetml/);
  assert.match(response.headers.get('content-disposition'), /attachment/);
  const { headers, rows } = await readWorkbook(response);
  assert.ok(headers.includes('Claim ID') && headers.includes('Net Payable') && headers.includes('Status'));
  assert.equal(rows.length, 2);
  assert.ok(rows.every(r => r.Employee === 'qa02-employee'));
  assert.ok(rows.every(r => typeof r['Total Amount'] === 'number'));
  assert.deepEqual(rows.map(r => r['Total Amount']).sort((a, b) => a - b), [118, 236]);
});

test('finance export covers all claims and honours the status filter', async () => {
  const all = await readWorkbook(await api('/api/claims/export', { user: finance }));
  assert.equal(all.rows.length, 3);
  const approvedOnly = await readWorkbook(await api('/api/claims/export?status=finance_approved', { user: finance }));
  assert.equal(approvedOnly.rows.length, 1);
  assert.equal(approvedOnly.rows[0].Status, 'finance_approved');
  assert.equal(approvedOnly.rows[0]['Business Unit'], 'General');
});

test('supervisor export contains only own and team claims', async () => {
  await makeClaim(sub1, 'submitted', 50);
  const { rows } = await readWorkbook(await api('/api/claims/export', { user: supervisor }));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].Employee, 'qa02-sub-one');
});

test('export requires authentication', async () => {
  assert.equal((await api('/api/claims/export')).status, 401);
});

test('claims export does not contain columns that are always empty', async () => {
  // "Purpose" is not a field of the claim model, so every exported row has a blank Purpose cell.
  // Settle one claim first so the approval and payment columns legitimately have data.
  const settled = await makeClaim(employee, 'submitted');
  assert.equal((await approve(settled._id, finance)).status, 200);
  assert.equal((await pay(settled._id, finance2)).status, 200);
  const { headers, rows } = await readWorkbook(await api('/api/claims/export', { user: finance }));
  for (const header of headers) {
    assert.ok(rows.some(r => r[header] !== undefined && r[header] !== ''), `column "${header}" is empty for every row`);
  }
});

test('payment-ready Excel report shows each line amount including GST and no fictitious executive approval', async () => {
  await Claim.deleteMany({});
  const created = await makeClaim(employee, 'submitted');
  await approve(created._id, finance);
  const response = await api('/api/excel/getClaimsExcel', { user: finance });
  assert.equal(response.status, 200);
  const { headers, rows } = await readWorkbook(response);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].Amount, 118);
  assert.equal(rows[0]['Finance Approval'], 'approved');
  assert.ok(!headers.includes('Executive Approval'), 'claims have no executive approval step, yet every row reports it as "pending"');
});

test('payment-ready Excel report excludes rejected and submitted claims', async () => {
  await makeClaim(other, 'submitted');
  const rejected = await makeClaim(other, 'submitted');
  await approve(rejected._id, finance, { action: 'reject', reason: 'qa02 no' });
  const { rows } = await readWorkbook(await api('/api/excel/getClaimsExcel', { user: finance }));
  assert.ok(rows.every(r => r['Overall Status'] !== 'rejected' && r['Overall Status'] !== 'submitted'));
});
