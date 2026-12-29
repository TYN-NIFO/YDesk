// System-test fixes for people and feedback: activating a deactivated person (YD-BUG-001), feedback status moves checked
// against the status the handler saw (YD-BUG-014), and user audit lines with IP address and roles before/after (YD-BUG-028).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-tests-only-secret-not-for-deployment';
process.env.RATE_LIMIT_MAX_REQUESTS = '5000';
for (const key of ['RESEND_API_KEY', 'RESEND_FROM', 'SENDGRID_API_KEY']) delete process.env[key];

const { app } = await import('../server.js');
const { generateAccessToken } = await import('../controllers/authController.js');
const { default: User } = await import('../models/User.js');
const { default: Grievance } = await import('../models/Grievance.js');
const { default: AuditLog } = await import('../models/AuditLog.js');
const { default: smtpService } = await import('../services/emailService.js');
const { default: gridService } = await import('../services/sendgridEmailService.js');
const { default: resendService } = await import('../services/resendEmailService.js');

let database, server, base;
const users = {};

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const make = async (key, roles, extra = {}) => {
    const user = new User({ _id: new mongoose.Types.ObjectId(), name: `sitp ${key}`, email: `sitp-${key}@example.test`, roles, department: 'QA', ...extra });
    user.createdBy = user._id;
    user.password = 'TestPassword123!';
    users[key] = await user.save();
  };
  await make('admin', ['employee', 'admin']);
  await make('hr', ['employee', 'hr']);
  await make('employee', ['employee']);
  await make('handler1', ['employee', 'admin'], { grievanceAccess: 'handler' });
  await make('handler2', ['employee', 'hr'], { grievanceAccess: 'handler' });
  smtpService.sendEmail = gridService.sendEmail = resendService.sendEmail = async () => ({ success: true });
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

beforeEach(() => AuditLog.deleteMany({}));

async function api(path, { user, method = 'GET', body } = {}) {
  const headers = {};
  if (user) headers.Authorization = `Bearer ${generateAccessToken(await User.findById(user._id))}`;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${base}/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, data: await response.json().catch(() => null) };
}

const signIn = email => api('/auth/token/', { method: 'POST', body: { email, password: 'TestPassword123!' } });

// ---------------------------------------------------------------- YD-BUG-001
test('YD-BUG-001: an administrator can activate a deactivated person, who can then sign in again; it is audited', async () => {
  const person = users.employee;
  assert.equal((await api(`/users/${person._id}/deactivate`, { user: users.admin, method: 'PATCH' })).status, 200);
  assert.equal((await signIn(person.email)).status, 401, 'a deactivated person cannot sign in');

  // Editing the person cannot switch them back on: only the activate action does that.
  await api(`/users/${person._id}`, { user: users.admin, method: 'PATCH', body: { name: person.name, email: person.email, isActive: true } });
  assert.equal((await User.findById(person._id)).isActive, false);

  const activated = await api(`/users/${person._id}/activate`, { user: users.admin, method: 'PATCH' });
  assert.equal(activated.status, 200);
  assert.equal(activated.data.message, 'User activated successfully');
  assert.equal((await User.findById(person._id)).isActive, true);
  assert.equal((await signIn(person.email)).status, 200, 'they can sign in again');

  const line = await AuditLog.findOne({ action: 'ACTIVATE_USER' }).lean();
  assert.ok(line, 'the activation is audited');
  assert.equal(String(line.userId), String(users.admin._id));
  assert.equal(String(line.details.targetUserId), String(person._id));
  assert.ok(line.ipAddress, 'with the IP address');
});

test('YD-BUG-001: HR and administrators may activate (HR not an administrator), not on their own account, and an unknown person is 404', async () => {
  await User.updateOne({ _id: users.employee._id }, { isActive: false });
  assert.equal((await api(`/users/${users.employee._id}/activate`, { user: users.employee, method: 'PATCH' })).status, 401, 'a deactivated person has no access at all');
  assert.equal((await User.findById(users.employee._id)).isActive, false);
  assert.equal((await api(`/users/${users.employee._id}/activate`, { user: users.hr, method: 'PATCH' })).status, 200, 'HR runs people');
  assert.equal((await User.findById(users.employee._id)).isActive, true);
  assert.equal((await api(`/users/${users.admin._id}/activate`, { user: users.hr, method: 'PATCH' })).status, 403, 'but not an administrator account');

  const self = await api(`/users/${users.admin._id}/activate`, { user: users.admin, method: 'PATCH' });
  assert.equal(self.status, 400);
  assert.equal(self.data.error, 'You cannot activate your own account');
  assert.equal((await api(`/users/${new mongoose.Types.ObjectId()}/activate`, { user: users.admin, method: 'PATCH' })).status, 404);
  await User.updateOne({ _id: users.employee._id }, { isActive: true });
});

test('YD-BUG-001: deactivated people stay listed and can be filtered by status', async () => {
  await User.updateOne({ _id: users.employee._id }, { isActive: false });
  const inactive = await api('/users?status=inactive', { user: users.admin });
  assert.equal(inactive.status, 200);
  assert.deepEqual(inactive.data.map(user => user.email), [users.employee.email]);
  assert.ok((await api('/users', { user: users.admin })).data.some(user => user.email === users.employee.email));
  await User.updateOne({ _id: users.employee._id }, { isActive: true });
});

// ---------------------------------------------------------------- YD-BUG-028
test('YD-BUG-028: user create and update audit lines carry the IP address and the roles before and after', async () => {
  const created = await api('/users', { user: users.admin, method: 'POST', body: { name: 'Audit Person', email: 'sitp-audit@example.test', password: 'TestPassword123!', roles: ['employee'], department: 'QA' } });
  assert.equal(created.status, 201);
  const createLine = await AuditLog.findOne({ action: 'CREATE_USER' }).lean();
  assert.ok(createLine.ipAddress, 'CREATE_USER has the IP address');
  assert.ok(createLine.userAgent);
  assert.deepEqual(createLine.details.rolesBefore, []);
  assert.deepEqual(createLine.details.rolesAfter, ['employee']);

  const updated = await api(`/users/${created.data._id}`, { user: users.admin, method: 'PATCH', body: { name: 'Audit Person', email: 'sitp-audit@example.test', roles: ['employee', 'manager'], supervisorLevel: 1, department: 'QA' } });
  assert.equal(updated.status, 200);
  const updateLine = await AuditLog.findOne({ action: 'UPDATE_USER' }).lean();
  assert.ok(updateLine.ipAddress, 'UPDATE_USER has the IP address');
  assert.equal(String(updateLine.userId), String(users.admin._id));
  assert.deepEqual(updateLine.details.rolesBefore, ['employee']);
  assert.deepEqual(updateLine.details.rolesAfter, ['employee', 'manager']);
  assert.deepEqual(updateLine.details.before.roles, ['employee']);
  assert.equal(updateLine.details.changes.supervisorLevel, 1);
  await User.deleteOne({ _id: created.data._id });
});

test('YD-BUG-028: sign-in audit lines fill the top-level IP address', async () => {
  assert.equal((await signIn(users.hr.email)).status, 200);
  const line = await AuditLog.findOne({ userId: users.hr._id, resource: 'AUTH' }).lean();
  assert.ok(line, 'the sign-in is audited');
  assert.ok(line.ipAddress, 'with the IP address at the top level');
});

// ---------------------------------------------------------------- YD-BUG-014
const seed = () => Grievance.create({
  employeeId: users.employee._id, category: 'Other', subject: 'sitp subject', description: 'sitp description text', feedbackType: 'concern',
  statusHistory: [{ status: 'submitted', changedBy: users.employee._id }]
});

test('YD-BUG-014: a status move decided on a stale screen is refused with 409 and nothing changes', async () => {
  const grievance = await seed();
  const path = `/feedback/${grievance.grievanceId}/status`;
  // Both handlers opened it while it was Submitted. Handler 1 moves it first.
  const first = await api(path, { user: users.handler1, method: 'PATCH', body: { status: 'under_review', expectedStatus: 'submitted' } });
  assert.equal(first.status, 200);
  // Handler 2, still looking at Submitted, tries to close it.
  const stale = await api(path, { user: users.handler2, method: 'PATCH', body: { status: 'closed', note: 'Closing this one', expectedStatus: 'submitted' } });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.error, 'This feedback was just updated by someone else. Reload it and try again.');
  assert.equal(stale.data.currentStatus, 'under_review');
  const saved = await Grievance.findById(grievance._id).lean();
  assert.equal(saved.status, 'under_review');
  assert.deepEqual(saved.statusHistory.map(entry => entry.status), ['submitted', 'under_review']);

  // After reloading (expected status now under_review) the move goes through.
  const fresh = await api(path, { user: users.handler2, method: 'PATCH', body: { status: 'closed', note: 'Closing this one', expectedStatus: 'under_review' } });
  assert.equal(fresh.status, 200);
  assert.equal(fresh.data.grievance.status, 'closed');
});

test('YD-BUG-014: two moves sent at once from the same screen: only one is applied', async () => {
  const grievance = await seed();
  await Grievance.updateOne({ _id: grievance._id }, { status: 'under_review', $push: { statusHistory: { status: 'under_review', changedBy: users.handler1._id } } });
  const path = `/feedback/${grievance.grievanceId}/status`;
  const [resolve, close] = await Promise.all([
    api(path, { user: users.handler1, method: 'PATCH', body: { status: 'resolved', note: 'Resolved it', expectedStatus: 'under_review' } }),
    api(path, { user: users.handler2, method: 'PATCH', body: { status: 'closed', note: 'Closed it', expectedStatus: 'under_review' } })
  ]);
  assert.deepEqual([resolve.status, close.status].sort(), [200, 409]);
  const saved = await Grievance.findById(grievance._id).lean();
  assert.equal(saved.statusHistory.length, 3, 'only one move was recorded');
});
