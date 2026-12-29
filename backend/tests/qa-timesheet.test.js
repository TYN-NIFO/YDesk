// QA regression suite (qa06-timesheet): timesheet entries, clients/projects/activities and the list importer.
// Covers gaps in timesheet.test.js, masterData.test.js and importLists.test.js: IST day boundaries, edit-window
// edges, decimals and rounding, the 24 h cap under concurrent saves, version conflicts, inactive items, the
// feature switch, pagination limits and admin-only writes.
import { test, before, after, describe, mock } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-tests-only-secret-not-for-deployment';
process.env.RATE_LIMIT_MAX_REQUESTS = '5000';
process.env.TIMESHEET_ENABLED = 'true';
process.env.TIMESHEET_EDIT_WINDOW_DAYS = '7'; // the window tests below describe a 7-day limit; unset means no limit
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
const { importLists } = await import('../services/importLists.js');
const rules = await import('../services/timesheetRules.js');

let database, server, base;
const users = {};
let project, otherProject, shared, own, foreign;
const today = () => rules.istToday();
const daysAgo = n => rules.addDays(today(), -n);

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
  await Promise.all([TimesheetEntry.init(), Client.init(), Project.init(), Activity.init()]);
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  for (const role of ['employee', 'manager', 'finance_manager', 'admin', 'hr']) {
    const user = new User({ _id: new mongoose.Types.ObjectId(), name: `qa ${role}`, email: `qa-${role}@example.test`, role });
    user.createdBy = user._id;
    user.password = 'TestPassword123!';
    users[role] = await user.save();
  }
  const second = new User({ _id: new mongoose.Types.ObjectId(), name: 'qa other', email: 'qa-other@example.test', role: 'employee' });
  second.createdBy = second._id; second.password = 'TestPassword123!';
  users.other = await second.save();
  project = await Project.create({ name: 'QA Alpha', code: 'QA-ALP' });
  otherProject = await Project.create({ name: 'QA Beta', code: 'QA-BET' });
  shared = await Activity.create({ name: 'QA Meeting', code: 'QA-MTG' });
  own = await Activity.create({ name: 'QA Alpha build', code: 'QA-ALP-B', projectId: project._id });
  foreign = await Activity.create({ name: 'QA Beta build', code: 'QA-BET-B', projectId: otherProject._id });
});

after(async () => {
  mock.timers.reset();
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

async function request(path, { user, method = 'GET', body, raw } = {}) {
  const headers = {};
  if (user) headers.Authorization = `Bearer ${generateAccessToken(await User.findById(user._id))}`;
  if (body !== undefined || raw !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(`${base}${path}`, { method, headers, body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined });
}
const json = response => response.json();
const entryBody = (over = {}) => ({ date: today(), projectId: String(project._id), activityId: String(shared._id), hours: 2, description: 'QA work', ...over });
const add = (over, user = users.employee) => request('/api/timesheets', { user, method: 'POST', body: entryBody(over) });
const patch = (id, body, user = users.employee) => request(`/api/timesheets/${id}`, { user, method: 'PATCH', body });
const remove = (id, user = users.employee) => request(`/api/timesheets/${id}`, { user, method: 'DELETE' });
const clean = () => TimesheetEntry.deleteMany({});
const stored = (date = today(), user = users.employee) => TimesheetEntry.find({ employeeId: user._id, date }).lean();
const storedTotal = async (date = today(), user = users.employee) => rules.roundHours((await stored(date, user)).reduce((sum, entry) => sum + entry.hours, 0));
const withEnv = async (name, value, run) => {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name]; else process.env[name] = value;
  try { return await run(); } finally { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; }
};

// ---------------------------------------------------------------- IST day boundaries
describe('India day boundaries', () => {
  test('rules: midnight IST is 18:30 UTC, and the window is counted in India days', () => {
    assert.equal(rules.istToday(new Date('2026-12-15T18:29:59.999Z')), '2026-12-15');
    assert.equal(rules.istToday(new Date('2026-12-15T18:30:00.000Z')), '2026-12-16');
    // Year and leap-day boundaries.
    assert.equal(rules.istToday(new Date('2026-12-31T18:30:00Z')), '2027-01-01');
    assert.equal(rules.addDays('2028-03-01', -1), '2028-02-29');
    assert.equal(rules.isCalendarDay('2028-02-29'), true);
    assert.equal(rules.isCalendarDay('2027-02-29'), false);
    assert.equal(rules.daysBetween('2026-12-31', '2027-01-01'), 1);
    // Just after midnight IST, "today" is already the new day and the window moves with it.
    const justAfter = new Date('2026-12-15T18:31:00Z');
    assert.equal(rules.dayProblem('2026-12-16', justAfter), null);
    assert.equal(rules.dayProblem('2026-12-09', justAfter), null);
    assert.match(rules.dayProblem('2026-12-08', justAfter), /last 7 days/);
    // Just before midnight IST, the next India day is still in the future.
    assert.match(rules.dayProblem('2026-12-16', new Date('2026-12-15T18:29:00Z')), /Future/);
    assert.equal(rules.dayProblem('2026-12-08', new Date('2026-12-15T18:29:00Z')), null);
  });

  test('API: at 00:15 IST the new India day can be logged and listed even though UTC is still the day before', async () => {
    mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-15T18:45:00Z') });
    try {
      assert.equal(new Date().toISOString().slice(0, 10), '2026-12-15', 'UTC is still the 15th');
      const created = await add({ date: '2026-12-16', description: 'Just after midnight IST' });
      assert.equal(created.status, 201, 'the India day (16th) is today, not the future');
      const list = await json(await request('/api/timesheets', { user: users.employee }));
      assert.equal(list.today, '2026-12-16');
      assert.equal(list.to, '2026-12-16');
      assert.equal(list.from, '2026-12-10');
      assert.equal(list.editableFrom, '2026-12-09');
      assert.equal(list.items.length, 1);
      assert.equal((await add({ date: '2026-12-17', taskRef: 'f' })).status, 400, 'the 17th is still the future');
      assert.equal((await add({ date: '2026-12-08', taskRef: 'o' })).status, 400, 'the 8th has left the window');
      assert.equal((await add({ date: '2026-12-09', taskRef: 'e' })).status, 201, 'the 9th is the oldest editable day');
    } finally { mock.timers.reset(); await clean(); }
  });

  test('API: an entry made late on the last editable day locks once India midnight passes', async () => {
    mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-15T18:00:00Z') }); // 23:30 IST on the 15th
    let id;
    try {
      const { entry } = await json(await add({ date: '2026-12-08' }));
      id = entry._id;
      assert.equal((await patch(id, { version: 1, hours: 3 })).status, 200, 'still editable at 23:30 IST');
      mock.timers.setTime(new Date('2026-12-15T18:31:00Z').getTime()); // 00:01 IST on the 16th
      const late = await patch(id, { version: 2, hours: 4 });
      assert.equal(late.status, 400);
      const lateBody = await json(late);
      assert.equal(lateBody.errorCode, 'TS-007');
      assert.match(lateBody.reason, /last 7 days/);
      assert.equal((await remove(id)).status, 400, 'nor can it be deleted');
      assert.equal((await TimesheetEntry.findById(id)).hours, 3);
    } finally { mock.timers.reset(); await clean(); }
  });
});

// ---------------------------------------------------------------- edit window configuration
describe('edit window', () => {
  test('the window comes from TIMESHEET_EDIT_WINDOW_DAYS within 0..3650, otherwise no limit (null)', async () => {
    for (const [value, expected] of [[undefined, null], ['0', 0], ['3', 3], ['60', 60], ['3650', 3650], ['3651', null], ['-1', null], ['abc', null], ['', null]]) {
      await withEnv('TIMESHEET_EDIT_WINDOW_DAYS', value, async () => assert.equal(rules.editWindowDays(), expected, `value ${value}`));
    }
  });

  test('a window of 0 days allows only today', async () => {
    await withEnv('TIMESHEET_EDIT_WINDOW_DAYS', '0', async () => {
      assert.equal((await add({ date: daysAgo(1) })).status, 400);
      assert.equal((await add({})).status, 201);
      const list = await json(await request('/api/timesheets', { user: users.employee }));
      assert.equal(list.editableFrom, today());
    });
    await clean();
  });

  test('a 60-day window allows day -60 but not day -61, and the list can still span 62 days', async () => {
    await withEnv('TIMESHEET_EDIT_WINDOW_DAYS', '60', async () => {
      assert.equal((await add({ date: daysAgo(60) })).status, 201);
      assert.equal((await add({ date: daysAgo(61) })).status, 400);
      const list = await request(`/api/timesheets?from=${daysAgo(61)}&to=${today()}`, { user: users.employee });
      assert.equal(list.status, 200);
    });
    await clean();
  });

  test('the oldest editable day can be edited, moved within the window and deleted', async () => {
    const { entry } = await json(await add({ date: daysAgo(7) }));
    assert.equal((await patch(entry._id, { version: 1, hours: 5 })).status, 200);
    const moved = await patch(entry._id, { version: 2, date: today() });
    assert.equal(moved.status, 200);
    assert.equal((await json(moved)).entry.date, today());
    assert.equal((await patch(entry._id, { version: 3, date: daysAgo(8) })).status, 400, 'moving it out of the window is refused');
    assert.equal((await patch(entry._id, { version: 3, date: rules.addDays(today(), 1) })).status, 400, 'or into the future');
    assert.equal((await remove(entry._id)).status, 200);
    await clean();
  });

  test('an entry that has left the window cannot have even its description changed', async () => {
    const old = await TimesheetEntry.create({ employeeId: users.employee._id, date: daysAgo(8), projectId: project._id, activityId: shared._id, hours: 1, description: 'old', createdBy: users.employee._id, updatedBy: users.employee._id });
    const response = await patch(old._id, { version: 1, description: 'rewritten history' });
    assert.equal(response.status, 400);
    assert.equal((await TimesheetEntry.findById(old._id)).description, 'old');
    await clean();
  });
});

// ---------------------------------------------------------------- decimals and rounding
describe('hours, decimals and rounding', () => {
  test('hours are stored rounded to two decimals', async () => {
    const cases = [[0.005, 0.01], [1.239, 1.24], [7.333333, 7.33], [24.004, 24], [0.1, 0.1]];
    let index = 0;
    for (const [sent, expected] of cases) {
      const response = await add({ hours: sent, taskRef: `r${index++}`, date: daysAgo(index) });
      assert.equal(response.status, 201, `hours ${sent}`);
      assert.equal((await json(response)).entry.hours, expected, `hours ${sent}`);
    }
    await clean();
  });

  test('values that round to zero or above 24 are refused, and odd JSON numbers are not accepted', async () => {
    assert.equal((await add({ hours: 0.0049 })).status, 400);
    assert.equal((await add({ hours: 24.005 })).status, 400, '24.005 rounds to 24.01');
    for (const hours of [true, null, [], {}, '2.5']) assert.equal((await add({ hours })).status, 400, JSON.stringify(hours));
    const huge = await request('/api/timesheets', { user: users.employee, method: 'POST', raw: JSON.stringify(entryBody()).replace('"hours":2', '"hours":1e400') });
    assert.equal(huge.status, 400, '1e400 parses to Infinity and must be refused');
    assert.equal(await TimesheetEntry.countDocuments(), 0);
  });

  test('day totals add up exactly, and the cap is exact at 24.00', async () => {
    for (const [index, hours] of [7.33, 7.33, 7.33].entries()) assert.equal((await add({ hours, taskRef: `t${index}` })).status, 201);
    let list = await json(await request(`/api/timesheets?from=${today()}&to=${today()}`, { user: users.employee }));
    assert.equal(list.totals[today()], 21.99);
    assert.equal((await add({ hours: 2.01, taskRef: 't3' })).status, 201, 'exactly 24.00 is allowed');
    const over = await add({ hours: 0.01, taskRef: 't4' });
    assert.equal(over.status, 400, '24.01 is refused');
    const overBody = await json(over);
    assert.equal(overBody.errorCode, 'TS-001');
    assert.match(overBody.reason, /already has 24\)/);
    list = await json(await request(`/api/timesheets?from=${today()}&to=${today()}`, { user: users.employee }));
    assert.equal(list.totals[today()], 24);
    await clean();
  });

  test('0.1 + 0.2 style float sums do not block a full day', async () => {
    for (let index = 0; index < 10; index += 1) assert.equal((await add({ hours: 0.1, taskRef: `p${index}` })).status, 201);
    assert.equal((await add({ hours: 23, taskRef: 'big' })).status, 201, '1.0 + 23 = 24');
    assert.equal(await storedTotal(), 24);
    await clean();
  });

  test('lowering hours on a full day is always allowed; raising is not', async () => {
    const { entry } = await json(await add({ hours: 24 }));
    assert.equal((await patch(entry._id, { version: 1, hours: 23.5 })).status, 200);
    assert.equal((await patch(entry._id, { version: 2, hours: 24 })).status, 200, 'its own hours are not counted twice');
    assert.equal((await patch(entry._id, { version: 3, hours: 24.01 })).status, 400);
    await clean();
  });

  test('moving an entry to a full day is refused', async () => {
    assert.equal((await add({ hours: 20, date: daysAgo(1) })).status, 201);
    const { entry } = await json(await add({ hours: 5 }));
    const move = await patch(entry._id, { version: 1, date: daysAgo(1) });
    assert.equal(move.status, 400);
    assert.match((await json(move)).error, /more than 24/);
    assert.equal((await TimesheetEntry.findById(entry._id)).date, today());
    await clean();
  });
});

// ---------------------------------------------------------------- concurrency
describe('the 24 h cap and versions under concurrent saves', () => {
  test('parallel saves of different entries never push a day over 24 h', async () => {
    const responses = await Promise.all(Array.from({ length: 6 }, (_, index) => add({ hours: 9, taskRef: `c${index}` })));
    const created = responses.filter(response => response.status === 201).length;
    assert.ok(responses.every(response => [201, 400, 409].includes(response.status)), responses.map(r => r.status).join(','));
    const total = await storedTotal();
    assert.ok(total <= 24, `stored total ${total}`);
    assert.equal((await stored()).length, created, 'every 201 is a stored entry and nothing else is stored');
    await clean();
  });

  test('a parallel raise and add on the same day never exceed 24 h together', async () => {
    for (let round = 0; round < 5; round += 1) {
      const { entry } = await json(await add({ hours: 10, taskRef: 'base' }));
      const [raise, extra] = await Promise.all([patch(entry._id, { version: 1, hours: 20 }), add({ hours: 10, taskRef: 'extra' })]);
      const total = await storedTotal();
      assert.ok(total <= 24, `round ${round}: total ${total} (raise ${raise.status}, add ${extra.status})`);
      const final = await TimesheetEntry.findById(entry._id);
      if (raise.status === 200) assert.equal(final.hours, 20); else assert.equal(final.hours, 10, 'a refused raise leaves the old hours');
      await clean();
    }
  });

  test('two edits with the same version: exactly one wins and the other gets the current entry', async () => {
    const { entry } = await json(await add({ hours: 2 }));
    const [first, second] = await Promise.all([patch(entry._id, { version: 1, hours: 3 }), patch(entry._id, { version: 1, hours: 4 })]);
    const statuses = [first.status, second.status].sort();
    assert.deepEqual(statuses, [200, 409]);
    const loser = await json(first.status === 409 ? first : second);
    assert.equal(loser.code, 'VERSION_CONFLICT');
    const final = await TimesheetEntry.findById(entry._id);
    assert.equal(final.version, 2);
    assert.equal(loser.current.hours, final.hours);
    assert.equal(loser.current.version, 2);
    await clean();
  });

  test('edit racing a delete: the edit gets ENTRY_DELETED or wins before the delete, never a 500', async () => {
    const { entry } = await json(await add({ hours: 2 }));
    const [edit, gone] = await Promise.all([patch(entry._id, { version: 1, hours: 3 }), remove(entry._id)]);
    assert.equal(gone.status, 200);
    assert.ok([200, 404].includes(edit.status), `edit status ${edit.status}`);
    if (edit.status === 404) assert.equal((await json(edit)).code, 'ENTRY_DELETED');
    assert.equal(await TimesheetEntry.countDocuments({ _id: entry._id }), 0);
    assert.equal((await remove(entry._id)).status, 404, 'deleting twice is a 404');
  });

  test('version must be a positive integer', async () => {
    const { entry } = await json(await add({ hours: 2 }));
    for (const version of ['1', 0, -1, 1.5, null]) assert.equal((await patch(entry._id, { version, hours: 3 })).status, 400, `version ${JSON.stringify(version)}`);
    const future = await patch(entry._id, { version: 99, hours: 3 });
    assert.equal(future.status, 409, 'a version from the future is still a conflict');
    assert.equal((await TimesheetEntry.findById(entry._id)).hours, 2);
    await clean();
  });

  test('editing an entry onto the key of another one is refused with 409 and changes nothing', async () => {
    await add({ hours: 1, taskRef: 'OP-1' });
    const { entry } = await json(await add({ hours: 1, taskRef: 'OP-2' }));
    const clash = await patch(entry._id, { version: 1, taskRef: 'OP-1' });
    assert.equal(clash.status, 409);
    assert.equal((await TimesheetEntry.findById(entry._id)).taskRef, 'OP-2');
    await clean();
  });
});

// ---------------------------------------------------------------- input handling and isolation
describe('entry input and ownership', () => {
  test('task references are trimmed, so " OP-1 " and "OP-1" are the same entry', async () => {
    assert.equal((await add({ taskRef: 'OP-1' })).status, 201);
    const again = await add({ taskRef: '  OP-1  ' });
    assert.equal(again.status, 409);
    assert.equal((await json(again)).code, 'ENTRY_EXISTS');
    assert.equal((await add({ taskRef: '   ', hours: 1 })).status, 201, 'a blank task is the empty task');
    assert.equal((await add({ hours: 1 })).status, 409, 'and clashes with no task');
    await clean();
  });

  test('length limits are measured after trimming', async () => {
    assert.equal((await add({ description: `  ${'d'.repeat(1000)}  ` })).status, 201);
    assert.equal((await add({ taskRef: 'T'.repeat(40), hours: 1 })).status, 201);
    const stored1000 = await TimesheetEntry.findOne({ taskRef: '' });
    assert.equal(stored1000.description.length, 1000);
    await clean();
  });

  test('protected fields cannot be set on edit and ids cannot be injected', async () => {
    const { entry } = await json(await add({}));
    for (const extra of [{ employeeId: String(users.other._id) }, { source: 'bot' }, { createdBy: String(users.other._id) }, { _id: String(new mongoose.Types.ObjectId()) }]) {
      assert.equal((await patch(entry._id, { version: 1, hours: 3, ...extra })).status, 400, JSON.stringify(extra));
    }
    assert.equal((await add({ projectId: { $ne: null } })).status, 400);
    assert.equal((await patch(entry._id, { version: 1, activityId: { $gt: '' } })).status, 400);
    assert.equal((await patch('not-an-id', { version: 1, hours: 3 })).status, 400);
    assert.equal((await remove('not-an-id')).status, 400);
    assert.equal((await request('/api/timesheets', { user: users.employee, method: 'POST', raw: '{bad json' })).status, 400, 'malformed JSON is a 400');
    const final = await TimesheetEntry.findById(entry._id);
    assert.equal(String(final.employeeId), String(users.employee._id));
    assert.equal(final.version, 1);
    await clean();
  });

  test('no role can see or change another person\'s entries, including admins and supervisors', async () => {
    const { entry } = await json(await add({}));
    for (const role of ['other', 'manager', 'admin', 'finance_manager', 'hr']) {
      const list = await json(await request(`/api/timesheets?from=${today()}&to=${today()}`, { user: users[role] }));
      assert.equal(list.items.length, 0, role);
      assert.equal((await patch(entry._id, { version: 1, hours: 9 }, users[role])).status, 404, role);
      assert.equal((await remove(entry._id, users[role])).status, 404, role);
    }
    assert.equal((await TimesheetEntry.findById(entry._id)).hours, 2);
    await clean();
  });

  test('every role can keep their own timesheet', async () => {
    for (const role of ['manager', 'admin', 'finance_manager', 'hr']) assert.equal((await add({}, users[role])).status, 201, role);
    await clean();
  });

  test('a deactivated user loses access straight away', async () => {
    const token = generateAccessToken(users.other);
    await User.updateOne({ _id: users.other._id }, { isActive: false });
    try {
      const response = await fetch(`${base}/api/timesheets`, { headers: { Authorization: `Bearer ${token}` } });
      assert.equal(response.status, 401);
    } finally { await User.updateOne({ _id: users.other._id }, { isActive: true }); }
  });
});

// ---------------------------------------------------------------- inactive items
describe('inactive projects and activities on entries', () => {
  test('an entry cannot be moved onto a deactivated activity, but can stay on one', async () => {
    const retiring = await Activity.create({ name: 'QA retiring', projectId: project._id });
    const { entry } = await json(await add({ activityId: String(own._id) }));
    const { entry: kept } = await json(await add({ activityId: String(retiring._id), taskRef: 'k' }));
    await Activity.updateOne({ _id: retiring._id }, { active: false });
    assert.equal((await patch(entry._id, { version: 1, activityId: String(retiring._id) })).status, 400);
    assert.equal((await patch(kept._id, { version: 1, hours: 4 })).status, 200);
    await clean();
  });

  test('switching an entry to an activity of another project is refused', async () => {
    const { entry } = await json(await add({}));
    const response = await patch(entry._id, { version: 1, activityId: String(foreign._id) });
    assert.equal(response.status, 400);
    const mismatch = await json(response);
    assert.equal(mismatch.errorCode, 'TS-003');
    assert.match(mismatch.reason, /does not belong/);
    assert.equal((await patch(entry._id, { version: 1, projectId: String(otherProject._id), activityId: String(foreign._id) })).status, 200, 'moving both together is fine');
    await clean();
  });

  test('the list still names entries whose project or activity is inactive', async () => {
    const dormant = await Project.create({ name: 'QA dormant', code: 'QA-DOR' });
    await add({ projectId: String(dormant._id) });
    await Project.updateOne({ _id: dormant._id }, { active: false });
    const list = await json(await request(`/api/timesheets?from=${today()}&to=${today()}`, { user: users.employee }));
    assert.equal(list.items[0].project.name, 'QA dormant');
    assert.equal(list.items[0].project.active, false);
    await clean();
  });
});

// ---------------------------------------------------------------- feature switch
describe('feature switch', () => {
  test('when off, no method reaches the data and nothing is written', async () => {
    const { entry } = await json(await add({}));
    await withEnv('TIMESHEET_ENABLED', 'false', async () => {
      assert.equal((await add({ taskRef: 'off' })).status, 404);
      assert.equal((await patch(entry._id, { version: 1, hours: 9 })).status, 404);
      assert.equal((await remove(entry._id)).status, 404);
      assert.equal((await request('/api/timesheets', { user: users.employee })).status, 404);
    });
    for (const value of ['TRUE', '1', 'yes', undefined]) {
      await withEnv('TIMESHEET_ENABLED', value, async () => {
        assert.deepEqual(await json(await request('/api/timesheets/status', { user: users.employee })), { enabled: false }, `TIMESHEET_ENABLED=${value}`);
      });
    }
    assert.equal(await TimesheetEntry.countDocuments(), 1);
    assert.equal((await TimesheetEntry.findById(entry._id)).hours, 2);
    await clean();
  });

  test('the status endpoint needs a login', async () => {
    assert.equal((await request('/api/timesheets/status')).status, 401);
  });
});

// ---------------------------------------------------------------- list range
describe('listing entries', () => {
  test('62 days is the most that can be asked for at once', async () => {
    assert.equal((await request(`/api/timesheets?from=${daysAgo(61)}&to=${today()}`, { user: users.employee })).status, 200);
    assert.equal((await request(`/api/timesheets?from=${daysAgo(62)}&to=${today()}`, { user: users.employee })).status, 400);
    assert.equal((await request(`/api/timesheets?from=${daysAgo(100)}`, { user: users.employee })).status, 400, 'from alone is measured against today');
  });

  test('repeated or odd query parameters are a 400, not a crash', async () => {
    for (const query of ['to=2026-12-01&to=2026-12-02', 'from[$gt]=2020-01-01', 'to=%00', 'from=2026-1-1']) {
      assert.equal((await request(`/api/timesheets?${query}`, { user: users.employee })).status, 400, query);
    }
  });

  test('entries come back sorted by day and limited to the range', async () => {
    await add({ date: daysAgo(2), taskRef: 'a' });
    await add({ date: today(), taskRef: 'b' });
    await add({ date: daysAgo(1), taskRef: 'c' });
    await add({ date: daysAgo(5), taskRef: 'd' });
    const list = await json(await request(`/api/timesheets?from=${daysAgo(2)}&to=${today()}`, { user: users.employee }));
    assert.deepEqual(list.items.map(item => item.taskRef), ['a', 'c', 'b']);
    assert.deepEqual(Object.keys(list.totals).sort(), [daysAgo(2), daysAgo(1), today()].sort());
    await clean();
  });
});

// ---------------------------------------------------------------- audit
describe('timesheet audit trail', () => {
  test('a refused or conflicting change writes no audit record', async () => {
    const { entry } = await json(await add({}));
    await AuditLog.deleteMany({ resource: 'TIMESHEET_ENTRY' });
    await patch(entry._id, { version: 5, hours: 3 });
    await patch(entry._id, { version: 1, hours: 30 });
    await add({ hours: 23 });
    assert.equal(await AuditLog.countDocuments({ resource: 'TIMESHEET_ENTRY' }), 0);
    await clean();
  });
});

// ================================================================ clients, projects, activities
describe('master data permissions', () => {
  const kinds = { clients: { name: 'QA perm client' }, projects: { name: 'QA perm project' }, activities: { name: 'QA perm activity' } };

  test('only HR and admins can create or change; every other role gets 403 and nothing changes', async () => {
    for (const [path, body] of Object.entries(kinds)) {
      const created = await json(await request(`/api/${path}`, { user: users.admin, method: 'POST', body }));
      for (const role of ['employee', 'manager', 'finance_manager']) {
        assert.equal((await request(`/api/${path}`, { user: users[role], method: 'POST', body: { name: `QA ${role}` } })).status, 403, `${role} POST ${path}`);
        assert.equal((await request(`/api/${path}/${created._id}`, { user: users[role], method: 'PATCH', body: { active: false } })).status, 403, `${role} PATCH ${path}`);
      }
      const Model = { clients: Client, projects: Project, activities: Activity }[path];
      assert.equal((await Model.findById(created._id)).active, true);
      assert.equal(await Model.countDocuments({ name: /^QA (employee|supervisor|finance_manager|executive)$/ }), 0);
    }
  });

  test('includeInactive is only honoured for HR and admins', async () => {
    const hidden = await json(await request('/api/clients', { user: users.admin, method: 'POST', body: { name: 'QA hidden client', active: false } }));
    for (const role of ['employee', 'manager', 'finance_manager']) {
      const list = await json(await request('/api/clients?includeInactive=true&q=QA%20hidden', { user: users[role] }));
      assert.equal(list.items.length, 0, role);
    }
    const hrList = await json(await request('/api/clients?includeInactive=true&q=QA%20hidden', { user: users.hr }));
    assert.equal(hrList.items[0]._id, hidden._id, 'HR manages them too');
    const adminList = await json(await request('/api/clients?includeInactive=true&q=QA%20hidden', { user: users.admin }));
    assert.equal(adminList.items[0]._id, hidden._id);
  });

  test('there is no delete and unknown or system fields cannot be written', async () => {
    const created = await json(await request('/api/projects', { user: users.admin, method: 'POST', body: { name: 'QA sys', code: 'QA-SYS' } }));
    assert.equal((await request(`/api/projects/${created._id}`, { user: users.admin, method: 'DELETE' })).status, 404);
    for (const body of [{ _id: String(new mongoose.Types.ObjectId()) }, { createdAt: '2000-01-01' }, { clientId: { $ne: null } }, { active: 'false' }]) {
      assert.equal((await request(`/api/projects/${created._id}`, { user: users.admin, method: 'PATCH', body })).status, 400, JSON.stringify(body));
    }
    assert.equal((await request(`/api/projects/${new mongoose.Types.ObjectId()}`, { user: users.admin, method: 'PATCH', body: { name: 'x' } })).status, 404);
  });
});

describe('master data validation', () => {
  test('names and codes are limited and trimmed', async () => {
    assert.equal((await request('/api/clients', { user: users.admin, method: 'POST', body: { name: 'n'.repeat(121) } })).status, 400);
    assert.equal((await request('/api/clients', { user: users.admin, method: 'POST', body: { name: 'QA long code', code: 'c'.repeat(41) } })).status, 400);
    const trimmed = await json(await request('/api/clients', { user: users.admin, method: 'POST', body: { name: '  QA trimmed  ', code: '  QA-TRM  ' } }));
    assert.equal(trimmed.name, 'QA trimmed');
    assert.equal(trimmed.code, 'QA-TRM');
    assert.equal((await request(`/api/clients/${trimmed._id}`, { user: users.admin, method: 'PATCH', body: { name: '   ' } })).status, 400);
  });

  test('a code clash on edit is a 409 and leaves the item as it was', async () => {
    await request('/api/activities', { user: users.admin, method: 'POST', body: { name: 'QA act 1', code: 'QA-A1' } });
    const second = await json(await request('/api/activities', { user: users.admin, method: 'POST', body: { name: 'QA act 2', code: 'QA-A2' } }));
    const clash = await request(`/api/activities/${second._id}`, { user: users.admin, method: 'PATCH', body: { code: 'QA-A1' } });
    assert.equal(clash.status, 409);
    assert.equal((await Activity.findById(second._id)).code, 'QA-A2');
  });

  test('links must point to existing items and can be cleared', async () => {
    const client = await json(await request('/api/clients', { user: users.admin, method: 'POST', body: { name: 'QA link client' } }));
    const linked = await json(await request('/api/projects', { user: users.admin, method: 'POST', body: { name: 'QA linked', clientId: client._id } }));
    assert.equal((await request(`/api/projects/${linked._id}`, { user: users.admin, method: 'PATCH', body: { clientId: String(new mongoose.Types.ObjectId()) } })).status, 400);
    assert.equal((await request(`/api/projects/${linked._id}`, { user: users.admin, method: 'PATCH', body: { clientId: 'nope' } })).status, 400);
    const cleared = await json(await request(`/api/projects/${linked._id}`, { user: users.admin, method: 'PATCH', body: { clientId: null } }));
    assert.equal(cleared.clientId, null);
    assert.equal((await request('/api/activities', { user: users.admin, method: 'POST', body: { name: 'QA orphan', projectId: String(new mongoose.Types.ObjectId()) } })).status, 400);
    const opCleared = await json(await request(`/api/projects/${linked._id}`, { user: users.admin, method: 'PATCH', body: { openProjectId: '' } }));
    assert.equal(opCleared.openProjectId, null, 'an empty OpenProject id is stored as none');
  });

  test('deactivating and reactivating is audited with the right action', async () => {
    const item = await json(await request('/api/activities', { user: users.admin, method: 'POST', body: { name: 'QA toggle' } }));
    await request(`/api/activities/${item._id}`, { user: users.admin, method: 'PATCH', body: { active: false } });
    await request(`/api/activities/${item._id}`, { user: users.admin, method: 'PATCH', body: { active: true } });
    await request(`/api/activities/${item._id}`, { user: users.admin, method: 'PATCH', body: { active: false, name: 'QA toggle 2' } });
    const actions = (await AuditLog.find({ resourceId: item._id }).sort({ createdAt: 1, _id: 1 })).map(log => log.action);
    assert.deepEqual(actions, ['CREATE_ACTIVITY', 'DEACTIVATE_ACTIVITY', 'ACTIVATE_ACTIVITY', 'UPDATE_ACTIVITY']);
  });
});

describe('master data lists and paging', () => {
  test('limit is capped at 1000 and page/limit tolerate junk', async () => {
    const capped = await json(await request('/api/clients?limit=5000', { user: users.employee }));
    assert.equal(capped.limit, 1000);
    const negative = await json(await request('/api/clients?limit=-5&page=-3', { user: users.employee }));
    assert.equal(negative.limit, 1);
    assert.equal(negative.page, 1);
    const junk = await json(await request('/api/clients?limit=abc&page=xyz', { user: users.employee }));
    assert.equal(junk.limit, 100);
    assert.equal(junk.page, 1);
  });

  test('a very large page number returns an empty page, not a server error', async () => {
    const response = await request('/api/clients?page=99999999999999999999', { user: users.employee });
    assert.equal(response.status, 200, `status ${response.status}`);
    assert.deepEqual((await json(response)).items, []);
  });

  test('paging through items with the same name returns each one exactly once', async () => {
    for (let index = 0; index < 7; index += 1) await Client.create({ name: 'QA same name' });
    const seen = [];
    for (let page = 1; page <= 4; page += 1) {
      const body = await json(await request(`/api/clients?q=QA%20same%20name&limit=2&page=${page}`, { user: users.employee }));
      seen.push(...body.items.map(item => item._id));
    }
    assert.equal(seen.length, 7);
    assert.equal(new Set(seen).size, 7, 'no item is repeated or skipped across pages');
  });

  test('search treats regex characters literally and also matches codes', async () => {
    await Project.create({ name: 'QA (paren) [x]', code: 'QA-REGEX.1' });
    for (const q of ['(paren)', '[x]', '.*', 'regex.1', '\\']) {
      const response = await request(`/api/projects?q=${encodeURIComponent(q)}`, { user: users.employee });
      assert.equal(response.status, 200, q);
    }
    assert.equal((await json(await request(`/api/projects?q=${encodeURIComponent('(paren)')}`, { user: users.employee }))).items.length, 1);
    assert.equal((await json(await request(`/api/projects?q=${encodeURIComponent('.*')}`, { user: users.employee }))).items.length, 0);
    assert.equal((await json(await request('/api/projects?q=regex.1', { user: users.employee }))).items.length, 1);
  });

  test('activities for a project: own + shared, active only, and searchable together', async () => {
    const proj = await Project.create({ name: 'QA scoped', code: 'QA-SCP' });
    await Activity.create({ name: 'QA scoped dev', projectId: proj._id });
    await Activity.create({ name: 'QA scoped old', projectId: proj._id, active: false });
    const list = await json(await request(`/api/activities?projectId=${proj._id}&limit=1000`, { user: users.employee }));
    const names = list.items.map(item => item.name);
    assert.ok(names.includes('QA scoped dev'));
    assert.ok(names.includes('QA Meeting'), 'shared activities are included');
    assert.ok(!names.includes('QA scoped old'));
    assert.ok(!names.includes('QA Beta build'), 'other projects\' activities are not');
    const searched = await json(await request(`/api/activities?projectId=${proj._id}&q=scoped`, { user: users.employee }));
    assert.deepEqual(searched.items.map(item => item.name), ['QA scoped dev']);
  });

  test('projects can be filtered by client', async () => {
    const client = await Client.create({ name: 'QA filter client' });
    await Project.create({ name: 'QA client project', clientId: client._id });
    const list = await json(await request(`/api/projects?clientId=${client._id}`, { user: users.employee }));
    assert.deepEqual(list.items.map(item => item.name), ['QA client project']);
  });
});

// ================================================================ importer
describe('importLists edge cases', () => {
  const wipe = () => Promise.all([Client, Project, Activity].map(Model => Model.deleteMany({ name: /^IMP/ })));

  test('one invalid row is skipped with a warning instead of aborting the whole import half-way', async () => {
    await wipe();
    const data = { projects: [{ name: 'IMP first', code: 'IMP-1' }, { name: `IMP ${'x'.repeat(130)}`, code: 'IMP-LONG' }, { name: 'IMP third', code: 'IMP-3' }] };
    let result, failure;
    try { result = await importLists(data); } catch (error) { failure = error; }
    const saved = (await Project.find({ code: /^IMP-/ })).map(item => item.code).sort();
    assert.equal(failure, undefined, `import threw "${failure?.message?.slice(0, 80)}" after saving ${saved.join(',')}`);
    assert.deepEqual(saved, ['IMP-1', 'IMP-3']);
    assert.equal(result.counts.projects.skipped, 1);
    await wipe();
  });

  test('a dry run reports the same problems the real run will hit', async () => {
    await wipe();
    const data = { activities: [{ name: 'IMP act', code: `IMP-${'c'.repeat(45)}` }] };
    const dry = await importLists(data, { dryRun: true });
    let real, failure;
    try { real = await importLists(data); } catch (error) { failure = error; }
    assert.equal(failure, undefined, `dry run said ${JSON.stringify(dry.counts)} but the real run threw "${failure?.message?.slice(0, 80)}"`);
    assert.deepEqual(dry.counts, real.counts);
    await wipe();
  });

  test('codes are trimmed and references resolve by code or name, from the file or the database', async () => {
    await wipe();
    await Client.create({ name: 'IMP existing client', code: 'IMP-C0' });
    await importLists({
      clients: [{ name: 'IMP new client', code: ' IMP-C1 ' }],
      projects: [{ name: 'IMP p1', code: 'IMP-P1', client: 'IMP-C0' }, { name: 'IMP p2', code: 'IMP-P2', client: 'IMP new client' }],
      activities: [{ name: 'IMP a1', project: 'IMP p1' }]
    });
    assert.equal((await Client.findOne({ name: 'IMP new client' })).code, 'IMP-C1');
    const p1 = await Project.findOne({ code: 'IMP-P1' }).populate('clientId');
    const p2 = await Project.findOne({ code: 'IMP-P2' }).populate('clientId');
    assert.equal(p1.clientId.name, 'IMP existing client');
    assert.equal(p2.clientId.name, 'IMP new client');
    assert.equal(String((await Activity.findOne({ name: 'IMP a1' })).projectId), String(p1._id));
    await wipe();
  });

  test('"active": false in the file deactivates, and a missing flag leaves it alone', async () => {
    await wipe();
    await importLists({ projects: [{ name: 'IMP flag', code: 'IMP-F', active: false }] });
    assert.equal((await Project.findOne({ code: 'IMP-F' })).active, false);
    await importLists({ projects: [{ name: 'IMP flag renamed', code: 'IMP-F' }] });
    const after = await Project.findOne({ code: 'IMP-F' });
    assert.equal(after.active, false);
    assert.equal(after.name, 'IMP flag renamed', 'matched by code, so the name is updated');
    await wipe();
  });

  test('re-importing an uncoded project does not duplicate one an admin has since given a code', async () => {
    await wipe();
    await importLists({ projects: [{ name: 'IMP coded later' }] });
    await Project.updateOne({ name: 'IMP coded later' }, { code: 'IMP-CL' });
    await importLists({ projects: [{ name: 'IMP coded later' }] });
    assert.equal(await Project.countDocuments({ name: 'IMP coded later' }), 1, 'running the same file again must not create a second project');
    await wipe();
  });

  test('an over-long code in the file is never stored (the 40-character limit holds for imports too)', async () => {
    await wipe();
    const long = `IMP-${'k'.repeat(45)}`;
    try { await importLists({ activities: [{ name: 'IMP long code', code: long }] }); } catch { /* refusing is fine */ }
    const saved = await Activity.findOne({ name: 'IMP long code' });
    assert.ok(!saved || saved.code.length <= 40, `stored a ${saved?.code?.length}-character code`);
    await wipe();
  });

  test('empty or missing sections are fine', async () => {
    const result = await importLists({});
    assert.deepEqual(result, { counts: {}, warnings: [] });
    const blank = await importLists({ clients: [{ name: '   ' }] });
    assert.deepEqual(blank.counts.clients, { created: 0, updated: 0, skipped: 1 });
  });
});
