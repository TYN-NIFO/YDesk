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
const { default: AuditLog } = await import('../models/AuditLog.js');

let database, server, base, admin, employee;

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const makeUser = async (role) => {
    const user = new User({ _id: new mongoose.Types.ObjectId(), name: role, email: `${role}@example.test`, role });
    user.createdBy = user._id;
    user.password = 'TestPassword123!';
    return user.save();
  };
  admin = await makeUser('admin');
  employee = await makeUser('employee');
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
const json = async response => response.json();

test('only administrators can create or change clients, projects and activities', async () => {
  for (const path of ['/api/clients', '/api/projects', '/api/activities']) {
    assert.equal((await request(path)).status, 401);
    assert.equal((await request(path, { user: employee, method: 'POST', body: { name: 'X', code: 'X' } })).status, 403);
  }
  const created = await json(await request('/api/clients', { user: admin, method: 'POST', body: { name: 'C-Voltas', code: 'C-V-1' } }));
  assert.equal((await request(`/api/clients/${created._id}`, { user: employee, method: 'PATCH', body: { active: false } })).status, 403);
});

test('clients, projects and activities link together and reject bad input', async () => {
  const client = await json(await request('/api/clients', { user: admin, method: 'POST', body: { name: 'TYN-Internal', code: 'TYN' } }));
  assert.equal(client.active, true);

  const duplicate = await request('/api/clients', { user: admin, method: 'POST', body: { name: 'Another', code: 'TYN' } });
  assert.equal(duplicate.status, 409);
  assert.equal((await request('/api/clients', { user: admin, method: 'POST', body: { name: '  ', code: 'Z' } })).status, 400);
  assert.equal((await request('/api/clients', { user: admin, method: 'POST', body: { name: 'Ok', code: 'OK', role: 'admin' } })).status, 400, 'unknown fields are refused');

  const project = await json(await request('/api/projects', { user: admin, method: 'POST', body: { name: 'TYN - HR', code: 'TYN-HR', clientId: client._id, openProjectId: '42' } }));
  assert.equal(project.clientId, client._id);
  assert.equal((await request('/api/projects', { user: admin, method: 'POST', body: { name: 'Other', code: 'OTH', openProjectId: '42' } })).status, 409, 'one OpenProject project maps to one YDesk project');
  assert.equal((await request('/api/projects', { user: admin, method: 'POST', body: { name: 'Ghost', code: 'GH', clientId: new mongoose.Types.ObjectId().toString() } })).status, 400);

  const shared = await json(await request('/api/activities', { user: admin, method: 'POST', body: { name: 'Internal Discussion', code: 'ID-1' } }));
  const own = await json(await request('/api/activities', { user: admin, method: 'POST', body: { name: 'HR Review', code: 'HR-R', projectId: project._id } }));
  const unrelated = await json(await request('/api/projects', { user: admin, method: 'POST', body: { name: 'Website', code: 'WEB' } }));
  await request('/api/activities', { user: admin, method: 'POST', body: { name: 'Web Build', code: 'WEB-B', projectId: unrelated._id } });

  const forProject = await json(await request(`/api/activities?projectId=${project._id}`, { user: employee }));
  assert.deepEqual(forProject.items.map(a => a.code).sort(), ['HR-R', 'ID-1'], 'a project sees its own activities plus the shared ones');
  assert.ok(shared._id && own._id);
});

test('deactivated items are hidden from employees, kept for admins and audited', async () => {
  const project = await json(await request('/api/projects', { user: admin, method: 'POST', body: { name: 'Old Pilot', code: 'OLD-1' } }));
  const off = await request(`/api/projects/${project._id}`, { user: admin, method: 'PATCH', body: { active: false } });
  assert.equal((await json(off)).active, false);

  const employeeView = await json(await request('/api/projects?q=old', { user: employee }));
  assert.equal(employeeView.items.length, 0);
  const employeeAll = await json(await request('/api/projects?q=old&includeInactive=true', { user: employee }));
  assert.equal(employeeAll.items.length, 0, 'employees cannot ask for inactive items');
  const adminAll = await json(await request('/api/projects?q=old&includeInactive=true', { user: admin }));
  assert.equal(adminAll.items.length, 1);

  assert.equal((await request(`/api/projects/${project._id}`, { user: admin, method: 'DELETE' })).status, 404, 'there is no delete');
  assert.equal((await request(`/api/projects/${project._id}`, { user: admin, method: 'PATCH', body: {} })).status, 400);
  assert.equal((await request('/api/projects/not-an-id', { user: admin, method: 'PATCH', body: { active: true } })).status, 400);

  const actions = (await AuditLog.find({ resourceId: project._id }).sort({ createdAt: 1 })).map(log => log.action);
  assert.deepEqual(actions, ['CREATE_PROJECT', 'DEACTIVATE_PROJECT']);
});

test('the code is optional and only has to be unique when it is given', async () => {
  const first = await json(await request('/api/clients', { user: admin, method: 'POST', body: { name: 'No code one' } }));
  const second = await request('/api/clients', { user: admin, method: 'POST', body: { name: 'No code two', code: '' } });
  assert.equal(second.status, 201, 'two items without a code do not clash');
  assert.equal(first.code, null);
  assert.equal((await json(second)).code, null, 'an empty code is stored as no code');

  const coded = await json(await request(`/api/clients/${first._id}`, { user: admin, method: 'PATCH', body: { code: ' OPT-1 ' } }));
  assert.equal(coded.code, 'OPT-1');
  assert.equal((await request('/api/clients', { user: admin, method: 'POST', body: { name: 'Clash', code: 'OPT-1' } })).status, 409);
  const cleared = await json(await request(`/api/clients/${first._id}`, { user: admin, method: 'PATCH', body: { code: '' } }));
  assert.equal(cleared.code, null, 'a code can be removed again');
  const renamed = await json(await request(`/api/clients/${first._id}`, { user: admin, method: 'PATCH', body: { name: 'Renamed' } }));
  assert.equal(renamed.code, null, 'editing other fields leaves the code alone');
  assert.equal((await request('/api/projects', { user: admin, method: 'POST', body: { name: 'Project with no code' } })).status, 201);
  assert.equal((await request('/api/activities', { user: admin, method: 'POST', body: { name: 'Activity with no code' } })).status, 201);
});

test('lists are paged', async () => {
  for (let index = 0; index < 5; index += 1) await request('/api/clients', { user: admin, method: 'POST', body: { name: `Paged ${index}`, code: `PG-${index}` } });
  const page = await json(await request('/api/clients?q=paged&limit=2&page=2', { user: employee }));
  assert.equal(page.items.length, 2);
  assert.equal(page.total, 5);
  assert.equal(page.page, 2);
});

test('the people on a project are the only ones who may book time on it, and the manager always may', async () => {
  const { default: ProjectAssignment } = await import('../models/ProjectAssignment.js');
  const manager = await User.create({ _id: new mongoose.Types.ObjectId(), name: 'Anand', email: 'anand-group@example.test', role: 'manager', createdBy: admin._id, password: 'TestPassword123!' });
  const project = await json(await request('/api/projects', { user: admin, method: 'POST', body: { name: 'Group project', code: 'GRP-1', managerId: manager._id.toString() } }));
  assert.ok(project._id, JSON.stringify(project));
  assert.equal(await ProjectAssignment.countDocuments({ projectId: project._id }), 0, 'no team yet, so the project is open to everyone');

  const put = await request(`/api/projects/${project._id}`, { user: admin, method: 'PATCH', body: { memberIds: [employee._id.toString()] } });
  assert.equal(put.status, 200, JSON.stringify(await put.json()));
  const saved = await ProjectAssignment.findOne({ projectId: project._id }).lean();
  assert.deepEqual(saved.memberIds.map(String).sort(), [employee._id.toString(), manager._id.toString()].sort());

  // Editing something else leaves the team alone
  await request(`/api/projects/${project._id}`, { user: admin, method: 'PATCH', body: { name: 'Group project renamed' } });
  assert.equal((await ProjectAssignment.findOne({ projectId: project._id }).lean()).memberIds.length, 2);

  // Emptying the team opens the project again
  await request(`/api/projects/${project._id}`, { user: admin, method: 'PATCH', body: { memberIds: [] } });
  assert.equal(await ProjectAssignment.countDocuments({ projectId: project._id }), 0);
});
