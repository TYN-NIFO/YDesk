// QA regression suite (qa10-mcp-resilience): the hosted MCP endpoint (/mcp,
// backend/mcp/*) and how the claim API behind it handles bad input and S3 failures.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';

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
const { default: storage } = await import('../services/storage.js');
const { validCategories, categoryMaster } = await import('../lib/categoryMaster.js');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
const jwt = (await import('jsonwebtoken')).default;

let database, server, base, employee, other, finance, admin, supervisor, executive;
const saved = [];
const removed = [];
const originalSave = async file => {
  const storageKey = `qa-${saved.length}-${file.originalname}`;
  saved.push({ name: file.originalname, size: file.size, mime: file.mimetype, storageKey });
  return { fileId: storageKey, storageKey, name: file.originalname, size: file.size, mime: file.mimetype, url: `https://test-receipts.example/${storageKey}` };
};

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const makeUser = async (role, name, extra = {}) => {
    const user = new User({ _id: new mongoose.Types.ObjectId(), name, email: `${name}@example.test`, role, ...extra });
    user.createdBy = user._id;
    user.password = 'TestPassword123!';
    return user.save();
  };
  supervisor = await makeUser('manager', 'qa10-supervisor');
  employee = await makeUser('employee', 'qa10-employee', { assignedSupervisor1: supervisor._id });
  other = await makeUser('employee', 'qa10-other');
  finance = await makeUser('finance_manager', 'qa10-finance');
  admin = await makeUser('admin', 'qa10-admin');
  executive = await makeUser('hr', 'qa10-executive');
  await Policy.create({ claimCategories: validCategories, requiredDocuments: { default: [] }, exchangeRates: { USD: 80, EUR: 90 } });
  storage.save = originalSave;
  storage.remove = async key => { removed.push(key); };
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

const tokenFor = async user => generateAccessToken(await User.findById(user._id));

async function connect(user, token) {
  const client = new Client({ name: 'qa10-mcp-resilience', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token || await tokenFor(user)}` } }
  });
  await client.connect(transport);
  return client;
}

async function call(user, name, args = {}) {
  const client = await connect(user);
  try {
    const result = await client.callTool({ name, arguments: args });
    return { isError: !!result.isError, text: result.content.map(c => c.text).join('\n') };
  } finally {
    await client.close();
  }
}

async function rest(path, { user, method = 'GET', body, form } = {}) {
  const headers = {};
  if (user) headers.Authorization = `Bearer ${await tokenFor(user)}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(`${base}${path}`, { method, headers, body: form || (body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined) });
}

const line = (extra = {}) => ({ date: '2026-03-02', subCategory: 'Supplies', description: 'qa10 office supplies for testing', amount: 250, currency: 'INR', gstTotal: 0, ...extra });
const pdf = (name, extra = {}) => ({ fileName: name, mimeType: 'application/pdf', base64: Buffer.from(`%PDF-1.4 ${name}`).toString('base64'), ...extra });

async function dbClaim(user = employee, status = 'submitted', extra = {}) {
  return Claim.create({
    businessUnit: 'General', category: validCategories[0], employeeId: user._id, createdBy: user._id,
    lineItems: [line({ amountInINR: 250, attachments: [] })], grandTotal: 250, netPayable: 250, status, ...extra
  });
}

// ---------------------------------------------------------------- transport / auth

test('MCP: POST without a token is 401 and points the client at the OAuth metadata', async () => {
  const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  assert.equal(res.status, 401);
  assert.match(res.headers.get('www-authenticate') || '', /resource_metadata="[^"]*\/\.well-known\/oauth-protected-resource\/mcp"/);
});

test('MCP: expired, wrong-type and deactivated-user tokens are refused', async () => {
  const expired = jwt.sign({ userId: employee._id, type: 'access', tokenVersion: 0 }, process.env.JWT_SECRET, { expiresIn: -10 });
  const pending = jwt.sign({ type: 'oauth_pending', clientId: 'x', redirectUri: 'http://localhost/cb' }, process.env.JWT_SECRET);
  for (const token of [expired, pending, 'not-a-jwt']) {
    const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    assert.equal(res.status, 401, `token ${token.slice(0, 12)} should be refused`);
  }
  const gone = new User({ _id: new mongoose.Types.ObjectId(), name: 'qa10-gone', email: 'qa10-gone@example.test', role: 'employee' });
  gone.createdBy = gone._id; gone.password = 'TestPassword123!';
  await gone.save();
  const token = generateAccessToken(gone);
  await User.updateOne({ _id: gone._id }, { isActive: false });
  const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  assert.equal(res.status, 401);
});

test('MCP: GET and DELETE are 405 with Allow: POST (stateless endpoint)', async () => {
  for (const method of ['GET', 'DELETE']) {
    const res = await fetch(`${base}/mcp`, { method, headers: { Authorization: `Bearer ${await tokenFor(employee)}` } });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get('allow'), 'POST');
    const body = await res.json();
    assert.equal(body.jsonrpc, '2.0');
  }
});

test('MCP: malformed JSON-RPC bodies get a JSON error, not a crash', async () => {
  const token = await tokenFor(employee);
  const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: '{"jsonrpc":' });
  assert.ok(res.status >= 400 && res.status < 500, `status ${res.status}`);
  const res2 = await fetch(`${base}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ hello: 'world' }) });
  assert.ok(res2.status >= 400 && res2.status < 500, `status ${res2.status}`);
  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
});

test('MCP: tools/list exposes exactly the hosted claim tools with input schemas', async () => {
  const client = await connect(employee);
  try {
    const { tools } = await client.listTools();
    const names = tools.map(t => t.name).sort();
    assert.deepEqual(names, ['finance_review_claim', 'get_claim_details', 'get_claim_stats', 'get_company_policy', 'get_current_user', 'list_claims', 'settle_claim_payment', 'submit_claim']);
    const submit = tools.find(t => t.name === 'submit_claim');
    assert.deepEqual(submit.inputSchema.required.sort(), ['category', 'lineItems']);
    assert.ok(submit.inputSchema.properties.attachments);
  } finally { await client.close(); }
});

test('MCP: get_current_user describes the token owner, not someone else', async () => {
  const r = await call(finance, 'get_current_user');
  assert.equal(r.isError, false);
  assert.match(r.text, /qa10-finance@example\.test/);
  assert.match(r.text, /Roles: employee, finance_manager/);
});

test('MCP: schema rejects bad arguments before any API call (negative amount, empty lines, bad status)', async () => {
  const before = await Claim.countDocuments();
  const bad = [
    ['submit_claim', { category: validCategories[0], lineItems: [line({ amount: -5 })] }],
    ['submit_claim', { category: validCategories[0], lineItems: [] }],
    ['submit_claim', { category: validCategories[0], lineItems: [line()], businessUnit: 'Mars' }],
    ['list_claims', { status: 'done' }],
    ['list_claims', { limit: 1000 }],
    ['settle_claim_payment', { claimId: 'x', channel: 'Bitcoin' }]
  ];
  for (const [name, args] of bad) {
    const r = await call(employee, name, args).catch(error => ({ isError: true, text: error.message }));
    assert.equal(r.isError, true, `${name} ${JSON.stringify(args)} should be rejected`);
  }
  assert.equal(await Claim.countDocuments(), before);
});

// ---------------------------------------------------------------- submit_claim

test('MCP submit_claim: creates a submitted claim owned by the caller with server-computed totals', async () => {
  const r = await call(employee, 'submit_claim', { category: validCategories[0], lineItems: [line({ amount: 100, gstTotal: 18 }), line({ amount: 50 })] });
  assert.equal(r.isError, false, r.text);
  const ref = r.text.match(/Claim Reference: (\S+)/)[1];
  const claim = await Claim.findOne({ claimId: ref }).lean();
  assert.equal(String(claim.employeeId), String(employee._id));
  assert.equal(claim.status, 'submitted');
  assert.equal(claim.lineItems.length, 2);
  assert.equal(claim.grandTotal, 168);
  assert.match(r.text, /Grand Total: ₹168/);
});

test('MCP submit_claim: attaches receipts to the requested line and keeps same-named files apart', async () => {
  saved.length = 0;
  const r = await call(employee, 'submit_claim', {
    category: validCategories[0],
    lineItems: [line(), line({ description: 'qa10 second line for receipts' })],
    attachments: [pdf('bill.pdf', { lineItemIndex: 1 }), pdf('bill.pdf', { lineItemIndex: 0, label: 'payment_proof' }), { fileName: 'photo.png', mimeType: 'image/png', base64: Buffer.from('png').toString('base64'), lineItemIndex: 1 }]
  });
  assert.equal(r.isError, false, r.text);
  const ref = r.text.match(/Claim Reference: (\S+)/)[1];
  const claim = await Claim.findOne({ claimId: ref }).lean();
  assert.deepEqual(claim.lineItems[0].attachments.map(a => [a.name, a.label]), [['bill (2).pdf', 'payment_proof']]);
  assert.deepEqual(claim.lineItems[1].attachments.map(a => a.name).sort(), ['bill.pdf', 'photo.png']);
  assert.equal(saved.length, 3);
  assert.match(r.text, /Attachments: 3 file\(s\)/);
});

test('MCP submit_claim: a receipt pointing at a missing line is a readable tool error and nothing is stored', async () => {
  const before = await Claim.countDocuments();
  removed.length = 0;
  saved.length = 0;
  const r = await call(employee, 'submit_claim', { category: validCategories[0], lineItems: [line()], attachments: [pdf('late.pdf', { lineItemIndex: 3 })] });
  assert.equal(r.isError, true);
  assert.match(r.text, /Invalid receipt line item/);
  assert.equal(await Claim.countDocuments(), before);
  // The API now checks receipt lines before storing anything; any upload that was stored must be removed.
  assert.equal(removed.length, saved.length, 'the staged upload should be cleaned up');
});

test('MCP submit_claim: receipts over 4MB are refused with a clear message', async () => {
  const big = Buffer.alloc(4 * 1024 * 1024 + 10, 65).toString('base64');
  const r = await call(employee, 'submit_claim', { category: validCategories[0], lineItems: [line()], attachments: [{ fileName: 'big.pdf', mimeType: 'application/pdf', base64: big }] });
  assert.equal(r.isError, true);
  assert.match(r.text, /too large/i);
});

test('MCP submit_claim: more than 10 attachments are refused by the schema', async () => {
  const files = Array.from({ length: 11 }, (_, i) => pdf(`r${i}.pdf`));
  const r = await call(employee, 'submit_claim', { category: validCategories[0], lineItems: [line()], attachments: files }).catch(error => ({ isError: true, text: error.message }));
  assert.equal(r.isError, true);
});

test('MCP submit_claim: policy violations are listed one by one', async () => {
  const r = await call(employee, 'submit_claim', { category: 'Not A Category', lineItems: [line({ description: 'short' })] });
  assert.equal(r.isError, true);
  assert.match(r.text, /active expense category/);
  assert.match(r.text, /description must contain at least 10 characters/);
});

test('MCP submit_claim: the old business unit name is stored and shown as Client Space Travel', async () => {
  const r = await call(employee, 'submit_claim', { businessUnit: 'Coinnovation', category: validCategories[0], lineItems: [line()] });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /Business Unit: Client Space Travel/);
  const ref = r.text.match(/Claim Reference: (\S+)/)[1];
  assert.equal((await Claim.findOne({ claimId: ref }).lean()).businessUnit, 'Client Space Travel');
});

test('MCP submit_claim: a policy requiring a receipt is satisfied by the default supporting_doc label', async () => {
  const strict = await Policy.create({ claimCategories: validCategories, requiredDocuments: { default: ['supporting_doc'] }, payoutChannels: ['Bank Transfer', 'Cash', 'Check'] });
  try {
    const without = await call(employee, 'submit_claim', { category: validCategories[0], lineItems: [line()] });
    assert.equal(without.isError, true);
    assert.match(without.text, /attach: supporting_doc/);
    const withFile = await call(employee, 'submit_claim', { category: validCategories[0], lineItems: [line()], attachments: [pdf('receipt.pdf')] });
    assert.equal(withFile.isError, false, withFile.text);
  } finally {
    await Policy.deleteOne({ _id: strict._id });
  }
});

test('MCP submit_claim: when S3 is unavailable the tool fails cleanly and no claim is stored', async () => {
  const before = await Claim.countDocuments();
  storage.save = async () => { throw new Error('connect ETIMEDOUT s3.amazonaws.com'); };
  try {
    const r = await call(employee, 'submit_claim', { category: validCategories[0], lineItems: [line()], attachments: [pdf('down.pdf')] });
    assert.equal(r.isError, true);
    assert.equal(await Claim.countDocuments(), before);
    // Claims without receipts still work while S3 is down.
    const plain = await call(employee, 'submit_claim', { category: validCategories[0], lineItems: [line()] });
    assert.equal(plain.isError, false, plain.text);
  } finally {
    storage.save = originalSave;
  }
});

test('MCP get_company_policy: lists the sub-categories a claim must use when the policy defines them', async () => {
  const definitions = categoryMaster.map(c => ({ name: c.name, subCategories: c.subCategories.map(s => ({ name: s.name })) }));
  const strict = await Policy.create({ claimCategories: validCategories, categoryDefinitions: definitions, requiredDocuments: { default: [] } });
  try {
    // With category definitions active, an assistant must know the exact sub-category names.
    const r = await call(employee, 'submit_claim', { category: 'Travel & Lodging', lineItems: [line({ subCategory: 'Hotel' })] });
    assert.equal(r.isError, true);
    const policy = await call(employee, 'get_company_policy');
    assert.equal(policy.isError, false);
    assert.match(policy.text, /Hotel\/Lodging – Domestic/, 'policy tool should expose valid sub-categories so the assistant can recover');
  } finally {
    await Policy.deleteOne({ _id: strict._id });
  }
});

// ---------------------------------------------------------------- reading claims

test('MCP list_claims: employees only see their own claims; finance sees everyone', async () => {
  const mine = await dbClaim(employee);
  const theirs = await dbClaim(other);
  const asEmployee = await call(employee, 'list_claims', { limit: 100 });
  assert.match(asEmployee.text, new RegExp(mine.claimId));
  assert.doesNotMatch(asEmployee.text, new RegExp(theirs.claimId));
  const asSupervisor = await call(supervisor, 'list_claims', { limit: 100 });
  assert.match(asSupervisor.text, new RegExp(mine.claimId));
  assert.doesNotMatch(asSupervisor.text, new RegExp(theirs.claimId));
  const asFinance = await call(finance, 'list_claims', { limit: 100 });
  assert.match(asFinance.text, new RegExp(theirs.claimId));
});

test('MCP list_claims: status filter and empty result', async () => {
  const paid = await dbClaim(other, 'paid');
  const r = await call(other, 'list_claims', { status: 'paid' });
  assert.match(r.text, new RegExp(paid.claimId));
  assert.doesNotMatch(r.text, /\[SUBMITTED\]/);
  const none = await call(other, 'list_claims', { status: 'finance_approved' });
  assert.equal(none.isError, false);
  assert.match(none.text, /No claims found/);
});

test('MCP get_claim_details: resolves a human reference and a Mongo id to the same claim', async () => {
  const claim = await dbClaim(employee);
  const byRef = await call(employee, 'get_claim_details', { claimId: claim.claimId });
  const byId = await call(employee, 'get_claim_details', { claimId: String(claim._id) });
  assert.equal(byRef.isError, false, byRef.text);
  assert.equal(byId.isError, false, byId.text);
  assert.match(byRef.text, new RegExp(`Database ID: ${claim._id}`));
  assert.match(byId.text, new RegExp(`Claim Details: ${claim.claimId}`));
});

test('MCP get_claim_details: another employee\'s claim, an unknown reference and an unknown id are all refused', async () => {
  const claim = await dbClaim(other);
  const denied = await call(employee, 'get_claim_details', { claimId: claim.claimId });
  assert.equal(denied.isError, true);
  assert.doesNotMatch(denied.text, /qa10 office supplies/);
  const unknownRef = await call(employee, 'get_claim_details', { claimId: 'claim_2099_99999' });
  assert.equal(unknownRef.isError, true);
  assert.match(unknownRef.text, /No claim found/);
  const unknownId = await call(employee, 'get_claim_details', { claimId: new mongoose.Types.ObjectId().toString() });
  assert.equal(unknownId.isError, true);
  assert.match(unknownId.text, /not found/i);
});

test('MCP get_claim_details: an id with regex/NoSQL characters is handled as a plain reference', async () => {
  for (const claimId of ['.*', '{"$ne":null}', '../users', 'claim_2026_0000?']) {
    const r = await call(employee, 'get_claim_details', { claimId });
    assert.equal(r.isError, true, claimId);
    assert.match(r.text, /No claim found/);
  }
});

test('MCP get_claim_stats: ownOnly counts just the caller and finance sees company totals', async () => {
  const mine = await Claim.countDocuments({ employeeId: finance._id });
  await dbClaim(finance);
  const own = await call(finance, 'get_claim_stats', { ownOnly: true });
  assert.match(own.text, new RegExp(`Total Claims: ${mine + 1}\\b`));
  const all = await call(finance, 'get_claim_stats', {});
  assert.match(all.text, new RegExp(`Total Claims: ${await Claim.countDocuments()}\\b`));
});

// ---------------------------------------------------------------- finance actions

test('MCP finance flow: approve by reference, settle, and a second settle is refused', async () => {
  const claim = await dbClaim(employee);
  const approve = await call(finance, 'finance_review_claim', { claimId: claim.claimId, action: 'approve', notes: 'qa10 ok' });
  assert.equal(approve.isError, false, approve.text);
  assert.match(approve.text, /finance_approved/);
  const pay = await call(finance, 'settle_claim_payment', { claimId: claim.claimId });
  assert.equal(pay.isError, false, pay.text);
  const fresh = await Claim.findById(claim._id).lean();
  assert.equal(fresh.status, 'paid');
  assert.equal(fresh.payment.channel, 'Bank Transfer');
  assert.equal(String(fresh.payment.paidBy), String(finance._id));
  const again = await call(finance, 'settle_claim_payment', { claimId: claim.claimId });
  assert.equal(again.isError, true);
  assert.match(again.text, /finance approved/i);
});

test('MCP finance_review_claim: employees, supervisors and executives are refused by the API', async () => {
  const claim = await dbClaim(other);
  for (const user of [employee, supervisor, executive]) {
    const r = await call(user, 'finance_review_claim', { claimId: String(claim._id), action: 'approve' });
    assert.equal(r.isError, true, user.role);
    assert.match(r.text, /Insufficient permissions/);
  }
  assert.equal((await Claim.findById(claim._id).lean()).status, 'submitted');
});

test('MCP finance_review_claim: reject needs a reason, and the reason is stored', async () => {
  const claim = await dbClaim(employee);
  const noReason = await call(finance, 'finance_review_claim', { claimId: claim.claimId, action: 'reject' });
  assert.equal(noReason.isError, true);
  assert.equal((await Claim.findById(claim._id).lean()).status, 'submitted');
  const ok = await call(finance, 'finance_review_claim', { claimId: claim.claimId, action: 'reject', reason: 'qa10 missing bill' });
  assert.equal(ok.isError, false, ok.text);
  const fresh = await Claim.findById(claim._id).lean();
  assert.equal(fresh.status, 'rejected');
  assert.equal(fresh.financeApproval.reason, 'qa10 missing bill');
});

test('MCP finance_review_claim: a finance manager cannot approve their own claim', async () => {
  const claim = await dbClaim(finance);
  const r = await call(finance, 'finance_review_claim', { claimId: claim.claimId, action: 'approve' });
  assert.equal(r.isError, true);
  assert.match(r.text, /Another approver/);
});

test('MCP settle_claim_payment: refuses employees, unapproved claims and channels the policy does not allow', async () => {
  const approved = await dbClaim(other, 'finance_approved');
  const asEmployee = await call(other, 'settle_claim_payment', { claimId: approved.claimId });
  assert.equal(asEmployee.isError, true);
  const submitted = await dbClaim(other);
  const notReady = await call(finance, 'settle_claim_payment', { claimId: submitted.claimId });
  assert.equal(notReady.isError, true);
  const narrow = await Policy.create({ claimCategories: validCategories, requiredDocuments: { default: [] }, payoutChannels: ['Bank Transfer'] });
  try {
    const check = await call(finance, 'settle_claim_payment', { claimId: approved.claimId, channel: 'Check' });
    assert.equal(check.isError, true);
    assert.match(check.text, /Invalid payout channel/);
  } finally {
    await Policy.deleteOne({ _id: narrow._id });
  }
  assert.equal((await Claim.findById(approved._id).lean()).status, 'finance_approved');
});

// ---------------------------------------------------------------- REST input handling behind the tools

test('REST: a malformed claim id is a 4xx, not a 500 (GET /api/claims/:id)', async () => {
  const res = await rest('/api/claims/not-a-claim-id', { user: employee });
  assert.ok(res.status === 400 || res.status === 404, `expected 400/404, got ${res.status}`);
});

test('REST: a malformed claim id is a 4xx, not a 500 (POST /api/claims/:id/mark-paid)', async () => {
  const res = await rest('/api/claims/not-a-claim-id/mark-paid', { user: finance, method: 'POST', body: { channel: 'Cash' } });
  assert.ok(res.status === 400 || res.status === 404, `expected 400/404, got ${res.status}`);
});

test('REST: a receipt mapped to a missing line is a 400, not a 500', async () => {
  const form = new FormData();
  form.append('claimData', JSON.stringify({ businessUnit: 'General', category: validCategories[0], lineItems: [line()] }));
  form.append('fileMapping', JSON.stringify({ 'x.pdf': { lineItemIndex: 5 } }));
  form.append('files', new Blob(['%PDF'], { type: 'application/pdf' }), 'x.pdf');
  const res = await rest('/api/claims', { user: employee, method: 'POST', form });
  assert.equal(res.status, 400);
});

test('REST: claimData that is not JSON is a 400, not a 500', async () => {
  const form = new FormData();
  form.append('claimData', '{not json');
  const res = await rest('/api/claims', { user: employee, method: 'POST', form });
  assert.equal(res.status, 400);
});

test('REST: bad paging values on GET /api/claims do not cause a 500', async () => {
  for (const q of ['limit=abc', 'page=0', 'page=-3&limit=5', 'limit=-1']) {
    const res = await rest(`/api/claims?${q}`, { user: employee });
    assert.ok(res.status < 500, `${q} -> ${res.status}`);
  }
});

test('REST: query-operator injection in list filters does not widen an employee\'s scope', async () => {
  const theirs = await dbClaim(other);
  const res = await rest('/api/claims?status[$ne]=x&employeeId=' + other._id + '&limit=500', { user: employee });
  if (res.status === 200) {
    const body = await res.json();
    assert.ok(body.claims.every(c => String(c.employeeId?._id || c.employeeId) === String(employee._id)));
    assert.ok(!body.claims.some(c => c.claimId === theirs.claimId));
  } else {
    assert.ok(res.status < 500, `status ${res.status}`);
  }
});

test('REST: malformed JSON bodies are a 400 JSON error', async () => {
  const res = await rest(`/api/claims/${new mongoose.Types.ObjectId()}/finance-approve`, { user: finance, method: 'POST', body: '{"action":' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).success, false);
});

test('REST: unknown routes are a JSON 404', async () => {
  const res = await rest('/api/claims-nope', { user: employee });
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error, 'Route not found');
});

// ---------------------------------------------------------------- connector OAuth sign-in

async function oauthStart(redirectUri) {
  const crypto = await import('node:crypto');
  const reg = await fetch(`${base}/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: 'qa10 client', redirect_uris: [redirectUri], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }) });
  const client = await reg.json();
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const url = new URL(`${base}/authorize`);
  Object.entries({ response_type: 'code', client_id: client.client_id, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: 'S256', state: 'qa10' }).forEach(([k, v]) => url.searchParams.set(k, v));
  const page = await fetch(url);
  const html = await page.text();
  return { reg, client, verifier, page, html, request: html.match(/name="request" value="([^"]+)"/)?.[1] };
}

test('OAuth: redirect URIs outside Claude and localhost cannot be registered', async () => {
  const reg = await fetch(`${base}/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: 'qa10 evil', redirect_uris: ['https://evil.example/cb'], token_endpoint_auth_method: 'none' }) });
  assert.equal(reg.status, 400);
});

test('OAuth: sign-in, code exchange, /mcp access and single-use refresh tokens work end to end', async () => {
  const redirectUri = 'http://127.0.0.1:59999/cb';
  const s = await oauthStart(redirectUri);
  assert.equal(s.reg.status, 201);
  assert.ok(s.request);
  const wrong = await fetch(`${base}/oauth/login`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ request: s.request, email: employee.email, password: 'nope' }) });
  assert.equal(wrong.status, 401);
  const login = await fetch(`${base}/oauth/login`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ request: s.request, email: employee.email.toUpperCase(), password: 'TestPassword123!' }) });
  assert.equal(login.status, 302);
  const location = new URL(login.headers.get('location'));
  assert.equal(location.origin + location.pathname, redirectUri);
  assert.equal(location.searchParams.get('state'), 'qa10');
  const exchange = body => fetch(`${base}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
  const tokenRes = await exchange({ grant_type: 'authorization_code', code: location.searchParams.get('code'), code_verifier: s.verifier, client_id: s.client.client_id, redirect_uri: redirectUri });
  assert.equal(tokenRes.status, 200);
  const tokens = await tokenRes.json();
  const replay = await exchange({ grant_type: 'authorization_code', code: location.searchParams.get('code'), code_verifier: s.verifier, client_id: s.client.client_id, redirect_uri: redirectUri });
  assert.equal(replay.status, 400, 'authorization codes are single use');
  const client = await connect(null, tokens.access_token);
  const who = await client.callTool({ name: 'get_current_user', arguments: {} });
  assert.match(who.content[0].text, /qa10-employee@example\.test/);
  await client.close();
  const refreshed = await exchange({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: s.client.client_id });
  assert.equal(refreshed.status, 200);
  const reused = await exchange({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: s.client.client_id });
  assert.equal(reused.status, 400, 'refresh tokens are single use');
});

test('OAuth: the sign-in page CSP lets the form redirect back to the connector', async () => {
  // Chrome applies form-action to the redirect after POST /oauth/login. With
  // form-action 'self' the 302 to claude.ai (or localhost:<port>) is blocked and
  // the connector sign-in never completes (seen in Chrome against the preview).
  const s = await oauthStart('https://claude.ai/api/mcp/auth_callback');
  const csp = s.page.headers.get('content-security-policy') || '';
  const formAction = csp.split(';').map(d => d.trim()).find(d => d.startsWith('form-action'));
  assert.ok(!formAction || /claude\.ai|\*|https:/.test(formAction), `sign-in page sends "${formAction}", which blocks the redirect to https://claude.ai/api/mcp/auth_callback`);
});

test('OAuth: the sign-in page escapes the client name', async () => {
  const reg = await fetch(`${base}/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: '<img src=x onerror=alert(1)>', redirect_uris: ['http://localhost:1/cb'], token_endpoint_auth_method: 'none' }) });
  const client = await reg.json();
  const url = new URL(`${base}/authorize`);
  Object.entries({ response_type: 'code', client_id: client.client_id, redirect_uri: 'http://localhost:1/cb', code_challenge: 'x'.repeat(43), code_challenge_method: 'S256' }).forEach(([k, v]) => url.searchParams.set(k, v));
  const html = await (await fetch(url)).text();
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;img src=x/);
});

test('OAuth: revoking a user\'s sessions also kills their connector refresh tokens', async () => {
  const s = await oauthStart('http://localhost:4444/cb');
  const login = await fetch(`${base}/oauth/login`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ request: s.request, email: other.email, password: 'TestPassword123!' }) });
  const code = new URL(login.headers.get('location')).searchParams.get('code');
  const tokens = await (await fetch(`${base}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: s.verifier, client_id: s.client.client_id, redirect_uri: 'http://localhost:4444/cb' }) })).json();
  const revoke = await rest(`/api/auth/revoke/${other._id}/`, { user: admin, method: 'POST', body: {} });
  assert.ok(revoke.status < 300, `revoke ${revoke.status}`);
  const refreshed = await fetch(`${base}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: s.client.client_id }) });
  assert.equal(refreshed.status, 400);
  const mcp = await fetch(`${base}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${tokens.access_token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  assert.equal(mcp.status, 401);
});
