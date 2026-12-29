// System-test fixes for the timesheet area (SIT 29 Dec 2026).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { ago, approvals, call, entryBody, log, start, stop, today, tokenFor, world } from './worklogHelpers.mjs';
import TimesheetEntry from '../models/TimesheetEntry.js';
import TimesheetWeek from '../models/TimesheetWeek.js';
import TimesheetSettings from '../models/TimesheetSettings.js';
import ProjectAssignment from '../models/ProjectAssignment.js';
import Project from '../models/Project.js';
import DailyStatus from '../models/DailyStatus.js';
import AuditLog from '../models/AuditLog.js';
import { weekStartOf } from '../services/worklogCalendar.js';

before(start);
after(stop);
beforeEach(async () => {
  await Promise.all([TimesheetEntry, TimesheetWeek, ProjectAssignment, DailyStatus, AuditLog].map(model => model.deleteMany({})).concat(approvals(false)));
  await TimesheetSettings.updateOne({ key: 'default' }, { editWindowDays: null });
  await Project.updateMany({}, { active: true });
});

const HEAD = ['Date', 'Project', 'Activity', 'Task Ref', 'Hours', 'Description'];
async function workbook(rows) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Timesheet');
  sheet.addRow(HEAD);
  rows.forEach(row => sheet.addRow(row));
  return Buffer.from(await book.xlsx.writeBuffer());
}
async function upload(user, buffer, query = '') {
  const form = new FormData();
  form.append('file', new Blob([buffer]), 'timesheet.xlsx');
  const response = await fetch(`${world.base}/api/timesheets/import${query}`, { method: 'POST', headers: { Authorization: `Bearer ${await tokenFor(user)}` }, body: form });
  return { status: response.status, body: await response.json() };
}
const sheetRow = (over = {}) => ({ date: today, projectId: String(world.alpha._id), activityId: String(world.meeting._id), hours: 1, description: 'Work', ...over });
const limitBetaToRavi = () => ProjectAssignment.create({ projectId: world.beta._id, memberIds: [world.ravi._id], updatedBy: world.admin._id });

test('YD-BUG-002: upload and quick-entry sheet refuse a project limited to other people; the template leaves it out', async () => {
  const { asha } = world;
  await limitBetaToRavi();
  const checked = await upload(asha, await workbook([[today, 'Beta', 'Meeting', '', 2, 'Work']]), '?dryRun=true');
  assert.equal(checked.body.ok, false);
  assert.match(checked.body.errors[0].message, /not assigned to you/);
  assert.equal((await upload(asha, await workbook([[today, 'Beta', 'Meeting', '', 2, 'Work']]))).status, 422);
  const viaSheet = await call(asha, 'POST', '/api/timesheets/sheet', { rows: [sheetRow({ projectId: String(world.beta._id) })] });
  assert.equal(viaSheet.status, 422);
  assert.match(viaSheet.data.errors[0].message, /not assigned to you/);
  assert.equal(await TimesheetEntry.countDocuments({}), 0, 'nothing is saved');
  // The person it is limited to can still use it.
  assert.equal((await call(world.ravi, 'POST', '/api/timesheets/sheet', { rows: [sheetRow({ projectId: String(world.beta._id) })] })).status, 200);

  const response = await fetch(`${world.base}/api/timesheets/template`, { headers: { Authorization: `Bearer ${await tokenFor(asha)}` } });
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Buffer.from(await response.arrayBuffer()));
  const listed = [];
  book.getWorksheet('Lists').getColumn(1).eachCell((cell, row) => { if (row > 1) listed.push(cell.value); });
  assert.ok(listed.includes('Alpha'));
  assert.ok(!listed.includes('Beta'), 'a project limited to others is not offered');
});

test('YD-BUG-003: upload and quick-entry sheet refuse days outside the edit window and in submitted weeks', async () => {
  const { asha } = world;
  await TimesheetSettings.updateOne({ key: 'default' }, { editWindowDays: 7 });
  const old = await call(asha, 'POST', '/api/timesheets/sheet', { rows: [sheetRow({ date: ago(20) })] });
  assert.equal(old.status, 422);
  assert.match(old.data.errors[0].message, /last 7 days/);
  assert.equal((await upload(asha, await workbook([[ago(20), 'Alpha', 'Meeting', '', 1, 'Work']]))).status, 422);

  await TimesheetSettings.updateOne({ key: 'default' }, { editWindowDays: null });
  await approvals(true);
  await TimesheetWeek.create({ employeeId: asha._id, weekStart: weekStartOf(today), status: 'submitted', submittedAt: new Date() });
  const submitted = await call(asha, 'POST', '/api/timesheets/sheet', { rows: [sheetRow()] });
  assert.equal(submitted.status, 422);
  assert.match(submitted.data.errors[0].message, /waiting for approval/);
  assert.equal(await TimesheetEntry.countDocuments({}), 0);
});

test('YD-BUG-008: two saves at the same moment on a nearly full day keep exactly one', async () => {
  const { asha } = world;
  for (let round = 0; round < 5; round += 1) {
    await TimesheetEntry.deleteMany({});
    await log(asha, today, { hours: 20 });
    const results = await Promise.all([
      call(asha, 'POST', '/api/timesheets', entryBody({ hours: 3, projectId: String(world.beta._id) })),
      call(asha, 'POST', '/api/timesheets', entryBody({ hours: 3, activityId: String(world.build._id) }))
    ]);
    assert.equal(results.filter(result => result.status === 201).length, 1, `round ${round}: ${results.map(result => result.status)}`);
    const total = (await TimesheetEntry.find({ employeeId: asha._id, date: today })).reduce((sum, entry) => sum + entry.hours, 0);
    assert.equal(total, 23);
  }
});

test('YD-BUG-009: copy last day is all or nothing', async () => {
  const { asha } = world;
  await log(asha, ago(1), { hours: 3 });
  await log(asha, ago(1), { hours: 3, projectId: world.beta._id });
  await log(asha, today, { hours: 20, activityId: world.build._id });
  const result = await call(asha, 'POST', '/api/worklog/copy', { to: today });
  assert.equal(result.status, 400);
  assert.match(`${result.data.error} ${result.data.reason}`, /Nothing was copied/);
  assert.match(`${result.data.error} ${result.data.reason}`, /26 hours/);
  assert.equal(await TimesheetEntry.countDocuments({ date: today }), 1, 'no partial copy');

  await TimesheetEntry.deleteMany({ date: today });
  const ok = await call(asha, 'POST', '/api/worklog/copy', { to: today });
  assert.equal(ok.data.created, 2);
});

test('YD-BUG-017: an entry on a retired project cannot be moved to another day, but can still be edited in place', async () => {
  const { asha } = world;
  const entry = (await call(asha, 'POST', '/api/timesheets', entryBody({ projectId: String(world.beta._id), date: ago(1) }))).data.entry;
  await Project.updateOne({ _id: world.beta._id }, { active: false });
  const moved = await call(asha, 'PATCH', `/api/timesheets/${entry._id}`, { version: entry.version, date: ago(2) });
  assert.equal(moved.status, 400);
  assert.match(`${moved.data.error} ${moved.data.reason}`, /no longer active/);
  assert.equal((await call(asha, 'PATCH', `/api/timesheets/${entry._id}`, { version: entry.version, hours: 3 })).status, 200);
});

test('YD-BUG-018: history shows the changed fields with before and after, including the activity', async () => {
  const { asha, admin } = world;
  const entry = (await call(asha, 'POST', '/api/timesheets', entryBody({ hours: 2 }))).data.entry;
  const changed = await call(asha, 'PATCH', `/api/timesheets/${entry._id}`, { version: entry.version, hours: 4, projectId: String(world.beta._id), activityId: String(world.build._id) });
  assert.equal(changed.status, 200);
  const { data } = await call(admin, 'GET', `/api/worklog/admin/history?userId=${asha._id}`);
  const item = data.items.find(row => row.action === 'UPDATE_TIMESHEET_ENTRY');
  assert.deepEqual(item.changed.sort(), ['activity', 'hours', 'project']);
  assert.deepEqual([item.before.hours, item.before.project, item.before.activity], [2, 'Alpha', 'Meeting']);
  assert.deepEqual([item.after.hours, item.after.project, item.after.activity], [4, 'Beta', 'Build']);
  assert.ok(!JSON.stringify(data).includes('Planning'), 'no description');
});

test('YD-BUG-020: a part-logged today is left out of both sides; a full today counts like any day', async () => {
  const { boss, asha } = world;
  const workload = async () => (await call(boss, 'GET', `/api/worklog/team/workload?date=${today}`)).data.people.find(person => person.name === 'asha');
  const empty = await workload();
  await log(asha, today, { hours: 3.5 });
  const partly = await workload();
  assert.equal(partly.expectedHours, empty.expectedHours, 'a part-logged today adds no expected hours');
  assert.equal(partly.hours, roundOff(empty.hours + 3.5), 'total hours still include today');
  assert.equal(partly.hoursSoFar, empty.hoursSoFar, 'today in progress is not compared');
  assert.equal(partly.load, empty.load, 'part of today changes nobody\'s load');
  const settings = (await call(boss, 'GET', '/api/worklog/team/workload?date=' + today)).data;
  if (empty.expectedHours === partly.expectedHours && partly.todayPending) {
    await log(asha, today, { hours: 8, activityId: world.build._id });
    const full = await workload();
    assert.ok(full.expectedHours > partly.expectedHours, 'a full today is expected like any day');
    assert.equal(full.hoursSoFar, full.hours, 'and its hours are compared');
    assert.notEqual(full.load, 'high', 'a normal full day is not high');
  }
  assert.ok(settings);
});
const roundOff = value => Math.round(value * 100) / 100;

test('YD-BUG-029: saving a daily plan or blocker writes an audit line without the text', async () => {
  const { asha } = world;
  assert.equal((await call(asha, 'PUT', '/api/worklog/status', { date: today, next: 'Private plan', blocker: 'Private blocker' })).status, 200);
  const lines = await AuditLog.find({ userId: asha._id, action: 'SAVE_DAILY_STATUS' }).lean();
  assert.equal(lines.length, 1);
  assert.equal(lines[0].resource, 'DAILY_STATUS');
  assert.deepEqual([lines[0].details.date, lines[0].details.plan, lines[0].details.blocker], [today, true, true]);
  assert.ok(!JSON.stringify(lines[0]).includes('Private'), 'the text stays private');
});

test('changing someone else\'s entry says "Entry not found", not "deleted elsewhere"', async () => {
  const { asha, boss } = world;
  const mine = await log(boss, ago(2), { hours: 1 });
  for (const [method, body] of [['PATCH', { hours: 2, version: mine.version }], ['DELETE', undefined]]) {
    const result = await call(asha, method, `/api/timesheets/${mine._id}`, body);
    assert.equal(result.status, 404);
    assert.equal(result.data.error, 'Entry not found');
  }
  assert.equal((await call(boss, 'DELETE', `/api/timesheets/${mine._id}`)).status, 200);
  assert.equal((await call(boss, 'DELETE', `/api/timesheets/${mine._id}`)).data.error, 'This entry was already deleted elsewhere');
});
