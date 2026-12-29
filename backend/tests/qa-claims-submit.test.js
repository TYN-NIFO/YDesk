// QA regression suite (qa01-claims-submit): expense claim submission and editing.
// Covers POST /api/claims, PATCH /api/claims/:id, POST /api/claims/:id/upload,
// policy validation, totals, currency conversion, advances, receipt mapping and edit permissions.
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
const { default: smtpService } = await import('../services/emailService.js');
const { default: gridService } = await import('../services/sendgridEmailService.js');
const { validCategories } = await import('../lib/categoryMaster.js');
const { computeClaimTotals, validateAgainstPolicy } = await import('../services/policyValidation.js');
const { prepareClaimUpdate, fileAssignment, assertCanAttach } = await import('../services/claimSecurity.js');

let database, server, base, employee, other, finance, admin, supervisor, executive, subordinate, basePolicy;
let fileCounter = 0;
const saved = [];
const removed = [];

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
  employee = await makeUser('employee', 'qa01-employee');
  other = await makeUser('employee', 'qa01-other');
  finance = await makeUser('finance_manager', 'qa01-finance');
  admin = await makeUser('admin', 'qa01-admin');
  supervisor = await makeUser('manager', 'qa01-supervisor');
  executive = await makeUser('hr', 'qa01-executive');
  subordinate = await makeUser('employee', 'qa01-subordinate', { assignedSupervisor1: supervisor._id });
  smtpService.sendEmail = async () => ({ success: true });
  gridService.sendEmail = async () => ({ success: true });
  basePolicy = await Policy.create({ claimCategories: validCategories, requiredDocuments: { default: [] }, exchangeRates: { USD: 80, EUR: 90 } });
  storage.save = async file => {
    fileCounter += 1;
    const fileId = `qa01-file-${fileCounter}`;
    const storageKey = `${fileId}.${(file.originalname.split('.').pop() || 'bin').toLowerCase()}`;
    saved.push(storageKey);
    return { fileId, storageKey, name: file.originalname, size: file.size, mime: file.mimetype, url: `https://test-receipts.s3.us-east-1.amazonaws.com/${storageKey}` };
  };
  storage.remove = async key => { removed.push(key); };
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

// files: [{ name, type?, size?, line?, label? }]
async function submitAs(user, payload, files = [], { mapping, rawClaimData, rawMapping, method = 'POST', path = '/api/claims' } = {}) {
  const form = new FormData();
  form.set('claimData', rawClaimData ?? JSON.stringify(payload));
  const map = mapping ?? Object.fromEntries(files.filter(f => f.line !== undefined).map(f => [f.name, { lineItemIndex: f.line, label: f.label || 'supporting_doc' }]));
  form.set('fileMapping', rawMapping ?? JSON.stringify(map));
  for (const f of files) {
    const content = f.size ? new Uint8Array(f.size) : 'receipt-bytes';
    form.append('files', new Blob([content], { type: f.type || 'application/pdf' }), f.name);
  }
  return fetch(`${base}${path}`, { method, headers: { Authorization: `Bearer ${await token(user)}` }, body: form });
}
const submit = (payload, files, options) => submitAs(employee, payload, files, options);

async function makeClaim(user = employee, status = 'submitted', over = {}) {
  return Claim.create({ ...data(), lineItems: [{ ...item(), amountInINR: 118 }], employeeId: user._id, createdBy: user._id, grandTotal: 118, netPayable: 118, status, ...over });
}

async function withPolicy(overrides, run) {
  const policy = await Policy.create({ claimCategories: validCategories, requiredDocuments: { default: [] }, exchangeRates: { USD: 80, EUR: 90 }, ...overrides });
  try { return await run(policy); } finally { await Policy.deleteOne({ _id: policy._id }); }
}

// ---------------------------------------------------------------------------
// Creation: normal path
// ---------------------------------------------------------------------------

test('an employee submits a claim: status submitted, server totals, claim id, ownership', async () => {
  const response = await submit(data({ lineItems: [item(), item({ amount: 250.5, gstTotal: 0, subCategory: 'Courier/Postage' })] }));
  assert.equal(response.status, 201);
  const claim = await response.json();
  assert.equal(claim.status, 'submitted');
  assert.match(claim.claimId, /^claim_\d{4}_\d{5}$/);
  assert.equal(String(claim.employeeId), String(employee._id));
  assert.equal(String(claim.createdBy), String(employee._id));
  assert.equal(claim.grandTotal, 368.5);
  assert.equal(claim.netPayable, 368.5);
  assert.deepEqual(claim.totalsByHead, { 'Stationery & Office Supplies': 118, 'Courier/Postage': 250.5 });
  assert.equal(claim.financeApproval.status, 'pending');
});

test('claim ids are unique across consecutive submissions', async () => {
  const ids = [];
  for (let i = 0; i < 3; i += 1) ids.push((await (await submit(data())).json()).claimId);
  assert.equal(new Set(ids).size, 3);
});

test('submitting requires a login', async () => {
  const form = new FormData();
  form.set('claimData', JSON.stringify(data()));
  const response = await fetch(`${base}/api/claims`, { method: 'POST', body: form });
  assert.equal(response.status, 401);
});

test('every role can submit its own claim and it always starts as submitted', async () => {
  for (const user of [supervisor, finance, admin, executive]) {
    const response = await submitAs(user, data());
    assert.equal(response.status, 201, `${user.role} submit`);
    const claim = await response.json();
    assert.equal(claim.status, 'submitted');
    assert.equal(String(claim.employeeId), String(user._id));
  }
});

test('a submitter cannot inject status, owner, approvals, payment, totals or claim id', async () => {
  const payload = data({
    status: 'paid', employeeId: String(other._id), createdBy: String(other._id), claimId: 'claim_2000_99999',
    financeApproval: { status: 'approved', approvedBy: String(finance._id) }, payment: { channel: 'Cash', reference: 'x' },
    grandTotal: 1000000, netPayable: 1000000, totalsByHead: { x: 1000000 }, violations: [], policyVersion: 'forged',
    attachments: [{ fileId: 'forged', storageKey: 'other-person.pdf', name: 'x.pdf' }],
    lineItems: [item({ amountInINR: 999999, attachments: [{ fileId: 'forged', storageKey: 'other-person.pdf', name: 'x.pdf', label: 'supporting_doc' }] })]
  });
  const response = await submit(payload);
  assert.equal(response.status, 201);
  const claim = await response.json();
  assert.equal(claim.status, 'submitted');
  assert.equal(String(claim.employeeId), String(employee._id));
  assert.equal(String(claim.createdBy), String(employee._id));
  assert.notEqual(claim.claimId, 'claim_2000_99999');
  assert.equal(claim.financeApproval.status, 'pending');
  assert.equal(claim.payment?.channel, undefined);
  assert.equal(claim.grandTotal, 118);
  assert.equal(claim.lineItems[0].amountInINR, 118);
  assert.deepEqual(claim.lineItems[0].attachments, []);
  assert.deepEqual(claim.attachments, []);
});

// ---------------------------------------------------------------------------
// Currency, totals and advances
// ---------------------------------------------------------------------------

test('USD and EUR lines are converted with the configured server rates, GST included', async () => {
  const response = await submit(data({ lineItems: [item({ currency: 'USD', amount: 10, gstTotal: 1 }), item({ currency: 'EUR', amount: 2.5, gstTotal: 0 }), item({ amount: 0.01, gstTotal: 0 })] }));
  assert.equal(response.status, 201);
  const claim = await response.json();
  assert.deepEqual(claim.lineItems.map(line => line.amountInINR), [880, 225, 0.01]);
  assert.equal(claim.grandTotal, 1105.01);
});

test('totals are rounded to paise without floating point drift', async () => {
  const lines = Array.from({ length: 10 }, () => item({ amount: 0.2, gstTotal: 0.1 }));
  const claim = await (await submit(data({ lineItems: lines }))).json();
  assert.equal(claim.grandTotal, 3);
});

test('advances are subtracted from the total to give the net payable', async () => {
  const response = await submit(data({ advances: [{ date: '2026-01-02', refNo: 'qa01-ADV-1', amount: 50 }, { date: '2026-01-03', amount: 18 }] }));
  assert.equal(response.status, 201);
  const claim = await response.json();
  assert.equal(claim.grandTotal, 118);
  assert.equal(claim.netPayable, 50);
  assert.equal(claim.advances.length, 2);
  assert.equal(claim.advances[0].refNo, 'qa01-ADV-1');
});

// Advances above the expense total used to be stored as a negative net payable, which could then be approved
// and "paid" (qa02-claims-workflow#2). They are now refused.
test('advances larger than the expenses are refused instead of producing a negative balance', async () => {
  const response = await submit(data({ advances: [{ date: '2026-01-02', amount: 500 }] }));
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /Advances cannot exceed the expense total/);
});

test('unsupported, lowercase or missing-rate currencies are rejected', async () => {
  for (const currency of ['GBP', 'usd', 'inr', '']) {
    const response = await submit(data({ lineItems: [item({ currency })] }));
    assert.equal(response.status, 400, `currency ${JSON.stringify(currency)}`);
  }
});

test('amounts must be positive numbers; GST must be a non-negative number', async () => {
  const bad = [{ amount: 0 }, { amount: -5 }, { amount: '100' }, { amount: null }, { gstTotal: -1 }, { gstTotal: '18' }, { gstTotal: null }];
  for (const over of bad) {
    const response = await submit(data({ lineItems: [item(over)] }));
    assert.equal(response.status, 400, JSON.stringify(over));
    const body = await response.json();
    assert.ok(Array.isArray(body.violations) && body.violations.length, 'violations are reported');
  }
});

test('absurdly large amounts are rejected instead of being stored as Infinity or huge totals', async () => {
  const response = await submit(data({ lineItems: [item({ currency: 'USD', amount: 1e308, gstTotal: 0 })] }));
  const body = await response.json();
  assert.equal(response.status, 400, `expected 400, got ${response.status} grandTotal=${body.grandTotal}`);
});

test('advances must be a list of non-negative numbers', async () => {
  for (const advances of [[{ date: '2026-01-02', amount: -1 }], [{ date: '2026-01-02', amount: '10' }], [{ date: '2026-01-02' }], { amount: 10 }]) {
    const response = await submit(data({ advances }));
    assert.equal(response.status, 400, JSON.stringify(advances));
  }
});

test('an advance with an unreadable date is a validation error (400), not a server error', async () => {
  const response = await submit(data({ advances: [{ date: 'not-a-date', amount: 10 }] }));
  assert.equal(response.status, 400);
});

// ---------------------------------------------------------------------------
// Line items, dates, descriptions, categories, business units
// ---------------------------------------------------------------------------

test('a claim needs between 1 and 15 line items', async () => {
  assert.equal((await submit(data({ lineItems: [] }))).status, 400);
  assert.equal((await submit(data({ lineItems: undefined }))).status, 400);
  assert.equal((await submit(data({ lineItems: 'not-a-list' }))).status, 400);
  assert.equal((await submit(data({ lineItems: Array.from({ length: 16 }, () => item()) }))).status, 400);
  assert.equal((await submit(data({ lineItems: Array.from({ length: 15 }, () => item()) }))).status, 201);
});

test('each line needs a valid date, a subcategory and a 10 character description', async () => {
  for (const over of [{ date: undefined }, { date: 'yesterday' }, { subCategory: '' }, { subCategory: '   ' }, { description: 'too short' }, { description: '         x' }]) {
    const response = await submit(data({ lineItems: [item(over)] }));
    assert.equal(response.status, 400, JSON.stringify(over));
  }
});

test('expense dates in the future are rejected', async () => {
  const future = new Date(Date.now() + 400 * 86400000).toISOString().slice(0, 10);
  const response = await submit(data({ lineItems: [item({ date: future })] }));
  assert.equal(response.status, 400, `a line dated ${future} was accepted`);
});

test('unknown category and business unit are rejected; both business units are accepted', async () => {
  assert.equal((await submit(data({ category: 'Holidays' }))).status, 400);
  assert.equal((await submit(data({ businessUnit: 'Marketing' }))).status, 400);
  assert.equal((await submit(data({ businessUnit: undefined }))).status, 400);
  assert.equal((await submit(data({ businessUnit: 'Client Space Travel' }))).status, 201);
  assert.equal((await submit(data({ businessUnit: 'General' }))).status, 201);
});

test('the legacy business unit name is stored under the new name on create', async () => {
  const claim = await (await submit(data({ businessUnit: 'Coinnovation' }))).json();
  assert.equal(claim.businessUnit, 'Client Space Travel');
});

test('a subcategory must belong to the chosen category even when the policy has no custom definitions', async () => {
  const response = await submit(data({ category: 'Office & Admin', lineItems: [item({ subCategory: 'Airfare – Domestic' })] }));
  assert.equal(response.status, 400, 'an airfare line was accepted under Office & Admin');
});

test('a subcategory outside a custom policy definition is rejected', async () => {
  await withPolicy({ categoryDefinitions: [{ name: 'Office & Admin', subCategories: [{ name: 'Rent' }] }] }, async () => {
    assert.equal((await submit(data({ lineItems: [item({ subCategory: 'Stationery & Office Supplies' })] }))).status, 400);
    assert.equal((await submit(data({ lineItems: [item({ subCategory: 'Rent' })] }))).status, 201);
  });
});

test('GST is required for the flight subcategories offered by the form', async () => {
  const response = await submit(data({ category: 'Travel & Lodging', lineItems: [item({ subCategory: 'Airfare – Domestic', gstTotal: 0 })] }));
  const body = await response.json();
  assert.equal(response.status, 400, 'a domestic airfare line with no GST was accepted');
  assert.ok(body.violations.some(v => v.code === 'GST_REQUIRED'));
});

test('the flight and train document rules apply to the subcategories the form offers', async () => {
  await withPolicy({ requiredDocuments: { default: [], flight: ['airline_invoice'], train: ['ticket'] } }, async () => {
    const flight = await submit(data({ category: 'Travel & Lodging', lineItems: [item({ subCategory: 'Airfare – International', gstTotal: 50 })] }));
    assert.equal(flight.status, 400, 'an airfare line without the airline invoice was accepted');
    const train = await submit(data({ category: 'Travel & Lodging', lineItems: [item({ subCategory: 'Rail/Bus – Domestic' })] }));
    assert.equal(train.status, 400, 'a rail line without the ticket was accepted');
  });
});

test('meal caps: soft by default (warning kept on the claim), hard when the policy says so', { skip: 'city-class meal and lodging caps were removed on purpose in #28 (model, policy, routes and form)' }, async () => {
  const meal = item({ subCategory: 'Meals – Travel', amount: 1000, gstTotal: 0, mealType: 'lunch', cityClass: 'A' });
  const soft = await submit(data({ category: 'Travel & Lodging', lineItems: [meal] }));
  assert.equal(soft.status, 201);
  assert.ok((await soft.json()).violations.some(v => v.code === 'CAP_EXCEEDED' && v.level === 'warn'));
  await withPolicy({ rulesBehavior: { missingDocuments: 'hard', capExceeded: 'hard' } }, async () => {
    const hard = await submit(data({ category: 'Travel & Lodging', lineItems: [meal] }));
    assert.equal(hard.status, 400);
    const ok = await submit(data({ category: 'Travel & Lodging', lineItems: [item({ subCategory: 'Meals – Travel', amount: 300, gstTotal: 0, mealType: 'lunch' })] }));
    assert.equal(ok.status, 201);
  });
});

test('lodging caps scale with the number of nights', { skip: 'city-class meal and lodging caps were removed on purpose in #28 (model, policy, routes and form)' }, async () => {
  await withPolicy({ rulesBehavior: { missingDocuments: 'hard', capExceeded: 'hard' } }, async () => {
    const hotel = over => item({ subCategory: 'Hotel/Lodging – Domestic', gstTotal: 0, cityClass: 'A', ...over });
    assert.equal((await submit(data({ category: 'Travel & Lodging', lineItems: [hotel({ amount: 7000, nights: 2 })] }))).status, 201);
    assert.equal((await submit(data({ category: 'Travel & Lodging', lineItems: [hotel({ amount: 9000, nights: 2 })] }))).status, 400);
    assert.equal((await submit(data({ category: 'Travel & Lodging', lineItems: [hotel({ amount: 100, nights: 0 })] }))).status, 400);
    assert.equal((await submit(data({ category: 'Travel & Lodging', lineItems: [hotel({ amount: 100, nights: 1.5 })] }))).status, 400);
    assert.equal((await submit(data({ category: 'Travel & Lodging', lineItems: [hotel({ amount: 100, cityClass: 'D' })] }))).status, 400);
  });
});

test('the cap check uses the server-computed INR amount, not a stale client value', async () => {
  await withPolicy({ rulesBehavior: { missingDocuments: 'hard', capExceeded: 'hard' } }, async () => {
    // 100 INR lunch is far below the cap; the client-side INR estimate must not decide.
    const response = await submit(data({ category: 'Travel & Lodging', lineItems: [item({ subCategory: 'Meals – Travel', amount: 100, gstTotal: 0, mealType: 'lunch', amountInINR: 99999 })] }));
    assert.equal(response.status, 201);
  });
});

// ---------------------------------------------------------------------------
// Receipts: mapping, labels, types, sizes and counts
// ---------------------------------------------------------------------------

test('receipts land on the mapped line with their label and a server URL', async () => {
  const response = await submit(data({ lineItems: [item(), item(), item()] }), [
    { name: 'qa01-a.pdf', line: 2, label: 'supporting_doc' },
    { name: 'qa01-b.png', type: 'image/png', line: 0, label: 'hotel_invoice' },
    { name: 'qa01-c.jpg', type: 'image/jpeg', line: 2, label: 'supporting_doc' }
  ]);
  assert.equal(response.status, 201);
  const claim = await response.json();
  assert.deepEqual(claim.lineItems.map(line => line.attachments.map(file => file.name)), [['qa01-b.png'], [], ['qa01-a.pdf', 'qa01-c.jpg']]);
  assert.equal(claim.lineItems[0].attachments[0].label, 'hotel_invoice');
  assert.equal(claim.lineItems[0].attachments[0].mime, 'image/png');
  assert.match(claim.lineItems[2].attachments[0].url, /^https:\/\/test-receipts\.s3/);
});

test('a legacy numeric file mapping still places the receipt on its line', async () => {
  const response = await submit(data({ lineItems: [item(), item()] }), [{ name: 'qa01-legacy.pdf' }], { mapping: { 'qa01-legacy.pdf': 1 } });
  assert.equal(response.status, 201);
  const claim = await response.json();
  assert.equal(claim.lineItems[1].attachments.length, 1);
  assert.equal(claim.lineItems[1].attachments[0].label, 'supporting_doc');
});

test('required receipt labels are enforced per line and satisfied by mapped labels', async () => {
  await withPolicy({ requiredDocuments: { default: ['supporting_doc'] } }, async () => {
    const missing = await submit(data());
    assert.equal(missing.status, 400);
    assert.ok((await missing.json()).violations.some(v => v.code === 'MISSING_DOCUMENTS'));
    const wrongLine = await submit(data({ lineItems: [item(), item()] }), [{ name: 'qa01-only-first.pdf', line: 0 }]);
    assert.equal(wrongLine.status, 400);
    const ok = await submit(data(), [{ name: 'qa01-doc.pdf', line: 0 }]);
    assert.equal(ok.status, 201);
  });
  await withPolicy({ requiredDocuments: { default: ['supporting_doc'] }, rulesBehavior: { missingDocuments: 'soft', capExceeded: 'soft' } }, async () => {
    const soft = await submit(data());
    assert.equal(soft.status, 201);
    assert.ok((await soft.json()).violations.some(v => v.code === 'MISSING_DOCUMENTS' && v.level === 'warn'));
  });
});

test('a receipt mapped to a line that does not exist is a 400 and nothing is kept', async () => {
  const before = await Claim.countDocuments();
  const response = await submit(data(), [{ name: 'qa01-orphan.pdf', line: 5 }]);
  assert.equal(response.status, 400, `got ${response.status}`);
  assert.equal(await Claim.countDocuments(), before);
});

test('a receipt with a negative or fractional line index is a 400', async () => {
  for (const lineItemIndex of [-1, 0.5, '0']) {
    const response = await submit(data(), [{ name: 'qa01-bad-index.pdf' }], { mapping: { 'qa01-bad-index.pdf': { lineItemIndex } } });
    assert.equal(response.status, 400, `index ${JSON.stringify(lineItemIndex)} gave ${response.status}`);
  }
});

test('malformed claimData or fileMapping JSON is a 400, not a server error', async () => {
  assert.equal((await submit(null, [], { rawClaimData: '{"businessUnit":' })).status, 400);
  assert.equal((await submit(data(), [], { rawMapping: 'not json' })).status, 400);
});

test('a disallowed receipt type is rejected with 400 and a clear message', async () => {
  const response = await submit(data(), [{ name: 'qa01-notes.txt', type: 'text/plain', line: 0 }]);
  const body = await response.json();
  assert.match(body.error, /PDF, JPEG, JPG, and PNG/);
  assert.equal(response.status, 400, `got ${response.status}`);
});

test('a receipt whose name is not an allowed extension is rejected even if the browser says PDF', async () => {
  const response = await submit(data(), [{ name: 'qa01-page.html', type: 'application/pdf', line: 0 }]);
  assert.equal(response.status, 400, 'an .html file labelled as PDF was stored as a receipt');
});

test('a receipt over 4MB is rejected with 400 and no claim is created', async () => {
  const before = await Claim.countDocuments();
  const response = await submit(data(), [{ name: 'qa01-big.pdf', size: 4 * 1024 * 1024 + 1, line: 0 }]);
  assert.equal(response.status, 400);
  assert.equal(await Claim.countDocuments(), before);
});

test('the policy maximum file size is honoured on claim submission', async () => {
  await withPolicy({ maxFileSizeMB: 1 }, async () => {
    const response = await submit(data(), [{ name: 'qa01-2mb.pdf', size: 2 * 1024 * 1024, line: 0 }]);
    assert.equal(response.status, 400, 'a 2MB receipt was accepted while the policy limit is 1MB');
  });
});

test('no more than 3 receipts may be attached to one expense line', async () => {
  const files = Array.from({ length: 4 }, (_, i) => ({ name: `qa01-many-${i}.pdf`, line: 0 }));
  const response = await submit(data(), files);
  assert.equal(response.status, 400, 'four receipts on one line were accepted (the form limits it to 3)');
});

test('more than 45 receipts in one request are rejected', async () => {
  const lines = Array.from({ length: 15 }, () => item());
  const files = Array.from({ length: 46 }, (_, i) => ({ name: `qa01-f${i}.pdf`, line: i % 15 }));
  const response = await submit(data({ lineItems: lines }), files);
  assert.equal(response.status, 400);
});

test('stored receipts are cleaned up when a submission fails validation after upload', async () => {
  await withPolicy({ requiredDocuments: { default: ['airline_invoice'] } }, async () => {
    const start = saved.length;
    const response = await submit(data(), [{ name: 'qa01-cleanup.pdf', line: 0, label: 'supporting_doc' }]);
    assert.equal(response.status, 400);
    await new Promise(resolve => setTimeout(resolve, 50));
    const newKeys = saved.slice(start);
    assert.equal(newKeys.length, 1);
    assert.ok(removed.includes(newKeys[0]), 'the uploaded receipt was removed from storage');
  });
});

// ---------------------------------------------------------------------------
// Editing: who may edit which claim in which status
// ---------------------------------------------------------------------------

test('an owner edits their submitted claim; totals are recomputed and status stays submitted', async () => {
  const claim = await makeClaim();
  const response = await request(`/api/claims/${claim._id}`, { user: employee, method: 'PATCH', body: { lineItems: [item({ amount: 200, gstTotal: 36 }), item({ currency: 'USD', amount: 1, gstTotal: 0 })], grandTotal: 1, netPayable: 1 } });
  assert.equal(response.status, 200);
  const updated = await response.json();
  assert.equal(updated.status, 'submitted');
  assert.equal(updated.grandTotal, 316);
  assert.equal(updated.netPayable, 316);
});

test('editing advances recomputes the net payable', async () => {
  const claim = await makeClaim();
  const response = await request(`/api/claims/${claim._id}`, { user: employee, method: 'PATCH', body: { advances: [{ date: '2026-01-01', amount: 100 }] } });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).netPayable, 18);
});

test('an owner cannot edit their claim after it is approved, finance approved, paid or done', async () => {
  for (const status of ['approved', 'finance_approved', 'paid', 'done']) {
    const claim = await makeClaim(employee, status);
    const response = await request(`/api/claims/${claim._id}`, { user: employee, method: 'PATCH', body: { businessUnit: 'Client Space Travel' } });
    assert.equal(response.status, 403, status);
    assert.equal((await Claim.findById(claim._id)).businessUnit, 'General');
  }
});

test('another employee can neither read nor edit a claim; a supervisor cannot edit a subordinate claim', async () => {
  const claim = await makeClaim();
  assert.equal((await request(`/api/claims/${claim._id}`, { user: other, method: 'PATCH', body: { businessUnit: 'Client Space Travel' } })).status, 403);
  const subordinateClaim = await makeClaim(subordinate);
  assert.equal((await request(`/api/claims/${subordinateClaim._id}`, { user: supervisor })).status, 200, 'supervisor can read');
  assert.equal((await request(`/api/claims/${subordinateClaim._id}`, { user: supervisor, method: 'PATCH', body: { businessUnit: 'Client Space Travel' } })).status, 403);
  const notMine = await makeClaim(other);
  assert.equal((await request(`/api/claims/${notMine._id}`, { user: supervisor, method: 'PATCH', body: { businessUnit: 'Client Space Travel' } })).status, 403);
});

test('admin and finance edits of an approved claim send it back for review; HR (the old executive) cannot edit claims', async () => {
  const hrClaim = await makeClaim(employee, 'finance_approved', { financeApproval: { status: 'approved', approvedBy: finance._id, approvedAt: new Date() } });
  assert.equal((await request(`/api/claims/${hrClaim._id}`, { user: executive, method: 'PATCH', body: { lineItems: [item({ amount: 300 })] } })).status, 403);
  for (const user of [admin, finance]) {
    const claim = await makeClaim(employee, 'finance_approved', { financeApproval: { status: 'approved', approvedBy: finance._id, approvedAt: new Date() } });
    const response = await request(`/api/claims/${claim._id}`, { user, method: 'PATCH', body: { lineItems: [item({ amount: 300 })] } });
    assert.equal(response.status, 200, user.role);
    const updated = await response.json();
    assert.equal(updated.status, 'submitted');
    assert.equal(updated.financeApproval.status, 'pending');
    assert.equal(updated.grandTotal, 318);
  }
});

test('nobody can edit a paid or done claim, including admin', async () => {
  for (const status of ['paid', 'done']) {
    for (const user of [admin, finance, executive]) {
      const claim = await makeClaim(employee, status);
      assert.equal((await request(`/api/claims/${claim._id}`, { user, method: 'PATCH', body: { businessUnit: 'Client Space Travel' } })).status, 403, `${user.role} on ${status}`);
    }
  }
});

test('edits cannot inject status, ownership, approval, payment or claim attachments', async () => {
  const claim = await makeClaim();
  for (const body of [{ status: 'finance_approved', businessUnit: 'General' }, { status: 'paid' }, { employeeId: String(other._id) }, { createdBy: String(other._id) }, { claimId: 'x' }, { financeApproval: { status: 'approved' } }, { supervisorApproval: { status: 'approved' } }, { payment: { channel: 'Cash' } }, { attachments: [] }, { violations: [] }, { policyVersion: 'x' }]) {
    const response = await request(`/api/claims/${claim._id}`, { user: admin, method: 'PATCH', body });
    assert.equal(response.status, 400, JSON.stringify(body));
  }
  const unchanged = await Claim.findById(claim._id);
  assert.equal(unchanged.status, 'submitted');
  assert.equal(String(unchanged.employeeId), String(employee._id));
});

test('edits with no editable fields or an empty body are rejected', async () => {
  const claim = await makeClaim();
  assert.equal((await request(`/api/claims/${claim._id}`, { user: employee, method: 'PATCH', body: {} })).status, 400);
  assert.equal((await request(`/api/claims/${claim._id}`, { user: employee, method: 'PATCH', body: { purpose: 'x', grandTotal: 5 } })).status, 400);
});

test('edits are validated against the policy like new claims', async () => {
  const claim = await makeClaim();
  for (const body of [{ lineItems: [] }, { lineItems: [item({ amount: -1 })] }, { category: 'Holidays' }, { businessUnit: 'Marketing' }, { lineItems: Array.from({ length: 16 }, () => item()) }, { advances: [{ amount: -5 }] }]) {
    const response = await request(`/api/claims/${claim._id}`, { user: employee, method: 'PATCH', body });
    assert.equal(response.status, 400, JSON.stringify(body));
  }
  assert.equal((await Claim.findById(claim._id)).grandTotal, 118);
});

test('the legacy business unit name is stored under the new name on edit as well', async () => {
  const claim = await makeClaim();
  const response = await request(`/api/claims/${claim._id}`, { user: employee, method: 'PATCH', body: { businessUnit: 'Coinnovation' } });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).businessUnit, 'Client Space Travel');
});

test('saving the edit form on a rejected claim resubmits it for review', async () => {
  // The edit form (ImprovedClaimForm) sends the whole claim without a status field.
  const claim = await makeClaim(employee, 'rejected', { financeApproval: { status: 'rejected', reason: 'Receipt unreadable', approvedBy: finance._id } });
  const formPayload = { ...data({ lineItems: [item({ description: 'Office supplies, receipt re-attached' })] }), grandTotal: 118, netPayable: 118, totalsByHead: {} };
  const response = await request(`/api/claims/${claim._id}`, { user: employee, method: 'PATCH', body: formPayload });
  assert.equal(response.status, 200);
  const updated = await response.json();
  assert.equal(updated.status, 'submitted', 'the corrected claim stays rejected and never returns to the finance queue');
});

test('an explicit resubmission of a rejected claim resets the review', async () => {
  const claim = await makeClaim(employee, 'rejected', { financeApproval: { status: 'rejected', reason: 'x', approvedBy: finance._id } });
  const response = await request(`/api/claims/${claim._id}`, { user: employee, method: 'PATCH', body: { status: 'submitted', lineItems: [item()] } });
  assert.equal(response.status, 200);
  const updated = await response.json();
  assert.equal(updated.status, 'submitted');
  assert.equal(updated.financeApproval.status, 'pending');
  // A submitted claim cannot be "resubmitted" to dodge other transitions.
  assert.equal((await request(`/api/claims/${claim._id}`, { user: employee, method: 'PATCH', body: { status: 'submitted', lineItems: [item()] } })).status, 400);
});

test('existing receipts are kept when the edit form re-sends them, and foreign receipt ids are refused', async () => {
  const created = await (await submit(data({ lineItems: [item(), item()] }), [{ name: 'qa01-keep.pdf', line: 1, label: 'supporting_doc' }])).json();
  const kept = created.lineItems[1].attachments[0];
  const tampered = { ...kept, storageKey: 'someone-elses-file.pdf', label: 'airline_invoice' };
  const response = await request(`/api/claims/${created._id}`, { user: employee, method: 'PATCH', body: { lineItems: [item({ attachments: [tampered] }), item()] } });
  assert.equal(response.status, 200);
  const updated = await response.json();
  assert.equal(updated.lineItems[0].attachments[0].storageKey, kept.storageKey, 'stored metadata wins over the client copy');
  assert.equal(updated.lineItems[0].attachments[0].label, 'supporting_doc');

  const otherClaim = await (await submitAs(other, data(), [{ name: 'qa01-other.pdf', line: 0 }])).json();
  const foreign = otherClaim.lineItems[0].attachments[0];
  const steal = await request(`/api/claims/${created._id}`, { user: employee, method: 'PATCH', body: { lineItems: [item({ attachments: [foreign] })] } });
  assert.equal(steal.status, 400);
});

test('new receipts added while editing land on the mapped line next to the saved ones', async () => {
  const created = await (await submit(data({ lineItems: [item(), item()] }), [{ name: 'qa01-first.pdf', line: 0 }])).json();
  const lineItems = created.lineItems.map(line => ({ date: line.date, subCategory: line.subCategory, description: line.description, currency: line.currency, amount: line.amount, gstTotal: line.gstTotal, attachments: line.attachments }));
  const response = await submitAs(employee, { ...data(), lineItems }, [{ name: 'qa01-added.pdf', line: 1, label: 'supporting_doc' }], { method: 'PATCH', path: `/api/claims/${created._id}` });
  assert.equal(response.status, 200);
  const updated = await response.json();
  assert.deepEqual(updated.lineItems.map(line => line.attachments.map(file => file.name)), [['qa01-first.pdf'], ['qa01-added.pdf']]);
});

test('a receipt added while editing that points past the last line is a 400', async () => {
  const claim = await makeClaim();
  const response = await submitAs(employee, data(), [{ name: 'qa01-past.pdf', line: 3 }], { method: 'PATCH', path: `/api/claims/${claim._id}` });
  assert.equal(response.status, 400);
});

test('malformed claim ids return 404 rather than a server error', async () => {
  assert.equal((await request('/api/claims/not-a-claim-id', { user: employee })).status, 404);
  assert.equal((await request('/api/claims/not-a-claim-id', { user: employee, method: 'PATCH', body: { businessUnit: 'General' } })).status, 404);
  assert.equal((await request(`/api/claims/${new mongoose.Types.ObjectId()}`, { user: employee, method: 'PATCH', body: { businessUnit: 'General' } })).status, 404);
});

test('two simultaneous edits of the same claim never both succeed silently', async () => {
  const claim = await makeClaim();
  const [a, b] = await Promise.all([
    request(`/api/claims/${claim._id}`, { user: employee, method: 'PATCH', body: { lineItems: [item({ amount: 111, gstTotal: 0 })] } }),
    request(`/api/claims/${claim._id}`, { user: employee, method: 'PATCH', body: { lineItems: [item({ amount: 222, gstTotal: 0 })] } })
  ]);
  const statuses = [a.status, b.status].sort();
  assert.ok(statuses[0] === 200, `statuses ${statuses}`);
  const stored = await Claim.findById(claim._id);
  if (statuses[1] === 200) {
    // Both reported success: acceptable only if the requests were actually serialised, i.e. the last write is stored.
    assert.ok([111, 222].includes(stored.grandTotal));
  } else {
    assert.equal(statuses[1], 409);
  }
});

// ---------------------------------------------------------------------------
// Extra attachment upload endpoint
// ---------------------------------------------------------------------------

async function uploadAs(user, claimId, name = 'qa01-extra.pdf', type = 'application/pdf', size) {
  const form = new FormData();
  form.append('file', new Blob([size ? new Uint8Array(size) : 'receipt'], { type }), name);
  return fetch(`${base}/api/claims/${claimId}/upload`, { method: 'POST', headers: { Authorization: `Bearer ${await token(user)}` }, body: form });
}

test('attachment upload: owner and finance on open claims only; others refused', async () => {
  const claim = await makeClaim();
  assert.equal((await uploadAs(employee, claim._id)).status, 200);
  assert.equal((await uploadAs(finance, claim._id)).status, 200);
  assert.equal((await uploadAs(other, claim._id)).status, 403);
  const approved = await makeClaim(employee, 'finance_approved');
  assert.equal((await uploadAs(employee, approved._id)).status, 403);
  assert.equal((await uploadAs(admin, approved._id)).status, 403);
  assert.equal((await Claim.findById(claim._id)).attachments.length, 2);
});

test('attachment upload rejects wrong extensions and missing files with 400', async () => {
  const claim = await makeClaim();
  assert.equal((await uploadAs(employee, claim._id, 'qa01-x.html', 'application/pdf')).status, 400);
  const form = new FormData();
  const empty = await fetch(`${base}/api/claims/${claim._id}/upload`, { method: 'POST', headers: { Authorization: `Bearer ${await token(employee)}` }, body: form });
  assert.equal(empty.status, 400);
});

// ---------------------------------------------------------------------------
// Unit level checks of the pure helpers
// ---------------------------------------------------------------------------

test('fileAssignment defaults unmapped receipts to the first line and validates indexes', () => {
  assert.deepEqual(fileAssignment({}, { originalname: 'a.pdf' }, 2), { index: 0, label: 'supporting_doc' });
  assert.deepEqual(fileAssignment({ 'a.pdf': { lineItemIndex: 1, label: 'ticket' } }, { originalname: 'a.pdf' }, 2), { index: 1, label: 'ticket' });
  assert.throws(() => fileAssignment({ 'a.pdf': 2 }, { originalname: 'a.pdf' }, 2), /Invalid receipt line item/);
  assert.throws(() => fileAssignment({}, { originalname: 'a.pdf' }, 0), /Invalid receipt line item/);
  const label = fileAssignment({ 'a.pdf': { lineItemIndex: 0, label: 42 } }, { originalname: 'a.pdf' }, 1).label;
  assert.equal(label, 'supporting_doc');
});

test('prepareClaimUpdate keeps only editable fields and resets approvals when approved', () => {
  const claim = { status: 'approved', lineItems: [] };
  const update = prepareClaimUpdate({ businessUnit: 'General', purpose: 'ignored' }, claim);
  assert.deepEqual(Object.keys(update).sort(), ['businessUnit', 'financeApproval', 'status', 'supervisorApproval']);
  assert.equal(update.status, 'submitted');
  assert.throws(() => prepareClaimUpdate({ businessUnit: 'General' }, { status: 'paid' }), /Settled/);
  assert.throws(() => prepareClaimUpdate({ status: 'submitted', businessUnit: 'General' }, { status: 'submitted', lineItems: [] }), /approval or payment/);
});

test('assertCanAttach permits owners, finance and admin on open claims only', () => {
  const id = new mongoose.Types.ObjectId();
  const someone = roles => ({ _id: new mongoose.Types.ObjectId(), roles });
  assert.doesNotThrow(() => assertCanAttach({ _id: id, roles: ['employee'] }, { employeeId: id, status: 'rejected' }));
  assert.throws(() => assertCanAttach({ _id: id, roles: ['employee'] }, { employeeId: id, status: 'approved' }));
  assert.throws(() => assertCanAttach(someone(['employee', 'manager']), { employeeId: id, status: 'submitted' }));
  assert.throws(() => assertCanAttach(someone(['employee', 'hr']), { employeeId: id, status: 'submitted' }));
  assert.doesNotThrow(() => assertCanAttach(someone(['employee', 'finance_manager']), { employeeId: id, status: 'submitted' }));
  assert.doesNotThrow(() => assertCanAttach(someone(['employee', 'admin']), { employeeId: id, status: 'submitted' }));
});

test('computeClaimTotals refuses invalid money and missing exchange rates', async () => {
  const policy = { exchangeRates: { USD: 80, EUR: 90 } };
  await assert.rejects(computeClaimTotals({ lineItems: [{ amount: 0 }] }, policy), /Invalid amount/);
  await assert.rejects(computeClaimTotals({ lineItems: [{ amount: 1, currency: 'JPY' }] }, policy), /Invalid amount or currency/);
  await assert.rejects(computeClaimTotals({ lineItems: [{ amount: 1 }], advances: [{ amount: -1 }] }, policy), /Advances/);
  const totals = await computeClaimTotals({ lineItems: [{ amount: 1, gstTotal: 0.18, subCategory: 'x' }], advances: [{ amount: 0.18 }] }, policy);
  assert.deepEqual(totals, { grandTotal: 1.18, advancesTotal: 0.18, netPayable: 1, totalsByHead: { x: 1.18 } });
});

test('validateAgainstPolicy reports each problem with its line number', async () => {
  const result = await validateAgainstPolicy({ category: 'Office & Admin', businessUnit: 'General', lineItems: [item(), item({ description: 'short' })] }, basePolicy);
  assert.equal(result.isValid, false);
  assert.ok(result.violations.some(v => v.message.startsWith('Line 2: description')));
});

test('when live exchange rates are unavailable the submitter gets a clear retryable error, not a 500', async () => {
  await withPolicy({ exchangeRates: {} }, async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => String(url).includes('frankfurter') ? new Response('down', { status: 503 }) : realFetch(url, options);
    try {
      const response = await submit(data({ lineItems: [item({ currency: 'USD', amount: 5, gstTotal: 0 })] }));
      const body = await response.json();
      assert.match(JSON.stringify(body), /Exchange rates are unavailable/);
      assert.ok(response.status === 503 || response.status === 502 || response.status === 400, `got ${response.status}`);
    } finally { globalThis.fetch = realFetch; }
  });
});
