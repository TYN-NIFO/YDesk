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
const { default: Client } = await import('../models/Client.js');
const { default: Project } = await import('../models/Project.js');
const { default: Activity } = await import('../models/Activity.js');
const { default: AuditLog } = await import('../models/AuditLog.js');
const { default: TimesheetEntry } = await import('../models/TimesheetEntry.js');
const { istToday, addDays } = await import('../services/timesheetRules.js');

let database, server, base, users, alpha, beta, build, review;
const today = () => istToday();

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
    ann: await make('Ann Employee', 'employee'),
    bob: await make('Bob Employee', 'employee'),
    cat: await make('Cat Employee', 'employee'),
    pam: await make('Pam Manager', 'manager'),   // a project manager is a manager
    sue: await make('Sue Manager', 'manager'),
    gone: await make('Gus Gone', 'manager', { isActive: false }),
    finance: await make('Fin Manager', 'finance_manager'),
    admin: await make('Ada Admin', 'admin')
  };
  const client = await Client.create({ name: 'C-LTV', code: 'C06' });
  alpha = await Project.create({ name: 'Alpha Project', code: 'ALP', clientId: client._id, managerId: users.pam._id });
  beta = await Project.create({ name: 'Beta Project', code: 'BET' });
  build = await Activity.create({ name: 'Build' });
  review = await Activity.create({ name: 'Review' });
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
const log = (employee, date, hours, over = {}) => TimesheetEntry.create({
  employeeId: employee._id, date, projectId: alpha._id, activityId: build._id, hours, description: 'Secret client work notes',
  source: 'web', createdBy: employee._id, updatedBy: employee._id, ...over
});
const fresh = () => TimesheetEntry.deleteMany({});

test('admin assigns, changes and clears a project manager; bad managers are refused', async () => {
  const { admin, ann, sue, gone } = users;
  assert.equal((await request('/api/projects', { user: admin, method: 'POST', body: { name: 'Bad Boss', managerId: String(ann._id) } })).status, 400, 'an employee cannot be the project manager');
  assert.equal((await request('/api/projects', { user: admin, method: 'POST', body: { name: 'Bad Boss', managerId: String(users.finance._id) } })).status, 400, 'nor can finance');
  const created = await request('/api/projects', { user: admin, method: 'POST', body: { name: 'New Thing', managerId: String(sue._id) } });
  assert.equal(created.status, 201);
  const project = await json(created);
  assert.equal(String(project.managerId), String(sue._id));
  const audit = await AuditLog.findOne({ action: 'CREATE_PROJECT', resourceId: project._id });
  assert.equal(String(audit.details.managerId), String(sue._id));

  const list = await json(await request('/api/projects?limit=200', { user: ann }));
  assert.equal(list.items.find(item => item._id === project._id).manager.name, 'Sue Manager');
  assert.equal(list.items.find(item => item.name === 'Beta Project').manager, null);

  assert.equal((await request(`/api/projects/${project._id}`, { user: admin, method: 'PATCH', body: { managerId: String(new mongoose.Types.ObjectId()) } })).status, 400, 'unknown user');
  assert.equal((await request(`/api/projects/${project._id}`, { user: admin, method: 'PATCH', body: { managerId: String(gone._id) } })).status, 400, 'inactive user');
  assert.equal((await request(`/api/projects/${project._id}`, { user: ann, method: 'PATCH', body: { managerId: String(ann._id) } })).status, 403, 'only an admin assigns');

  const moved = await request(`/api/projects/${project._id}`, { user: admin, method: 'PATCH', body: { managerId: String(users.pam._id) } });
  assert.equal((await json(moved)).managerId, String(users.pam._id));
  assert.equal((await AuditLog.findOne({ action: 'UPDATE_PROJECT', resourceId: project._id })).details.managerId, String(users.pam._id));

  const cleared = await request(`/api/projects/${project._id}`, { user: admin, method: 'PATCH', body: { managerId: null } });
  assert.equal((await json(cleared)).managerId, null);
});

test('a manager who was deactivated stays on the project and the project can still be edited', async () => {
  const { admin, gone } = users;
  const project = await Project.create({ name: 'Legacy', managerId: gone._id });
  const sameManager = await request(`/api/projects/${project._id}`, { user: admin, method: 'PATCH', body: { name: 'Legacy 2', managerId: String(gone._id) } });
  assert.equal(sameManager.status, 200);
  assert.equal(String((await json(sameManager)).managerId), String(gone._id));
});

test('everyone sees only the projects they manage; admin and finance see all', async () => {
  const mine = await json(await request('/api/timesheets/projects', { user: users.pam }));
  assert.deepEqual(mine.items.map(item => item.project.name), ['Alpha Project']);
  assert.equal(mine.canSeeAll, false);
  assert.equal(mine.items[0].project.manager.name, 'Pam Manager');
  assert.equal(mine.items[0].project.client, 'C-LTV');

  for (const role of ['ann', 'sue']) {
    const none = await json(await request('/api/timesheets/projects', { user: users[role] }));
    assert.deepEqual(none.items, [], `${role} manages nothing`);
  }
  for (const role of ['admin', 'finance']) {
    const all = await json(await request('/api/timesheets/projects', { user: users[role] }));
    const names = all.items.map(item => item.project.name);
    assert.ok(names.includes('Alpha Project') && names.includes('Beta Project'), `${role} sees every project`);
    assert.equal(all.canSeeAll, true);
  }
  assert.equal((await request('/api/timesheets/projects')).status, 401, 'signing in is required');
});

test('project progress shows who worked, hours, weeks and activities, and never the work notes', async () => {
  await fresh();
  const { ann, bob, pam } = users;
  const t = today();
  await log(ann, t, 3);
  await log(ann, t, 2, { activityId: review._id });
  await log(bob, t, 4);
  await log(bob, addDays(t, -300), 10);          // long ago: outside a 30-day range, inside a wide one
  await log(ann, t, 5, { projectId: beta._id }); // another project: never part of Alpha

  const response = await request(`/api/timesheets/projects/${alpha._id}?from=${addDays(t, -30)}&to=${t}`, { user: pam });
  assert.equal(response.status, 200);
  const text = await response.text();
  assert.ok(!text.includes('Secret client work notes'), 'no work descriptions in the answer');
  const data = JSON.parse(text);
  assert.equal(data.project.name, 'Alpha Project');
  assert.equal(data.summary.hours, 9);
  assert.equal(data.summary.people, 2);
  assert.equal(data.summary.totalHours, 19);
  assert.equal(data.summary.allTimePeople, 2);
  assert.equal(data.summary.lastDate, t);
  assert.deepEqual(data.members.map(member => [member.employee.name, member.hours, member.totalHours, member.days]), [['Ann Employee', 5, 5, 1], ['Bob Employee', 4, 14, 1]]);
  assert.deepEqual(data.members.find(member => member.employee.name === 'Ann Employee').activities, [{ name: 'Build', hours: 3 }, { name: 'Review', hours: 2 }]);
  assert.deepEqual(data.activities, [{ name: 'Build', hours: 7 }, { name: 'Review', hours: 2 }]);
  assert.equal(data.weeks.reduce((sum, week) => sum + week.hours, 0), 9);
  assert.ok(data.summary.thisWeek >= 9 && data.summary.thisMonth >= data.summary.thisWeek, 'today is in this week and this month');

  const wide = await json(await request(`/api/timesheets/projects/${alpha._id}?from=${addDays(t, -360)}&to=${t}`, { user: pam }));
  assert.equal(wide.summary.hours, 19, 'range is respected');

  const list = await json(await request(`/api/timesheets/projects?from=${addDays(t, -30)}&to=${t}`, { user: pam }));
  assert.deepEqual([list.items[0].hours, list.items[0].people, list.items[0].totalHours, list.items[0].lastDate], [9, 2, 19, t]);
  await fresh();
});

test('a project outside your view looks like it does not exist', async () => {
  const { ann, sue, pam, admin, finance } = users;
  for (const user of [ann, sue]) assert.equal((await request(`/api/timesheets/projects/${alpha._id}`, { user })).status, 404);
  assert.equal((await request(`/api/timesheets/projects/${beta._id}`, { user: pam })).status, 404, 'manager of another project');
  for (const user of [admin, finance]) assert.equal((await request(`/api/timesheets/projects/${beta._id}`, { user })).status, 200);
  assert.equal((await request('/api/timesheets/projects/not-an-id', { user: admin })).status, 400);
  assert.equal((await request(`/api/timesheets/projects/${new mongoose.Types.ObjectId()}`, { user: admin })).status, 404);
});

test('bad date ranges are refused', async () => {
  const { admin } = users;
  assert.equal((await request('/api/timesheets/projects?from=2026-13-01', { user: admin })).status, 400);
  assert.equal((await request('/api/timesheets/projects?from=2026-05-02&to=2026-05-01', { user: admin })).status, 400);
  assert.equal((await request('/api/timesheets/projects?from=2020-01-01&to=2026-01-01', { user: admin })).status, 400);
  assert.equal((await request(`/api/timesheets/projects/${alpha._id}?from=2026-13-01`, { user: admin })).status, 400);
});
