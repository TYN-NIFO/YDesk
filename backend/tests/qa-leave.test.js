// QA regression suite (qa03-leave): leave, WFH, OD, permission, flexi, business trip, holidays.
// Every test asserts the behaviour the product should have. A failing test is evidence of a defect.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';

// Production (Render) runs in UTC; mirror it so server-timezone bugs show up on any machine.
process.env.TZ = 'UTC';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-tests-only-secret-not-for-deployment';
process.env.RATE_LIMIT_MAX_REQUESTS = '5000';
delete process.env.RESEND_API_KEY;
delete process.env.RESEND_FROM;

const { app } = await import('../server.js');
const { generateAccessToken } = await import('../controllers/authController.js');
const { default: User } = await import('../models/User.js');
const { default: Leave } = await import('../models/Leave.js');
const { default: Holiday } = await import('../models/Holiday.js');
const { default: AuditLog } = await import('../models/AuditLog.js');

let database, server, base;
const users = {};
let counter = 0;

const makeUser = async (role, name = `qa03-${role}-${++counter}`) => {
  const user = new User({ _id: new mongoose.Types.ObjectId(), name, email: `${name}@example.test`, role, department: 'QA' });
  user.createdBy = user._id;
  user.password = 'TestPassword123!';
  return user.save();
};

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  for (const role of ['employee', 'manager', 'admin', 'finance_manager', 'hr']) users[role] = await makeUser(role);
  users.other = await makeUser('employee');
  users.executive2 = await makeUser('hr');
  users.executive = users.hr; users.supervisor = users.manager; // old role names: HR does what executives did, Manager is the renamed Supervisor
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

const tokens = new Map();
async function request(path, { user, method = 'GET', body } = {}) {
  const headers = {};
  if (user) {
    if (!tokens.has(String(user._id))) tokens.set(String(user._id), generateAccessToken(await User.findById(user._id)));
    headers.Authorization = `Bearer ${tokens.get(String(user._id))}`;
  }
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${base}${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  return { status: response.status, data };
}

const create = (user, body) => request('/api/leaves', { user, method: 'POST', body });
const decide = (user, id, action, extra = {}) => request(`/api/leaves/${id}/approve`, { user, method: 'POST', body: { action, ...extra } });
async function approved(user, body) {
  const created = await create(user, body);
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const result = await decide(users.executive, created.data.leave._id, 'approve');
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return result.data.leave;
}
const istToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const summary = async (user, year) => (await request(`/api/leaves?year=${year}`, { user })).data.yearSummary;

// ---------------------------------------------------------------- create
describe('create leave request', () => {
  test('employee creates a single-day WFH request that awaits approval', async () => {
    const res = await create(users.employee, { type: 'WFH', startDate: '2026-03-10', endDate: '2026-03-10', reason: 'qa03-leave plumber visit' });
    assert.equal(res.status, 201);
    assert.equal(res.data.leave.status, 'submitted');
    assert.equal(res.data.leave.durationInDays, 1);
    assert.equal(res.data.leave.isFullDay, true);
    assert.equal(res.data.leave.hours, null);
    assert.match(res.data.leave.leaveId, /^leave_\d{4}_\d{5}$/);
    assert.equal(res.data.leave.employeeId.email, users.employee.email);
    const log = await AuditLog.findOne({ action: 'LEAVE_CREATE', 'details.leaveId': res.data.leave.leaveId });
    assert.ok(log, 'creation is audited');
  });

  test('every request type can be created', async () => {
    const user = await makeUser('employee');
    const types = ['Business Trip', 'WFH', 'Planned Leave', 'Unplanned Leave', 'OD', 'Permission', 'Flexi'];
    for (const [index, type] of types.entries()) {
      const day = `2026-04-${String(index + 1).padStart(2, '0')}`;
      const res = await create(user, { type, startDate: day, endDate: day, ...(type === 'Permission' ? { hours: 2 } : {}) });
      assert.equal(res.status, 201, `${type}: ${JSON.stringify(res.data)}`);
      assert.equal(res.data.leave.type, type);
    }
  });

  test('leave IDs are unique across concurrent submissions', async () => {
    const user = await makeUser('employee');
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => create(user, { type: 'OD', startDate: `2026-05-${String(i + 4).padStart(2, '0')}`, endDate: `2026-05-${String(i + 4).padStart(2, '0')}` })));
    assert.ok(results.every(r => r.status === 201));
    assert.equal(new Set(results.map(r => r.data.leave.leaveId)).size, 8);
  });

  test('an HR request is not approved automatically: another approver decides it', async () => {
    const res = await create(users.executive, { type: 'Planned Leave', startDate: '2026-06-01', endDate: '2026-06-02' });
    assert.equal(res.status, 201);
    assert.equal(res.data.leave.status, 'submitted');
  });

  test('an unauthenticated caller cannot create or list requests', async () => {
    assert.equal((await create(undefined, { type: 'WFH', startDate: '2026-03-10', endDate: '2026-03-10' })).status, 401);
    assert.equal((await request('/api/leaves')).status, 401);
    assert.equal((await request('/api/leaves/by-date-range?startDate=2026-03-01&endDate=2026-03-31')).status, 401);
    assert.equal((await request('/api/holidays')).status, 401);
  });

  test('invalid input is rejected with 400 and nothing is stored', async () => {
    const user = await makeUser('employee');
    const cases = [
      { startDate: '2026-03-10', endDate: '2026-03-10' },
      { type: 'Sabbatical', startDate: '2026-03-10', endDate: '2026-03-10' },
      { type: 'WFH', endDate: '2026-03-10' },
      { type: 'WFH', startDate: '2026-03-10' },
      { type: 'WFH', startDate: 'yesterday', endDate: '2026-03-10' },
      { type: 'WFH', startDate: '2026-03-12', endDate: '2026-03-10' },
      { type: 'WFH', startDate: '2026-03-10', endDate: '2026-03-10', reason: 'x'.repeat(501) },
      { type: 'Permission', startDate: '2026-03-10', endDate: '2026-03-10' },
      { type: 'Permission', startDate: '2026-03-10', endDate: '2026-03-10', hours: 0 },
      { type: 'Permission', startDate: '2026-03-10', endDate: '2026-03-10', hours: 25 },
      { type: 'Permission', startDate: '2026-03-10', endDate: '2026-03-10', hours: 'abc' },
      { type: 'Permission', startDate: '2026-03-10', endDate: '2026-03-10', hours: 0.25 }
    ];
    for (const body of cases) {
      const res = await create(user, body);
      assert.equal(res.status, 400, `${JSON.stringify(body).slice(0, 120)} -> ${res.status}`);
    }
    assert.equal(await Leave.countDocuments({ employeeId: user._id }), 0);
  });

  test('a reason of exactly 500 characters is accepted', async () => {
    const res = await create(users.employee, { type: 'WFH', startDate: '2026-03-11', endDate: '2026-03-11', reason: 'y'.repeat(500) });
    assert.equal(res.status, 201);
  });

  test('a half-hour permission (0.5 hours, the form minimum) is accepted', async () => {
    const res = await create(users.employee, { type: 'Permission', startDate: '2026-03-12', endDate: '2026-03-12', hours: 0.5 });
    assert.equal(res.status, 201);
    assert.equal(res.data.leave.hours, 0.5);
    assert.equal(res.data.leave.isFullDay, false);
    assert.equal(res.data.leave.durationInDays, 0.5 / 8);
  });

  test('hours sent with a non-Permission type are ignored', async () => {
    const res = await create(users.employee, { type: 'WFH', startDate: '2026-03-13', endDate: '2026-03-13', hours: 4 });
    assert.equal(res.status, 201);
    assert.equal(res.data.leave.hours, null);
  });

  test('an impossible calendar date (30 February) is rejected, not rolled into March', async () => {
    const user = await makeUser('employee');
    const res = await create(user, { type: 'Planned Leave', startDate: '2026-02-30', endDate: '2026-02-30' });
    assert.equal(res.status, 400, `stored as ${res.data?.leave?.startDate}`);
  });

  test('a half-day request can be created and counts as 0.5 day', async () => {
    const user = await makeUser('employee');
    const res = await create(user, { type: 'Planned Leave', startDate: '2026-03-16', endDate: '2026-03-16', isFullDay: false });
    assert.equal(res.status, 201);
    assert.equal(res.data.leave.isFullDay, false, 'isFullDay from the request is ignored on create');
    assert.equal(res.data.leave.durationInDays, 0.5);
  });

  test('a second full-day request that overlaps an existing one is refused', async () => {
    const user = await makeUser('employee');
    const first = await create(user, { type: 'Planned Leave', startDate: '2026-07-06', endDate: '2026-07-08' });
    assert.equal(first.status, 201);
    const duplicate = await create(user, { type: 'Planned Leave', startDate: '2026-07-07', endDate: '2026-07-07' });
    assert.ok([400, 409].includes(duplicate.status), `overlapping request accepted with ${duplicate.status}`);
  });

  test('another employee may take the same days off (overlap is per person)', async () => {
    const a = await makeUser('employee');
    const b = await makeUser('employee');
    assert.equal((await create(a, { type: 'Planned Leave', startDate: '2026-07-13', endDate: '2026-07-13' })).status, 201);
    assert.equal((await create(b, { type: 'Planned Leave', startDate: '2026-07-13', endDate: '2026-07-13' })).status, 201);
  });

  test('a rejected request does not block a new request for the same day', async () => {
    const user = await makeUser('employee');
    const first = await create(user, { type: 'WFH', startDate: '2026-07-20', endDate: '2026-07-20' });
    assert.equal((await decide(users.executive, first.data.leave._id, 'reject', { rejectionReason: 'qa03-leave' })).status, 200);
    assert.equal((await create(user, { type: 'WFH', startDate: '2026-07-20', endDate: '2026-07-20' })).status, 201);
  });

  test('a Permission (hours) request is limited to a single day', async () => {
    const user = await makeUser('employee');
    const res = await create(user, { type: 'Permission', startDate: '2026-03-16', endDate: '2026-03-20', hours: 2 });
    assert.equal(res.status, 400, 'a 5-day range with 2 hours is accepted and counted as 0.25 day');
  });
});

// ---------------------------------------------------------------- edit
// The edit form always sends the whole request (type, both dates, hours, reason, timezone).
const formBody = (leave, changes = {}) => {
  const day = value => new Date(value).toISOString().slice(0, 10);
  const merged = { type: leave.type, startDate: day(leave.startDate), endDate: day(leave.endDate), hours: leave.hours ?? '', reason: leave.reason || '', timezone: 'Asia/Kolkata', ...changes };
  return { ...merged, hours: merged.type === 'Permission' ? Number(merged.hours) : null };
};
const edit = (user, leave, changes) => request(`/api/leaves/${leave._id}`, { user, method: 'PUT', body: formBody(leave, changes) });

describe('edit leave request', () => {
  test('owner can edit a pending request from the form', async () => {
    const user = await makeUser('employee');
    const created = (await create(user, { type: 'WFH', startDate: '2026-08-03', endDate: '2026-08-03' })).data.leave;
    const res = await edit(user, created, { type: 'Planned Leave', endDate: '2026-08-05', reason: 'qa03-leave updated' });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.leave.type, 'Planned Leave');
    assert.equal(res.data.leave.durationInDays, 3);
    assert.equal(res.data.leave.reason, 'qa03-leave updated');
    assert.ok(await AuditLog.findOne({ action: 'LEAVE_UPDATE', 'details.leaveId': created.leaveId }));
  });

  test('the API accepts a partial edit (only the reason)', async () => {
    const user = await makeUser('employee');
    const created = (await create(user, { type: 'WFH', startDate: '2026-08-06', endDate: '2026-08-06' })).data.leave;
    const res = await request(`/api/leaves/${created._id}`, { user, method: 'PUT', body: { reason: 'qa03-leave only reason' } });
    assert.equal(res.status, 200, JSON.stringify(res.data));
  });

  test('nobody else can edit a request, not even an executive', async () => {
    const created = (await create(users.employee, { type: 'WFH', startDate: '2026-08-04', endDate: '2026-08-04' })).data.leave;
    for (const actor of [users.other, users.supervisor, users.admin, users.finance_manager, users.executive]) {
      const res = await edit(actor, created, { reason: 'hijack' });
      assert.equal(res.status, 403, actor.role);
    }
    assert.equal((await Leave.findById(created._id)).reason, '');
  });

  test('approved and rejected requests cannot be edited', async () => {
    const user = await makeUser('employee');
    const a = await approved(user, { type: 'WFH', startDate: '2026-08-10', endDate: '2026-08-10' });
    assert.equal((await edit(user, a, { endDate: '2026-08-20' })).status, 403);
    const r = (await create(user, { type: 'WFH', startDate: '2026-08-11', endDate: '2026-08-11' })).data.leave;
    await decide(users.executive, r._id, 'reject', { rejectionReason: 'qa03-leave' });
    assert.equal((await edit(user, r, { reason: 'x' })).status, 403);
  });

  test('moving the end date before the start date is a 400, not a server error', async () => {
    const user = await makeUser('employee');
    const created = (await create(user, { type: 'WFH', startDate: '2026-08-12', endDate: '2026-08-13' })).data.leave;
    const res = await edit(user, created, { endDate: '2026-08-01' });
    assert.equal(res.status, 400, JSON.stringify(res.data));
    assert.equal(new Date((await Leave.findById(created._id)).endDate).toISOString().slice(0, 10), '2026-08-13');
  });

  test('changing the hours of a Permission request without repeating the type keeps it valid', async () => {
    const user = await makeUser('employee');
    const created = (await create(user, { type: 'Permission', startDate: '2026-08-14', endDate: '2026-08-14', hours: 2 })).data.leave;
    const res = await request(`/api/leaves/${created._id}`, { user, method: 'PUT', body: { startDate: '2026-08-14', endDate: '2026-08-14', hours: 3 } });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.leave.hours, 3);
  });

  test('changing a Permission request to WFH without sending hours clears the hours', async () => {
    const user = await makeUser('employee');
    const created = (await create(user, { type: 'Permission', startDate: '2026-08-17', endDate: '2026-08-17', hours: 2 })).data.leave;
    const res = await request(`/api/leaves/${created._id}`, { user, method: 'PUT', body: { type: 'WFH', startDate: '2026-08-17', endDate: '2026-08-17' } });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.leave.hours, null);
    assert.equal(res.data.leave.isFullDay, true);
  });

  test('changing WFH to Permission from the form stores hours and hour-based duration', async () => {
    const user = await makeUser('employee');
    const created = (await create(user, { type: 'WFH', startDate: '2026-08-18', endDate: '2026-08-18' })).data.leave;
    const res = await edit(user, created, { type: 'Permission', hours: 4 });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.leave.isFullDay, false);
    assert.equal(res.data.leave.durationInDays, 0.5);
  });

  test('changing Permission back to WFH from the form restores a full day', async () => {
    const user = await makeUser('employee');
    const created = (await create(user, { type: 'Permission', startDate: '2026-08-24', endDate: '2026-08-24', hours: 3 })).data.leave;
    const res = await edit(user, created, { type: 'WFH' });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.leave.hours, null);
    assert.equal(res.data.leave.isFullDay, true);
    assert.equal(res.data.leave.durationInDays, 1);
  });

  test('a half-day set on edit survives a later edit of the reason from the form', async () => {
    const user = await makeUser('employee');
    const created = (await create(user, { type: 'Planned Leave', startDate: '2026-08-19', endDate: '2026-08-19' })).data.leave;
    let res = await request(`/api/leaves/${created._id}`, { user, method: 'PUT', body: { ...formBody(created), isFullDay: false } });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.leave.durationInDays, 0.5);
    res = await edit(user, res.data.leave, { reason: 'qa03-leave morning only' });
    assert.equal(res.status, 200);
    assert.equal(res.data.leave.isFullDay, false);
    assert.equal(res.data.leave.durationInDays, 0.5);
  });

  test('an unknown or malformed id gives 404/400, not 500', async () => {
    const body = { type: 'WFH', startDate: '2026-08-20', endDate: '2026-08-20', hours: null, reason: 'x' };
    assert.equal((await request(`/api/leaves/${new mongoose.Types.ObjectId()}`, { user: users.employee, method: 'PUT', body })).status, 404);
    const malformed = await request('/api/leaves/not-an-id', { user: users.employee, method: 'PUT', body });
    assert.ok([400, 404].includes(malformed.status), `got ${malformed.status}`);
  });

  test('editing to an invalid type is refused', async () => {
    const user = await makeUser('employee');
    const created = (await create(user, { type: 'WFH', startDate: '2026-08-21', endDate: '2026-08-21' })).data.leave;
    assert.equal((await edit(user, created, { type: 'Holiday' })).status, 400);
  });
});

// ---------------------------------------------------------------- delete
describe('delete leave request', () => {
  test('owner can withdraw a pending request and it is audited', async () => {
    const user = await makeUser('employee');
    const created = await create(user, { type: 'Flexi', startDate: '2026-09-01', endDate: '2026-09-01' });
    const res = await request(`/api/leaves/${created.data.leave._id}`, { user, method: 'DELETE' });
    assert.equal(res.status, 200);
    assert.equal(await Leave.findById(created.data.leave._id), null);
    assert.ok(await AuditLog.findOne({ action: 'LEAVE_DELETE', 'details.leaveId': created.data.leave.leaveId }));
    assert.equal((await request(`/api/leaves/${created.data.leave._id}`, { user, method: 'DELETE' })).status, 404);
  });

  test('others cannot delete, and decided requests cannot be deleted', async () => {
    const user = await makeUser('employee');
    const created = await create(user, { type: 'Flexi', startDate: '2026-09-02', endDate: '2026-09-02' });
    for (const actor of [users.other, users.executive, users.admin]) {
      assert.equal((await request(`/api/leaves/${created.data.leave._id}`, { user: actor, method: 'DELETE' })).status, 403, actor.role);
    }
    const a = await approved(user, { type: 'Flexi', startDate: '2026-09-03', endDate: '2026-09-03' });
    assert.equal((await request(`/api/leaves/${a._id}`, { user, method: 'DELETE' })).status, 403);
    assert.ok(await Leave.findById(a._id));
  });

  test('a malformed id gives 400/404, not 500', async () => {
    const res = await request('/api/leaves/12345', { user: users.employee, method: 'DELETE' });
    assert.ok([400, 404].includes(res.status), `got ${res.status}`);
  });
});

// ---------------------------------------------------------------- approve / reject
describe('approve and reject', () => {
  test('only approvers (manager, HR, admin) decide or list pending; only admins see analytics and bulk upload', async () => {
    const created = await create(users.employee, { type: 'OD', startDate: '2026-09-07', endDate: '2026-09-07' });
    for (const role of ['employee', 'finance_manager']) {
      assert.equal((await decide(users[role], created.data.leave._id, 'approve')).status, 403, role);
      assert.equal((await request('/api/leaves/pending', { user: users[role] })).status, 403, role);
    }
    for (const role of ['employee', 'manager', 'hr', 'finance_manager']) {
      assert.equal((await request('/api/leaves/analytics', { user: users[role] })).status, 403, role);
      assert.equal((await request('/api/leaves/bulk', { user: users[role], method: 'POST', body: { leaves: [] } })).status, 403, role);
    }
    assert.equal((await Leave.findById(created.data.leave._id)).status, 'submitted');
  });

  test('executive approves a request, approval is recorded and audited', async () => {
    const created = await create(users.employee, { type: 'OD', startDate: '2026-09-08', endDate: '2026-09-08' });
    const res = await decide(users.executive, created.data.leave._id, 'approve', { notes: 'qa03-leave ok' });
    assert.equal(res.status, 200);
    assert.equal(res.data.leave.status, 'approved');
    assert.equal(res.data.leave.approval.notes, 'qa03-leave ok');
    assert.equal(String(res.data.leave.approval.approvedBy), String(users.executive._id));
    assert.ok(res.data.leave.approval.approvedAt);
    assert.ok(await AuditLog.findOne({ action: 'LEAVE_APPROVE', 'details.leaveId': created.data.leave.leaveId }));
  });

  test('executive rejects a request with a reason that is stored', async () => {
    const created = await create(users.employee, { type: 'OD', startDate: '2026-09-09', endDate: '2026-09-09' });
    const res = await decide(users.executive, created.data.leave._id, 'reject', { rejectionReason: 'qa03-leave clash with release' });
    assert.equal(res.status, 200);
    assert.equal(res.data.leave.status, 'rejected');
    assert.equal(res.data.leave.approval.rejectionReason, 'qa03-leave clash with release');
  });

  test('a decided request cannot be decided again', async () => {
    const created = await create(users.employee, { type: 'OD', startDate: '2026-09-10', endDate: '2026-09-10' });
    await decide(users.executive, created.data.leave._id, 'approve');
    const again = await decide(users.executive2, created.data.leave._id, 'reject', { rejectionReason: 'x' });
    assert.ok([400, 403, 409].includes(again.status));
    assert.equal((await Leave.findById(created.data.leave._id)).status, 'approved');
  });

  test('two executives deciding at the same moment cannot both win', async () => {
    const created = await create(users.employee, { type: 'OD', startDate: '2026-09-11', endDate: '2026-09-11' });
    const id = created.data.leave._id;
    const [a, b] = await Promise.all([
      decide(users.executive, id, 'approve'),
      decide(users.executive2, id, 'reject', { rejectionReason: 'qa03-leave race' })
    ]);
    const winners = [a, b].filter(r => r.status === 200).length;
    assert.equal(winners, 1, `both decisions returned 200 (approve=${a.status}, reject=${b.status}); final status ${(await Leave.findById(id)).status}`);
  });

  test('rejecting without a reason is refused (the form marks it required)', async () => {
    const created = await create(users.employee, { type: 'OD', startDate: '2026-09-14', endDate: '2026-09-14' });
    const res = await decide(users.executive, created.data.leave._id, 'reject');
    assert.equal(res.status, 400);
  });

  test('bad action, unknown id and malformed id are handled', async () => {
    const created = await create(users.employee, { type: 'OD', startDate: '2026-09-15', endDate: '2026-09-15' });
    assert.equal((await decide(users.executive, created.data.leave._id, 'maybe')).status, 400);
    assert.equal((await decide(users.executive, new mongoose.Types.ObjectId(), 'approve')).status, 404);
    const malformed = await decide(users.executive, 'abc', 'approve');
    assert.ok([400, 404].includes(malformed.status), `got ${malformed.status}`);
  });

  test('pending list shows only submitted requests from everyone, newest first', async () => {
    const user = await makeUser('employee');
    const p = await create(user, { type: 'WFH', startDate: '2026-09-16', endDate: '2026-09-16' });
    const a = await approved(user, { type: 'WFH', startDate: '2026-09-17', endDate: '2026-09-17' });
    const res = await request('/api/leaves/pending?limit=500', { user: users.executive });
    assert.equal(res.status, 200);
    const ids = res.data.leaves.map(l => l._id);
    assert.ok(ids.includes(p.data.leave._id));
    assert.ok(!ids.includes(a._id));
    assert.ok(res.data.leaves.every(l => l.status === 'submitted'));
    assert.equal(res.data.pagination.total, await Leave.countDocuments({ status: 'submitted', employeeId: { $ne: users.executive._id } }), 'everyone else\'s submitted requests (not the approver\'s own)');
  });
});

// ---------------------------------------------------------------- lists and year summary
describe('my requests and year summary cards', () => {
  test('the list only ever contains the caller’s own requests', async () => {
    const mine = await makeUser('employee');
    await create(mine, { type: 'WFH', startDate: '2026-10-05', endDate: '2026-10-05' });
    await create(users.other, { type: 'WFH', startDate: '2026-10-05', endDate: '2026-10-05' });
    const res = await request('/api/leaves?year=2026&month=10', { user: mine });
    assert.equal(res.status, 200);
    assert.equal(res.data.leaves.length, 1);
    assert.ok(res.data.leaves.every(l => l.employeeId.email === mine.email));
  });

  test('summary counts approved requests only and splits by type', async () => {
    const user = await makeUser('employee');
    await approved(user, { type: 'Planned Leave', startDate: '2026-02-09', endDate: '2026-02-11' }); // Mon-Wed, 3 days
    await approved(user, { type: 'Unplanned Leave', startDate: '2026-02-12', endDate: '2026-02-12' });
    await approved(user, { type: 'WFH', startDate: '2026-02-16', endDate: '2026-02-17' });
    await approved(user, { type: 'Permission', startDate: '2026-02-18', endDate: '2026-02-18', hours: 4 });
    await approved(user, { type: 'Business Trip', startDate: '2026-02-19', endDate: '2026-02-19' });
    await approved(user, { type: 'OD', startDate: '2026-02-20', endDate: '2026-02-20' });
    await approved(user, { type: 'Flexi', startDate: '2026-02-23', endDate: '2026-02-23' });
    await create(user, { type: 'Planned Leave', startDate: '2026-02-24', endDate: '2026-02-24' }); // pending
    const r = await create(user, { type: 'WFH', startDate: '2026-02-25', endDate: '2026-02-25' });
    await decide(users.executive, r.data.leave._id, 'reject', { rejectionReason: 'qa03-leave' });
    const s = await summary(user, 2026);
    assert.equal(s.plannedLeaveDays, 3);
    assert.equal(s.unplannedLeaveDays, 1);
    assert.equal(s.wfhDays, 2);
    assert.equal(s.permissionHours, 4);
    assert.equal(s.businessTripDays, 1);
    assert.equal(s.odDays, 1);
    assert.equal(s.flexiDays, 1);
    assert.equal(s.totalLeaveDays, 3 + 1 + 0.5, 'leave days = planned + unplanned + permission hours / 8');
    const month = await request('/api/leaves?year=2026&month=2', { user });
    assert.equal(month.data.pagination.total, 9, 'Total Requests (month) counts every status');
  });

  test('a half-day approved leave adds 0.5 to the leave-day card', async () => {
    const user = await makeUser('employee');
    const created = await create(user, { type: 'Planned Leave', startDate: '2026-03-02', endDate: '2026-03-02' });
    const halved = await request(`/api/leaves/${created.data.leave._id}`, { user, method: 'PUT', body: { ...formBody(created.data.leave), isFullDay: false } });
    assert.equal(halved.status, 200);
    await decide(users.executive, created.data.leave._id, 'approve');
    assert.equal((await summary(user, 2026)).totalLeaveDays, 0.5);
  });

  test('leave over a weekend counts only working days', { todo: 'deferred: working-day leave counting is a new policy/feature, not a verified bug' }, async () => {
    const user = await makeUser('employee');
    // Friday 6 Nov 2026 to Monday 9 Nov 2026 = 2 working days.
    const leave = await approved(user, { type: 'Planned Leave', startDate: '2026-11-06', endDate: '2026-11-09' });
    assert.equal(leave.durationInDays, 2, `weekend counted: duration ${leave.durationInDays}`);
    assert.equal((await summary(user, 2026)).plannedLeaveDays, 2);
  });

  test('a company holiday inside a leave range is not charged as leave', { todo: 'deferred: excluding holidays from leave counts is a new policy/feature, not a verified bug' }, async () => {
    const user = await makeUser('employee');
    const holiday = await request('/api/holidays', { user: users.executive, method: 'POST', body: { name: 'qa03-leave Holiday', date: '2026-11-18' } });
    assert.equal(holiday.status, 201);
    // Tue 17 - Thu 19 Nov with Wed 18 a holiday = 2 days.
    await approved(user, { type: 'Planned Leave', startDate: '2026-11-17', endDate: '2026-11-19' });
    assert.equal((await summary(user, 2026)).plannedLeaveDays, 2);
  });

  test('a request spanning New Year is split between the two years', async () => {
    const user = await makeUser('employee');
    await approved(user, { type: 'WFH', startDate: '2026-12-31', endDate: '2027-01-01' });
    const y26 = await summary(user, 2026);
    const y27 = await summary(user, 2027);
    assert.equal(y26.wfhDays + y27.wfhDays, 2);
    assert.equal(y27.wfhDays, 1, `2026=${y26.wfhDays}, 2027=${y27.wfhDays}`);
  });

  test('a request dated in India time (+05:30) on 1 January is counted in that year', async () => {
    const user = await makeUser('employee');
    await approved(user, { type: 'WFH', startDate: '2026-01-01T00:00:00+05:30', endDate: '2026-01-01T00:00:00+05:30' });
    const list = await request('/api/leaves?year=2026&month=1', { user });
    assert.equal(list.data.leaves.length, 1, 'the January list shows it');
    assert.equal((await summary(user, 2026)).wfhDays, 1, 'but the 2026 WFH card does not count it');
  });

  test('month list includes a request crossing the December/January boundary', async () => {
    const user = await makeUser('employee');
    await create(user, { type: 'Business Trip', startDate: '2026-12-30', endDate: '2027-01-02' });
    assert.equal((await request('/api/leaves?year=2026&month=12', { user })).data.leaves.length, 1);
    assert.equal((await request('/api/leaves?year=2027&month=1', { user })).data.leaves.length, 1);
    assert.equal((await request('/api/leaves?year=2026&month=11', { user })).data.leaves.length, 0);
  });

  test('pagination and filters work', async () => {
    const user = await makeUser('employee');
    for (let d = 1; d <= 5; d++) await create(user, { type: d % 2 ? 'WFH' : 'OD', startDate: `2026-01-${String(d + 4).padStart(2, '0')}`, endDate: `2026-01-${String(d + 4).padStart(2, '0')}` });
    const page2 = await request('/api/leaves?year=2026&month=1&page=2&limit=2', { user });
    assert.equal(page2.data.leaves.length, 2);
    assert.equal(page2.data.pagination.pages, 3);
    assert.equal((await request('/api/leaves?year=2026&type=OD', { user })).data.leaves.length, 2);
    assert.equal((await request('/api/leaves?status=approved', { user })).data.leaves.length, 0);
    for (const q of ['month=13&year=2026', 'year=1999', 'status=pending', 'type=Holiday', 'page=0', 'limit=501']) {
      assert.equal((await request(`/api/leaves?${q}`, { user })).status, 400, q);
    }
  });
});

// ---------------------------------------------------------------- team calendar and today
describe('team calendar and today', () => {
  test('calendar shows colleagues with every status but hides their reasons', async () => {
    const user = await makeUser('employee');
    const p = await create(user, { type: 'WFH', startDate: '2026-11-25', endDate: '2026-11-25', reason: 'qa03-leave private' });
    const res = await request('/api/leaves/by-date-range?startDate=2026-11-01&endDate=2026-11-30', { user: users.other });
    assert.equal(res.status, 200);
    const row = res.data.leaves.find(l => String(l.id) === p.data.leave._id);
    assert.ok(row);
    assert.equal(row.status, 'submitted');
    assert.equal(row.reason, undefined);
    assert.equal(row.employee.name, user.name);
  });

  test('calendar day boundaries follow the India calendar', async () => {
    const user = await makeUser('employee');
    const last = await create(user, { type: 'WFH', startDate: '2026-11-30', endDate: '2026-11-30' });
    const nov = await request('/api/leaves/by-date-range?startDate=2026-11-30&endDate=2026-11-30', { user });
    const dec = await request('/api/leaves/by-date-range?startDate=2026-12-01&endDate=2026-12-01', { user });
    const oct = await request('/api/leaves/by-date-range?startDate=2026-11-29&endDate=2026-11-29', { user });
    assert.ok(nov.data.leaves.some(l => String(l.id) === last.data.leave._id));
    assert.ok(!dec.data.leaves.some(l => String(l.id) === last.data.leave._id));
    assert.ok(!oct.data.leaves.some(l => String(l.id) === last.data.leave._id));
  });

  test('calendar rejects missing, malformed and reversed ranges', async () => {
    for (const q of ['', 'startDate=2026-11-01', 'startDate=2026-11-30&endDate=2026-11-01', 'startDate=11/01/2026&endDate=2026-11-30']) {
      assert.equal((await request(`/api/leaves/by-date-range?${q}`, { user: users.employee })).status, 400, q);
    }
  });

  test('"on leave today" includes a request saved for today in India time', async () => {
    const user = await makeUser('employee');
    const day = istToday();
    const leave = await approved(user, { type: 'Planned Leave', startDate: `${day}T00:00:00+05:30`, endDate: `${day}T00:00:00+05:30` });
    const res = await request('/api/leaves/today', { user: users.executive });
    assert.equal(res.status, 200);
    assert.ok(res.data.employees.some(e => e.employee.email === user.email), `stored ${leave.startDate}, server date ${res.data.date}, India date ${day}`);
  });

  test('"on leave today" includes a request entered from the form for today', async () => {
    const user = await makeUser('employee');
    const day = istToday();
    await approved(user, { type: 'WFH', startDate: day, endDate: day });
    const res = await request('/api/leaves/today', { user: users.executive });
    assert.ok(res.data.employees.some(e => e.employee.email === user.email));
    assert.equal(res.data.date, day, 'reported date is the India date');
  });

  test('"on leave today" omits pending requests', async () => {
    const user = await makeUser('employee');
    const day = istToday();
    await create(user, { type: 'WFH', startDate: day, endDate: day });
    const res = await request('/api/leaves/today', { user: users.employee });
    assert.ok(!res.data.employees.some(e => e.employee.email === user.email));
  });
});

// ---------------------------------------------------------------- analytics and bulk
describe('analytics and bulk upload', () => {
  test('analytics returns per-employee approved totals for a month', async () => {
    const user = await makeUser('employee');
    await approved(user, { type: 'Planned Leave', startDate: '2026-05-18', endDate: '2026-05-19' });
    await create(user, { type: 'Planned Leave', startDate: '2026-05-20', endDate: '2026-05-20' });
    const res = await request('/api/leaves/analytics?year=2026&month=5', { user: users.admin });
    assert.equal(res.status, 200);
    const row = res.data.summary.employeeSummaries.find(e => e.employee.email === user.email);
    assert.equal(row.plannedLeaveDays, 2);
    assert.equal(res.data.period, '2026-05');
  });

  test('bulk upload creates approved rows and reports per-row failures', async () => {
    const target = await makeUser('employee');
    const res = await request('/api/leaves/bulk', { user: users.admin, method: 'POST', body: { leaves: [
      { employeeEmail: target.email, startDate: '2026-06-08', endDate: '2026-06-08', leaveType: 'WFH', reason: 'qa03-leave bulk' },
      { employeeEmail: target.email, startDate: '2026-06-09', endDate: '2026-06-09', leaveType: 'Permission', hours: 2 },
      { employeeEmail: 'nobody@example.test', startDate: '2026-06-08', endDate: '2026-06-08', leaveType: 'WFH' },
      { employeeEmail: target.email, startDate: '2026-06-10', endDate: '2026-06-08', leaveType: 'WFH' },
      { employeeEmail: target.email, startDate: '2026-06-08', endDate: '2026-06-08', leaveType: 'Vacation' },
      { employeeEmail: target.email, startDate: '2026-06-08' }
    ] } });
    assert.equal(res.status, 200);
    assert.equal(res.data.summary.successful, 2);
    assert.equal(res.data.summary.failed, 4);
    const stored = await Leave.find({ employeeId: target._id });
    assert.ok(stored.every(l => l.status === 'approved'));
  });

  test('bulk upload matches employee email regardless of case', async () => {
    const target = await makeUser('employee');
    const res = await request('/api/leaves/bulk', { user: users.admin, method: 'POST', body: { leaves: [
      { employeeEmail: target.email.toUpperCase(), startDate: '2026-06-15', endDate: '2026-06-15', leaveType: 'WFH' }
    ] } });
    assert.equal(res.data.summary.successful, 1, JSON.stringify(res.data.results));
  });

  test('bulk upload rejects empty and oversized batches', async () => {
    assert.equal((await request('/api/leaves/bulk', { user: users.admin, method: 'POST', body: { leaves: [] } })).status, 400);
    const many = Array.from({ length: 101 }, () => ({ employeeEmail: 'x@example.test', startDate: '2026-06-08', endDate: '2026-06-08', leaveType: 'WFH' }));
    assert.equal((await request('/api/leaves/bulk', { user: users.admin, method: 'POST', body: { leaves: many } })).status, 400);
  });
});

// ---------------------------------------------------------------- holidays
describe('holidays', () => {
  test('everyone can read holidays; only HR and admins can change them', async () => {
    assert.equal((await request('/api/holidays?year=2026', { user: users.employee })).status, 200);
    for (const role of ['employee', 'manager', 'finance_manager']) {
      assert.equal((await request('/api/holidays', { user: users[role], method: 'POST', body: { name: 'qa03-leave x', date: '2026-10-02' } })).status, 403, role);
    }
    const byHr = await request('/api/holidays', { user: users.hr, method: 'POST', body: { name: 'qa03-leave HR holiday', date: '2026-11-11' } });
    assert.equal(byHr.status, 201);
    assert.equal((await request(`/api/holidays/${byHr.data._id}`, { user: users.hr, method: 'DELETE' })).status, 200);
  });

  test('executive creates, renames, moves and deletes a holiday; duplicates are refused', async () => {
    const created = await request('/api/holidays', { user: users.admin, method: 'POST', body: { name: 'qa03-leave Gandhi Jayanti', date: '2026-10-02', isFlexi: false } });
    assert.equal(created.status, 201);
    assert.equal(created.data.year, 2026);
    const dup = await request('/api/holidays', { user: users.admin, method: 'POST', body: { name: 'qa03-leave dup', date: '2026-10-02' } });
    assert.equal(dup.status, 400);
    const list = await request('/api/holidays?year=2026', { user: users.employee });
    assert.ok(list.data.some(h => h._id === created.data._id));
    const moved = await request(`/api/holidays/${created.data._id}`, { user: users.admin, method: 'PUT', body: { name: 'qa03-leave Moved', date: '2027-01-26', isFlexi: true } });
    assert.equal(moved.status, 200);
    assert.equal(moved.data.year, 2027);
    assert.equal(moved.data.isFlexi, true);
    assert.equal((await request(`/api/holidays/${created.data._id}`, { user: users.admin, method: 'DELETE' })).status, 200);
    assert.equal((await request(`/api/holidays/${created.data._id}`, { user: users.admin, method: 'DELETE' })).status, 404);
  });

  test('missing, blank or invalid holiday input is a 400, not a 500', async () => {
    const wrong = [];
    for (const body of [{ date: '2026-10-03' }, { name: 'qa03-leave' }, { name: '   ', date: '2026-10-04' }, { name: 'qa03-leave bad', date: 'not-a-date' }]) {
      const res = await request('/api/holidays', { user: users.admin, method: 'POST', body });
      if (res.status !== 400) wrong.push(`${JSON.stringify(body)} -> ${res.status}`);
    }
    assert.deepEqual(wrong, []);
  });

  test('a holiday entered as India midnight on 1 January belongs to that year', async () => {
    const res = await request('/api/holidays', { user: users.admin, method: 'POST', body: { name: 'qa03-leave New Year', date: '2027-01-01T00:00:00+05:30' } });
    assert.equal(res.status, 201);
    assert.equal(res.data.year, 2027, `stored with year ${res.data.year}`);
    await Holiday.deleteOne({ _id: res.data._id });
  });

  test('malformed holiday ids give 400/404, not 500', async () => {
    for (const method of ['PUT', 'DELETE']) {
      const res = await request('/api/holidays/zzz', { user: users.admin, method, body: method === 'PUT' ? { name: 'x' } : undefined });
      assert.ok([400, 404].includes(res.status), `${method} -> ${res.status}`);
    }
  });
});
