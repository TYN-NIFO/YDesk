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
const { default: Project } = await import('../models/Project.js');
const { default: Activity } = await import('../models/Activity.js');
const { default: AuditLog } = await import('../models/AuditLog.js');

// HR screens (BRD 5.7 and 5.1): HR onboards people, activates and deactivates them, assigns roles, creates projects and
// activities, and extracts timesheets. The administrator role stays with Admin, and nobody changes their own role.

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
  u = { ann: await make('Ann Team', ['employee']), hr: await make('Hana HR', ['employee', 'hr']), hr2: await make('Hugo HR', ['employee', 'hr']), admin: await make('Ada Admin', ['employee', 'admin']), mgr: await make('Max Manager', ['employee', 'manager'], { supervisorLevel: 1 }), hrMgr: await make('Hema HRManager', ['employee', 'hr', 'manager'], { supervisorLevel: 1 }) };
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
const newPerson = (over = {}) => ({ name: 'New Joiner', email: 'joiner@example.test', password: 'Passw0rd!Passw0rd!', roles: ['employee'], department: 'Delivery', ...over });

test('a team member cannot open the people list, and HR can', async () => {
  assert.equal((await request('/api/users', { user: u.ann })).status, 403);
  assert.equal((await request('/api/users/managers', { user: u.ann })).status, 403);
  const list = await request('/api/users', { user: u.hr });
  assert.equal(list.status, 200);
  assert.ok((await json(list)).length >= 5);
  assert.equal((await request('/api/users/managers', { user: u.hr })).status, 200);
  assert.equal((await request(`/api/users/${u.ann._id}`, { user: u.hr })).status, 200);
});

test('HR onboards a person with a role and the change is recorded', async () => {
  const created = await request('/api/users', { user: u.hr, method: 'POST', body: newPerson({ roles: ['employee', 'manager'], supervisorLevel: 1 }) });
  assert.equal(created.status, 201);
  const person = await json(created);
  assert.deepEqual([...person.roles].sort(), ['employee', 'manager']);
  const audit = await AuditLog.findOne({ action: 'CREATE_USER', userId: u.hr._id }).sort({ createdAt: -1 });
  assert.ok(audit, 'who onboarded is recorded');
  assert.equal(String(audit.details.targetUserId), String(person._id));
  // a team member cannot
  assert.equal((await request('/api/users', { user: u.ann, method: 'POST', body: newPerson({ email: 'other@example.test' }) })).status, 403);
});

test('HR changes a role and team, and the audit trail holds the roles before and after', async () => {
  const target = await User.findOne({ email: 'joiner@example.test' });
  const changed = await request(`/api/users/${target._id}`, { user: u.hr, method: 'PATCH', body: { name: target.name, email: target.email, roles: ['employee', 'finance_manager'], department: 'Finance', assignedSupervisor1: String(u.mgr._id) } });
  assert.equal(changed.status, 200);
  const after = await User.findById(target._id);
  assert.ok(after.roles.includes('finance_manager') && !after.roles.includes('manager'));
  assert.equal(String(after.assignedSupervisor1), String(u.mgr._id));
  const audit = await AuditLog.findOne({ action: 'UPDATE_USER', userId: u.hr._id }).sort({ createdAt: -1 });
  assert.deepEqual([...audit.details.rolesBefore].sort(), ['employee', 'manager']);
  assert.deepEqual([...audit.details.rolesAfter].sort(), ['employee', 'finance_manager']);
});

test('only an administrator gives the administrator role or changes an administrator account', async () => {
  const give = await request('/api/users', { user: u.hr, method: 'POST', body: newPerson({ email: 'sneaky@example.test', roles: ['employee', 'admin'] }) });
  assert.equal(give.status, 403);
  assert.equal(await User.countDocuments({ email: 'sneaky@example.test' }), 0);
  const target = await User.findOne({ email: 'joiner@example.test' });
  const promote = await request(`/api/users/${target._id}`, { user: u.hr, method: 'PATCH', body: { name: target.name, email: target.email, roles: ['employee', 'admin'] } });
  assert.equal(promote.status, 403);
  assert.ok(!(await User.findById(target._id)).roles.includes('admin'));
  // HR cannot edit, deactivate or activate an administrator
  const edit = await request(`/api/users/${u.admin._id}`, { user: u.hr, method: 'PATCH', body: { name: 'Renamed', email: u.admin.email, roles: ['employee', 'admin'] } });
  assert.equal(edit.status, 403);
  assert.equal((await request(`/api/users/${u.admin._id}/deactivate`, { user: u.hr, method: 'PATCH' })).status, 403);
  assert.equal((await request(`/api/users/${u.admin._id}/activate`, { user: u.hr, method: 'PATCH' })).status, 403);
  assert.equal((await User.findById(u.admin._id)).isActive, true);
  // Admin can give the role
  const ok = await request(`/api/users/${target._id}`, { user: u.admin, method: 'PATCH', body: { name: target.name, email: target.email, roles: ['employee', 'admin'] } });
  assert.equal(ok.status, 200);
});

test('nobody changes their own role', async () => {
  for (const [who, roles] of [[u.hr, ['employee']], [u.hr2, ['employee', 'hr', 'finance_manager']], [u.admin, ['employee']]]) {
    const response = await request(`/api/users/${who._id}`, { user: who, method: 'PATCH', body: { name: who.name, email: who.email, roles } });
    assert.equal(response.status, 400, `${who.name} must not change their own roles`);
    assert.deepEqual([...(await User.findById(who._id)).roles].sort(), [...who.roles].sort());
  }
  // editing their own name or department is fine
  const fine = await request(`/api/users/${u.hr2._id}`, { user: u.hr2, method: 'PATCH', body: { name: 'Hugo Renamed', email: u.hr2.email, roles: ['employee', 'hr'], department: 'People' } });
  assert.equal(fine.status, 200);
});

test('HR deactivates and activates a person; a deactivated person cannot sign in', async () => {
  const target = await User.findOne({ email: 'joiner@example.test' });
  assert.equal((await request(`/api/users/${u.hr._id}/deactivate`, { user: u.hr, method: 'PATCH' })).status, 400, 'not your own account');
  const stop = await request(`/api/users/${u.ann._id}/deactivate`, { user: u.hr, method: 'PATCH' });
  assert.equal(stop.status, 200);
  assert.equal((await User.findById(u.ann._id)).isActive, false);
  const signIn = await fetch(`${base}/api/auth/token/`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: u.ann.email, password: 'TestPassword123!' }) });
  assert.ok([400, 401, 403].includes(signIn.status));
  const start = await request(`/api/users/${u.ann._id}/activate`, { user: u.hr, method: 'PATCH' });
  assert.equal(start.status, 200);
  assert.equal((await User.findById(u.ann._id)).isActive, true);
  assert.ok(await AuditLog.findOne({ action: 'ACTIVATE_USER', userId: u.hr._id }), 'activation is recorded');
  assert.equal((await request(`/api/users/${target._id}/activate`, { user: u.ann, method: 'PATCH' })).status, 403);
  assert.equal((await request(`/api/users/${u.mgr._id}/activate`, { user: u.mgr, method: 'PATCH' })).status, 403);
});

test('password reset and permanent delete stay with Admin', async () => {
  assert.equal((await request(`/api/users/${u.ann._id}/reset-password`, { user: u.hr, method: 'PATCH', body: { password: 'Another-Passw0rd!' } })).status, 403);
  assert.equal((await request(`/api/users/${u.ann._id}`, { user: u.hr, method: 'DELETE' })).status, 403);
});

test('HR creates and changes clients, projects and activities and sees the inactive ones', async () => {
  const client = await request('/api/clients', { user: u.hr, method: 'POST', body: { name: 'HR Client', code: 'HRC' } });
  assert.equal(client.status, 201);
  const clientId = (await json(client))._id;
  const created = await request('/api/projects', { user: u.hr, method: 'POST', body: { name: 'HR Project', code: 'HRP', clientId, managerId: String(u.mgr._id), memberIds: [String(u.ann._id)] } });
  assert.equal(created.status, 201, JSON.stringify(await created.clone().json()));
  const project = await json(created);
  const activity = await request('/api/activities', { user: u.hr, method: 'POST', body: { name: 'HR Activity', projectId: project._id } });
  assert.equal(activity.status, 201);
  const retire = await request(`/api/projects/${project._id}`, { user: u.hr, method: 'PATCH', body: { active: false } });
  assert.equal(retire.status, 200);
  const hidden = await json(await request('/api/projects', { user: u.ann }));
  assert.ok(!(hidden.items || hidden).some(row => row._id === project._id), 'a team member does not see it');
  const seen = await json(await request('/api/projects?includeInactive=true', { user: u.hr }));
  assert.ok((seen.items || seen).some(row => row._id === project._id), 'HR sees the retired project');
  assert.equal((await request('/api/projects', { user: u.ann, method: 'POST', body: { name: 'Nope', code: 'NOPE' } })).status, 403);
  assert.equal((await request('/api/projects', { user: u.mgr, method: 'POST', body: { name: 'Nope', code: 'NOPE' } })).status, 403);
});

test('HR sees every team member\'s timesheet and exports it, even when also a manager', async () => {
  const day = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  const project = await Project.create({ name: 'Beta', active: true });
  const activity = await Activity.create({ name: 'Code', active: true });
  const saved = await request('/api/timesheets', { user: u.ann, method: 'POST', body: { date: day, projectId: String(project._id), activityId: String(activity._id), hours: 3, description: 'Private detail' } });
  assert.ok([200, 201].includes(saved.status), `the entry was saved (got ${saved.status})`);
  for (const who of [u.hr, u.hrMgr]) {
    const summary = await request(`/api/timesheets/summary?from=${day}&to=${day}`, { user: who });
    assert.equal(summary.status, 200);
    assert.ok(JSON.stringify(await json(summary)).includes('Ann Team'), `${who.name} sees everyone`);
    const file = await request(`/api/timesheets/export?from=${day}&to=${day}`, { user: who });
    assert.equal(file.status, 200);
  }
  const mgrSummary = await json(await request(`/api/timesheets/summary?from=${day}&to=${day}`, { user: u.mgr }));
  assert.ok(!JSON.stringify(mgrSummary).includes('Ann Team'), 'a plain manager still sees only their own team');
  assert.equal((await request(`/api/timesheets/export?from=${day}&to=${day}`, { user: u.mgr })).status, 403);
  const progress = await request('/api/timesheets/projects', { user: u.hr });
  assert.equal(progress.status, 200);
  assert.ok(JSON.stringify(await json(progress)).includes('Beta'), 'HR sees the progress of every project');
});

test('HR keeps the holiday list and every calendar reads the change', async () => {
  const { default: Holiday } = await import('../models/Holiday.js');
  assert.equal((await request('/api/holidays', { user: u.ann, method: 'POST', body: { name: 'Nope', date: '2027-03-03' } })).status, 403);
  const created = await request('/api/holidays', { user: u.hr, method: 'POST', body: { name: 'Founders Day', date: '2027-03-03' } });
  assert.equal(created.status, 201);
  const holiday = await json(created);
  // everybody reads it back from the same list
  for (const who of [u.ann, u.mgr, u.hr, u.admin]) {
    const list = await json(await request('/api/holidays?year=2027', { user: who }));
    assert.ok(list.some(row => row.name === 'Founders Day'), `${who.name} sees the new holiday`);
  }
  // the timesheet week marks the day as a holiday for everyone
  const week = await request('/api/worklog/week?date=2027-03-03', { user: u.ann });
  assert.equal(week.status, 200);
  const day = (await json(week)).days.find(row => row.date === '2027-03-03');
  assert.equal(day.kind, 'holiday');
  assert.equal(day.label, 'Founders Day');
  assert.equal((await request(`/api/holidays/${holiday._id}`, { user: u.hr, method: 'PUT', body: { name: 'Founders Day (moved)' } })).status, 200);
  const renamed = (await json(await request('/api/worklog/week?date=2027-03-03', { user: u.ann }))).days.find(row => row.date === '2027-03-03');
  assert.equal(renamed.label, 'Founders Day (moved)');
  assert.equal((await Holiday.findById(holiday._id)).name, 'Founders Day (moved)');
  const audit = await AuditLog.findOne({ action: 'CREATE_HOLIDAY', userId: u.hr._id });
  assert.ok(audit, 'the change is recorded');
  assert.equal((await request(`/api/holidays/${holiday._id}`, { user: u.ann, method: 'DELETE' })).status, 403);
  assert.equal((await request(`/api/holidays/${holiday._id}`, { user: u.hr, method: 'DELETE' })).status, 200);
  assert.equal(await Holiday.countDocuments({ name: /Founders Day/ }), 0);
});
