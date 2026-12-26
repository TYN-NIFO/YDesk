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
const { default: Claim } = await import('../models/Claim.js');
const { default: Leave } = await import('../models/Leave.js');
const { default: Grievance } = await import('../models/Grievance.js');
const { default: TimesheetEntry } = await import('../models/TimesheetEntry.js');
const { default: Project } = await import('../models/Project.js');
const { default: Activity } = await import('../models/Activity.js');
const { istToday } = await import('../services/timesheetRules.js');

// One account, several roles. A manager, finance manager or admin is also an employee: the same login does their role
// work AND their own expenses, leave, feedback and time.
const ELEVATED = ['admin', 'finance_manager', 'manager'];

let database, server, base, users;

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const make = async (name, role) => {
    const user = new User({ _id: new mongoose.Types.ObjectId(), name, email: `${name.toLowerCase().replace(/\s/g, '')}@example.test`, role });
    user.createdBy = user._id;
    user.password = 'TestPassword123!';
    return user.save();
  };
  users = {
    employee: await make('Emma Employee', 'employee'),
    manager: await make('Sue Manager', 'manager'),
    finance_manager: await make('Fin Manager', 'finance_manager'),
    admin: await make('Ada Admin', 'admin')
  };
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

async function send(path, user, { method = 'POST', json, form } = {}) {
  const headers = { Authorization: `Bearer ${generateAccessToken(await User.findById(user._id))}` };
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  if (form) body = form;
  return fetch(`${base}${path}`, { method, headers, body });
}

const claimForm = () => { const form = new FormData(); form.append('claimData', '{}'); form.append('fileMapping', '{}'); return form; };
const tomorrow = () => new Date(Date.now() + 36 * 3600e3).toISOString().slice(0, 10);

const attempts = [
  ['expense claim', user => send('/api/claims', user, { form: claimForm() })],
  ['leave request', user => send('/api/leaves', user, { json: { leaveType: 'leave', startDate: tomorrow(), endDate: tomorrow(), reason: 'Family function' } })],
  ['feedback', user => send('/api/feedback', user, { json: { category: 'Ideas & Suggestions', feedbackType: 'suggestion', subject: 'A better onboarding checklist', description: 'Please consider adding a shared onboarding checklist for the team.' } })],
  ['timesheet entry', async user => {
    const project = await Project.create({ name: `P-${user.role}` });
    const activity = await Activity.create({ name: `A-${user.role}` });
    return send('/api/timesheets', user, { json: { date: istToday(), projectId: String(project._id), activityId: String(activity._id), hours: 1, description: 'Should not be saved' } });
  }]
];

for (const role of ELEVATED) {
  test(`${role}: the same account can also create its own expense, leave request, feedback and timesheet entry`, async () => {
    const user = users[role];
    assert.ok(user.roles.includes('employee') && user.roles.includes(role), 'the account holds employee and its role');
    for (const [what, attempt] of attempts) {
      const response = await attempt(user);
      assert.notEqual(response.status, 403, `${what} is not refused`);
      assert.notEqual(response.status, 401);
    }
    assert.equal(await Grievance.countDocuments({ employeeId: user._id }), 1, 'feedback was created');
    assert.equal(await TimesheetEntry.countDocuments({ employeeId: user._id }), 1, 'time was logged');
  });
}

test('employee logins are not affected: the same requests get past the role check', async () => {
  for (const [what, attempt] of attempts.slice(0, 3)) {
    const response = await attempt(users.employee);
    assert.notEqual(response.status, 403, `${what} is not refused for an employee`);
    assert.notEqual(response.status, 401);
  }
  // A real feedback entry really is created for the employee.
  assert.equal(await Grievance.countDocuments({ employeeId: users.employee._id }), 1);
});

test('an old account that holds no current role (the removed Executive role) cannot sign in or use the API', async () => {
  // The migration gives a retired role an empty list of roles, so such an account exists. It is refused with a clear message.
  const old = await User.findOne({ email: users.employee.email });
  await User.collection.updateOne({ _id: old._id }, { $set: { roles: [] } });
  try {
    const login = await fetch(`${base}/api/auth/token/`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: old.email, password: 'TestPassword123!' }) });
    assert.equal(login.status, 403);
    assert.match((await login.json()).details, /role has been removed/);
    const wrong = await fetch(`${base}/api/auth/token/`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: old.email, password: 'WrongPassword!' }) });
    assert.equal(wrong.status, 401, 'a wrong password still looks like any other failed login');
    const token = generateAccessToken(await User.findById(old._id));
    const api = await fetch(`${base}/api/claims`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(api.status, 403);
  } finally {
    await User.collection.updateOne({ _id: old._id }, { $set: { roles: ['employee'] } });
  }
  assert.equal((await send('/api/claims', users.employee, { method: 'GET' })).status, 200, 'restored account works again');
});

test('role logins can still do their role work: read team timesheets, review and approve', async () => {
  assert.equal((await send('/api/timesheets/summary', users.manager, { method: 'GET' })).status, 200);
  assert.equal((await send('/api/timesheets/summary', users.admin, { method: 'GET' })).status, 200);
  assert.equal((await send('/api/claims', users.finance_manager, { method: 'GET' })).status, 200);
  assert.equal((await send('/api/claims', users.manager, { method: 'GET' })).status, 200);
  assert.equal((await send('/api/feedback/meta', users.admin, { method: 'GET' })).status, 200);
});

test('the migration turns every old single role into a roles list, one account at a time, and only once', async () => {
  const { migrateRolesToArray } = await import('../services/roleMigration.js');
  const old = (name, role, extra = {}) => ({ name, email: `${name}@old.test`, role, isActive: true, supervisorLevel: null, createdAt: new Date(), updatedAt: new Date(), ...extra });
  const made = await User.collection.insertMany([
    old('o-emp', 'employee'), old('o-sup', 'supervisor', { supervisorLevel: 1 }), old('o-mgr', 'manager'), old('o-adm', 'admin'),
    old('o-hr', 'hr'), old('o-fin', 'finance_manager'), old('o-exe', 'executive'),
    { ...old('o-done', 'manager'), roles: ['employee', 'manager', 'hr'] }
  ]);
  assert.equal(await migrateRolesToArray(), 7, 'the account that already has roles is left alone');
  const roles = async name => (await User.collection.findOne({ email: `${name}@old.test` })).roles;
  assert.deepEqual(await roles('o-emp'), ['employee']);
  assert.deepEqual(await roles('o-sup'), ['employee', 'manager'], 'the older name Supervisor becomes Manager');
  assert.deepEqual(await roles('o-mgr'), ['employee', 'manager']);
  assert.deepEqual(await roles('o-adm'), ['employee', 'admin']);
  assert.deepEqual(await roles('o-hr'), ['employee', 'hr']);
  assert.deepEqual(await roles('o-fin'), ['employee', 'finance_manager']);
  assert.deepEqual(await roles('o-exe'), ['employee', 'hr'], 'a former executive becomes HR (final leave approver and company insights)');
  assert.deepEqual(await roles('o-done'), ['employee', 'manager', 'hr'], 'untouched');
  assert.equal((await User.collection.findOne({ email: 'o-sup@old.test' })).supervisorLevel, 1, 'nothing else about the account changes');
  assert.equal(await migrateRolesToArray(), 0, 'running it again does nothing');
  assert.ok(made.insertedCount === 8);
});

test('an account always keeps the employee role, and the role shortcut still works', async () => {
  const user = new User({ name: 'Short Cut', email: 'shortcut@example.test', roles: ['manager', 'hr', 'hr'] });
  await user.validate().catch(() => {});
  assert.deepEqual(user.roles, ['employee', 'manager', 'hr'], 'employee added, duplicates removed');
  assert.equal(user.role, 'hr', 'one label for the highest role');
  const legacy = new User({ name: 'Old Style', email: 'oldstyle@example.test', role: 'finance_manager' });
  assert.deepEqual(legacy.roles, ['employee', 'finance_manager']);
  assert.deepEqual(new User({ name: 'Plain', email: 'plain@example.test' }).roles, ['employee']);
  await assert.rejects(new User({ name: 'Bad', email: 'bad@example.test', roles: ['employee', 'owner'] }).validate(), /roles/);
});
