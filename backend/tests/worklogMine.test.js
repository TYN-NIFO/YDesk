import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ago, call, entryBody, log, start, stop, thisWeek, today, tokenFor, world } from './worklogHelpers.mjs';
import TimesheetEntry from '../models/TimesheetEntry.js';
import DailyStatus from '../models/DailyStatus.js';
import Project from '../models/Project.js';
import Leave from '../models/Leave.js';
import Holiday from '../models/Holiday.js';
import { calendarDayStart } from '../services/leaveDates.js';
import { addDays } from '../services/timesheetRules.js';

before(start);
after(stop);
beforeEach(() => Promise.all([TimesheetEntry, DailyStatus, Leave, Holiday].map(model => model.deleteMany({}))));

test('needs a login and the timesheet switch', async () => {
  assert.equal((await call(null, 'GET', '/api/worklog/week')).status, 401);
  process.env.TIMESHEET_ENABLED = 'false';
  try { assert.equal((await call(world.asha, 'GET', '/api/worklog/week')).status, 404); } finally { process.env.TIMESHEET_ENABLED = 'true'; }
});

test('plan and blockers show the work from the timesheet and yesterday\'s plan', async () => {
  const { asha, ravi } = world;
  await call(asha, 'POST', '/api/timesheets', entryBody({ hours: 3 }));
  await call(asha, 'PUT', '/api/worklog/status', { date: ago(1), next: 'Finish the API' });
  const saved = await call(asha, 'PUT', '/api/worklog/status', { date: today, next: 'Deploy', blocker: 'Need access', blockerProjectId: String(world.alpha._id) });
  assert.equal(saved.status, 200);
  const { data } = await call(asha, 'GET', '/api/worklog/status');
  assert.equal(data.done[0].hours, 3);
  assert.equal(data.previous.next, 'Finish the API');
  assert.equal(data.status.blocker, 'Need access');
  assert.equal((await call(ravi, 'GET', '/api/worklog/status')).data.status, null, 'nobody sees another person\'s status here');

  assert.equal((await call(asha, 'PUT', '/api/worklog/status', { date: addDays(today, 1), next: 'x' })).status, 400);
  assert.equal((await call(asha, 'PUT', '/api/worklog/status', { date: ago(30), next: 'x' })).status, 400);
});

test('the week marks leave, half days, holidays and missing days', async () => {
  const { asha } = world;
  const at = (type, date, extra = {}) => Leave.create({ employeeId: asha._id, createdBy: asha._id, type, startDate: calendarDayStart(date), endDate: calendarDayStart(date), status: 'approved', leaveId: `${type}-${date}`, ...extra });
  const last = addDays(thisWeek, -7);
  const day = n => addDays(last, n);
  await at('Planned Leave', day(0));
  await at('Planned Leave', day(1), { isFullDay: false });
  await at('WFH', day(2));
  await at('Planned Leave', day(3), { status: 'submitted' });
  await Holiday.create([{ name: 'Festival', date: calendarDayStart(day(4)), year: 2026, createdBy: asha._id }, { name: 'Optional', date: calendarDayStart(day(5)), year: 2026, isFlexi: true, createdBy: asha._id }]);
  const { data } = await call(asha, 'GET', `/api/worklog/week?date=${last}`);
  assert.deepEqual(data.days.map(item => item.kind), ['leave', 'part', 'work', 'work', 'holiday', 'work', 'off']);
  assert.deepEqual(data.days.map(item => item.missing), [false, true, true, true, false, true, false]);
  assert.equal(data.days[1].expected, 4);
});

test('copying the last day adds entries once and never changes what is there', async () => {
  const { asha } = world;
  await log(asha, ago(3), { hours: 5 });
  await log(asha, ago(3), { hours: 2, activityId: world.build._id });
  await call(asha, 'POST', '/api/timesheets', entryBody({ hours: 1, description: 'Already here' }));
  const { data } = await call(asha, 'POST', '/api/worklog/copy', { to: today });
  assert.equal(data.created, 1);
  assert.match(data.skipped[0].reason, /already logged/);
  assert.equal((await TimesheetEntry.findOne({ employeeId: asha._id, date: today, activityId: world.meeting._id })).hours, 1);
  assert.equal((await call(asha, 'POST', '/api/worklog/copy', { to: today })).data.created, 0);
  assert.equal((await call(world.ravi, 'POST', '/api/worklog/copy', { to: today })).status, 404);
});

test('pins are saved per person and drop projects that are no longer active', async () => {
  const pin = { projectId: String(world.beta._id), activityId: String(world.build._id) };
  assert.equal((await call(world.asha, 'PUT', '/api/worklog/pins', { pins: [pin, pin] })).data.pins.length, 1);
  assert.equal((await call(world.ravi, 'GET', '/api/worklog/pins')).data.pins.length, 0);
  await Project.updateOne({ _id: world.beta._id }, { active: false });
  assert.equal((await call(world.asha, 'GET', '/api/worklog/pins')).data.pins.length, 0);
  await Project.updateOne({ _id: world.beta._id }, { active: true });
});

test('the monthly summary totals by project and downloads as Excel', async () => {
  await log(world.asha, '2026-10-05', { hours: 6 });
  await log(world.asha, '2026-10-06', { hours: 2, projectId: world.beta._id });
  await log(world.ravi, '2026-10-06', { hours: 9 });
  const { data } = await call(world.asha, 'GET', '/api/worklog/summary?month=2026-10');
  assert.equal(data.totalHours, 8);
  assert.deepEqual(data.projects, [{ name: 'Alpha', hours: 6 }, { name: 'Beta', hours: 2 }]);
  const file = await call(world.asha, 'GET', '/api/worklog/summary/export?month=2026-10');
  assert.match(file.type, /spreadsheetml/);
  assert.equal(Buffer.from(file.data).subarray(0, 2).toString(), 'PK');
  assert.equal((await call(world.asha, 'GET', '/api/worklog/summary?month=nope')).status, 400);
});

test('Claude tools preview first, then save as the signed-in person', async () => {
  const token = await tokenFor(world.asha);
  const tool = async (name, args) => {
    const response = await fetch(`${world.base}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const text = await response.text();
    return JSON.parse(text.startsWith('{') ? text : text.split('\n').find(line => line.startsWith('data:')).slice(5)).result.content[0].text;
  };
  const work = { date: today, project: 'alp', activity: 'Build', hours: 4, description: 'API testing' };
  assert.match(await tool('log_time', work), /Preview, nothing is saved/);
  assert.equal(await TimesheetEntry.countDocuments(), 0);
  assert.match(await tool('log_time', { ...work, confirm: true }), /Saved/);
  const saved = await TimesheetEntry.findOne();
  assert.equal(saved.source, 'bot');
  assert.equal(String(saved.employeeId), String(world.asha._id));
  await tool('set_daily_status', { date: today, next: 'Release' });
  await tool('set_daily_status', { date: today, blocker: 'Waiting' });
  const status = await DailyStatus.findOne();
  assert.deepEqual([status.next, status.blocker], ['Release', 'Waiting']);
  assert.match(await tool('log_time', { ...work, project: 'zzz' }), /No project matches/);
});
