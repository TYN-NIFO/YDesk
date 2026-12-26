// QA regression suite (reviewer qa07-api-data): API contract and data integrity.
// Health, unknown routes, body limits, error shape, 400-not-500 validation, pagination bounds,
// sequence ids under concurrency, indexes, large inputs, stored dates, audit logs and the MCP tools.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { Readable } from 'node:stream';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-tests-only-secret-not-for-deployment';
process.env.AWS_S3_BUCKET_NAME = 'test-receipts';
process.env.AWS_REGION = 'us-east-1';
process.env.RATE_LIMIT_MAX_REQUESTS = '5000';
process.env.TIMESHEET_ENABLED = 'true';
delete process.env.MAX_FILE_SIZE;
delete process.env.RESEND_API_KEY;
delete process.env.RESEND_FROM;

const { app } = await import('../server.js');
const { generateAccessToken } = await import('../controllers/authController.js');
const { default: User } = await import('../models/User.js');
const { default: Claim } = await import('../models/Claim.js');
const { default: Leave } = await import('../models/Leave.js');
const { default: Policy } = await import('../models/Policy.js');
const { default: AuditLog } = await import('../models/AuditLog.js');
const { default: Holiday } = await import('../models/Holiday.js');
const { default: Grievance } = await import('../models/Grievance.js');
const { default: TimesheetEntry } = await import('../models/TimesheetEntry.js');
const { default: RefreshToken } = await import('../models/RefreshToken.js');
const { default: storage } = await import('../services/storage.js');
const { privateStorageService } = await import('../services/storage.js');
const { validCategories } = await import('../lib/categoryMaster.js');
const { default: smtpService } = await import('../services/emailService.js');
const { default: gridService } = await import('../services/sendgridEmailService.js');
const { getNextClaimSequence, getNextLeaveSequence, getNextSequence } = await import('../services/counterService.js');

let database, server, base, employee, other, supervisor, finance, admin, executive;
const CLAIM_ID = /^claim_\d{4}_\d{5,}$/;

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
  supervisor = await makeUser('manager', 'qa07supervisor', { supervisorLevel: 1 });
  employee = await makeUser('employee', 'qa07employee', { assignedSupervisor1: supervisor._id });
  other = await makeUser('employee', 'qa07other');
  finance = await makeUser('finance_manager', 'qa07finance');
  admin = await makeUser('admin', 'qa07admin', { grievanceAccess: 'handler' });
  executive = await makeUser('hr', 'qa07executive');
  smtpService.sendEmail = async () => ({ success: true });
  gridService.sendEmail = async () => ({ success: true });
  await Policy.create({ claimCategories: validCategories, requiredDocuments: { default: [] }, exchangeRates: { USD: 80, EUR: 90 } });
  storage.save = async file => ({ fileId: `qa07-${Math.random().toString(36).slice(2)}`, storageKey: `qa07-${Math.random().toString(36).slice(2)}.pdf`, name: file.originalname, size: file.size, mime: file.mimetype, url: 'https://test-receipts.s3.us-east-1.amazonaws.com/qa07.pdf' });
  storage.remove = async () => {};
  storage.get = async () => ({ body: Readable.from(['receipt']), contentType: 'application/pdf' });
  privateStorageService.save = storage.save;
  privateStorageService.remove = async () => {};
  // Claim.init() is checked on its own in the index tests; here only make sure every index build has finished.
  await Promise.all([Claim.init().catch(() => {}), Leave.init(), User.init(), TimesheetEntry.init(), Holiday.init(), Grievance.init(), RefreshToken.init()]);
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

const tokenFor = async user => generateAccessToken(await User.findById(user._id));
async function request(path, { user, method = 'GET', body, headers = {}, raw } = {}) {
  const h = { ...headers };
  if (user) h.Authorization = `Bearer ${await tokenFor(user)}`;
  if (body !== undefined && raw === undefined) h['Content-Type'] = 'application/json';
  return fetch(`${base}${path}`, { method, headers: h, body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined });
}
const json = async response => { const text = await response.text(); try { return JSON.parse(text); } catch { return text; } };
const item = (over = {}) => ({ date: '2026-01-15', subCategory: 'Supplies', description: 'qa07 office supplies for the project', currency: 'INR', amount: 100, gstTotal: 18, ...over });
const claimData = (over = {}) => ({ businessUnit: 'General', category: validCategories[0], lineItems: [item()], advances: [], ...over });
async function submitClaim(user = employee, data = claimData(), { files = [], mapping, rawClaimData } = {}) {
  const form = new FormData();
  form.set('claimData', rawClaimData ?? JSON.stringify(data));
  if (mapping) form.set('fileMapping', JSON.stringify(mapping));
  for (const name of files) form.append('files', new Blob(['receipt'], { type: 'application/pdf' }), name);
  return fetch(`${base}/api/claims`, { method: 'POST', headers: { Authorization: `Bearer ${await tokenFor(user)}` }, body: form });
}
async function dbClaim(user = employee, status = 'submitted') {
  return Claim.create({ ...claimData({ lineItems: [{ ...item(), amountInINR: 118 }] }), employeeId: user._id, createdBy: user._id, grandTotal: 118, netPayable: 118, status });
}
const notServerError = (response, label) => assert.ok(response.status < 500, `${label}: expected a 4xx answer, got ${response.status}`);
const BAD_ID = 'not-an-object-id';

// ---------------------------------------------------------------- health, unknown routes, error shape
describe('health, unknown routes and error shape', () => {
  test('GET /health and /api/health answer 200 with status OK and database state', async () => {
    const health = await request('/health');
    assert.equal(health.status, 200);
    assert.equal((await json(health)).status, 'OK');
    const apiHealth = await json(await request('/api/health'));
    assert.equal(apiHealth.status, 'OK');
    assert.equal(apiHealth.database, 'connected');
    assert.equal(typeof apiHealth.email.configured, 'boolean');
  });

  test('public /health does not disclose process memory details to anonymous callers', async () => {
    const body = await json(await request('/health'));
    assert.equal(body.memory, undefined, 'process.memoryUsage() is published without authentication');
  });

  test('unknown routes answer 404 with the standard JSON error shape for every method', async () => {
    for (const [method, path] of [['GET', '/api/qa07-nope'], ['POST', '/api/qa07-nope'], ['DELETE', '/api/claims/a/b/c'], ['GET', '/qa07-totally-unknown']]) {
      const response = await request(path, { method });
      assert.equal(response.status, 404, `${method} ${path}`);
      assert.match(response.headers.get('content-type'), /application\/json/);
      const body = await json(response);
      assert.equal(body.success, false);
      assert.equal(body.error, 'Route not found');
    }
  });

  test('malformed JSON bodies get 400 with a JSON error, not 500 or an HTML page', async () => {
    const response = await request('/api/auth/token/', { method: 'POST', raw: '{"email": "x@example.test", "password": ', headers: { 'Content-Type': 'application/json' } });
    assert.equal(response.status, 400);
    const body = await json(response);
    assert.equal(typeof body, 'object');
    assert.equal(body.success, false);
    assert.equal(typeof body.error, 'string');
    assert.equal(body.stack, undefined, 'no stack traces outside development');
  });

  test('a request from a disallowed browser origin is refused with 403, not a 500 server error', async () => {
    const response = await request('/api/health', { headers: { Origin: 'https://qa07-evil.example' } });
    assert.notEqual(response.headers.get('access-control-allow-origin'), 'https://qa07-evil.example');
    assert.equal(response.status, 403, `CORS rejection is reported as ${response.status}`);
  });

  test('auth failures use one consistent shape: 401 with error and details', async () => {
    for (const headers of [{}, { Authorization: 'Bearer garbage' }]) {
      const response = await request('/api/claims', { headers });
      assert.equal(response.status, 401);
      const body = await json(response);
      assert.equal(body.error, 'Authentication failed');
      assert.equal(typeof body.details, 'string');
    }
  });
});

// ---------------------------------------------------------------- JSON body limits
describe('JSON body size limits', () => {
  test('an oversized JSON body (over 50 MB) is refused with 413', async () => {
    const big = JSON.stringify({ email: 'x@example.test', password: 'x', pad: 'a'.repeat(51 * 1024 * 1024) });
    const response = await request('/api/auth/token/', { method: 'POST', raw: big, headers: { 'Content-Type': 'application/json' } });
    assert.equal(response.status, 413);
  });

  test('an anonymous caller cannot make the server parse a 6 MB JSON body (limit should be small; uploads use multipart)', async () => {
    const big = JSON.stringify({ email: 'x@example.test', password: 'x', pad: 'a'.repeat(6 * 1024 * 1024) });
    const response = await request('/api/auth/token/', { method: 'POST', raw: big, headers: { 'Content-Type': 'application/json' } });
    assert.equal(response.status, 413, `6 MB of JSON was accepted and parsed before authentication (status ${response.status})`);
  });
});

// ---------------------------------------------------------------- sequence ids
describe('sequence ids under concurrency', () => {
  test('a fresh claim counter handed out concurrently gives 1..N with no duplicates or gaps', async () => {
    await mongoose.connection.db.collection('counters').deleteMany({ _id: 'claimId' });
    const seqs = await Promise.all(Array.from({ length: 30 }, () => getNextClaimSequence()));
    assert.deepEqual([...seqs].sort((a, b) => a - b), Array.from({ length: 30 }, (_, i) => i + 1));
  });

  test('25 claims submitted at once through the API each get a unique, well-formed claim_YYYY_NNNNN id', async () => {
    const responses = await Promise.all(Array.from({ length: 25 }, (_, i) => submitClaim(i % 2 ? employee : other)));
    const bodies = await Promise.all(responses.map(json));
    responses.forEach((response, i) => assert.equal(response.status, 201, JSON.stringify(bodies[i])));
    const ids = bodies.map(body => body.claimId);
    ids.forEach(id => assert.match(id, CLAIM_ID));
    assert.equal(new Set(ids).size, 25, 'duplicate claim ids');
    const numbers = ids.map(id => Number(id.split('_')[2])).sort((a, b) => a - b);
    assert.equal(numbers.at(-1) - numbers[0], 24, 'the ids are consecutive');
    assert.equal(ids[0].split('_')[1], String(new Date().getFullYear()));
  });

  test('leave ids are unique under concurrent submission and use the leave_YYYY_NNNNN form', async () => {
    const days = Array.from({ length: 12 }, (_, i) => `2027-0${1 + (i % 9)}-1${i % 9}`);
    const responses = await Promise.all(days.map(day => request('/api/leaves', { user: employee, method: 'POST', body: { type: 'WFH', startDate: day, endDate: day, reason: 'qa07 concurrent' } })));
    const bodies = await Promise.all(responses.map(json));
    responses.forEach((response, i) => assert.equal(response.status, 201, JSON.stringify(bodies[i])));
    const ids = bodies.map(body => body.leave.leaveId);
    ids.forEach(id => assert.match(id, /^leave_\d{4}_\d{5,}$/));
    assert.equal(new Set(ids).size, ids.length);
    await Leave.deleteMany({ reason: 'qa07 concurrent' });
  });

  test('generic counters (grievance ids) are atomic and start at 1', async () => {
    await mongoose.connection.db.collection('counters').deleteMany({ _id: 'qa07Counter' });
    const seqs = await Promise.all(Array.from({ length: 20 }, () => getNextSequence('qa07Counter')));
    assert.deepEqual([...seqs].sort((a, b) => a - b), Array.from({ length: 20 }, (_, i) => i + 1));
    const leaveSeq = await getNextLeaveSequence();
    assert.ok(Number.isInteger(leaveSeq) && leaveSeq > 0);
  });

  test('the database refuses two claims with the same claimId', async () => {
    const first = await dbClaim();
    await assert.rejects(Claim.create({ ...claimData({ lineItems: [{ ...item(), amountInINR: 1 }] }), claimId: first.claimId, employeeId: employee._id, createdBy: employee._id }), error => error.code === 11000);
  });
});

// ---------------------------------------------------------------- indexes
describe('models and indexes', () => {
  const indexes = async Model => (await Model.collection.indexes()).map(index => ({ key: JSON.stringify(index.key), unique: !!index.unique }));
  const hasUnique = (list, key) => list.some(index => index.key === JSON.stringify(key) && index.unique);

  test('business keys are protected by unique indexes', async () => {
    assert.ok(hasUnique(await indexes(User), { email: 1 }), 'User.email');
    assert.ok(hasUnique(await indexes(Claim), { claimId: 1 }), 'Claim.claimId');
    assert.ok(hasUnique(await indexes(Leave), { leaveId: 1 }), 'Leave.leaveId');
    assert.ok(hasUnique(await indexes(Grievance), { grievanceId: 1 }), 'Grievance.grievanceId');
    assert.ok(hasUnique(await indexes(TimesheetEntry), { employeeId: 1, date: 1, projectId: 1, activityId: 1, taskRef: 1 }), 'timesheet entry key');
    assert.ok(hasUnique(await indexes(Holiday), { date: 1, year: 1 }), 'holiday date');
  });

  test('the Claim model builds its indexes without errors (no conflicting duplicate claimId index)', async () => {
    await assert.doesNotReject(Claim.syncIndexes ? Claim.createIndexes() : Promise.resolve(), 'Claim declares claimId twice: unique on the field and again with ClaimSchema.index({ claimId: 1 })');
  });

  test('refresh tokens are looked up by tokenHash on every refresh, so tokenHash is indexed (and unique)', async () => {
    assert.ok(hasUnique(await indexes(RefreshToken), { tokenHash: 1 }), 'RefreshToken.tokenHash has no (unique) index: every /api/auth/refresh scans the collection');
  });

  test('users with the same email created at the same moment: one 201, the others a 4xx, never 500', async () => {
    const seen = [];
    for (let round = 0; round < 3; round += 1) {
      const body = { name: 'QA07 Twin', email: `qa07twin${round}@example.test`, role: 'employee', password: 'TestPassword123!' };
      const statuses = (await Promise.all([1, 2, 3, 4, 5].map(() => request('/api/users', { user: admin, method: 'POST', body })))).map(r => r.status).sort();
      seen.push(statuses);
      assert.equal(statuses.filter(s => s === 201).length, 1, JSON.stringify(statuses));
      assert.equal(await User.countDocuments({ email: body.email }), 1);
    }
    assert.ok(seen.flat().every(s => s < 500), `duplicate email race answered ${JSON.stringify(seen)}`);
  });
});

// ---------------------------------------------------------------- 400 not 500
describe('bad input is answered with 4xx, never 500', () => {
  const probe = async cases => {
    const failures = [];
    for (const [label, path, options] of cases) {
      const response = await request(path, options);
      if (response.status >= 500) failures.push(`${label} -> ${response.status}`);
    }
    assert.deepEqual(failures, [], `malformed ids answered 500: ${failures.join(', ')}`);
  };

  test('claim routes with a malformed id', async () => {
    await probe([
      ['GET /api/claims/:id', `/api/claims/${BAD_ID}`, { user: employee }],
      ['DELETE /api/claims/:id', `/api/claims/${BAD_ID}`, { user: employee, method: 'DELETE' }],
      ['PATCH /api/claims/:id', `/api/claims/${BAD_ID}`, { user: employee, method: 'PATCH', body: { category: validCategories[0] } }],
      ['POST /api/claims/:id/finance-approve', `/api/claims/${BAD_ID}/finance-approve`, { user: finance, method: 'POST', body: { action: 'approve' } }],
      ['POST /api/claims/:id/mark-paid', `/api/claims/${BAD_ID}/mark-paid`, { user: finance, method: 'POST', body: { channel: 'Cash' } }]
    ]);
  });

  test('user, leave and holiday routes with a malformed id', async () => {
    await probe([
      ['GET /api/users/:id', `/api/users/${BAD_ID}`, { user: admin }],
      ['PATCH /api/users/:id/deactivate', `/api/users/${BAD_ID}/deactivate`, { user: admin, method: 'PATCH' }],
      ['DELETE /api/users/:id', `/api/users/${BAD_ID}`, { user: admin, method: 'DELETE' }],
      ['PUT /api/leaves/:id', `/api/leaves/${BAD_ID}`, { user: employee, method: 'PUT', body: { reason: 'qa07' } }],
      ['DELETE /api/leaves/:id', `/api/leaves/${BAD_ID}`, { user: employee, method: 'DELETE' }],
      ['POST /api/leaves/:id/approve', `/api/leaves/${BAD_ID}/approve`, { user: executive, method: 'POST', body: { action: 'approve' } }],
      ['PUT /api/holidays/:id', `/api/holidays/${BAD_ID}`, { user: executive, method: 'PUT', body: { name: 'qa07' } }],
      ['DELETE /api/holidays/:id', `/api/holidays/${BAD_ID}`, { user: executive, method: 'DELETE' }]
    ]);
  });

  test('routes that already validate ids answer 400/404 (regression guard)', async () => {
    assert.equal((await request(`/api/timesheets/${BAD_ID}`, { user: employee, method: 'PATCH', body: { version: 1, hours: 1 } })).status, 400);
    assert.equal((await request(`/api/timesheets/${BAD_ID}`, { user: employee, method: 'DELETE' })).status, 400);
    assert.equal((await request(`/api/projects/${BAD_ID}`, { user: admin, method: 'PATCH', body: { name: 'x' } })).status, 400);
    assert.equal((await request(`/api/grievances/${BAD_ID}`, { user: employee })).status, 404);
  });

  test('POST /api/claims with claimData that is not valid JSON is a 400', async () => {
    const response = await submitClaim(employee, null, { rawClaimData: '{"businessUnit": "General",' });
    assert.equal(response.status, 400, `malformed claimData answered ${response.status}`);
  });

  test('POST /api/claims with a receipt mapped to a line that does not exist is a 400', async () => {
    const response = await submitClaim(employee, claimData(), { files: ['qa07.pdf'], mapping: { 'qa07.pdf': { lineItemIndex: 5, label: 'supporting_doc' } } });
    const body = await json(response);
    assert.equal(response.status, 400, `invalid receipt line answered ${response.status} ${JSON.stringify(body)}`);
  });

  test('login and password reset with non-string email are a 400, and never sign anyone in', async () => {
    const login = await request('/api/auth/token/', { method: 'POST', body: { email: { $gt: '' }, password: 'TestPassword123!' } });
    assert.notEqual(login.status, 200);
    const forgot = await request('/api/auth/forgot-password/', { method: 'POST', body: { email: { $gt: '' } } });
    const reset = await request('/api/auth/reset-password/', { method: 'POST', body: { token: { $ne: '' }, newPassword: 'Whatever123!' } });
    assert.deepEqual({ login: login.status, forgot: forgot.status, reset: reset.status }, { login: 400, forgot: 400, reset: 400 });
  });

  test('admin user search with regex metacharacters in department is not a 500', async () => {
    const response = await request('/api/users?department=(qa07', { user: admin });
    notServerError(response, 'GET /api/users?department=(');
  });

  test('creating a holiday with an unparseable date is a 400', async () => {
    const response = await request('/api/holidays', { user: admin, method: 'POST', body: { name: 'qa07 bad date', date: 'not-a-date' } }); // holidays are for HR and admin
    assert.equal(response.status, 400, `answered ${response.status}`);
  });

  test('editing a leave so the end date is before the start date is a 400', async () => {
    const created = await json(await request('/api/leaves', { user: employee, method: 'POST', body: { type: 'WFH', startDate: '2027-03-10', endDate: '2027-03-11', reason: 'qa07 edit' } }));
    const response = await request(`/api/leaves/${created.leave._id}`, { user: employee, method: 'PUT', body: { endDate: '2027-03-01' } });
    assert.equal(response.status, 400, `answered ${response.status}`);
    const stored = await Leave.findById(created.leave._id);
    assert.equal(stored.endDate.toISOString(), '2027-03-11T00:00:00.000Z', 'the leave is unchanged');
    await Leave.deleteOne({ _id: created.leave._id });
  });

  test('creating a user without a password is a 400 and a 1-character password is refused', async () => {
    const missing = await request('/api/users', { user: admin, method: 'POST', body: { name: 'QA07 NoPass', email: 'qa07nopass@example.test', role: 'employee' } });
    const weak = await request('/api/users', { user: admin, method: 'POST', body: { name: 'QA07 Weak', email: 'qa07weak@example.test', role: 'employee', password: 'a' } });
    assert.deepEqual({ missing: missing.status, weak: weak.status }, { missing: 400, weak: 400 });
    await User.deleteMany({ email: { $in: ['qa07nopass@example.test', 'qa07weak@example.test'] } });
  });

  test('an employee cannot change their own work email (the settings page says it is managed by the administrator)', async () => {
    const original = (await User.findById(other._id)).email;
    const response = await request('/api/auth/me/', { user: other, method: 'PATCH', body: { email: 'qa07-self-chosen@example.test' } });
    const stored = (await User.findById(other._id)).email;
    await User.updateOne({ _id: other._id }, { email: original });
    assert.deepEqual({ storedEmail: stored }, { storedEmail: original }, `PATCH /api/auth/me answered ${response.status} and changed the login email`);
  });

  test('changing your own profile email to an invalid or taken address is a 4xx and leaves the account unchanged', async () => {
    const original = (await User.findById(other._id)).email;
    const invalid = await request('/api/auth/me/', { user: other, method: 'PATCH', body: { email: 'not an email' } });
    const afterInvalid = (await User.findById(other._id)).email;
    await User.updateOne({ _id: other._id }, { email: original });
    const taken = await request('/api/auth/me/', { user: other, method: 'PATCH', body: { email: employee.email } });
    await User.updateOne({ _id: other._id }, { email: original });
    // The work email is administrator-managed, so any self-service change is refused with 400 (not only invalid or taken ones).
    assert.deepEqual({ invalid: invalid.status, taken: taken.status, storedAfterInvalid: afterInvalid }, { invalid: 400, taken: 400, storedAfterInvalid: original });
  });
});

// ---------------------------------------------------------------- pagination
describe('pagination bounds', () => {
  test('claim list: page and limit are echoed and pages are disjoint', async () => {
    const first = await json(await request('/api/claims?page=1&limit=5', { user: finance }));
    const second = await json(await request('/api/claims?page=2&limit=5', { user: finance }));
    assert.equal(first.claims.length, 5);
    assert.equal(first.page, 1);
    assert.equal(first.limit, 5);
    assert.equal(first.totalPages, Math.ceil(first.total / 5));
    const overlap = first.claims.filter(c => second.claims.some(d => d._id === c._id));
    assert.equal(overlap.length, 0);
  });

  test('claim list: page=0, negative and non-numeric page/limit are not 500', async () => {
    const failures = [];
    for (const query of ['page=0', 'page=-1', 'page=abc', 'limit=abc', 'page=2&limit=-5']) {
      const response = await request(`/api/claims?${query}`, { user: finance });
      if (response.status >= 500) failures.push(`${query} -> ${response.status}`);
    }
    assert.deepEqual(failures, [], `GET /api/claims answered 500 for: ${failures.join(', ')}`);
  });

  test('claim list: limit=0 does not return an unbounded list with a non-numeric totalPages', async () => {
    const body = await json(await request('/api/claims?limit=0', { user: finance }));
    assert.ok(Number.isFinite(body.totalPages), `totalPages is ${body.totalPages}`);
  });

  test('claim list: a huge limit is capped (the MCP list tool allows at most 100)', async () => {
    const body = await json(await request('/api/claims?limit=1000000', { user: finance }));
    assert.ok(body.limit <= 1000, `limit=${body.limit} is accepted; one request can pull every claim with populated users`);
  });

  test('claim list: operator objects in query filters never widen an employee beyond their own claims', async () => {
    const body = await json(await request('/api/claims?status[$ne]=qa07&limit=100', { user: employee }));
    assert.ok(Array.isArray(body.claims));
    assert.ok(body.claims.every(c => String(c.employeeId._id || c.employeeId) === String(employee._id)));
  });

  test('master data list clamps page and limit', async () => {
    const body = await json(await request('/api/projects?page=-4&limit=999999', { user: employee }));
    assert.equal(body.page, 1);
    assert.equal(body.limit, 1000);
  });

  test('leave list validates page and limit', async () => {
    assert.equal((await request('/api/leaves?page=0', { user: employee })).status, 400);
    assert.equal((await request('/api/leaves?limit=100000', { user: employee })).status, 400);
    assert.equal((await request('/api/leaves?page=1&limit=10', { user: employee })).status, 200);
  });

  test('timesheet list refuses ranges over 62 days and reversed ranges', async () => {
    assert.equal((await request('/api/timesheets?from=2026-01-01&to=2026-06-01', { user: employee })).status, 400);
    assert.equal((await request('/api/timesheets?from=2026-02-01&to=2026-01-01', { user: employee })).status, 400);
    assert.equal((await request('/api/timesheets?from[$gt]=a', { user: employee })).status, 400);
  });
});

// ---------------------------------------------------------------- large inputs and money
describe('large inputs and money', () => {
  test('a claim line description of 100,000 characters is refused', async () => {
    const response = await submitClaim(employee, claimData({ lineItems: [item({ description: 'q'.repeat(100000) })] }));
    assert.equal(response.status, 400, `answered ${response.status}`);
  });

  test('a claim whose total overflows to Infinity is refused, never stored', async () => {
    const response = await submitClaim(employee, claimData({ lineItems: [item({ amount: 1e308, gstTotal: 1e308, description: 'qa07 overflow claim' })] }));
    const body = await json(response);
    assert.equal(response.status, 400, `answered ${response.status} with grandTotal ${body?.grandTotal}`);
    const stored = await Claim.findOne({ 'lineItems.description': 'qa07 overflow claim' });
    assert.equal(stored, null, `stored grandTotal ${stored?.grandTotal}`);
  });

  test('a line dated in the future (2099) is refused', async () => {
    const response = await submitClaim(employee, claimData({ lineItems: [item({ date: '2099-01-01', description: 'qa07 future expense' })] }));
    assert.equal(response.status, 400, `answered ${response.status}`);
  });

  test('a profile name of 100,000 characters is refused', async () => {
    const response = await request('/api/auth/me/', { user: other, method: 'PATCH', body: { name: 'N'.repeat(100000) } });
    assert.equal(response.status, 400, `answered ${response.status}`);
    assert.equal((await User.findById(other._id)).name, other.name);
  });

  test('server-side totals ignore client totals and round money to paise', async () => {
    const response = await submitClaim(employee, claimData({ lineItems: [item({ amount: 0.1, gstTotal: 0.2 }), item({ amount: 10.005, gstTotal: 0, amountInINR: 999 })], grandTotal: 1, netPayable: 1 }));
    const body = await json(response);
    assert.equal(response.status, 201, JSON.stringify(body));
    assert.equal(body.lineItems[0].amountInINR, 0.3);
    assert.equal(body.lineItems[1].amountInINR, 10.01);
    assert.equal(body.grandTotal, 10.31);
  });

  test('USD lines are converted with the policy rate', async () => {
    const body = await json(await submitClaim(employee, claimData({ lineItems: [item({ currency: 'USD', amount: 10, gstTotal: 0 })] })));
    assert.equal(body.grandTotal, 800);
  });
});

// ---------------------------------------------------------------- stored dates
describe('dates in stored data', () => {
  test('claim line dates sent as YYYY-MM-DD are stored at UTC midnight of that day', async () => {
    const body = await json(await submitClaim(employee, claimData({ lineItems: [item({ date: '2026-03-31' })] })));
    const stored = await Claim.findById(body._id);
    assert.equal(stored.lineItems[0].date.toISOString(), '2026-03-31T00:00:00.000Z');
  });

  test('leave dates sent as YYYY-MM-DD keep their calendar day when read back', async () => {
    const created = await json(await request('/api/leaves', { user: employee, method: 'POST', body: { type: 'Planned Leave', startDate: '2027-01-01', endDate: '2027-01-02', reason: 'qa07 dates' } }));
    assert.equal(created.leave.startDate.slice(0, 10), '2027-01-01');
    assert.equal(created.leave.endDate.slice(0, 10), '2027-01-02');
    assert.equal(created.leave.durationInDays, 2);
    await Leave.deleteOne({ _id: created.leave._id });
  });

  test('timesheet dates are stored as the India calendar day string', async () => {
    const { istToday } = await import('../services/timesheetRules.js');
    const { default: Project } = await import('../models/Project.js');
    const { default: Activity } = await import('../models/Activity.js');
    const project = await Project.create({ name: 'qa07 project' });
    const activity = await Activity.create({ name: 'qa07 activity' });
    const response = await request('/api/timesheets', { user: employee, method: 'POST', body: { date: istToday(), projectId: String(project._id), activityId: String(activity._id), hours: 1, description: 'qa07 work' } });
    assert.equal(response.status, 201);
    const stored = await TimesheetEntry.findOne({ employeeId: employee._id });
    assert.equal(stored.date, istToday());
    await TimesheetEntry.deleteMany({ employeeId: employee._id });
  });
});

// ---------------------------------------------------------------- audit logs
describe('audit logs are written for changes', () => {
  const latest = (action, filter = {}) => AuditLog.findOne({ action, ...filter }).sort({ createdAt: -1 }).lean();

  test('claim create, update, finance approve, mark paid and delete are audited', async () => {
    const created = await json(await submitClaim(employee, claimData({ lineItems: [item({ description: 'qa07 audited claim' })] })));
    assert.ok(await latest('CREATE_CLAIM', { 'details.claimId': new mongoose.Types.ObjectId(created._id) }), 'CREATE_CLAIM');
    const update = await request(`/api/claims/${created._id}`, { user: employee, method: 'PATCH', body: { category: validCategories[0], lineItems: [item({ description: 'qa07 audited claim edited' })] } });
    assert.equal(update.status, 200, JSON.stringify(await json(update)));
    assert.ok(await latest('UPDATE_CLAIM', { 'details.claimId': new mongoose.Types.ObjectId(created._id) }), 'UPDATE_CLAIM');
    assert.equal((await request(`/api/claims/${created._id}/finance-approve`, { user: finance, method: 'POST', body: { action: 'approve' } })).status, 200);
    assert.ok(await latest('FINANCE_APPROVE', { userId: finance._id }), 'FINANCE_APPROVE');
    assert.equal((await request(`/api/claims/${created._id}/mark-paid`, { user: finance, method: 'POST', body: { channel: 'Cash', reference: 'qa07-ref' } })).status, 200);
    assert.ok(await latest('MARK_PAID', { userId: finance._id, 'details.reference': 'qa07-ref' }), 'MARK_PAID');
    const removable = await json(await submitClaim(employee));
    assert.equal((await request(`/api/claims/${removable._id}`, { user: employee, method: 'DELETE' })).status, 200);
    assert.ok(await latest('DELETE_CLAIM', { userId: employee._id }), 'DELETE_CLAIM');
  });

  test('leave create, approve and delete are audited', async () => {
    const created = await json(await request('/api/leaves', { user: employee, method: 'POST', body: { type: 'WFH', startDate: '2027-02-02', endDate: '2027-02-02', reason: 'qa07 audit' } }));
    assert.ok(await latest('LEAVE_CREATE', { 'details.leaveId': created.leave.leaveId }));
    // Two steps: the employee's manager first, then HR gives the final approval. Both are audited.
    assert.equal((await request(`/api/leaves/${created.leave._id}/approve`, { user: supervisor, method: 'POST', body: { action: 'approve' } })).status, 200);
    assert.ok(await latest('LEAVE_MANAGER_APPROVE', { 'details.leaveId': created.leave.leaveId }));
    assert.equal((await request(`/api/leaves/${created.leave._id}/approve`, { user: executive, method: 'POST', body: { action: 'approve' } })).status, 200);
    assert.ok(await latest('LEAVE_APPROVE', { 'details.leaveId': created.leave.leaveId }));
    const removable = await json(await request('/api/leaves', { user: employee, method: 'POST', body: { type: 'WFH', startDate: '2027-02-03', endDate: '2027-02-03', reason: 'qa07 audit' } }));
    assert.equal((await request(`/api/leaves/${removable.leave._id}`, { user: employee, method: 'DELETE' })).status, 200);
    assert.ok(await latest('LEAVE_DELETE', { 'details.leaveId': removable.leave.leaveId }));
    await Leave.deleteMany({ reason: 'qa07 audit' });
  });

  test('user create, update, deactivate and password reset by an admin are audited', async () => {
    const created = await json(await request('/api/users', { user: admin, method: 'POST', body: { name: 'QA07 Audit', email: 'qa07audit@example.test', role: 'employee', password: 'TestPassword123!' } }));
    assert.ok(created._id, JSON.stringify(created));
    assert.ok(await latest('CREATE_USER', { 'details.targetUserId': new mongoose.Types.ObjectId(created._id) }));
    assert.equal((await request(`/api/users/${created._id}`, { user: admin, method: 'PATCH', body: { name: 'QA07 Audit Two', email: 'qa07audit@example.test', role: 'employee' } })).status, 200);
    assert.ok(await latest('UPDATE_USER', { 'details.targetUserId': new mongoose.Types.ObjectId(created._id) }));
    assert.equal((await request(`/api/users/${created._id}/reset-password`, { user: admin, method: 'PATCH', body: { password: 'AnotherPass123!' } })).status, 200);
    assert.ok(await latest('RESET_PASSWORD', { 'details.targetUserId': new mongoose.Types.ObjectId(created._id) }));
    assert.equal((await request(`/api/users/${created._id}/deactivate`, { user: admin, method: 'PATCH' })).status, 200);
    assert.ok(await latest('DEACTIVATE_USER', { 'details.targetUserId': new mongoose.Types.ObjectId(created._id) }));
  });

  test('holiday create, update and delete (they change everyone\'s leave calendar) are audited', async () => {
    const created = await request('/api/holidays', { user: admin, method: 'POST', body: { name: 'qa07 Holiday', date: '2027-08-16' } });
    assert.equal(created.status, 201);
    const holiday = await json(created);
    assert.equal((await request(`/api/holidays/${holiday._id}`, { user: admin, method: 'PUT', body: { name: 'qa07 Holiday renamed' } })).status, 200);
    assert.equal((await request(`/api/holidays/${holiday._id}`, { user: admin, method: 'DELETE' })).status, 200);
    const trail = await AuditLog.find({ resource: { $in: ['HOLIDAY', 'Holiday', 'holiday'] } }).lean();
    assert.ok(trail.length >= 3, `holiday changes wrote ${trail.length} audit entries`);
  });

  test('audit entries never contain password hashes or raw passwords', async () => {
    const logs = JSON.stringify(await AuditLog.find().lean());
    assert.ok(!logs.includes('TestPassword123!'));
    assert.ok(!logs.includes('AnotherPass123!'));
    assert.ok(!/passwordHash/.test(logs));
  });
});

// ---------------------------------------------------------------- concurrency on state changes
describe('state changes under concurrency', () => {
  test('approving and rejecting the same leave at the same moment: exactly one decision wins', async () => {
    const created = await json(await request('/api/leaves', { user: employee, method: 'POST', body: { type: 'WFH', startDate: '2027-04-05', endDate: '2027-04-05', reason: 'qa07 race' } }));
    const id = created.leave._id;
    const [approve, reject] = await Promise.all([
      request(`/api/leaves/${id}/approve`, { user: supervisor, method: 'POST', body: { action: 'approve' } }),
      request(`/api/leaves/${id}/approve`, { user: supervisor, method: 'POST', body: { action: 'reject', rejectionReason: 'qa07' } })
    ]);
    const ok = [approve.status, reject.status].filter(s => s === 200).length;
    assert.equal(ok, 1, `approve=${approve.status} reject=${reject.status}: both decisions were accepted, the last write silently wins`);
    await Leave.deleteMany({ reason: 'qa07 race' });
  });

  test('two finance approvals of the same claim at once: one 200, one 409/400', async () => {
    const claim = await dbClaim(employee);
    const statuses = (await Promise.all([1, 2].map(() => request(`/api/claims/${claim._id}/finance-approve`, { user: finance, method: 'POST', body: { action: 'approve' } })))).map(r => r.status).sort();
    assert.equal(statuses[0], 200);
    assert.ok([400, 409].includes(statuses[1]), JSON.stringify(statuses));
  });
});

// ---------------------------------------------------------------- MCP tools inside the backend
describe('MCP tools (backend/mcp/tools)', () => {
  let rpcId = 0;
  async function mcp(user, method, params = {}) {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
    if (user) headers.Authorization = `Bearer ${await tokenFor(user)}`;
    const response = await fetch(`${base}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }) });
    const text = await response.text();
    let body = null;
    const dataLine = text.split('\n').find(line => line.startsWith('data: '));
    try { body = JSON.parse(dataLine ? dataLine.slice(6) : text); } catch { body = text; }
    return { status: response.status, headers: response.headers, body };
  }
  const call = async (user, name, args = {}) => (await mcp(user, 'tools/call', { name, arguments: args })).body.result;
  const text = result => result.content.map(c => c.text).join('\n');

  test('anonymous MCP calls get 401 with a resource_metadata pointer; GET is 405', async () => {
    const anonymous = await mcp(null, 'tools/list');
    assert.equal(anonymous.status, 401);
    assert.match(anonymous.headers.get('www-authenticate'), /resource_metadata=/);
    const get = await fetch(`${base}/mcp`);
    assert.equal(get.status, 405);
  });

  test('tools/list exposes the documented claim tools (timesheet tools may be added alongside)', async () => {
    const { status, body } = await mcp(employee, 'tools/list');
    assert.equal(status, 200, JSON.stringify(body));
    const names = body.result.tools.map(t => t.name).filter(n => !/timesheet|log_time|daily_status/.test(n)).sort();
    assert.deepEqual(names, ['finance_review_claim', 'get_claim_details', 'get_claim_stats', 'get_company_policy', 'get_current_user', 'list_claims', 'settle_claim_payment', 'submit_claim']);
  });

  test('get_current_user and get_company_policy describe the caller and the policy', async () => {
    assert.match(text(await call(employee, 'get_current_user')), /Roles: employee/);
    const policy = text(await call(employee, 'get_company_policy'));
    assert.match(policy, /Allowed Expense Categories/);
    assert.ok(policy.includes(validCategories[0]));
  });

  test('submit_claim creates a claim; get_claim_details finds it by its claim_YYYY_NNNNN reference', async () => {
    const result = await call(employee, 'submit_claim', { businessUnit: 'General', category: validCategories[0], lineItems: [{ date: '2026-02-02', subCategory: 'Supplies', description: 'qa07 MCP submitted claim', amount: 250, gstTotal: 45 }] });
    assert.ok(!result.isError, text(result));
    const reference = text(result).match(/Claim Reference: (claim_\d{4}_\d+)/)[1];
    const stored = await Claim.findOne({ claimId: reference });
    assert.equal(stored.grandTotal, 295);
    assert.equal(String(stored.employeeId), String(employee._id));
    const details = await call(employee, 'get_claim_details', { claimId: reference });
    assert.ok(!details.isError, text(details));
    assert.match(text(details), /qa07 MCP submitted claim/);
  });

  test('submit_claim with a receipt for a line that does not exist is a tool error and stores nothing', async () => {
    const before = await Claim.countDocuments();
    const result = await call(employee, 'submit_claim', { category: validCategories[0], lineItems: [{ date: '2026-02-02', subCategory: 'Supplies', description: 'qa07 MCP bad receipt', amount: 10 }], attachments: [{ fileName: 'r.pdf', mimeType: 'application/pdf', base64: Buffer.from('x').toString('base64'), lineItemIndex: 3 }] });
    assert.equal(result.isError, true);
    assert.equal(await Claim.countDocuments(), before);
  });

  test('list_claims for an employee shows only their own claims', async () => {
    await dbClaim(other);
    const listing = text(await call(employee, 'list_claims', { limit: 100 }));
    const ids = [...listing.matchAll(/DB ID: ([0-9a-f]{24})/g)].map(m => m[1]);
    assert.ok(ids.length > 0);
    const owners = await Claim.find({ _id: { $in: ids } }).distinct('employeeId');
    assert.deepEqual(owners.map(String), [String(employee._id)]);
  });

  test('an employee cannot read another employee\'s claim or approve claims through MCP', async () => {
    const foreign = await dbClaim(other);
    const details = await call(employee, 'get_claim_details', { claimId: foreign.claimId });
    assert.equal(details.isError, true);
    assert.doesNotMatch(text(details), /qa07 office supplies/);
    const review = await call(employee, 'finance_review_claim', { claimId: foreign.claimId, action: 'approve' });
    assert.equal(review.isError, true);
    assert.equal((await Claim.findById(foreign._id)).status, 'submitted');
  });

  test('MCP does not reveal whether a claim reference exists to someone who cannot see it', async () => {
    const foreign = await dbClaim(other);
    const existing = text(await call(employee, 'get_claim_details', { claimId: foreign.claimId }));
    const missing = text(await call(employee, 'get_claim_details', { claimId: 'claim_2026_99999' }));
    const normalize = s => s.replace(/claim_\d{4}_\d+/g, 'REF');
    assert.equal(normalize(existing), normalize(missing), `existing: "${existing}" vs missing: "${missing}"`);
  });

  test('finance can review and settle through MCP; the change is audited', async () => {
    const claim = await dbClaim(employee);
    const review = await call(finance, 'finance_review_claim', { claimId: claim.claimId, action: 'approve', notes: 'qa07 mcp' });
    assert.ok(!review.isError, text(review));
    assert.equal((await Claim.findById(claim._id)).status, 'finance_approved');
    const settle = await call(finance, 'settle_claim_payment', { claimId: claim.claimId, channel: 'Bank Transfer' });
    assert.ok(!settle.isError, text(settle));
    const stored = await Claim.findById(claim._id);
    assert.equal(stored.status, 'paid');
    assert.equal(stored.payment.channel, 'Bank Transfer');
    assert.ok(await AuditLog.findOne({ action: 'MARK_PAID', 'details.claimId': claim._id }));
  });

  test('rejecting through MCP without a reason is refused before any change', async () => {
    const claim = await dbClaim(employee);
    const result = await call(finance, 'finance_review_claim', { claimId: claim.claimId, action: 'reject' });
    assert.equal(result.isError, true);
    assert.equal((await Claim.findById(claim._id)).status, 'submitted');
  });

  test('get_claim_stats returns totals scoped to the caller', async () => {
    const own = text(await call(employee, 'get_claim_stats', { ownOnly: true }));
    const count = await Claim.countDocuments({ employeeId: employee._id });
    assert.match(own, new RegExp(`Total Claims: ${count}\\b`));
  });

  test('invalid tool arguments come back as an error, never a 500', async () => {
    const response = await mcp(employee, 'tools/call', { name: 'list_claims', arguments: { limit: 5000 } });
    assert.ok(response.status < 500);
    const failed = response.body.error || response.body.result?.isError;
    assert.ok(failed, JSON.stringify(response.body));
  });
});
