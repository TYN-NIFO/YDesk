// Fixes found by browser QA: the team report's days off, import checks, project visibility, messages, the monthly export,
// departments of people who left, and the history lines.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { ago, call, entryBody, log, start, stop, world } from './worklogHelpers.mjs';
import TimesheetEntry from '../models/TimesheetEntry.js';
import TimesheetSettings from '../models/TimesheetSettings.js';
import AuditLog from '../models/AuditLog.js';
import Holiday from '../models/Holiday.js';
import Project from '../models/Project.js';
import Client from '../models/Client.js';
import User from '../models/User.js';
import ProjectAssignment from '../models/ProjectAssignment.js';
import { calendarDayStart } from '../services/leaveDates.js';
import { historySummary } from '../controllers/worklogAdminController.js';

before(start);
after(stop);
beforeEach(() => Promise.all([TimesheetEntry, AuditLog, Holiday, ProjectAssignment].map(model => model.deleteMany({}))));
const allDays = () => TimesheetSettings.updateOne({ key: 'default' }, { workingDays: [0, 1, 2, 3, 4, 5, 6] });
// The most recent past day with this weekday (0 = Sunday).
const lastWeekday = weekday => { for (let back = 1; back <= 7; back += 1) if (new Date(`${ago(back)}T00:00:00Z`).getUTCDay() === weekday) return ago(back); return null; };

test('the team report uses the configured working days and holidays, like the worklog team day', async () => {
  await TimesheetSettings.updateOne({ key: 'default' }, { workingDays: [1, 2, 3, 4, 5, 6] });
  try {
    const saturday = lastWeekday(6);
    const report = (await call(world.admin, 'GET', `/api/timesheets/team?date=${saturday}`)).data;
    assert.equal(report.dayOff, null, 'Saturday is a working day here');
    assert.equal(report.items.find(item => item.employee.name === 'asha').status, 'missing');
    const day = (await call(world.admin, 'GET', `/api/worklog/team/day?date=${saturday}`)).data;
    assert.equal(day.people.find(person => person.name === 'asha').state, 'missing', 'both screens agree');
    assert.equal(report.items.find(item => item.employee.name === 'exec').status, 'off', 'HR is exempt from tracking');

    const sunday = (await call(world.admin, 'GET', `/api/timesheets/team?date=${lastWeekday(0)}`)).data;
    assert.equal(sunday.dayOff, 'Weekend');
    assert.equal(sunday.items.find(item => item.employee.name === 'asha').status, 'off');

    const monday = lastWeekday(1);
    await Holiday.create({ name: 'Founders Day', date: calendarDayStart(monday), year: Number(monday.slice(0, 4)), createdBy: world.admin._id });
    const holiday = (await call(world.admin, 'GET', `/api/timesheets/team?date=${monday}`)).data;
    assert.equal(holiday.dayOff, 'Holiday: Founders Day');
    assert.equal(holiday.items.find(item => item.employee.name === 'asha').status, 'off');
    assert.equal(holiday.summary.missing, 0);
  } finally { await allDays(); }
});

test('an import refuses ambiguous, inactive and restricted projects row by row, with a clear reason', async () => {
  const [one, two] = await Promise.all([Client.create({ name: 'Client One' }), Client.create({ name: 'Client Two' })]);
  await Project.create([{ name: 'Shared', code: 'SH1', clientId: one._id }, { name: 'Shared', code: 'SH2', clientId: two._id }, { name: 'Old', code: 'OLD', active: false }, { name: 'Secret', code: 'SEC' }]);
  const secret = await Project.findOne({ code: 'SEC' });
  await ProjectAssignment.create({ projectId: secret._id, memberIds: [world.ravi._id], updatedBy: world.admin._id });
  const csv = ['Email,Date,Project,Activity,Hours',
    'asha@example.test,03/08/2026,Shared,Meeting,2', 'asha@example.test,03/08/2026,SH1,Meeting,2',
    'asha@example.test,04/08/2026,Old,Meeting,2', 'asha@example.test,05/08/2026,Secret,Meeting,2', 'ravi@example.test,05/08/2026,Secret,Meeting,2'].join('\n');
  const { data } = await call(world.admin, 'POST', '/api/worklog/admin/import', { csv });
  const messages = data.problems.map(item => item.message).sort();
  assert.deepEqual(messages, ['"Shared" matches more than one project. Use the project code instead', 'Old: the project is inactive', 'asha is not on project Secret'].sort());
  assert.deepEqual([data.created, data.problemRows], [2, 3], 'the project code and a member of the restricted project are fine');
  await Project.deleteMany({ code: { $in: ['SH1', 'SH2', 'OLD', 'SEC'] } });
  await Client.deleteMany({});
});

test('a project name may not repeat for the same client, whatever the case', async () => {
  const client = await Client.create({ name: 'Acme' });
  const create = body => call(world.admin, 'POST', '/api/projects', body);
  const first = await create({ name: 'Portal', clientId: String(client._id) });
  assert.equal(first.status, 201);
  const clash = await create({ name: ' portal ', clientId: String(client._id) });
  assert.equal(clash.status, 409);
  assert.equal(clash.data.error, 'A project called "portal" already exists for this client');
  assert.equal((await create({ name: 'Portal' })).status, 201, 'another client (or none) may use the name');
  const other = await create({ name: 'Website', clientId: String(client._id) });
  assert.equal((await call(world.admin, 'PATCH', `/api/projects/${other.data._id}`, { name: 'PORTAL' })).status, 409);
  assert.equal((await call(world.admin, 'PATCH', `/api/projects/${first.data._id}`, { name: 'Portal', code: 'PRT' })).status, 200, 'keeping its own name is fine');
  await Project.deleteMany({ name: { $in: ['Portal', 'Website'] } });
  await Client.deleteMany({});
});

test('a plain employee never sees projects limited to other people; managers, HR, finance and admin see all', async () => {
  await ProjectAssignment.create({ projectId: world.beta._id, memberIds: [world.ravi._id], updatedBy: world.admin._id });
  const names = async user => (await call(user, 'GET', '/api/projects?limit=1000')).data.items.map(project => project.name);
  assert.ok(!(await names(world.asha)).includes('Beta'));
  assert.ok((await names(world.ravi)).includes('Beta'));
  for (const user of [world.boss, world.exec, world.finance, world.admin]) assert.ok((await names(user)).includes('Beta'), user.name);
  assert.ok(!(await call(world.boss, 'GET', '/api/projects?mine=true')).data.items.some(project => project.name === 'Beta'), 'mine=true still filters');
});

test('hours of the wrong type get a clear message, and deleting twice says it is already gone', async () => {
  const wrong = await call(world.asha, 'POST', '/api/timesheets', entryBody({ hours: '2' }));
  assert.equal(wrong.status, 400);
  assert.equal(wrong.data.error, 'Hours must be a number');
  const { hours, ...noHours } = entryBody();
  assert.equal((await call(world.asha, 'POST', '/api/timesheets', noHours)).data.error, 'Hours are required');
  const saved = await call(world.asha, 'POST', '/api/timesheets', entryBody());
  assert.equal(saved.status, 201);
  assert.equal((await call(world.asha, 'DELETE', `/api/timesheets/${saved.data.entry._id}`)).status, 200);
  const again = await call(world.asha, 'DELETE', `/api/timesheets/${saved.data.entry._id}`);
  assert.equal(again.status, 404);
  assert.equal(again.data.error, 'This entry was already deleted elsewhere');
});

test('the month must be YYYY-MM, and the monthly export has real dates', async () => {
  for (const month of ['2026-13', '2026-1', 'soon']) {
    const response = await call(world.asha, 'GET', `/api/worklog/summary?month=${month}`);
    assert.deepEqual([response.status, response.data.error], [400, 'month must be YYYY-MM'], month);
  }
  await log(world.asha, '2026-08-03', { hours: 3 });
  const file = await call(world.asha, 'GET', '/api/worklog/summary/export?month=2026-08');
  assert.equal(file.status, 200);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(file.data);
  const cell = workbook.worksheets[0].getCell('A2');
  assert.ok(cell.value instanceof Date, 'a date cell, not text');
  assert.equal(cell.value.toISOString(), '2026-08-03T00:00:00.000Z');
  assert.equal(cell.numFmt, 'yyyy-mm-dd');
});

test('hours of someone who has left still count for their department', async () => {
  const gone = await User.create({ name: 'gone', email: 'gone@example.test', role: 'employee', department: 'Sales', isActive: false, passwordHash: 'not-used', createdBy: world.admin._id });
  await log(gone, ago(2), { hours: 4 });
  await log(world.asha, ago(2), { hours: 2 });
  const { data } = await call(world.admin, 'GET', '/api/worklog/insights');
  assert.deepEqual(data.byDepartment, [{ name: 'Sales', hours: 4 }, { name: 'Engineering', hours: 2 }]);
  await User.deleteOne({ _id: gone._id });
});

test('the history explains imports and settings changes', async () => {
  assert.equal(historySummary('IMPORT_TIMESHEET_ENTRIES', { created: 12, skipped: 0, from: '2026-10-01', to: '2026-10-15', employeeIds: ['a', 'b', 'c'] }), '12 entries for 3 people, 1 Oct–15 Oct 2026');
  assert.equal(historySummary('IMPORT_TIMESHEET_ENTRIES', { created: 1, skipped: 2, from: '2026-10-01', to: '2026-10-01', employeeIds: ['a'] }), '1 entry for 1 person, 1 Oct 2026, 2 already there');
  assert.equal(historySummary('UPDATE_TIMESHEET_SETTINGS', { trackingFrom: '2026-10-01', weeklyApproval: true }), 'changed: trackingFrom, weeklyApproval');

  assert.equal((await call(world.admin, 'PUT', '/api/worklog/admin/settings', { weeklyApproval: false, reminderTime: '18:00' })).status, 200);
  await call(world.admin, 'POST', '/api/worklog/admin/import', { csv: 'Email,Date,Project,Activity,Hours\nasha@example.test,03/08/2026,Alpha,Meeting,2', dryRun: false });
  const { data } = await call(world.admin, 'GET', '/api/worklog/admin/history?resource=TIMESHEET_SETTINGS');
  assert.equal(data.items[0].summary, 'changed: weeklyApproval, reminderTime');
  assert.equal(data.items[0].name, data.items[0].summary, 'shown where the screen shows details');
  const imported = (await call(world.admin, 'GET', '/api/worklog/admin/history?resource=TIMESHEET')).data.items.find(item => item.action === 'IMPORT_TIMESHEET_ENTRIES');
  assert.equal(imported.summary, '1 entry for 1 person, 3 Aug 2026');
  await TimesheetSettings.updateOne({ key: 'default' }, { reminderTime: '18:30' });
});
