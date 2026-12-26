import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import ExcelJS from 'exceljs';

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
const { durationText, istToday, addDays } = await import('../services/timesheetRules.js');

let database, server, base, users, project, bareProject, activity, client;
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
  const manager = await make('Sue Manager', 'manager');
  users = {
    manager,
    otherSupervisor: await make('Other Manager', 'manager'),
    ann: await make('Ann Employee', 'employee', { assignedSupervisor1: manager._id }),
    bob: await make('Bob Employee', 'employee'),
    idle: await make('Ivy Idle', 'employee', { assignedSupervisor2: manager._id }),
    gone: await make('Gus Gone', 'employee', { isActive: false }),
    finance: await make('Fin Manager', 'finance_manager'),
    admin: await make('Ada Admin', 'admin')
  };
  client = await Client.create({ name: 'C-LTV', code: 'C06' });
  project = await Project.create({ name: 'LTV-P1-MAQ', code: 'LTV-P1', clientId: client._id });
  bareProject = await Project.create({ name: 'Time Off', code: 'TO-1' });
  activity = await Activity.create({ name: 'C-P-Build', code: 'C-P-B' });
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
  employeeId: employee._id, date, projectId: project._id, activityId: activity._id, hours, description: 'Worked on things',
  source: 'web', createdBy: employee._id, updatedBy: employee._id, ...over
});
const fresh = () => TimesheetEntry.deleteMany({});

test('every account logs its own time, and nobody can add, change or delete someone else\'s entry', async () => {
  const { ann } = users;
  const mine = await log(ann, today(), 2);
  const body = { date: today(), projectId: String(project._id), activityId: String(activity._id), hours: 1, description: 'Own work' };
  for (const role of ['admin', 'finance', 'manager']) {
    const user = users[role];
    const created = await request('/api/timesheets', { user, method: 'POST', body });
    assert.equal(created.status, 201, `${role} can add their own`);
    const own = (await json(created)).entry || (await json(created));
    assert.equal((await request('/api/timesheets', { user })).status, 200, `${role} has a timesheet of their own`);
    assert.notEqual((await request(`/api/timesheets/${mine._id}`, { user, method: 'PATCH', body: { version: 1, hours: 9 } })).status, 200, `${role} cannot edit Ann's entry`);
    assert.notEqual((await request(`/api/timesheets/${mine._id}`, { user, method: 'DELETE' })).status, 200, `${role} cannot delete Ann's entry`);
    assert.ok(own);
  }
  const unchanged = await TimesheetEntry.findById(mine._id);
  assert.equal(unchanged.hours, 2, "Ann's entry is untouched");
  assert.equal(await TimesheetEntry.countDocuments(), 4, 'Ann\'s entry and one own entry for each of the three roles');
  assert.equal((await request('/api/timesheets', { user: ann })).status, 200);
  await fresh();
});

test('the summary lists every active employee with their hours, and only for those who may look', async () => {
  await log(users.ann, today(), 3);
  await log(users.ann, today(), 2, { taskRef: 'OP-1' });
  await log(users.ann, addDays(today(), -1), 4);
  await log(users.bob, today(), 8);
  await log(users.gone, today(), 5);

  for (const role of ['admin', 'finance']) {
    const summary = await json(await request(`/api/timesheets/summary?from=${addDays(today(), -3)}&to=${today()}`, { user: users[role] }));
    assert.deepEqual(summary.items.map(item => item.employee.name), ['Ada Admin', 'Ann Employee', 'Bob Employee', 'Fin Manager', 'Ivy Idle', 'Other Manager', 'Sue Manager'], `${role} sees every active account (everyone logs time), sorted by name`);
    const ann = summary.items[1];
    assert.equal(ann.hours, 9);
    assert.equal(ann.entries, 3);
    assert.equal(ann.days, 2);
    assert.equal(ann.lastDate, today());
    assert.deepEqual([summary.items[4].hours, summary.items[4].entries, summary.items[4].lastDate], [0, 0, null], 'nothing logged shows as zero');
    assert.equal(summary.totalHours, 17, 'an inactive account is left out');
  }
  const team = await json(await request('/api/timesheets/summary', { user: users.manager }));
  assert.deepEqual(team.items.map(item => item.employee.name), ['Ann Employee', 'Ivy Idle'], 'a manager only sees their own team');
  const none = await json(await request('/api/timesheets/summary', { user: users.otherSupervisor }));
  assert.equal(none.items.length, 0);

  assert.equal((await request('/api/timesheets/summary', { user: users.ann })).status, 403, 'employees cannot see the summary');
  assert.equal((await request('/api/timesheets/summary')).status, 401);
  assert.equal((await request('/api/timesheets/summary?from=2026-13-01', { user: users.admin })).status, 400);
  assert.equal((await request('/api/timesheets/summary?from=2026-12-10&to=2026-12-01', { user: users.admin })).status, 400);
  assert.equal((await request('/api/timesheets/summary?from=2024-01-01&to=2026-12-31', { user: users.admin })).status, 400);
  const month = await json(await request('/api/timesheets/summary', { user: users.admin }));
  assert.equal(month.from, `${today().slice(0, 8)}01`, 'defaults to the month so far');
  await fresh();
});

test("one employee's sheet can be viewed but only by someone allowed to see them", async () => {
  await log(users.ann, today(), 3);
  await log(users.bob, today(), 6);
  const sheet = await json(await request(`/api/timesheets/employee/${users.ann._id}?from=${today()}&to=${today()}`, { user: users.finance }));
  assert.equal(sheet.employee.name, 'Ann Employee');
  assert.equal(sheet.items.length, 1);
  assert.equal(sheet.items[0].project.name, 'LTV-P1-MAQ');
  assert.equal(sheet.totalHours, 3);
  assert.equal(sheet.totals[today()], 3);

  assert.equal((await request(`/api/timesheets/employee/${users.ann._id}`, { user: users.manager })).status, 200);
  assert.equal((await request(`/api/timesheets/employee/${users.bob._id}`, { user: users.manager })).status, 404, 'not on their team');
  assert.equal((await request(`/api/timesheets/employee/${users.ann._id}`, { user: users.otherSupervisor })).status, 404);
  assert.equal((await request(`/api/timesheets/employee/${users.ann._id}`, { user: users.bob })).status, 403, 'employees cannot browse others');
  assert.equal((await request(`/api/timesheets/employee/${users.admin._id}`, { user: users.admin })).status, 200, 'every account has a sheet'); 
  assert.equal((await request(`/api/timesheets/employee/${users.gone._id}`, { user: users.admin })).status, 404);
  assert.equal((await request('/api/timesheets/employee/nope', { user: users.admin })).status, 400);
  await fresh();
});

test('duration wording matches the Jibble export', () => {
  assert.equal(durationText(5), '5h 00m');
  assert.equal(durationText(7.5), '7h 30m');
  assert.equal(durationText(0.5), '0h 30m');
  assert.equal(durationText(0.25), '0h 15m');
  assert.equal(durationText(10.1), '10h 06m');
});

test('admin and finance export an Excel file in the Jibble layout; nobody else can', async () => {
  await log(users.bob, addDays(today(), -2), 7.5, { description: 'Bob built the dashboard\nSecond line' });
  await log(users.ann, addDays(today(), -3), 5, { projectId: bareProject._id });
  await log(users.ann, addDays(today(), -2), 1.25);
  const range = `from=${addDays(today(), -7)}&to=${today()}`;

  for (const role of ['manager']) assert.equal((await request(`/api/timesheets/export?${range}`, { user: users[role] })).status, 403, `${role} cannot export`);
  assert.equal((await request(`/api/timesheets/export?${range}`, { user: users.ann })).status, 403);
  assert.equal((await request(`/api/timesheets/export?${range}`)).status, 401);

  const response = await request(`/api/timesheets/export?${range}`, { user: users.finance });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /spreadsheetml/);
  assert.match(response.headers.get('content-disposition'), /YDesk-timesheet_.*\.xlsx/);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(await response.arrayBuffer()));
  const sheet = workbook.worksheets[0];
  assert.deepEqual(sheet.getRow(1).values.slice(1), ['Date', 'Full Name', 'Duration', 'Project', 'Activity', 'Client', 'Notes', 'Hours']);
  assert.equal(sheet.rowCount, 4, 'a header and three entries');

  const rows = [2, 3, 4].map(index => sheet.getRow(index).values.slice(1));
  assert.deepEqual(rows.map(row => [row[1], row[2]]), [['Ann Employee', '5h 00m'], ['Ann Employee', '1h 15m'], ['Bob Employee', '7h 30m']], 'sorted by date, then name');
  assert.ok(rows[0][0] instanceof Date);
  assert.equal(rows[0][0].toISOString().slice(0, 10), addDays(today(), -3));
  assert.deepEqual(rows[0].slice(3, 5), ['Time Off', 'C-P-Build']);
  assert.ok(rows[0][5] == null, 'no client when the project has none: the cell is blank, not an empty text');
  assert.deepEqual(rows[2].slice(3, 6), ['LTV-P1-MAQ', 'C-P-Build', 'C-LTV']);
  assert.equal(rows[2][6], 'Bob built the dashboard\nSecond line');
  assert.equal(rows[2][7], 7.5);

  const onlyBob = new ExcelJS.Workbook();
  await onlyBob.xlsx.load(Buffer.from(await (await request(`/api/timesheets/export?${range}&employeeId=${users.bob._id}`, { user: users.admin })).arrayBuffer()));
  assert.equal(onlyBob.worksheets[0].rowCount, 2);
  const onlyBare = new ExcelJS.Workbook();
  await onlyBare.xlsx.load(Buffer.from(await (await request(`/api/timesheets/export?${range}&projectId=${bareProject._id}`, { user: users.admin })).arrayBuffer()));
  assert.equal(onlyBare.worksheets[0].rowCount, 2);

  assert.equal((await request('/api/timesheets/export?from=2026-13-01', { user: users.admin })).status, 400);
  assert.equal((await request('/api/timesheets/export?from=2020-01-01&to=2026-12-31', { user: users.admin })).status, 400);
  assert.equal((await request(`/api/timesheets/export?${range}&employeeId=nope`, { user: users.admin })).status, 400);

  const exports = await AuditLog.find({ action: 'EXPORT_TIMESHEET' });
  assert.ok(exports.length >= 3);
  assert.equal(exports[0].details.rows, 3);
  assert.equal(JSON.stringify(exports).includes('dashboard'), false, 'the export is audited without the notes');
  await fresh();
});

test('an empty period still gives a valid file with just the header', async () => {
  const response = await request(`/api/timesheets/export?from=2020-01-01&to=2020-01-31`, { user: users.admin });
  assert.equal(response.status, 200);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(await response.arrayBuffer()));
  assert.equal(workbook.worksheets[0].rowCount, 1);
});
