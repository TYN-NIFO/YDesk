import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-tests-only-secret-not-for-deployment';
process.env.RATE_LIMIT_MAX_REQUESTS = '2000';
delete process.env.RESEND_API_KEY;
delete process.env.RESEND_FROM;

const { app } = await import('../server.js');
const { generateAccessToken } = await import('../controllers/authController.js');
const { default: User } = await import('../models/User.js');
const { default: Leave } = await import('../models/Leave.js');
const { default: AuditLog } = await import('../models/AuditLog.js');

// System-test fixes for leave (SIT 29 Dec 2026): reason privacy, the final approver's view of requests still with the
// Manager, rejection reasons after a decision, bulk upload rules, the Permission hours message and the audit trail.

let database, server, base, users;

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const make = async (name, role, extra = {}) => {
    const user = new User({ _id: new mongoose.Types.ObjectId(), name, email: `${name.toLowerCase().replace(/\s/g, '')}@example.test`, role, ...extra });
    user.createdBy = user._id;
    user.password = 'TestPassword123!';
    return user.save();
  };
  const sue = await make('Sue Manager', 'manager');
  users = {
    sue,
    ann: await make('Ann Employee', 'employee', { assignedSupervisor1: sue._id }),
    bob: await make('Bob Employee', 'employee', { assignedSupervisor1: sue._id }),
    dan: await make('Dan Unassigned', 'employee'),
    hr: await make('Hana Hr', 'hr'),
    hr2: await make('Hugo Hr', 'hr'),
    admin: await make('Ada Admin', 'admin')
  };
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

async function request(path, { user, method = 'GET', body } = {}) {
  const headers = { Authorization: `Bearer ${generateAccessToken(await User.findById(user._id))}` };
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${base}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, data: await response.json() };
}
const ask = async (user, reason = 'Private family matter', day = '2027-03-10') => {
  const res = await request('/api/leaves', { user, method: 'POST', body: { type: 'Planned Leave', startDate: day, endDate: day, reason } });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return res.data.leave;
};
const decide = (user, leave, action, extra = {}) => request(`/api/leaves/${leave._id}/approve`, { user, method: 'POST', body: { action, notes: '', rejectionReason: '', ...extra } });
const range = '/api/leaves/by-date-range?startDate=2027-03-01&endDate=2027-03-31';
const rowFor = async (user, leave) => (await request(range, { user })).data.leaves.find(row => String(row.id) === String(leave._id));

test('YD-BUG-010: HR sees a private reason only on requests it is deciding or decided', async () => {
  await Leave.deleteMany({});
  const ann = await ask(users.ann);
  // Still with the Manager: HR is not deciding it yet.
  assert.equal((await rowFor(users.hr, ann)).reason, undefined, 'HR before the Manager decides');
  assert.equal((await rowFor(users.sue, ann)).reason, 'Private family matter', 'the Manager');
  assert.equal((await rowFor(users.admin, ann)).reason, 'Private family matter', 'admin');
  assert.equal((await rowFor(users.ann, ann)).reason, 'Private family matter', 'owner');
  assert.equal((await rowFor(users.bob, ann)).reason, undefined, 'a colleague');

  assert.equal((await decide(users.sue, ann, 'approve')).status, 200);
  // Now waiting for the final approver: any HR may decide it, so HR sees it.
  assert.equal((await rowFor(users.hr, ann)).reason, 'Private family matter', 'HR deciding the final step');
  assert.equal((await decide(users.hr, ann, 'approve')).status, 200);
  assert.equal((await rowFor(users.hr, ann)).reason, 'Private family matter', 'the HR who decided it');
  assert.equal((await rowFor(users.hr2, ann)).reason, undefined, 'another HR after the decision');

  const today = await request('/api/leaves/today', { user: users.hr2 });
  assert.equal(today.status, 200);
  for (const row of today.data.employees) assert.equal(row.reason, undefined);
});

test('YD-BUG-021: the final approver sees requests still with the Manager, read-only', async () => {
  await Leave.deleteMany({});
  const ann = await ask(users.ann);
  const dan = await ask(users.dan, 'Unassigned reason');
  const hr = await request('/api/leaves/pending', { user: users.hr });
  assert.equal(hr.status, 200);
  assert.deepEqual(hr.data.leaves.map(l => l._id), [dan._id], 'only the unassigned request is HR\'s to decide');
  assert.deepEqual(hr.data.waiting.map(l => l._id), [ann._id], 'Ann\'s request is listed as waiting for the Manager');
  assert.equal(hr.data.waiting[0].step, null);
  assert.equal(hr.data.waiting[0].reason, undefined, 'its private reason stays hidden from HR');
  assert.equal(hr.data.pagination.total, 1, 'the waiting list does not change the count to decide');
  // Still cannot decide it.
  assert.equal((await decide(users.hr, ann, 'approve')).status, 403);
  // A Manager does not get the waiting list.
  const sue = await request('/api/leaves/pending', { user: users.sue });
  assert.deepEqual(sue.data.waiting, []);
});

test('YD-BUG-022: approvers see the rejection reason after a decision', async () => {
  await Leave.deleteMany({});
  const ann = await ask(users.ann);
  assert.equal((await decide(users.sue, ann, 'reject', { rejectionReason: 'Release week' })).status, 200);

  const sue = await request('/api/leaves/pending', { user: users.sue });
  const sueRow = sue.data.decided.find(l => l._id === ann._id);
  assert.ok(sueRow, 'the Manager sees it in recent decisions');
  assert.equal(sueRow.approval.rejectionReason, 'Release week');

  const hr = await request('/api/leaves/pending', { user: users.hr });
  const hrRow = hr.data.decided.find(l => l._id === ann._id);
  assert.ok(hrRow, 'HR sees it in recent decisions');
  assert.equal(hrRow.approval.rejectionReason, 'Release week');
  assert.equal(hrRow.reason, undefined, 'but not the employee\'s private reason');

  assert.equal((await rowFor(users.sue, ann)).rejectionReason, 'Release week', 'calendar row for the Manager');
  assert.equal((await rowFor(users.bob, ann)).rejectionReason, undefined, 'not for a colleague');

  const employee = await request('/api/leaves/pending', { user: users.ann });
  assert.equal(employee.status, 403, 'an employee has no approvals list');
});

test('YD-BUG-030: decision notes and rejection reasons are not copied into the audit trail', async () => {
  await Leave.deleteMany({});
  await AuditLog.deleteMany({});
  const ann = await ask(users.ann);
  const bob = await ask(users.bob, 'x', '2027-03-11');
  assert.equal((await decide(users.sue, ann, 'approve', { notes: 'Approved ZZ-PRIVATE-TEST-123 note' })).status, 200);
  assert.equal((await decide(users.sue, bob, 'reject', { rejectionReason: 'ZZ-PRIVATE-TEST-456' })).status, 200);
  const logs = await AuditLog.find({ action: { $in: ['LEAVE_MANAGER_APPROVE', 'LEAVE_REJECT'] } }).lean();
  assert.equal(logs.length, 2);
  const text = JSON.stringify(logs);
  assert.doesNotMatch(text, /ZZ-PRIVATE-TEST/);
  const approve = logs.find(log => log.action === 'LEAVE_MANAGER_APPROVE');
  const reject = logs.find(log => log.action === 'LEAVE_REJECT');
  assert.equal(approve.details.notesGiven, true);
  assert.equal(reject.details.rejectionReasonGiven, true);
});

test('YD-BUG-024: the Permission hours message matches the rule (0.5 to 24)', async () => {
  const none = await request('/api/leaves', { user: users.bob, method: 'POST', body: { type: 'Permission', startDate: '2027-03-15', endDate: '2027-03-15' } });
  assert.equal(none.status, 400);
  assert.equal(none.data.details, 'Hours must be between 0.5 and 24 for Permission type');
  const half = await request('/api/leaves', { user: users.bob, method: 'POST', body: { type: 'Permission', startDate: '2027-03-16', endDate: '2027-03-16', hours: 0.5 } });
  assert.equal(half.status, 201);
});

test('YD-BUG-012/023: bulk upload saves good rows, reports bad rows by number, and refuses overlaps', async () => {
  await Leave.deleteMany({});
  const rows = [
    { row: 1, employeeEmail: 'annemployee@example.test', startDate: '2027-05-04', endDate: '2027-05-04', leaveType: 'Planned Leave', reason: 'a' },
    { row: 2, employeeEmail: 'bobemployee@example.test', startDate: '2027-05-04', endDate: '2027-05-05', leaveType: 'WFH', reason: 'b' },
    { row: 3, employeeEmail: 'nobody@example.test', startDate: '2027-05-04', endDate: '2027-05-04', leaveType: 'WFH', reason: 'c' },
    { row: 4, employeeEmail: 'danunassigned@example.test', startDate: '2027-05-04', endDate: '2027-05-04', leaveType: 'Holiday', reason: 'd' },
    { row: 5, employeeEmail: 'annemployee@example.test', startDate: '2027-05-04', endDate: '2027-05-04', leaveType: 'WFH', reason: 'same day again' },
    { row: 6, employeeEmail: 'danunassigned@example.test', startDate: '2027-05-06', endDate: '2027-05-06', leaveType: 'OD', reason: 'e' }
  ];
  const first = await request('/api/leaves/bulk', { user: users.admin, method: 'POST', body: { leaves: rows } });
  assert.equal(first.status, 200);
  assert.deepEqual(first.data.summary, { total: 6, successful: 3, failed: 3 });
  const failed = first.data.results.filter(r => !r.success).map(r => r.row);
  assert.deepEqual(failed, [3, 4, 5]);
  assert.match(first.data.results.find(r => r.row === 4).error, /Unknown leave type/);
  assert.match(first.data.results.find(r => r.row === 5).error, /already has a pending or approved request/);
  assert.equal(await Leave.countDocuments({}), 3);

  // The same file again creates nothing new.
  const again = await request('/api/leaves/bulk', { user: users.admin, method: 'POST', body: { leaves: rows } });
  assert.equal(again.data.summary.successful, 0);
  assert.equal(await Leave.countDocuments({}), 3);

  // And a single request on a bulk-uploaded day is refused the same way.
  const single = await request('/api/leaves', { user: users.ann, method: 'POST', body: { type: 'WFH', startDate: '2027-05-04', endDate: '2027-05-04' } });
  assert.equal(single.status, 409);
});
