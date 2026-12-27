import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-tests-only-secret-not-for-deployment';
process.env.RATE_LIMIT_MAX_REQUESTS = '5000';
delete process.env.RESEND_API_KEY;
delete process.env.RESEND_FROM;

const { app } = await import('../server.js');
const { generateAccessToken } = await import('../controllers/authController.js');
const { default: User } = await import('../models/User.js');
const { default: Leave } = await import('../models/Leave.js');
const { default: Project } = await import('../models/Project.js');
const { default: TimesheetEntry } = await import('../models/TimesheetEntry.js');
const { default: Activity } = await import('../models/Activity.js');
const { default: Claim } = await import('../models/Claim.js');
const { rbac, requireHR } = await import('../middleware/rbac.js');
const { mergeAccounts, parsePairs } = await import('../services/accountMerge.js');

// One account, several roles: a person holds `roles` (always including employee) and uses the same login for their own
// requests and for their role's work.

let database, server, base, u;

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
  const sue = await make('Sue Boss', ['manager']);
  const mia = await make('Mia Both', ['manager'], { assignedSupervisor1: sue._id });           // employee + manager, managed by Sue
  const max = await make('Max Solo', ['manager']);                                              // manages a project only he is on
  u = {
    sue, mia, max,
    ann: await make('Ann Team', ['employee'], { assignedSupervisor1: mia._id }),
    bob: await make('Bob Alone', ['employee']),
    a1: await make('Ada One', ['admin']), a2: await make('Ada Two', ['admin']),
    hr: await make('Hana HR', ['hr']),
    fin: await make('Fin Two', ['finance_manager']), fin2: await make('Fin Three', ['finance_manager']),
    both: await make('Both Roles', ['manager', 'admin'], { assignedSupervisor1: sue._id })
  };
  await Project.create({ name: 'Solo project', managerId: max._id, memberIds: [max._id] });
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

async function request(path, { user, method = 'GET', body, headers = {} } = {}) {
  const all = { ...headers };
  if (user) all.Authorization = `Bearer ${generateAccessToken(await User.findById(user._id))}`;
  if (body) all['Content-Type'] = 'application/json';
  return fetch(`${base}${path}`, { method, headers: all, body: body ? JSON.stringify(body) : undefined });
}
const json = response => response.json();
const ask = async (user, reason = 'Family function') => {
  const response = await request('/api/leaves', { user, method: 'POST', body: { type: 'Planned Leave', startDate: '2026-12-28T00:00:00+05:30', endDate: '2026-12-29T00:00:00+05:30', reason } });
  assert.equal(response.status, 201, `${user.name} can request leave`);
  return (await json(response)).leave;
};
const decide = (user, leave, action = 'approve') => request(`/api/leaves/${leave._id}/approve`, { user, method: 'POST', body: { action, notes: 'ok', rejectionReason: action === 'reject' ? 'No' : '' } });
const pendingFor = async user => (await json(await request('/api/leaves/pending', { user }))).leaves.map(leave => leave.employeeId.name).sort();

test('every account holds employee, and the access token carries the whole roles list', async () => {
  assert.deepEqual(u.mia.roles, ['employee', 'manager']);
  assert.deepEqual(u.both.roles, ['employee', 'manager', 'admin']);
  const payload = jwt.decode(generateAccessToken(u.both));
  assert.deepEqual(payload.roles, ['employee', 'manager', 'admin']);
  assert.equal(payload.role, undefined, 'the single role is no longer in the token');
});

test('roles are read from the database on every request: removing one takes effect at once', async () => {
  const token = generateAccessToken(u.hr);
  const call = () => fetch(`${base}/api/leaves/pending`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal((await call()).status, 200, 'HR may open the approvals');
  await User.updateOne({ _id: u.hr._id }, { $set: { roles: ['employee'] } });
  assert.equal((await call()).status, 403, 'the same token no longer works for approvals');
  await User.updateOne({ _id: u.hr._id }, { $set: { roles: [] } });
  assert.equal((await call()).status, 403, 'an account with no current role is refused');
  await User.updateOne({ _id: u.hr._id }, { $set: { roles: ['employee', 'hr'] } });
});

test('refresh checks the account is active and still has a current role', async () => {
  const login = await fetch(`${base}/api/auth/token/`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: u.hr.email, password: 'TestPassword123!' }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie().map(c => c.split(';')[0]).find(c => c.startsWith('refreshToken='));
  assert.ok(cookie, 'a refresh cookie is set');
  assert.deepEqual((await json(login)).user.roles, ['employee', 'hr']);
  const refresh = (value) => fetch(`${base}/api/auth/refresh/`, { method: 'POST', headers: { Cookie: value } });
  const first = await refresh(cookie);
  assert.equal(first.status, 200);
  const rotated = first.headers.getSetCookie().map(c => c.split(';')[0]).find(c => c.startsWith('refreshToken='));
  assert.deepEqual(jwt.decode((await json(first)).accessToken).roles, ['employee', 'hr']);
  assert.equal((await refresh(cookie)).status, 401, 'the old refresh token cannot be used again');
  await User.updateOne({ _id: u.hr._id }, { $set: { roles: [] } });
  try {
    const refused = await refresh(rotated);
    assert.equal(refused.status, 403);
    assert.match((await json(refused)).details, /role has been removed/);
  } finally { await User.updateOne({ _id: u.hr._id }, { $set: { roles: ['employee', 'hr'] } }); }
  // An inactive account cannot refresh either.
  const again = await fetch(`${base}/api/auth/token/`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: u.hr.email, password: 'TestPassword123!' }) });
  const live = again.headers.getSetCookie().map(c => c.split(';')[0]).find(c => c.startsWith('refreshToken='));
  await User.updateOne({ _id: u.hr._id }, { $set: { isActive: false } });
  try { assert.equal((await refresh(live)).status, 401); }
  finally { await User.updateOne({ _id: u.hr._id }, { $set: { isActive: true } }); }
});

test('rbac passes when ANY role matches, and requireHR lets HR and admin in', () => {
  const run = (middleware, roles) => { let result = 'next'; middleware({ user: { roles } }, { status: code => ({ json: () => { result = code; } }) }, () => {}); return result; };
  assert.equal(run(rbac(['manager', 'admin']), ['employee', 'manager']), 'next');
  assert.equal(run(rbac(['manager', 'admin']), ['employee']), 403);
  assert.equal(run(requireHR, ['employee', 'hr']), 'next');
  assert.equal(run(requireHR, ['employee', 'admin']), 'next');
  assert.equal(run(requireHR, ['employee', 'manager']), 403);
});

test('someone who is employee and manager: their own leave goes to THEIR manager, and they approve their team\'s', async () => {
  await Leave.deleteMany({});
  const own = await ask(u.mia, 'Mia own leave');
  const team = await ask(u.ann, 'Ann leave');
  assert.deepEqual(await pendingFor(u.sue), ['Mia Both'], 'step 1 for Mia is Sue');
  assert.deepEqual(await pendingFor(u.mia), ['Ann Team'], 'Mia decides her team, never herself');
  assert.equal((await decide(u.mia, own)).status, 403, 'nobody approves their own request');
  assert.equal((await decide(u.sue, own)).status, 200);
  assert.deepEqual(await pendingFor(u.a1), ['Ann Team', 'Mia Both'], 'the final approver sees both; Mia\'s has the Manager\'s approval');
  assert.equal((await decide(u.a1, own)).status, 200);
  assert.equal((await Leave.findById(own._id)).status, 'approved');
  assert.equal((await decide(u.mia, team)).status, 200, 'Mia approves Ann as a Manager');
  assert.equal((await Leave.findById(team._id)).status, 'submitted', 'still waiting for the final step');
});

test('a manager who is only on the project they manage themselves still gets their leave decided', async () => {
  await Leave.deleteMany({});
  const solo = await ask(u.max, 'Max leave');
  assert.deepEqual(await pendingFor(u.a1), ['Max Solo'], 'nobody manages Max, so the final approver covers him');
  assert.deepEqual(await pendingFor(u.max), [], 'Max does not decide his own');
  assert.equal((await decide(u.max, solo)).status, 403);
  assert.equal((await decide(u.a1, solo)).status, 200);
});

test('an admin\'s own leave goes to another admin or to HR, never to themselves', async () => {
  await Leave.deleteMany({});
  const own = await ask(u.a1, 'Admin leave');
  assert.deepEqual(await pendingFor(u.a1), [], 'not in their own list');
  assert.equal((await decide(u.a1, own)).status, 403);
  assert.deepEqual(await pendingFor(u.a2), ['Ada One']);
  assert.deepEqual(await pendingFor(u.hr), ['Ada One'], 'HR is a final approver too');
  assert.equal((await decide(u.hr, own)).status, 200);
  assert.equal((await Leave.findById(own._id)).approval.approvedBy.toString(), u.hr._id.toString());
});

test('someone with both manager and admin roles sees both kinds of request, each at the right step', async () => {
  await Leave.deleteMany({});
  await ask(u.bob, 'Bob leave');                              // nobody manages Bob: final step, admin side
  await User.updateOne({ _id: u.ann._id }, { $set: { assignedSupervisor2: u.both._id } });
  const team = await ask(u.ann, 'Ann leave');                 // Ann is on Both's team: manager step
  const list = (await json(await request('/api/leaves/pending', { user: u.both }))).leaves;
  const step = name => list.find(leave => leave.employeeId.name === name)?.step;
  assert.equal(step('Ann Team'), 'manager');
  assert.equal(step('Bob Alone'), 'final');
  assert.equal((await decide(u.both, team)).status, 200);
  assert.ok((await Leave.findById(team._id)).approval.managerApprovedAt, 'it was decided as the Manager step');
  assert.equal((await Leave.findById(team._id)).status, 'submitted');
  await User.updateOne({ _id: u.ann._id }, { $set: { assignedSupervisor2: null } });
});

const claim = (owner, extra = {}) => Claim.collection.insertOne({ claimId: `claim_${owner.name}_${Math.random()}`, employeeId: owner._id, createdBy: owner._id, status: 'submitted', businessUnit: 'TYN', category: 'Travel', grandTotal: 100, lineItems: [], createdAt: new Date(), updatedAt: new Date(), ...extra }).then(r => r.insertedId);

test('a manager sees the claims of their team (projects and assigned) and own, with the same team as leave', async () => {
  await Claim.deleteMany({});
  const project = await Project.create({ name: 'Claims project', managerId: u.sue._id, memberIds: [u.bob._id] });
  try {
    await claim(u.bob); await claim(u.sue); await claim(u.max);
    const names = async user => (await json(await request('/api/claims?limit=50', { user }))).claims.map(c => String(c.employeeId._id || c.employeeId)).sort();
    const got = await names(u.sue);
    assert.ok(got.includes(String(u.bob._id)), 'a project member with no direct assignment is on the manager\'s team for claims too');
    assert.ok(got.includes(String(u.sue._id)), 'and their own');
    assert.ok(!got.includes(String(u.max._id)), 'not someone else\'s team');
    assert.deepEqual(await names(u.ann), [], 'an employee sees only their own');
    const bobsClaim = await Claim.collection.findOne({ employeeId: u.bob._id });
    assert.equal((await request(`/api/claims/${bobsClaim._id}`, { user: u.sue })).status, 200, 'the manager can open it');
    assert.notEqual((await request(`/api/claims/${bobsClaim._id}`, { user: u.max })).status, 200, 'another manager cannot');
  } finally { await Project.deleteOne({ _id: project._id }); }
});

test('finance and admin never approve or pay their own claim; another approver does', async () => {
  await Claim.deleteMany({});
  const own = await claim(u.fin);
  const act = (user, id, path, body) => request(`/api/claims/${id}/${path}`, { user, method: 'POST', body });
  const mine = await act(u.fin, own, 'finance-approve', { action: 'approve' });
  assert.equal(mine.status, 403);
  assert.match((await json(mine)).error, /Another approver/);
  assert.equal((await Claim.collection.findOne({ _id: own })).status, 'submitted');
  const paid = await claim(u.fin, { status: 'finance_approved' });
  const pay = await request(`/api/claims/${paid}/mark-paid`, { user: u.fin, method: 'POST', headers: {}, body: { channel: 'Bank Transfer' } });
  assert.equal(pay.status, 403);
  assert.match((await json(pay)).error, /own claim/);
  assert.equal((await act(u.fin2, own, 'finance-approve', { action: 'approve' })).status, 200, 'another finance manager can');
  const adminOwn = await claim(u.a1);
  assert.equal((await act(u.a1, adminOwn, 'finance-approve', { action: 'approve' })).status, 403, 'an admin cannot approve their own claim either');
  assert.equal((await act(u.fin, adminOwn, 'finance-approve', { action: 'approve' })).status, 200);
});

test('admin gives roles as a list (or one older-style role), cannot give none, and cannot remove their own admin role', async () => {
  const create = body => request('/api/users', { user: u.a1, method: 'POST', body: { name: 'Newbie', email: `${Math.random().toString(36).slice(2)}@example.test`, password: 'Passw0rd!Passw0rd!', ...body } });
  const made = await create({ roles: ['manager', 'hr'], supervisorLevel: 1 });
  assert.equal(made.status, 201);
  const user = await json(made);
  assert.deepEqual(user.roles, ['employee', 'manager', 'hr'], 'employee is always included');
  assert.equal(user.role, 'hr', 'one label for the highest role');
  assert.deepEqual((await json(await create({ role: 'finance_manager' }))).roles, ['employee', 'finance_manager'], 'the single-role form still works');
  assert.equal((await create({ roles: ['owner'] })).status, 400);
  assert.equal((await create({ roles: [] })).status, 400);
  assert.equal((await create({})).status, 400, 'a role is required');
  const keep = (id, body) => request(`/api/users/${id}`, { user: u.a1, method: 'PATCH', body: { name: 'Same Person', email: 'same.person@example.test', ...body } });
  const self = await keep(u.a1._id, { roles: ['manager'] });
  assert.equal(self.status, 400, 'cannot remove their own admin role');
  assert.match((await json(self)).error, /own administrator role/);
  assert.ok((await User.findById(u.a1._id)).roles.includes('admin'), 'and it was not removed');
  assert.equal((await keep(u.a2._id, { roles: ['hr'] })).status, 200, 'but can change another admin');
  assert.deepEqual((await User.findById(u.a2._id)).roles, ['employee', 'hr']);
  await User.updateOne({ _id: u.a2._id }, { $set: { roles: ['employee', 'admin'] } });
  const list = await json(await request('/api/users?role=manager', { user: u.a1 }));
  assert.ok(list.some(person => person.email === u.mia.email), 'listed under every role they hold');
});

test('the account merge moves everything of the role account onto the employee account, and is safe to repeat', async () => {
  const make = async (name, roles, extra = {}) => { const x = new User({ _id: new mongoose.Types.ObjectId(), name, email: `${name.toLowerCase().replace(/\s/g, '')}@example.test`, roles, ...extra }); x.createdBy = x._id; x.password = 'TestPassword123!'; return x.save(); };
  const main = await make('Pat Employee', ['employee']);
  const role = await make('Pat Manager', ['manager'], { supervisorLevel: 2 });
  const report = await make('Rae Report', ['employee'], { assignedSupervisor1: role._id });
  const proj = await Project.create({ name: 'Merge project', managerId: role._id, memberIds: [main._id, role._id] });
  const activity = await Activity.create({ name: 'Merge activity' });
  await Leave.create({ leaveId: 'merge_1', employeeId: main._id, type: 'Planned Leave', startDate: new Date('2027-03-01'), endDate: new Date('2027-03-02'), isFullDay: true, createdBy: main._id, status: 'approved', approval: { approvedBy: role._id, approvedAt: new Date() } });
  await Leave.create({ leaveId: 'merge_2', employeeId: report._id, type: 'Planned Leave', startDate: new Date('2027-03-01'), endDate: new Date('2027-03-02'), isFullDay: true, createdBy: report._id, status: 'submitted', approval: { managerApprovedBy: role._id, managerApprovedAt: new Date() } });
  await claim(main); await claim(role);
  await TimesheetEntry.collection.insertOne({ employeeId: role._id, date: '2026-12-01', projectId: proj._id, activityId: activity._id, taskRef: '', hours: 1, description: 'Old role-login entry', source: 'web', createdBy: role._id, updatedBy: role._id, version: 1, createdAt: new Date(), updatedAt: new Date() });

  const dry = await mergeAccounts(main.email, role.email);
  assert.equal(dry.status, 'ok');
  assert.equal(dry.moved['Leave.approval.approvedBy'], 1);
  assert.equal(dry.moved['Claim.employeeId'], 1, 'the role account\'s own claim');
  assert.equal(dry.moved['TimesheetEntry'], 1);
  assert.equal((await User.findById(role._id)).isActive, true, 'a dry run changes nothing');

  const done = await mergeAccounts(main.email, role.email, { apply: true, by: u.a1._id });
  assert.equal(done.status, 'ok');
  assert.deepEqual(done.roles, ['employee', 'manager']);
  const merged = await User.findById(main._id);
  assert.deepEqual(merged.roles, ['employee', 'manager']);
  assert.equal(merged.supervisorLevel, 2, 'the manager level comes along');
  const old = await User.findById(role._id);
  assert.equal(old.isActive, false);
  assert.equal(String(old.mergedInto), String(main._id));
  assert.equal((await Leave.findOne({ leaveId: 'merge_1' })).approval.approvedBy.toString(), main._id.toString(), 'approvals now name the main account');
  assert.equal((await Leave.findOne({ leaveId: 'merge_2' })).approval.managerApprovedBy.toString(), main._id.toString());
  assert.equal((await User.findById(report._id)).assignedSupervisor1.toString(), main._id.toString(), 'people managed by the role account are now managed by the main one');
  const project = await Project.findById(proj._id);
  assert.equal(project.managerId.toString(), main._id.toString());
  assert.deepEqual(project.memberIds.map(String), [String(main._id)], 'one membership, no duplicate');
  assert.equal(await Claim.collection.countDocuments({ employeeId: main._id }), 2);
  assert.equal((await TimesheetEntry.collection.findOne({ description: 'Old role-login entry' })).employeeId.toString(), main._id.toString());
  assert.equal((await request('/api/leaves/pending', { user: old })).status, 401, 'the deactivated account cannot sign in or call the API');
  assert.deepEqual((await mergeAccounts(main.email, role.email, { apply: true })).status, 'already merged');
});

test('the merge refuses bad pairs and the CSV is read leniently', async () => {
  assert.equal((await mergeAccounts('nobody@example.test', u.sue.email)).status, 'error');
  assert.equal((await mergeAccounts(u.sue.email, u.sue.email)).status, 'error');
  assert.equal((await mergeAccounts(u.sue.email, 'nobody@example.test')).status, 'error');
  assert.deepEqual(parsePairs('employeeEmail,roleEmail\r\nann@x.test, ann.mgr@x.test\n\n"bo@x.test","bo.hr@x.test"\nnot-an-email,here'), [
    { employeeEmail: 'ann@x.test', roleEmail: 'ann.mgr@x.test' }, { employeeEmail: 'bo@x.test', roleEmail: 'bo.hr@x.test' }]);
});
