import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-tests-only-secret-not-for-deployment';
process.env.RATE_LIMIT_MAX_REQUESTS = '5000';
process.env.TIMESHEET_ENABLED = 'true';
delete process.env.RESEND_API_KEY;
delete process.env.RESEND_FROM;

const { app } = await import('../server.js');
const { generateAccessToken } = await import('../controllers/authController.js');
const { default: User } = await import('../models/User.js');
const { default: Leave } = await import('../models/Leave.js');
const { default: Claim } = await import('../models/Claim.js');
const { default: Project } = await import('../models/Project.js');
const { default: Activity } = await import('../models/Activity.js');
const { default: ErrorCode } = await import('../models/ErrorCode.js');
const { default: ErrorEvent } = await import('../models/ErrorEvent.js');
const { default: AuditLog } = await import('../models/AuditLog.js');
const { DEFAULT_CODES, classify, fillMessage, loadErrorCodes, seedErrorCodes } = await import('../services/errorCodes.js');

// Error codes (BRD 5.8): every refusal a person sees carries a code and plain-language wording that HR manages.

let database, server, base, u, project, activity;

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const make = async (name, roles, extra = {}) => {
    const user = new User({ _id: new mongoose.Types.ObjectId(), name, email: `${name.toLowerCase().replace(/\s/g, '')}@example.test`, roles, ...extra });
    user.createdBy = user._id;
    user.password = 'TestPassword123!';
    return user.save();
  };
  u = { ann: await make('Ann Team', ['employee']), hr: await make('Hana HR', ['hr']), admin: await make('Ada Admin', ['admin']), fin: await make('Fin Two', ['finance_manager']), old: await make('Old Exec', []) };
  project = await Project.create({ name: 'Alpha', active: true });
  activity = await Activity.create({ name: 'Build', active: true });
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

async function request(path, { user, method = 'GET', body } = {}) {
  const headers = {};
  if (user) headers.Authorization = `Bearer ${generateAccessToken(await User.findById(user._id))}`;
  if (body) headers['Content-Type'] = 'application/json';
  return fetch(`${base}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
}
const json = response => response.json();
const today = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const entry = (over = {}) => ({ date: today(), projectId: String(project._id), activityId: String(activity._id), hours: 2, description: 'Secret client work', ...over });
const message = code => DEFAULT_CODES.find(row => row.code === code).message;

test('the starting list has unique, well-formed codes', () => {
  const codes = DEFAULT_CODES.map(row => row.code);
  assert.equal(new Set(codes).size, codes.length);
  for (const code of codes) assert.match(code, /^[A-Z]{1,5}-\d{3}$/);
  assert.equal(fillMessage('Row {row}: {reason}. Nothing was saved.', { row: 3, reason: 'Hours must be a number.' }), 'Row 3: Hours must be a number. Nothing was saved.');
  assert.equal(classify(403, { error: 'Insufficient permissions' }, { originalUrl: '/api/users' }), 'AUTH-004');
  assert.equal(classify(500, { error: 'Failed to fetch' }, { originalUrl: '/api/users' }), null, 'a server fault is not a refusal');
});

test('sign-in and access refusals carry AUTH codes', async () => {
  const bad = await request('/api/auth/token/', { method: 'POST', body: { email: u.ann.email, password: 'Wrong-Password-1' } });
  assert.equal(bad.status, 401);
  const wrong = await json(bad);
  assert.equal(wrong.errorCode, 'AUTH-001');
  assert.equal(wrong.error, message('AUTH-001'));

  const retired = await request('/api/users', { user: u.old });
  assert.equal(retired.status, 403);
  assert.equal((await json(retired)).errorCode, 'AUTH-002');

  const noAccess = await request('/api/users', { user: u.ann });
  assert.equal(noAccess.status, 403);
  const body = await json(noAccess);
  assert.equal(body.errorCode, 'AUTH-004');
  assert.equal(body.error, 'You do not have access to this.');
});

test('timesheet refusals carry TS codes and keep the specific reason', async () => {
  const send = (over, id) => request(id ? `/api/timesheets/${id}` : '/api/timesheets', { user: u.ann, method: id ? 'PATCH' : 'POST', body: id ? over : entry(over) });
  const over = await send({ hours: 25 });
  assert.equal(over.status, 400);
  assert.equal((await json(over)).errorCode, 'TS-001');

  const future = await send({ date: new Date(Date.now() + 5.5 * 3600 * 1000 + 3 * 86400000).toISOString().slice(0, 10) });
  const futureBody = await json(future);
  assert.equal(futureBody.errorCode, 'TS-002');
  assert.equal(futureBody.error, message('TS-002'));

  const unknown = await send({ projectId: String(new mongoose.Types.ObjectId()) });
  assert.equal((await json(unknown)).errorCode, 'TS-003');

  const first = await json(await send({ hours: 3, taskRef: 'T-1' }));
  const again = await send({ hours: 1, taskRef: 'T-1' });
  assert.equal(again.status, 409);
  assert.equal((await json(again)).errorCode, 'TS-006');

  const stale = await send({ version: 99, hours: 1 }, first.entry._id);
  assert.equal(stale.status, 409);
  const staleBody = await json(stale);
  assert.equal(staleBody.errorCode, 'TS-004');
  assert.equal(staleBody.code, 'VERSION_CONFLICT', 'the old machine-readable code is still there');
  assert.ok(staleBody.current, 'and so is the current entry');

  process.env.TIMESHEET_EDIT_WINDOW_DAYS = '7'; // the edit window is off unless a limit is set
  try {
    const old = await send({ date: '2020-02-10' });
    assert.equal(old.status, 400);
    const oldBody = await json(old);
    assert.equal(oldBody.errorCode, 'TS-007');
    assert.match(oldBody.reason, /last 7 days/, 'the specific window is kept beside the managed message');
  } finally { delete process.env.TIMESHEET_EDIT_WINDOW_DAYS; }
});

test('an uploaded sheet with a wrong row names the row (TS-005) and saves nothing', async () => {
  const response = await request('/api/timesheets/sheet', { user: u.ann, method: 'POST', body: { rows: [{ date: today(), project: 'Nope', activity: 'Build', hours: 2, description: 'Hidden work' }] } });
  assert.equal(response.status, 422);
  const body = await json(response);
  assert.equal(body.errorCode, 'TS-005');
  assert.match(body.error, /^Row 1: .+ Nothing was saved\.$/);
  assert.ok(body.errors.length >= 1, 'the full list of wrong rows is still sent');
  assert.doesNotMatch(JSON.stringify(body.error), /Hidden work/, 'work descriptions are never in the message');
});

test('leave, claim and people refusals carry LV, CLM and USR codes', async () => {
  const leave = await Leave.collection.insertOne({ employeeId: u.admin._id, createdBy: u.admin._id, type: 'Planned Leave', startDate: new Date('2026-12-28'), endDate: new Date('2026-12-29'), duration: 2, reason: 'Private', status: 'submitted', createdAt: new Date(), updatedAt: new Date(), approval: {} });
  const own = await request(`/api/leaves/${leave.insertedId}/approve`, { user: u.admin, method: 'POST', body: { action: 'approve' } });
  assert.equal(own.status, 403);
  assert.equal((await json(own)).errorCode, 'LV-002');

  const decided = await request(`/api/leaves/${leave.insertedId}/approve`, { user: hr(), method: 'POST', body: { action: 'approve', notes: 'ok' } });
  assert.equal(decided.status, 200);
  const twice = await request(`/api/leaves/${leave.insertedId}/approve`, { user: hr(), method: 'POST', body: { action: 'approve', notes: 'ok' } });
  assert.equal(twice.status, 409);
  assert.equal((await json(twice)).errorCode, 'LV-001');

  const claim = await Claim.collection.insertOne({ claimId: 'claim_err_1', employeeId: u.fin._id, createdBy: u.fin._id, status: 'submitted', businessUnit: 'TYN', category: 'Travel', grandTotal: 100, lineItems: [], createdAt: new Date(), updatedAt: new Date() });
  const mine = await request(`/api/claims/${claim.insertedId}/finance-approve`, { user: u.fin, method: 'POST', body: { action: 'approve' } });
  assert.equal(mine.status, 403);
  assert.equal((await json(mine)).errorCode, 'CLM-001');

  const dup = await request('/api/users', { user: u.admin, method: 'POST', body: { name: 'Another Ann', email: u.ann.email, password: 'TestPassword123!', roles: ['employee'], department: 'Ops' } });
  assert.ok([400, 409].includes(dup.status));
  assert.equal((await json(dup)).errorCode, 'USR-001');
});
function hr() { return u.hr; }

test('only admin manages error codes; HR is refused; the list shows the starting codes and last week\'s counts', async () => {
  assert.equal((await request('/api/error-codes', { user: u.ann })).status, 403);
  assert.equal((await request('/api/error-codes', { user: u.hr })).status, 403, 'HR does not manage error codes');
  const listed = await request('/api/error-codes', { user: u.admin });
  assert.equal(listed.status, 200);
  const { items, areas, placeholders } = await json(listed);
  assert.equal(items.length, DEFAULT_CODES.length);
  assert.ok(areas.includes('Timesheet') && areas.includes('Queue'));
  assert.deepEqual(placeholders, ['row', 'reason']);
  assert.ok(items.find(row => row.code === 'TS-001').last7Days >= 1, 'errors caused in the last 7 days are counted');
  assert.equal(items.find(row => row.code === 'AUTH-003').active, false, 'AUTH-003 is retired');
  assert.equal((await request('/api/error-codes?active=false', { user: u.admin })).status, 200);
  const found = await json(await request('/api/error-codes?q=24%20hours', { user: u.admin }));
  assert.deepEqual(found.items.map(row => row.code), ['TS-001']);
});

test('Admin changes the wording and the new wording appears; the code does not change (A21)', async () => {
  const edit = await request('/api/error-codes/TS-001', { user: u.admin, method: 'PUT', body: { message: 'You can log at most 24 hours in one day.', helpText: 'Lower the hours on that day first.' } });
  assert.equal(edit.status, 200);
  const refused = await request('/api/timesheets', { user: u.ann, method: 'POST', body: entry({ hours: 25 }) });
  const body = await json(refused);
  assert.equal(body.errorCode, 'TS-001');
  assert.equal(body.error, 'You can log at most 24 hours in one day.');
  assert.equal(body.help, 'Lower the hours on that day first.');
  const trail = await AuditLog.findOne({ action: 'UPDATE_ERROR_CODE', 'details.code': 'TS-001' }).lean();
  assert.deepEqual(trail.details.changed.sort(), ['helpText', 'message']);
  assert.ok(!JSON.stringify(trail).includes('at most 24 hours'), 'the trail records what changed, not the wording');
});

test('a code keeps its meaning: its name, area and purpose cannot be changed, and bad wording is refused', async () => {
  for (const body of [{ code: 'TS-099' }, { area: 'Other' }, { title: 'Something else' }]) {
    assert.equal((await request('/api/error-codes/TS-001', { user: u.admin, method: 'PUT', body })).status, 400, JSON.stringify(body));
  }
  assert.equal((await request('/api/error-codes/TS-001', { user: u.admin, method: 'PUT', body: { message: 'Row {work}: gone' } })).status, 400, 'unknown placeholder');
  assert.equal((await request('/api/error-codes/TS-001', { user: u.admin, method: 'PUT', body: { message: 'ab' } })).status, 400, 'too short');
  assert.equal((await request('/api/error-codes/TS-001', { user: u.admin, method: 'PUT', body: {} })).status, 400);
  assert.equal((await request('/api/error-codes/ZZ-999', { user: u.admin, method: 'PUT', body: { active: true } })).status, 404);
});

test('Admin adds a code and retires one; a retired code is not used for new errors but stays on old events', async () => {
  const add = await request('/api/error-codes', { user: u.admin, method: 'POST', body: { code: 'ts-050', area: 'Timesheet', title: 'A custom case', message: 'Custom wording for a custom case.' } });
  assert.equal(add.status, 201);
  assert.equal((await json(add)).item.code, 'TS-050');
  assert.equal((await request('/api/error-codes', { user: u.admin, method: 'POST', body: { code: 'TS-050', area: 'Timesheet', title: 'Again', message: 'Again and again.' } })).status, 409);
  assert.equal((await request('/api/error-codes', { user: u.admin, method: 'POST', body: { code: 'bad code', area: 'Timesheet', title: 'Nope', message: 'Nope nope.' } })).status, 400);

  const before = await ErrorEvent.countDocuments({ code: 'TS-002' });
  assert.ok(before >= 1);
  assert.equal((await request('/api/error-codes/TS-002', { user: u.admin, method: 'PUT', body: { active: false } })).status, 200);
  const future = await request('/api/timesheets', { user: u.ann, method: 'POST', body: entry({ date: new Date(Date.now() + 5.5 * 3600 * 1000 + 3 * 86400000).toISOString().slice(0, 10) }) });
  const body = await json(future);
  assert.equal(body.errorCode, undefined, 'a retired code is no longer shown');
  assert.match(body.error, /Future/);
  assert.equal(await ErrorEvent.countDocuments({ code: 'TS-002' }), before, 'and no new event is recorded for it');
  assert.equal((await request('/api/error-codes/TS-002', { user: u.admin, method: 'PUT', body: { active: true } })).status, 200);
  assert.equal(await ErrorCode.countDocuments({ code: 'TS-002' }), 1, 'retiring never deletes the code');
});

test('Admin sees the errors by code, person and date, and the weekly counts', async () => {
  const all = await json(await request('/api/error-codes/events?limit=100', { user: u.admin }));
  assert.ok(all.pagination.total >= 5);
  const sample = all.items.find(event => event.person);
  assert.ok(sample.person.name && sample.method && sample.path && sample.createdAt);
  assert.ok(all.items.every(event => !('description' in event)), 'no free text is kept');

  const one = await json(await request('/api/error-codes/events?code=ts-001', { user: u.admin }));
  assert.ok(one.items.length >= 1 && one.items.every(event => event.code === 'TS-001'));
  const person = await json(await request('/api/error-codes/events?person=ann%20team', { user: u.admin }));
  assert.ok(person.items.length >= 1 && person.items.every(event => event.person?.name === 'Ann Team'));
  const nobody = await json(await request('/api/error-codes/events?person=nobody-at-all', { user: u.admin }));
  assert.equal(nobody.items.length, 0);
  const day = today();
  const dated = await json(await request(`/api/error-codes/events?from=${day}&to=${day}`, { user: u.admin }));
  assert.ok(dated.pagination.total >= 1);
  const empty = await json(await request('/api/error-codes/events?from=2020-01-01&to=2020-01-02', { user: u.admin }));
  assert.equal(empty.pagination.total, 0);
  assert.equal((await request('/api/error-codes/events?from=yesterday', { user: u.admin })).status, 400);
  assert.equal((await request('/api/error-codes/events?userId=nope', { user: u.admin })).status, 400);

  const weekly = await json(await request('/api/error-codes/weekly?weeks=4', { user: u.admin }));
  assert.equal(weekly.weeks.length, 1);
  assert.match(weekly.weeks[0], /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(new Date(`${weekly.weeks[0]}T00:00:00Z`).getUTCDay(), 1, 'weeks start on Monday');
  assert.ok(weekly.items.find(row => row.code === 'TS-001').count >= 1);
  assert.equal((await request('/api/error-codes/weekly', { user: u.ann })).status, 403);
});

test('seeding is safe to run twice at once and never overwrites wording HR changed', async () => {
  await ErrorCode.deleteMany({});
  await Promise.all([seedErrorCodes(), seedErrorCodes(), seedErrorCodes()]);
  assert.equal(await ErrorCode.countDocuments(), DEFAULT_CODES.length, 'one row per code, no duplicates');
  await ErrorCode.updateOne({ code: 'TS-004' }, { message: 'HR wording stays.' });
  await seedErrorCodes();
  assert.equal((await ErrorCode.findOne({ code: 'TS-004' })).message, 'HR wording stays.');
  assert.equal((await ErrorCode.findOne({ code: 'AUTH-003' })).active, false, 'the retired code is seeded as retired');
});

test('without database rows the built-in wording still applies', async () => {
  await ErrorCode.deleteMany({});
  await loadErrorCodes();
  const refused = await request('/api/timesheets', { user: u.ann, method: 'POST', body: entry({ hours: 25 }) });
  assert.equal((await json(refused)).error, message('TS-001'));
});
