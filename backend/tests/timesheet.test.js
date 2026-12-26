import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-tests-only-secret-not-for-deployment';
process.env.RATE_LIMIT_MAX_REQUESTS = '2000';
process.env.TIMESHEET_ENABLED = 'true';
delete process.env.TIMESHEET_EDIT_WINDOW_DAYS;
delete process.env.RESEND_API_KEY;
delete process.env.RESEND_FROM;

const { app } = await import('../server.js');
const { generateAccessToken } = await import('../controllers/authController.js');
const { default: User } = await import('../models/User.js');
const { default: Project } = await import('../models/Project.js');
const { default: Activity } = await import('../models/Activity.js');
const { default: AuditLog } = await import('../models/AuditLog.js');
const { default: TimesheetEntry } = await import('../models/TimesheetEntry.js');
const rules = await import('../services/timesheetRules.js');

let database, server, base, employee, other, project, otherProject, sharedActivity, ownActivity, foreignActivity;
const today = () => rules.istToday();
const daysAgo = n => rules.addDays(today(), -n);

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const makeUser = async (name) => {
    const user = new User({ _id: new mongoose.Types.ObjectId(), name, email: `${name}@example.test`, role: 'employee' });
    user.createdBy = user._id;
    user.password = 'TestPassword123!';
    return user.save();
  };
  employee = await makeUser('employee');
  other = await makeUser('other');
  project = await Project.create({ name: 'Alpha', code: 'ALP' });
  otherProject = await Project.create({ name: 'Beta', code: 'BET' });
  sharedActivity = await Activity.create({ name: 'Meeting', code: 'MTG' });
  ownActivity = await Activity.create({ name: 'Alpha build', code: 'ALP-B', projectId: project._id });
  foreignActivity = await Activity.create({ name: 'Beta build', code: 'BET-B', projectId: otherProject._id });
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
// The edit window is off by default (any past day can be filled in); these tests switch the 7-day limit on.
const withWindow = (days, run) => async (...args) => {
  process.env.TIMESHEET_EDIT_WINDOW_DAYS = String(days);
  try { await run(...args); } finally { delete process.env.TIMESHEET_EDIT_WINDOW_DAYS; }
};

const entryBody = (over = {}) => ({ date: today(), projectId: String(project._id), activityId: String(sharedActivity._id), hours: 2, description: 'Planning the sprint', ...over });
const add = (over, user = employee) => request('/api/timesheets', { user, method: 'POST', body: entryBody(over) });

test('date rules use the India calendar and the edit window', withWindow(7, () => {
  // 19:00 UTC on the 15th is already 00:30 on the 16th in India.
  assert.equal(rules.istToday(new Date('2026-12-15T19:00:00Z')), '2026-12-16');
  assert.equal(rules.istToday(new Date('2026-12-15T18:29:00Z')), '2026-12-15');
  assert.equal(rules.isCalendarDay('2026-02-30'), false);
  assert.equal(rules.isCalendarDay('2026-12-15'), true);
  const now = new Date('2026-12-15T06:00:00Z');
  assert.equal(rules.dayProblem('2026-12-15', now), null);
  assert.equal(rules.dayProblem('2026-12-08', now), null, '7 days back is still allowed');
  assert.match(rules.dayProblem('2026-12-07', now), /last 7 days/);
  assert.match(rules.dayProblem('2026-12-16', now), /Future/);
  assert.equal(rules.roundHours(1.005 + 1.115), 2.12);
}));

test('the timesheet stays switched off until it is enabled, and needs a login', async () => {
  assert.equal((await request('/api/timesheets')).status, 401);
  process.env.TIMESHEET_ENABLED = 'false';
  try {
    assert.equal((await request('/api/timesheets', { user: employee })).status, 404);
    assert.deepEqual(await json(await request('/api/timesheets/status', { user: employee })), { enabled: false }, 'the menu can ask whether it is on');
  } finally { process.env.TIMESHEET_ENABLED = 'true'; }
  assert.equal((await request('/api/timesheets', { user: employee })).status, 200);
  assert.deepEqual(await json(await request('/api/timesheets/status', { user: employee })), { enabled: true });
});

test('an employee adds, lists, edits and deletes their own entries', async () => {
  const created = await add({ hours: 3.5 });
  assert.equal(created.status, 201);
  const { entry } = await json(created);
  assert.equal(entry.source, 'web');
  assert.equal(entry.version, 1);
  assert.equal(entry.project.name, 'Alpha');

  const second = await json(await add({ activityId: String(ownActivity._id), hours: 4, description: 'Building the feature' }));
  const list = await json(await request(`/api/timesheets?from=${today()}&to=${today()}`, { user: employee }));
  assert.equal(list.items.length, 2);
  assert.equal(list.totals[today()], 7.5);
  assert.equal(list.items[0].activity.name, 'Meeting');

  // Someone else can neither see, change nor delete it.
  assert.equal((await json(await request(`/api/timesheets?from=${today()}&to=${today()}`, { user: other }))).items.length, 0);
  assert.equal((await request(`/api/timesheets/${entry._id}`, { user: other, method: 'PATCH', body: { version: 1, hours: 1 } })).status, 404);
  assert.equal((await request(`/api/timesheets/${entry._id}`, { user: other, method: 'DELETE' })).status, 404);

  const edited = await request(`/api/timesheets/${entry._id}`, { user: employee, method: 'PATCH', body: { version: 1, hours: 2.25, description: 'Planning and review' } });
  assert.equal(edited.status, 200);
  const after = (await json(edited)).entry;
  assert.equal(after.hours, 2.25);
  assert.equal(after.version, 2);

  assert.equal((await request(`/api/timesheets/${second.entry._id}`, { user: employee, method: 'DELETE' })).status, 200);
  const gone = await request(`/api/timesheets/${second.entry._id}`, { user: employee, method: 'PATCH', body: { version: 1, hours: 1 } });
  assert.equal(gone.status, 404);
  assert.equal((await json(gone)).code, 'ENTRY_DELETED');
  assert.equal(await TimesheetEntry.countDocuments({ employeeId: employee._id, date: today() }), 1);
  await TimesheetEntry.deleteMany({});
});

test('bad hours, dates and details are refused', withWindow(7, async () => {
  const refused = async (over, pattern) => {
    const response = await add(over);
    assert.equal(response.status, 400, JSON.stringify(over));
    const body = await json(response);
    assert.match(`${body.error} ${body.reason || ''}`, pattern); // the managed message, with the specific reason beside it
  };
  await refused({ hours: 0 }, /greater than 0/);
  await refused({ hours: -1 }, /greater than 0/);
  await refused({ hours: 24.5 }, /more than 24/);
  await refused({ hours: 0.004 }, /greater than 0/);
  await refused({ hours: '3' }, /number/);
  await refused({ description: '   ' }, /description is required/);
  await refused({ description: 'x'.repeat(1001) }, /too long/);
  await refused({ date: rules.addDays(today(), 1) }, /Future/);
  await refused({ date: daysAgo(8) }, /last 7 days/);
  await refused({ date: '2026-02-30' }, /valid day/);
  await refused({ taskRef: 'T'.repeat(41) }, /Task reference is too long/);
  await refused({ date: '2026-13-01' }, /valid day/);
  await refused({ projectId: 'nope' }, /Invalid id/);
  await refused({ projectId: String(new mongoose.Types.ObjectId()) }, /Project not found/);
  await refused({ activityId: String(new mongoose.Types.ObjectId()) }, /Activity not found/);
  await refused({ activityId: String(foreignActivity._id) }, /does not belong/);
  await refused({ source: 'bot' }, /Unrecognized/);
  await refused({ employeeId: String(other._id) }, /Unrecognized/);
  assert.equal(await TimesheetEntry.countDocuments(), 0);
  assert.equal((await add({ date: daysAgo(7) })).status, 201, 'seven days back is allowed');
  assert.equal((await add({ activityId: String(ownActivity._id), date: daysAgo(7) })).status, 201, "a project's own activity is allowed");
  await TimesheetEntry.deleteMany({});
}));

test('a day can never go over 24 hours', async () => {
  assert.equal((await add({ hours: 20 })).status, 201);
  assert.equal((await add({ activityId: String(ownActivity._id), hours: 4 })).status, 201);
  const over = await add({ activityId: String(ownActivity._id), taskRef: 'OP-1', hours: 0.5 });
  assert.equal(over.status, 400);
  const overBody = await json(over);
  assert.equal(overBody.errorCode, 'TS-001');
  assert.match(overBody.reason, /more than 24 hours \(this day already has 24\)/);
  // Raising an existing entry past the limit is refused too.
  const entry = await TimesheetEntry.findOne({ hours: 4 });
  const raise = await request(`/api/timesheets/${entry._id}`, { user: employee, method: 'PATCH', body: { version: entry.version, hours: 5 } });
  assert.equal(raise.status, 400);
  // Another day, and another person, have their own 24 hours.
  assert.equal((await add({ date: daysAgo(1), hours: 24 })).status, 201);
  assert.equal((await add({ hours: 24 }, other)).status, 201);
  await TimesheetEntry.deleteMany({});
});

test('adding the same entry twice never duplicates it or replaces it silently', async () => {
  const first = await json(await add({ hours: 2, taskRef: 'OP-7', description: 'Morning work' }));
  const again = await add({ hours: 3, taskRef: 'OP-7', description: 'Afternoon work' });
  assert.equal(again.status, 409);
  const body = await json(again);
  assert.equal(body.code, 'ENTRY_EXISTS');
  assert.equal(body.current._id, first.entry._id);
  assert.equal(body.current.description, 'Morning work', 'the caller is shown what is already there');
  assert.equal(body.current.project.name, 'Alpha');
  const stored = await TimesheetEntry.find();
  assert.deepEqual(stored.map(entry => [entry.hours, entry.description]), [[2, 'Morning work']], 'nothing was overwritten');
  // Combining goes through an ordinary edit, with the version just received.
  const combined = await request(`/api/timesheets/${body.current._id}`, { user: employee, method: 'PATCH', body: { version: body.current.version, hours: 5, description: 'Morning work\nAfternoon work' } });
  assert.equal(combined.status, 200);
  // A different task on the same project and activity is a different entry.
  assert.equal((await add({ hours: 1, taskRef: 'OP-8' })).status, 201);
  assert.equal(await TimesheetEntry.countDocuments(), 2);
  await TimesheetEntry.deleteMany({});
});

test('two identical saves at the same moment keep exactly one entry', async () => {
  await TimesheetEntry.init();
  const statuses = (await Promise.all([add({ hours: 2 }), add({ hours: 2 })])).map(response => response.status).sort();
  assert.deepEqual(statuses, [201, 409]);
  assert.equal(await TimesheetEntry.countDocuments(), 1);
  await TimesheetEntry.deleteMany({});
});

test('an entry stays editable after its activity is moved to another project', async () => {
  const moving = await Activity.create({ name: 'Moving', projectId: project._id });
  const { entry } = await json(await add({ activityId: String(moving._id), hours: 2 }));
  await Activity.updateOne({ _id: moving._id }, { projectId: otherProject._id });
  const body = { version: 1, projectId: String(project._id), activityId: String(moving._id), hours: 3 };
  assert.equal((await request(`/api/timesheets/${entry._id}`, { user: employee, method: 'PATCH', body })).status, 200);
  assert.equal((await add({ activityId: String(moving._id), taskRef: 'new' })).status, 400, 'it cannot be picked for new work');
  await TimesheetEntry.deleteMany({});
});

test('edits need the current version, so stale writes are refused', async () => {
  const { entry } = await json(await add({ hours: 2 }));
  const patch = body => request(`/api/timesheets/${entry._id}`, { user: employee, method: 'PATCH', body });
  assert.equal((await patch({ hours: 3 })).status, 400, 'version is required');
  assert.equal((await patch({ version: 1 })).status, 400, 'nothing to update');
  assert.equal((await patch({ version: 1, hours: 3 })).status, 200);
  const stale = await patch({ version: 1, hours: 4 });
  assert.equal(stale.status, 409);
  const conflict = await json(stale);
  assert.equal(conflict.code, 'VERSION_CONFLICT');
  assert.equal(conflict.current.hours, 3);
  assert.equal((await patch({ version: conflict.current.version, hours: 3 })).status, 200, 'the answer carries what is needed to save again');
  assert.equal((await TimesheetEntry.findById(entry._id)).hours, 3);

  // Moving an entry onto another entry's key is refused rather than merged.
  const { entry: second } = await json(await add({ activityId: String(ownActivity._id), hours: 1 }));
  const clash = await request(`/api/timesheets/${second._id}`, { user: employee, method: 'PATCH', body: { version: 1, activityId: String(sharedActivity._id) } });
  assert.equal(clash.status, 409);
  await TimesheetEntry.deleteMany({});
});

test('deactivated projects and activities cannot be picked, but old entries stay editable', async () => {
  const retired = await Project.create({ name: 'Retired', code: 'RET', active: true });
  const { entry } = await json(await add({ projectId: String(retired._id), hours: 2 }));
  await Project.updateOne({ _id: retired._id }, { active: false });

  assert.equal((await add({ projectId: String(retired._id), taskRef: 'new' })).status, 400, 'cannot be picked for a new entry');
  const list = await json(await request(`/api/timesheets?from=${today()}&to=${today()}`, { user: employee }));
  assert.equal(list.items[0].project.name, 'Retired', 'old entries keep the name');
  assert.equal(list.items[0].project.active, false);
  const edit = await request(`/api/timesheets/${entry._id}`, { user: employee, method: 'PATCH', body: { version: 1, hours: 3 } });
  assert.equal(edit.status, 200, 'hours can still be corrected');
  const move = await request(`/api/timesheets/${entry._id}`, { user: employee, method: 'PATCH', body: { version: 2, projectId: String(otherProject._id), activityId: String(sharedActivity._id) } });
  assert.equal(move.status, 200, 'moving to an active project is fine');
  await Activity.updateOne({ _id: sharedActivity._id }, { active: false });
  try { assert.equal((await add({ taskRef: 'x2' })).status, 400, 'a deactivated activity cannot be picked'); } finally { await Activity.updateOne({ _id: sharedActivity._id }, { active: true }); }
  await TimesheetEntry.deleteMany({});
});

test('entries outside the edit window cannot be changed or deleted', withWindow(7, async () => {
  const old = await TimesheetEntry.create({ employeeId: employee._id, date: daysAgo(30), projectId: project._id, activityId: sharedActivity._id, hours: 2, description: 'Old work', source: 'web', createdBy: employee._id, updatedBy: employee._id });
  assert.equal((await request(`/api/timesheets/${old._id}`, { user: employee, method: 'PATCH', body: { version: 1, hours: 1 } })).status, 400);
  assert.equal((await request(`/api/timesheets/${old._id}`, { user: employee, method: 'DELETE' })).status, 400);
  const { entry } = await json(await add({ hours: 1 }));
  const move = await request(`/api/timesheets/${entry._id}`, { user: employee, method: 'PATCH', body: { version: 1, date: daysAgo(30) } });
  assert.equal(move.status, 400, 'cannot be moved out of the window either');
  // The list can still look at older days.
  const list = await json(await request(`/api/timesheets?from=${daysAgo(40)}&to=${daysAgo(20)}`, { user: employee }));
  assert.equal(list.items.length, 1);
  await TimesheetEntry.deleteMany({});
}));

test('the list range is checked', withWindow(7, async () => {
  for (const day of ['garbage', '2026-13-01']) assert.equal((await request(`/api/timesheets?to=${day}`, { user: employee })).status, 400, `to=${day}`);
  assert.equal((await request('/api/timesheets?from=2026-13-01', { user: employee })).status, 400);
  assert.equal((await request('/api/timesheets?from=2026-12-10&to=2026-12-01', { user: employee })).status, 400);
  assert.equal((await request('/api/timesheets?from=2026-01-01&to=2026-12-31', { user: employee })).status, 400);
  const week = await json(await request('/api/timesheets', { user: employee }));
  assert.equal(rules.daysBetween(week.from, week.to), 6, 'defaults to the last seven days');
  assert.equal(week.today, today());
  assert.equal(week.editableFrom, daysAgo(7), 'the screen is told which days can still be edited');
}));

test('changes are audited, and work descriptions are never logged', async () => {
  await AuditLog.deleteMany({});
  const secret = 'Confidential client negotiation notes';
  const { entry } = await json(await add({ description: secret }));
  await request(`/api/timesheets/${entry._id}`, { user: employee, method: 'PATCH', body: { version: 1, hours: 5, description: `${secret} v2` } });
  await request(`/api/timesheets/${entry._id}`, { user: employee, method: 'DELETE' });
  const logs = await AuditLog.find({ resource: 'TIMESHEET_ENTRY' }).sort({ createdAt: 1 });
  assert.deepEqual(logs.map(log => log.action), ['CREATE_TIMESHEET_ENTRY', 'UPDATE_TIMESHEET_ENTRY', 'DELETE_TIMESHEET_ENTRY']);
  assert.equal(JSON.stringify(logs).includes('Confidential'), false, 'the description is not in the audit trail');
  assert.deepEqual(logs[1].details.changed.sort(), ['description', 'hours']);
  await TimesheetEntry.deleteMany({});
});

test('past days of any age can be filled in unless a limit is set; future days and days before 2020 never', async () => {
  await TimesheetEntry.deleteMany({});
  const old = await add({ date: daysAgo(400), hours: 3 });
  assert.equal(old.status, 201, 'a day more than a year back is fine');
  const edited = await request(`/api/timesheets/${(await json(old)).entry._id}`, { user: employee, method: 'PATCH', body: { version: 1, hours: 4 } });
  assert.equal(edited.status, 200);
  assert.equal((await request(`/api/timesheets/${(await json(edited)).entry._id}`, { user: employee, method: 'DELETE' })).status, 200);
  const list = await json(await request(`/api/timesheets`, { user: employee }));
  assert.equal(list.editableFrom, '2020-01-01');
  const refused = async (date, pattern) => { const response = await add({ date }); assert.equal(response.status, 400); const body = await json(response); assert.match(`${body.error} ${body.reason || ''}`, pattern); };
  await refused('2019-12-31', /before 2020-01-01/);
  await refused(rules.addDays(today(), 1), /Future/);
  // A limit can be switched on later.
  process.env.TIMESHEET_EDIT_WINDOW_DAYS = '31';
  try {
    assert.equal((await add({ date: daysAgo(31), hours: 1 })).status, 201);
    await refused(daysAgo(32), /last 31 days/);
    assert.equal((await json(await request('/api/timesheets', { user: employee }))).editableFrom, daysAgo(31));
  } finally { delete process.env.TIMESHEET_EDIT_WINDOW_DAYS; }
  await TimesheetEntry.deleteMany({});
});
