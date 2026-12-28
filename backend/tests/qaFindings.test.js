// Regression tests for the problems found in the December 2026 UI test round.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { start, stop, call, world, today, ago, thisWeek, approvals, log, tokenFor } from './worklogHelpers.mjs';

const { default: ProjectAssignment } = await import('../models/ProjectAssignment.js');
const { default: LateEntryRequest } = await import('../models/LateEntryRequest.js');
const { default: TimesheetWeek } = await import('../models/TimesheetWeek.js');
const { default: TimesheetEntry } = await import('../models/TimesheetEntry.js');
const { default: TimesheetSettings } = await import('../models/TimesheetSettings.js');
const { default: Activity } = await import('../models/Activity.js');
const { default: Leave } = await import('../models/Leave.js');
const { default: User } = await import('../models/User.js');
const { leaveRangeProblem } = await import('../services/leaveDates.js');
const { validateAgainstPolicy } = await import('../services/policyValidation.js');

before(async () => {
  await start();
  await ProjectAssignment.create({ projectId: world.beta._id, memberIds: [world.ravi._id], updatedBy: world.admin._id });
  await Activity.create({ name: 'Beta Only', projectId: world.beta._id });
});
after(stop);

const row = (over = {}) => ({ date: today, projectId: String(world.alpha._id), activityId: String(world.meeting._id), hours: 1, description: 'Planning', ...over });
const send = (user, ...rows) => call(user, 'POST', '/api/timesheets/sheet', { rows });
const messages = result => (result.data.errors || []).map(error => error.message).join(' | ');
const clear = () => TimesheetEntry.deleteMany({});
const upload = async (user, rows) => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Timesheet');
  sheet.addRow(['Date', 'Project', 'Activity', 'Task Ref', 'Hours', 'Description']);
  rows.forEach(values => sheet.addRow(values));
  const form = new FormData();
  form.append('file', new Blob([await workbook.xlsx.writeBuffer()]), 'timesheet.xlsx');
  const response = await fetch(`${world.base}/api/timesheets/import`, { method: 'POST', headers: { Authorization: `Bearer ${await tokenFor(user)}` }, body: form });
  return { status: response.status, data: await response.json() };
};

test('the sheet and the Excel upload refuse a project limited to other people', async () => {
  const typed = await send(world.asha, row({ projectId: String(world.beta._id) }));
  assert.equal(typed.status, 422);
  assert.match(messages(typed), /"Beta" is not assigned to you/);
  const file = await upload(world.asha, [[today, 'Beta', 'Meeting', '', 1, 'Planning']]);
  assert.equal(file.status, 422);
  assert.match(messages(file), /"Beta" is not assigned to you/);
  assert.equal(await TimesheetEntry.countDocuments({}), 0);
  assert.equal((await send(world.ravi, row({ projectId: String(world.beta._id) }))).status, 200);
  await clear();
});

test('an entry already saved on a project can still be corrected after the project is limited, as in the form', async () => {
  await log(world.asha, today, { projectId: world.beta._id, hours: 2 });
  const result = await send(world.asha, row({ projectId: String(world.beta._id), hours: 3 }));
  assert.equal(result.status, 200, messages(result));
  assert.equal(result.data.counts.updated, 1);
  await clear();
});

test('the template lists only the projects and activities the person may use', async () => {
  const lists = async user => {
    const { data } = await call(user, 'GET', '/api/timesheets/template');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(data));
    const sheet = workbook.getWorksheet('Lists');
    return [1, 3].map(column => sheet.getColumn(column).values.filter(Boolean).join(','));
  };
  const [projects, activities] = await lists(world.asha);
  assert.match(projects, /Alpha/); assert.doesNotMatch(projects, /Beta/); assert.doesNotMatch(activities, /Beta Only/);
  assert.match((await lists(world.ravi)).join(), /Beta.*Beta Only/);
});

test('the sheet follows the edit limit set by an administrator, and an approved late request', async () => {
  await TimesheetSettings.updateOne({ key: 'default' }, { editWindowDays: 7 });
  try {
    const old = row({ date: ago(20) });
    const refused = await send(world.asha, old);
    assert.equal(refused.status, 422);
    assert.match(messages(refused), /last 7 days/);
    assert.equal((await upload(world.asha, [[ago(20), 'Alpha', 'Meeting', '', 1, 'Planning']])).status, 422);
    await LateEntryRequest.create({ employeeId: world.asha._id, date: ago(20), reason: 'Was travelling', status: 'approved', openUntil: new Date(Date.now() + 86400000) });
    assert.equal((await send(world.asha, old)).status, 200);
  } finally {
    await TimesheetSettings.updateOne({ key: 'default' }, { editWindowDays: null });
    await clear();
  }
});

test('the sheet cannot change a submitted or approved week', async () => {
  await approvals(true);
  try {
    for (const status of ['submitted', 'approved']) {
      await TimesheetWeek.deleteMany({});
      await TimesheetWeek.collection.insertOne({ employeeId: world.asha._id, weekStart: thisWeek, status });
      const result = await send(world.asha, row());
      assert.equal(result.status, 422, status);
      assert.match(messages(result), status === 'submitted' ? /waiting for approval/ : /is approved/);
    }
  } finally {
    await TimesheetWeek.deleteMany({});
    await approvals(false);
  }
});

const year = Number(today.slice(0, 4));
const ask = (user, startDate, endDate = startDate, over = {}) => call(user, 'POST', '/api/leaves', { type: 'Planned Leave', startDate, endDate, ...over });

test('leaveRangeProblem allows last, this and next year and up to 200 days', () => {
  const now = new Date('2026-12-28T06:00:00Z');
  const check = (from, to) => leaveRangeProblem(new Date(from), new Date(to), now);
  assert.equal(check('2025-01-01', '2025-01-02'), null);
  assert.equal(check('2027-12-31', '2027-12-31'), null);
  assert.equal(check('2027-01-01', '2027-07-01'), null); // 26 weeks of maternity leave
  assert.equal(check('2026-01-01', '2026-07-19'), null); // exactly 200 days
  assert.match(check('2026-01-01', '2026-07-20'), /at most 200 days/);
  assert.match(check('2024-12-31', '2025-01-02'), /Check the year/);
  assert.match(check('2027-12-31', '2028-01-01'), /Check the year/);
});

test('a leave request with a wrong year or a two-year length is refused, on create and on edit', async () => {
  assert.equal((await ask(world.asha, '2020-01-06')).status, 400);
  assert.equal((await ask(world.asha, `${year}-01-01`, `${year + 1}-12-31`)).status, 400);
  const created = await ask(world.asha, `${year + 1}-01-11`);
  assert.equal(created.status, 201);
  const id = created.data.leave._id;
  assert.equal((await call(world.asha, 'PUT', `/api/leaves/${id}`, { startDate: '2020-01-06', endDate: '2020-01-06' })).status, 400);
  assert.equal((await call(world.asha, 'PUT', `/api/leaves/${id}`, { startDate: `${year + 1}-01-12`, endDate: `${year + 1}-01-12` })).status, 200);
});

test('the note on an old request can still be corrected when its dates stay the same', async () => {
  const old = await Leave.create({ leaveId: 'leave_old_1', employeeId: world.ravi._id, type: 'Planned Leave', startDate: new Date('2020-01-06'), endDate: new Date('2020-01-06'), createdBy: world.ravi._id });
  const result = await call(world.ravi, 'PUT', `/api/leaves/${old._id}`, { type: 'Planned Leave', startDate: '2020-01-06', endDate: '2020-01-06', reason: 'Corrected' });
  assert.equal(result.status, 200, JSON.stringify(result.data));
});

test('waiting requests can be listed whatever their month', async () => {
  const { data } = await call(world.asha, 'GET', '/api/leaves?status=submitted&limit=50');
  assert.equal(data.pagination.total, 1);
  assert.equal(data.leaves[0].startDate.slice(0, 10), `${year + 1}-01-12`);
});

test('GST cannot be more than the amount', async () => {
  const claim = gstTotal => ({ category: 'Office & Admin', businessUnit: 'General', lineItems: [{ date: '2026-01-05', subCategory: 'Stationery & Office Supplies', description: 'Office supplies for work', currency: 'INR', amount: 100, gstTotal }] });
  const policy = { claimCategories: ['Office & Admin'], requiredDocuments: {} };
  const refused = await validateAgainstPolicy(claim(5000), policy);
  assert.equal(refused.isValid, false);
  assert.match(refused.violations[0].message, /GST cannot be more than the amount/);
  for (const gst of [0, 18, 100]) assert.equal((await validateAgainstPolicy(claim(gst), policy)).isValid, true, String(gst));
});

test('the company website must be a web address, and can be cleared', async () => {
  const save = companyUrl => call(world.asha, 'PATCH', '/api/auth/me/', { companyUrl });
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'company', 'https://', { a: 1 }]) assert.equal((await save(bad)).status, 400, String(bad));
  assert.equal((await save('https://company.com')).status, 200);
  assert.equal((await User.findById(world.asha._id)).companyUrl, 'https://company.com');
  assert.equal((await save('')).status, 200);
});
