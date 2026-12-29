import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-tests-only-secret-not-for-deployment';
process.env.RATE_LIMIT_MAX_REQUESTS = '2000';
process.env.TIMESHEET_ENABLED = 'true';
delete process.env.RESEND_API_KEY;
delete process.env.RESEND_FROM;

const { app } = await import('../server.js');
const { generateAccessToken } = await import('../controllers/authController.js');
const { default: User } = await import('../models/User.js');
const { default: Project } = await import('../models/Project.js');
const { default: Activity } = await import('../models/Activity.js');
const { default: TimesheetEntry } = await import('../models/TimesheetEntry.js');
const { default: Leave } = await import('../models/Leave.js');
const { istToday, addDays } = await import('../services/timesheetRules.js');
const { DEFAULTS } = await import('../services/worklogSettings.js');

// A project has a manager (a manager) and a team of employees. The team is the manager's team for leave
// approval, for the daily report (DSR) view and for project progress.

let database, server, base, users, alpha, beta, build;
const today = istToday();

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
  users = {
    pam: await make('Pam Manager', 'manager'), quinn: await make('Quinn Manager', 'manager'),
    ann: await make('Ann Employee', 'employee'), bob: await make('Bob Employee', 'employee'),
    cat: await make('Cat Employee', 'employee'), dan: await make('Dan Alone', 'employee'),
    finance: await make('Fin Manager', 'finance_manager'), admin: await make('Ada Admin', 'admin')
  };
  users.eve = await make('Eve Assigned', 'employee', { assignedSupervisor1: users.pam._id });
  alpha = await Project.create({ name: 'Alpha', managerId: users.pam._id, memberIds: [users.ann._id, users.bob._id] });
  beta = await Project.create({ name: 'Beta', managerId: users.quinn._id, memberIds: [users.cat._id, users.bob._id] });
  build = await Activity.create({ name: 'Build' });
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
const log = (user, project, hours, description, date = today) => TimesheetEntry.create({ employeeId: user._id, date, projectId: project._id, activityId: build._id, hours, description, source: 'web', createdBy: user._id, updatedBy: user._id });
const names = items => items.map(item => item.employee.name).sort();

test('admin creates a project with a manager and a team, and edits both', async () => {
  const { admin, pam, ann, bob, dan } = users;
  const created = await request('/api/projects', { user: admin, method: 'POST', body: { name: 'Gamma', managerId: String(pam._id), memberIds: [String(ann._id), String(ann._id), String(bob._id)] } });
  assert.equal(created.status, 201);
  const project = await json(created);
  assert.equal(project.memberIds.length, 2, 'a person is added once');
  const list = await json(await request('/api/projects?limit=200', { user: admin }));
  assert.deepEqual(list.items.find(item => item._id === project._id).members.map(member => member.name).sort(), ['Ann Employee', 'Bob Employee']);
  const edited = await request(`/api/projects/${project._id}`, { user: admin, method: 'PATCH', body: { memberIds: [String(dan._id)] } });
  assert.equal(edited.status, 200);
  assert.deepEqual((await json(edited)).memberIds, [String(dan._id)]);
  // Every account is also an employee, so someone who holds another role can be on a team too.
  assert.equal((await request(`/api/projects/${project._id}`, { user: admin, method: 'PATCH', body: { memberIds: [String(users.finance._id)] } })).status, 200);
  // refused: inactive, unknown, non-admin
  await User.updateOne({ _id: users.bob._id }, { $set: { isActive: false } });
  try { assert.equal((await request(`/api/projects/${project._id}`, { user: admin, method: 'PATCH', body: { memberIds: [String(users.bob._id)] } })).status, 400, 'an inactive person cannot be added'); }
  finally { await User.updateOne({ _id: users.bob._id }, { $set: { isActive: true } }); }
  assert.equal((await request(`/api/projects/${project._id}`, { user: admin, method: 'PATCH', body: { memberIds: [String(new mongoose.Types.ObjectId())] } })).status, 400);
  assert.equal((await request(`/api/projects/${project._id}`, { user: pam, method: 'PATCH', body: { memberIds: [] } })).status, 403, 'a manager cannot change their own team');
  assert.equal((await request(`/api/projects/${project._id}`, { user: admin, method: 'PATCH', body: { memberIds: [] } })).status, 200, 'the team can be emptied');
  await Project.deleteOne({ _id: project._id });
});

test('the manager sees their team\'s reports for a day, with status, and nobody else\'s', async () => {
  await TimesheetEntry.deleteMany({}); await Leave.deleteMany({});
  await log(users.ann, alpha, 6, 'Built the login page');
  await log(users.bob, beta, 2, 'Reviewed things');
  await log(users.eve, alpha, 3, 'Assigned team member work');
  const response = await request(`/api/timesheets/team?date=${today}`, { user: users.pam });
  assert.equal(response.status, 200);
  const body = await json(response);
  assert.deepEqual(names(body.items), ['Ann Employee', 'Bob Employee', 'Eve Assigned'], 'project members plus people assigned on their record, not Cat or Dan');
  const ann = body.items.find(item => item.employee.name === 'Ann Employee');
  assert.equal(ann.status, 'reported');
  assert.equal(ann.entries[0].description, 'Built the login page', 'the manager reads the report itself');
  assert.equal(ann.entries[0].project.name, 'Alpha');
  const quinn = await json(await request(`/api/timesheets/team?date=${today}`, { user: users.quinn }));
  assert.deepEqual(names(quinn.items), ['Bob Employee', 'Cat Employee'], 'Bob is on both projects, so both managers see him');
  // Days off come from the timesheet settings (default: Monday to Saturday are working days).
  const weekendToday = !DEFAULTS.workingDays.includes(new Date(`${today}T00:00:00Z`).getUTCDay());
  assert.equal(quinn.items.find(item => item.employee.name === 'Cat Employee').status, weekendToday ? 'off' : 'missing');
});

test('a person on approved leave is not listed as missing, and a pending request still is', async () => {
  await TimesheetEntry.deleteMany({}); await Leave.deleteMany({});
  const make = (employee, status, extra = {}) => Leave.create({ leaveId: `l_${employee.name}_${status}`, employeeId: employee._id, type: 'Planned Leave', startDate: new Date(`${today}T00:00:00+05:30`), endDate: new Date(`${today}T00:00:00+05:30`), isFullDay: true, reason: 'x', status, createdBy: employee._id, ...extra });
  await make(users.ann, 'approved');
  await make(users.eve, 'submitted');
  const body = await json(await request(`/api/timesheets/team?date=${today}`, { user: users.pam }));
  const status = name => body.items.find(item => item.employee.name === name).status;
  const weekend = !DEFAULTS.workingDays.includes(new Date(`${today}T00:00:00Z`).getUTCDay());
  if (weekend) { assert.equal(body.dayOff, 'Weekend'); assert.equal(status('Eve Assigned'), 'off'); }
  else assert.equal(status('Eve Assigned'), 'missing');
  // On a weekend everybody is simply off, leave or not.
  assert.equal(status('Ann Employee'), weekend ? 'off' : 'leave');
  assert.equal(body.summary.onLeave, weekend ? 0 : 1);
});

test('only managers, finance and admin can open the team view; dates are validated', async () => {
  assert.equal((await request('/api/timesheets/team', { user: users.ann })).status, 403);
  assert.equal((await request('/api/timesheets/team?date=2026-13-45', { user: users.pam })).status, 400);
  const all = await json(await request(`/api/timesheets/team?date=${today}`, { user: users.admin }));
  assert.equal(all.items.length, 9, 'admin sees every active account: everyone logs time');
  assert.equal((await request(`/api/timesheets/team?date=${today}`, { user: users.finance })).status, 200);
});

test('a manager can open the timesheet of a team member, not of someone else\'s', async () => {
  const from = addDays(today, -3);
  assert.equal((await request(`/api/timesheets/employee/${users.ann._id}?from=${from}&to=${today}`, { user: users.pam })).status, 200);
  assert.equal((await request(`/api/timesheets/employee/${users.cat._id}?from=${from}&to=${today}`, { user: users.pam })).status, 404);
  const summary = await json(await request(`/api/timesheets/summary?from=${from}&to=${today}`, { user: users.pam }));
  assert.deepEqual(names(summary.items), ['Ann Employee', 'Bob Employee', 'Eve Assigned']);
});

test('leave of a project team member goes to the project manager; others do not see it', async () => {
  await Leave.deleteMany({});
  const ask = async (user) => (await json(await request('/api/leaves', { user, method: 'POST', body: { type: 'Planned Leave', startDate: '2027-02-02T00:00:00+05:30', endDate: '2027-02-03T00:00:00+05:30', reason: 'Trip' } }))).leave;
  const ann = await ask(users.ann); const cat = await ask(users.cat); const dan = await ask(users.dan); const bob = await ask(users.bob);
  const pending = async user => (await json(await request('/api/leaves/pending', { user }))).leaves.map(leave => leave.employeeId.name).sort();
  assert.deepEqual(await pending(users.pam), ['Ann Employee', 'Bob Employee']);
  assert.deepEqual(await pending(users.quinn), ['Bob Employee', 'Cat Employee']);
  assert.deepEqual(await pending(users.admin), ['Dan Alone'], 'admin decides only after the Manager, or at once for people nobody manages');
  const waiting = (await json(await request('/api/leaves/pending', { user: users.admin }))).waiting.map(leave => leave.employeeId.name).sort();
  assert.deepEqual(waiting, ['Ann Employee', 'Bob Employee', 'Cat Employee'], 'the rest are listed as waiting for the Manager');
  const decide = (user, leave) => request(`/api/leaves/${leave._id}/approve`, { user, method: 'POST', body: { action: 'approve', notes: 'ok' } });
  assert.equal((await decide(users.quinn, ann)).status, 403);
  assert.equal((await decide(users.pam, ann)).status, 200);
  assert.equal((await decide(users.quinn, cat)).status, 200);
  assert.equal((await decide(users.admin, dan)).status, 200);
  assert.equal((await decide(users.quinn, bob)).status, 200, 'either of two managers may decide');
  assert.equal((await decide(users.pam, bob)).status, 403, 'and then it is decided');
});

test('a removed project (inactive) no longer puts people on a team, and the progress screen lists the team with zero hours', async () => {
  await TimesheetEntry.deleteMany({});
  await log(users.ann, alpha, 4, 'x');
  const progress = await json(await request(`/api/timesheets/projects/${alpha._id}`, { user: users.pam }));
  const members = progress.members.map(member => [member.employee.name, member.hours, member.onTeam]);
  assert.deepEqual(members.sort(), [['Ann Employee', 4, true], ['Bob Employee', 0, true]]);
  assert.equal(progress.summary.teamSize, 2);
  assert.equal(progress.summary.people, 1, 'people counts those with hours');
  assert.ok(!JSON.stringify(progress).includes('description'), 'progress never carries descriptions');
  await Project.updateOne({ _id: beta._id }, { $set: { active: false } });
  try {
    const pending = (await json(await request('/api/leaves/pending', { user: users.quinn }))).leaves;
    assert.equal(pending.length, 0, 'Quinn\'s only project is inactive');
  } finally { await Project.updateOne({ _id: beta._id }, { $set: { active: true } }); }
});
