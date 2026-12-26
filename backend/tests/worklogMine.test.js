import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ago, approvals, call, entryBody, log, start, stop, thisWeek, today, tokenFor, world } from './worklogHelpers.mjs';
import TimesheetEntry from '../models/TimesheetEntry.js';
import TimesheetWeek from '../models/TimesheetWeek.js';
import LateEntryRequest from '../models/LateEntryRequest.js';
import DailyStatus from '../models/DailyStatus.js';
import ProjectAssignment from '../models/ProjectAssignment.js';
import Leave from '../models/Leave.js';
import Holiday from '../models/Holiday.js';
import { calendarDayStart } from '../services/leaveDates.js';
import { addDays } from '../services/timesheetRules.js';

// These tests describe a 7-day edit limit (unset means no limit).
process.env.TIMESHEET_EDIT_WINDOW_DAYS = '7';

before(start);
after(stop);
beforeEach(() => Promise.all([TimesheetEntry, TimesheetWeek, LateEntryRequest, DailyStatus, ProjectAssignment, Leave, Holiday].map(model => model.deleteMany({})).concat(approvals(false))));

test('needs a login and the timesheet switch', async () => {
  assert.equal((await call(null, 'GET', '/api/worklog/week')).status, 401);
  process.env.TIMESHEET_ENABLED = 'false';
  try { assert.equal((await call(world.asha, 'GET', '/api/worklog/week')).status, 404); } finally { process.env.TIMESHEET_ENABLED = 'true'; }
});

test('weekly approval is off until an administrator turns it on, and then locks weeks', async () => {
  const { asha, admin, boss } = world;
  await TimesheetWeek.create({ employeeId: asha._id, weekStart: thisWeek, status: 'approved', submittedAt: new Date() }); // left from when it was on
  assert.equal((await call(asha, 'POST', '/api/timesheets', entryBody())).status, 201, 'an old approval locks nothing');
  const { data } = await call(asha, 'GET', '/api/worklog/week');
  assert.deepEqual([data.weeklyApproval, data.week], [false, null]);
  assert.equal((await call(asha, 'POST', '/api/worklog/week/submit', { weekStart: thisWeek })).status, 409);
  assert.deepEqual((await call(boss, 'GET', '/api/worklog/team/weeks?status=approved')).data, { enabled: false, weeks: [] });
  assert.equal((await call(admin, 'PUT', '/api/worklog/admin/settings', { weeklyApproval: true })).status, 200);
  assert.equal((await call(asha, 'POST', '/api/timesheets', entryBody({ activityId: String(world.build._id) }))).status, 400);
  assert.equal((await call(boss, 'GET', '/api/worklog/team/weeks?status=approved')).data.weeks.length, 1);
});

test('a submitted week is locked until it is taken back, and an approved one stays locked', async () => {
  await approvals(true);
  const { asha } = world;
  assert.equal((await call(asha, 'POST', '/api/worklog/week/submit', { weekStart: thisWeek })).status, 400, 'an empty week cannot be submitted');
  const { data: { entry } } = await call(asha, 'POST', '/api/timesheets', entryBody());
  assert.equal((await call(asha, 'POST', '/api/worklog/week/submit', { weekStart: thisWeek })).status, 200);
  assert.equal((await call(asha, 'POST', '/api/worklog/week/submit', { weekStart: thisWeek })).status, 409);
  const locked = [
    await call(asha, 'POST', '/api/timesheets', entryBody({ activityId: String(world.build._id) })),
    await call(asha, 'PATCH', `/api/timesheets/${entry._id}`, { version: 1, hours: 3 }),
    await call(asha, 'DELETE', `/api/timesheets/${entry._id}`)
  ];
  for (const answer of locked) { assert.equal(answer.status, 400); assert.match(`${answer.data.error} ${answer.data.reason || ''}`, /waiting for approval/); }
  const { data } = await call(asha, 'GET', '/api/worklog/week');
  assert.equal(data.week.status, 'submitted');
  assert.ok(data.days.every(day => !day.editable));

  assert.equal((await call(asha, 'POST', '/api/worklog/week/recall', { weekStart: thisWeek })).status, 200);
  assert.equal((await call(asha, 'PATCH', `/api/timesheets/${entry._id}`, { version: 1, hours: 3 })).status, 200);

  await call(asha, 'POST', '/api/worklog/week/submit', { weekStart: thisWeek });
  await TimesheetWeek.updateOne({ employeeId: asha._id }, { status: 'approved' });
  { const answer = await call(asha, 'DELETE', `/api/timesheets/${entry._id}`); assert.match(`${answer.data.error} ${answer.data.reason || ''}`, /approved/); }
  assert.equal((await call(asha, 'POST', '/api/worklog/week/recall', { weekStart: thisWeek })).status, 409);
});

test('an entry cannot be moved into a locked week', async () => {
  await approvals(true);
  const lastWeek = addDays(thisWeek, -7);
  await TimesheetWeek.create({ employeeId: world.asha._id, weekStart: lastWeek, status: 'approved', submittedAt: new Date() });
  const { data: { entry } } = await call(world.asha, 'POST', '/api/timesheets', entryBody());
  assert.equal((await call(world.asha, 'PATCH', `/api/timesheets/${entry._id}`, { version: 1, date: addDays(lastWeek, 6) })).status, 400);
});

test('a returned week can be corrected however old it is, and sent again', async () => {
  await approvals(true);
  const old = addDays(thisWeek, -28);
  const entry = await log(world.asha, old);
  assert.equal((await call(world.asha, 'PATCH', `/api/timesheets/${entry._id}`, { version: 1, hours: 4 })).status, 400);
  await TimesheetWeek.create({ employeeId: world.asha._id, weekStart: old, status: 'returned', comment: 'Split the hours', submittedAt: new Date() });
  assert.equal((await call(world.asha, 'PATCH', `/api/timesheets/${entry._id}`, { version: 1, hours: 4 })).status, 200);
  assert.equal((await call(world.asha, 'POST', '/api/worklog/week/submit', { weekStart: old })).status, 200);
  assert.equal((await call(world.asha, 'PATCH', `/api/timesheets/${entry._id}`, { version: 2, hours: 5 })).status, 400);
});

test('an old day opens only after a late request is approved, and closes again', async () => {
  const { asha, boss } = world;
  const day = ago(20);
  assert.equal((await call(asha, 'POST', '/api/worklog/late-requests', { date: today, reason: 'x' })).status, 400, 'today is already open');
  assert.equal((await call(asha, 'POST', '/api/worklog/late-requests', { date: day, reason: 'Was travelling' })).status, 201);
  assert.equal((await call(asha, 'POST', '/api/worklog/late-requests', { date: day, reason: 'Again' })).status, 409);
  assert.equal((await call(asha, 'POST', '/api/timesheets', entryBody({ date: day }))).status, 400, 'asking is not enough');
  const [request] = (await call(boss, 'GET', '/api/worklog/team/late-requests')).data.requests;
  assert.equal((await call(boss, 'POST', `/api/worklog/team/late-requests/${request._id}/decide`, { decision: 'approved' })).status, 200);
  assert.equal((await call(asha, 'POST', '/api/timesheets', entryBody({ date: day }))).status, 201);
  assert.equal((await call(asha, 'POST', '/api/timesheets', entryBody({ date: ago(21) }))).status, 400, 'only the approved day opens');
  await LateEntryRequest.updateOne({ _id: request._id }, { openUntil: new Date(Date.now() - 1000) });
  assert.equal((await call(asha, 'POST', '/api/timesheets', entryBody({ date: day, activityId: String(world.build._id) }))).status, 400);
});

test('daily status shows the work from the timesheet and yesterday\'s plan', async () => {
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

  // Resolving sticks while the text stays the same, and a new blocker is open again.
  assert.equal((await call(ravi, 'POST', `/api/worklog/blockers/${data.status._id}/resolve`)).status, 404);
  assert.equal((await call(asha, 'POST', `/api/worklog/blockers/${data.status._id}/resolve`)).status, 200);
  assert.ok((await call(asha, 'PUT', '/api/worklog/status', { date: today, next: 'Deploy now', blocker: 'Need access' })).data.status.blockerResolvedAt);
  assert.equal((await call(asha, 'PUT', '/api/worklog/status', { date: today, blocker: 'Server is down' })).data.status.blockerResolvedAt, null);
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
  assert.deepEqual(data.days.map(item => item.kind), ['leave', 'part', 'work', 'work', 'holiday', 'work', 'work']);
  assert.deepEqual(data.days.map(item => item.missing), [false, true, true, true, false, true, true]);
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

test('a project limited to others is hidden and refused, but old entries still work', async () => {
  const { asha, ravi, admin, beta } = world;
  const { data: { entry } } = await call(asha, 'POST', '/api/timesheets', entryBody({ projectId: String(beta._id) }));
  assert.equal((await call(admin, 'PUT', `/api/worklog/admin/assignments/${beta._id}`, { memberIds: [String(ravi._id)] })).status, 200);
  const names = async user => (await call(user, 'GET', '/api/projects?mine=true')).data.items.map(item => item.name);
  assert.deepEqual(await names(asha), ['Alpha']);
  assert.deepEqual(await names(ravi), ['Alpha', 'Beta']);
  { const answer = await call(asha, 'POST', '/api/timesheets', entryBody({ projectId: String(beta._id), activityId: String(world.build._id) })); assert.equal(answer.data.errorCode, 'TS-003'); assert.match(answer.data.reason, /not assigned/); }
  assert.equal((await call(asha, 'PATCH', `/api/timesheets/${entry._id}`, { version: 1, hours: 5 })).status, 200);
  assert.equal((await call(admin, 'PUT', `/api/worklog/admin/assignments/${beta._id}`, { memberIds: [] })).status, 200);
  assert.deepEqual(await names(asha), ['Alpha', 'Beta'], 'an empty list opens it to everyone');
});

test('pins are saved per person and drop projects that can no longer be used', async () => {
  const pin = { projectId: String(world.beta._id), activityId: String(world.build._id) };
  assert.equal((await call(world.asha, 'PUT', '/api/worklog/pins', { pins: [pin, pin] })).data.pins.length, 1);
  assert.equal((await call(world.ravi, 'GET', '/api/worklog/pins')).data.pins.length, 0);
  await ProjectAssignment.create({ projectId: world.beta._id, memberIds: [world.ravi._id], updatedBy: world.admin._id });
  assert.equal((await call(world.asha, 'GET', '/api/worklog/pins')).data.pins.length, 0);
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
