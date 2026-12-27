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
const { default: Holiday } = await import('../models/Holiday.js');

// Leave is approved by the manager of the employee. An employee with no manager is covered by an admin so
// the request never waits for ever. Nobody approves their own leave. The Executive role no longer exists.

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
  const sam = await make('Sam Manager', 'manager');
  users = {
    sue, sam,
    ann: await make('Ann Employee', 'employee', { assignedSupervisor1: sue._id }),
    bob: await make('Bob Employee', 'employee', { assignedSupervisor2: sue._id }),
    cat: await make('Cat Employee', 'employee', { assignedSupervisor1: sam._id }),
    dan: await make('Dan Unassigned', 'employee'),
    finance: await make('Fin Manager', 'finance_manager'),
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
  return fetch(`${base}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
}
const json = response => response.json();
const ask = async (user, reason = 'Family function') => {
  const response = await request('/api/leaves', { user, method: 'POST', body: { type: 'Planned Leave', startDate: '2026-12-28T00:00:00+05:30', endDate: '2026-12-29T00:00:00+05:30', reason } });
  assert.equal(response.status, 201);
  return (await json(response)).leave;
};
const decide = (user, leave, action = 'approve') => request(`/api/leaves/${leave._id}/approve`, { user, method: 'POST', body: { action, notes: 'ok', rejectionReason: action === 'reject' ? 'Busy week' : '' } });
const pendingFor = async user => (await json(await request('/api/leaves/pending', { user }))).leaves.map(leave => leave.employeeId.name).sort();

test('a leave request is no longer auto-approved for anyone, and shows up for the right manager', async () => {
  const ann = await ask(users.ann);
  const bob = await ask(users.bob);
  const cat = await ask(users.cat);
  assert.equal(ann.status, 'submitted');
  assert.deepEqual(await pendingFor(users.sue), ['Ann Employee', 'Bob Employee'], 'either assigned manager slot counts');
  assert.deepEqual(await pendingFor(users.sam), ['Cat Employee']);
  assert.ok(bob && cat);
});

test('a manager decides their own team only, and an approval is the first of two steps', async () => {
  await Leave.deleteMany({});
  const ann = await ask(users.ann);
  const cat = await ask(users.cat);
  assert.equal((await decide(users.sam, ann)).status, 403, 'another manager cannot approve Ann');
  assert.equal((await decide(users.sue, cat)).status, 403, 'Sue cannot approve Cat');
  const first = await decide(users.sue, ann);
  assert.equal(first.status, 200);
  const stored = await Leave.findById(ann._id);
  assert.equal(stored.status, 'submitted', 'the Manager approval does not finish the request');
  assert.equal(stored.approval.managerApprovedBy.toString(), users.sue._id.toString());
  assert.equal(stored.approval.managerApprovedByName, 'Sue Manager');
  assert.equal((await json(first)).leave.stage, 'approved_by_manager');
  assert.equal((await decide(users.sue, ann)).status, 403, 'the Manager cannot decide it a second time');
  assert.deepEqual(await pendingFor(users.sue), [], 'it leaves the Manager\'s list');
  assert.ok((await pendingFor(users.admin)).includes('Ann Employee'), 'it waits for the final approver');
});

test('the final approver finishes a request the Manager approved', async () => {
  await Leave.deleteMany({});
  const ann = await ask(users.ann);
  assert.equal((await decide(users.admin, ann)).status, 403, 'not before the Manager has decided');
  await decide(users.sue, ann);
  for (const user of [users.sam, users.finance, users.ann]) assert.equal((await decide(user, ann)).status, 403);
  assert.equal((await decide(users.admin, ann)).status, 200);
  const stored = await Leave.findById(ann._id);
  assert.equal(stored.status, 'approved');
  assert.equal(stored.approval.decidedStep, 'final');
  assert.equal(stored.approval.approvedBy.toString(), users.admin._id.toString());
  assert.equal(stored.approval.managerApprovedByName, 'Sue Manager', 'who approved first stays on the record');
  assert.equal((await decide(users.admin, ann)).status, 409, 'a decided request cannot be decided again (LV-001)');
});

test('a Manager rejecting ends the request and it never reaches the final approver', async () => {
  await Leave.deleteMany({});
  const cat = await ask(users.cat);
  assert.equal((await decide(users.sam, cat, 'reject')).status, 200);
  const stored = await Leave.findById(cat._id);
  assert.equal(stored.status, 'rejected');
  assert.equal(stored.approval.decidedStep, 'manager');
  assert.deepEqual(await pendingFor(users.admin), []);
  assert.equal((await decide(users.admin, cat)).status, 409, 'a rejected request cannot be decided again');
});

test('after the Manager approves, the employee can no longer edit or delete the request', async () => {
  await Leave.deleteMany({});
  const ann = await ask(users.ann);
  const edit = body => request(`/api/leaves/${ann._id}`, { user: users.ann, method: 'PUT', body });
  const change = reason => edit({ type: 'Planned Leave', startDate: '2026-12-28T00:00:00+05:30', endDate: '2026-12-29T00:00:00+05:30', reason });
  assert.equal((await change('Changed my mind')).status, 200, 'still editable while it waits for the Manager');
  await decide(users.sue, ann);
  assert.equal((await change('Too late')).status, 403);
  assert.equal((await request(`/api/leaves/${ann._id}`, { user: users.ann, method: 'DELETE' })).status, 403);
  assert.equal((await Leave.findById(ann._id)).reason, 'Changed my mind');
});

test('two decisions at the same moment: only one wins', async () => {
  await Leave.deleteMany({});
  const ann = await ask(users.ann);
  const results = await Promise.all([decide(users.sue, ann), decide(users.sue, ann), decide(users.sue, ann, 'reject')]);
  const codes = results.map(result => result.status);
  assert.equal(codes.filter(code => code === 200).length, 1, `exactly one decision is taken (${codes})`);
  assert.ok(codes.filter(code => code !== 200).every(code => code === 403 || code === 409));
});

test('the Manager reads the request beside the hours the person logged in the week before', async () => {
  process.env.TIMESHEET_ENABLED = 'true';
  try {
    const { default: TimesheetEntry } = await import('../models/TimesheetEntry.js');
    const { default: Project } = await import('../models/Project.js');
    const { default: Activity } = await import('../models/Activity.js');
    await Leave.deleteMany({}); await TimesheetEntry.deleteMany({});
    const project = await Project.create({ name: 'Alpha' });
    const activity = await Activity.create({ name: 'Build' });
    const log = (date, hours) => TimesheetEntry.create({ employeeId: users.ann._id, date, projectId: project._id, activityId: activity._id, hours, description: 'Work', source: 'web', createdBy: users.ann._id, updatedBy: users.ann._id });
    await log('2026-12-25', 6); await log('2026-12-24', 4); await TimesheetEntry.create({ employeeId: users.ann._id, date: '2026-12-24', projectId: project._id, activityId: activity._id, taskRef: 'T-2', hours: 1.5, description: 'More work', source: 'web', createdBy: users.ann._id, updatedBy: users.ann._id }); await log('2026-12-10', 8);
    await ask(users.ann);
    const item = (await json(await request('/api/leaves/pending', { user: users.sue }))).leaves[0];
    assert.equal(item.step, 'manager');
    assert.equal(item.timesheet.days.length, 7);
    assert.equal(item.timesheet.from, '2026-12-21');
    assert.equal(item.timesheet.to, '2026-12-27', 'the seven days before the leave starts on 28 Dec');
    assert.equal(item.timesheet.days.find(day => day.date === '2026-12-24').hours, 5.5, 'entries on one day add up');
    assert.equal(item.timesheet.total, 11.5, 'older entries are not counted');
    process.env.TIMESHEET_ENABLED = 'false';
    assert.equal((await json(await request('/api/leaves/pending', { user: users.sue }))).leaves[0].timesheet, null, 'nothing is shown while the timesheet is switched off');
  } finally { process.env.TIMESHEET_ENABLED = 'false'; }
});

test('an admin only covers employees who have no manager, and finance and employees cannot approve', async () => {
  await Leave.deleteMany({});
  const ann = await ask(users.ann);
  const dan = await ask(users.dan);
  // The final approver sees every open request at once, but decides only after the Manager (or at once for people nobody manages).
  assert.deepEqual(await pendingFor(users.admin), ['Ann Employee', 'Dan Unassigned']);
  const admin = await json(await request('/api/leaves/pending', { user: users.admin }));
  assert.equal(admin.leaves.find(leave => leave.employeeId.name === 'Ann Employee').step, null, 'Ann is waiting for her Manager');
  assert.equal(admin.leaves.find(leave => leave.employeeId.name === 'Dan Unassigned').step, 'final');
  const waiting = await decide(users.admin, ann);
  assert.equal(waiting.status, 403, 'Ann has a manager');
  assert.equal((await json(waiting)).error, 'Waiting for the Manager');
  assert.equal((await decide(users.admin, dan)).status, 200);
  for (const user of [users.finance, users.ann, users.dan]) {
    assert.equal((await request('/api/leaves/pending', { user })).status, 403);
    assert.equal((await decide(user, ann)).status, 403);
  }
});

test('nobody approves their own leave', async () => {
  await Leave.deleteMany({});
  // A manager can have leave on record from before the role login rule (their own employee login does that now).
  const own = await Leave.create({ leaveId: 'leave_test_1', employeeId: users.sue._id, type: 'Planned Leave', startDate: new Date('2026-12-28'), endDate: new Date('2026-12-29'), isFullDay: true, reason: 'x', createdBy: users.sue._id });
  assert.equal((await decide(users.sue, own)).status, 403);
  assert.deepEqual(await pendingFor(users.sue), []);
});

test('leave reasons are private to the owner, the manager of that employee and admin', async () => {
  await Leave.deleteMany({});
  const ann = await ask(users.ann, 'Private reason');
  const range = '/api/leaves/by-date-range?startDate=2026-12-01&endDate=2026-12-31';
  const reasonFor = async user => (await json(await request(range, { user }))).leaves.find(leave => leave.id === ann._id)?.reason;
  assert.equal(await reasonFor(users.ann), 'Private reason');
  assert.equal(await reasonFor(users.sue), 'Private reason');
  assert.equal(await reasonFor(users.admin), 'Private reason');
  assert.equal(await reasonFor(users.sam), undefined, 'another team\'s manager');
  assert.equal(await reasonFor(users.bob), undefined, 'a colleague');
  assert.equal(await reasonFor(users.finance), undefined, 'finance');
});

test('analytics, bulk upload and holidays belong to admin', async () => {
  assert.equal((await request('/api/leaves/analytics', { user: users.admin })).status, 200);
  for (const user of [users.sue, users.finance, users.ann]) assert.equal((await request('/api/leaves/analytics', { user })).status, 403);
  assert.equal((await request('/api/leaves/bulk', { user: users.sue, method: 'POST', body: { leaves: [] } })).status, 403);
  assert.equal((await request('/api/leaves/bulk', { user: users.admin, method: 'POST', body: { leaves: [] } })).status, 400, 'admin is allowed in, then the empty list is rejected');

  const holiday = { name: 'Test Day', date: '2026-12-31', type: 'public' };
  const attempt = async user => (await request('/api/holidays', { user, method: 'POST', body: holiday })).status;
  assert.equal(await attempt(users.sue), 403);
  assert.equal(await attempt(users.finance), 403);
  assert.notEqual(await attempt(users.admin), 403);
  assert.equal((await request('/api/holidays', { user: users.ann })).status, 200, 'everyone can read the holidays');
  assert.ok(await Holiday.countDocuments() >= 0);
});

test('the Executive role cannot be given to a user any more', async () => {
  const response = await request('/api/users', { user: users.admin, method: 'POST', body: { name: 'New Exec', email: 'newexec@example.test', password: 'Passw0rd!Passw0rd!', role: 'executive' } });
  assert.equal(response.status, 400);
  assert.equal(await User.countDocuments({ email: 'newexec@example.test' }), 0);
});
