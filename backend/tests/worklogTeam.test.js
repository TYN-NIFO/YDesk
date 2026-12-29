import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ago, approvals, call, entryBody, log, start, stop, thisWeek, today, world } from './worklogHelpers.mjs';
import TimesheetEntry from '../models/TimesheetEntry.js';
import TimesheetWeek from '../models/TimesheetWeek.js';
import LateEntryRequest from '../models/LateEntryRequest.js';
import DailyStatus from '../models/DailyStatus.js';
import TimesheetEmail from '../models/TimesheetEmail.js';
import AuditLog from '../models/AuditLog.js';
import Leave from '../models/Leave.js';
import { calendarDayStart } from '../services/leaveDates.js';
import { addDays } from '../services/timesheetRules.js';
import { parseCsv, readDate, readHours } from '../services/importHours.js';
import resend from '../services/resendEmailService.js';
import { runWorklogEmails } from '../services/worklogEmails.js';

before(start);
after(stop);
beforeEach(() => Promise.all([TimesheetEntry, TimesheetWeek, LateEntryRequest, DailyStatus, TimesheetEmail, AuditLog, Leave].map(model => model.deleteMany({})).concat(approvals(false))));
const submit = (user, weekStart = thisWeek) => TimesheetWeek.create({ employeeId: user._id, weekStart, status: 'submitted', submittedAt: new Date() });
const names = data => data.people.map(person => person.name).sort();

test('each screen is limited to the right roles', async () => {
  const { asha, finance, boss, exec, admin } = world;
  const allowed = { '/team/day': [boss, admin], '/team/weeks': [boss, admin], '/insights': [admin], '/insights/capacity': [admin], '/admin/settings': [admin], '/admin/compliance': [admin], '/admin/history': [admin], '/admin/assignments': [admin] };
  for (const [path, users] of Object.entries(allowed)) for (const user of [asha, finance, boss, exec, admin]) {
    assert.equal((await call(user, 'GET', `/api/worklog${path}`)).status, users.includes(user) ? 200 : 403, `${user.role} ${path}`);
  }
});

test('the team day shows only the right people and the right state', async () => {
  const { boss, otherBoss, asha, ravi, admin } = world;
  await log(asha, today, { hours: 7 });
  await DailyStatus.create({ employeeId: asha._id, date: today, next: 'Ship' });
  let { data } = await call(boss, 'GET', '/api/worklog/team/day');
  assert.deepEqual(names(data), ['asha', 'ravi']);
  assert.deepEqual(data.people.map(person => person.state), ['updated', 'missing']);
  assert.equal(data.people[0].hours, 7);
  assert.deepEqual(names((await call(otherBoss, 'GET', '/api/worklog/team/day')).data), ['outsider']);
  assert.equal((await call(admin, 'GET', '/api/worklog/team/day')).data.people.length, 7);

  await Leave.create({ employeeId: ravi._id, createdBy: ravi._id, type: 'Planned Leave', startDate: calendarDayStart(today), endDate: calendarDayStart(today), status: 'approved', leaveId: 'L9', reason: 'Private reason' });
  data = (await call(boss, 'GET', '/api/worklog/team/day')).data;
  assert.equal(data.people[1].state, 'leave');
  assert.ok(!JSON.stringify(data).includes('Private reason'), 'the leave reason stays private');
});

test('only the right approver decides, returning needs a comment, and nobody approves their own week', async () => {
  await approvals(true);
  const { boss, otherBoss, asha, ravi, admin, exec } = world;
  await log(asha, today);
  const [one, two, own] = [await submit(asha), await submit(ravi), await submit(admin)];
  const decide = (user, ids, decision, comment) => call(user, 'POST', '/api/worklog/team/weeks/decide', { ids: ids.map(week => String(week._id)), decision, comment });
  assert.equal((await decide(otherBoss, [one], 'approved')).status, 409);
  assert.equal((await call(otherBoss, 'GET', `/api/worklog/team/weeks/${one._id}`)).status, 404);
  assert.equal((await decide(admin, [own], 'approved')).status, 409);
  assert.equal((await decide(boss, [one], 'returned')).status, 400);
  const list = (await call(boss, 'GET', '/api/worklog/team/weeks')).data.weeks;
  assert.equal(list.length, 2);
  assert.equal(list.find(week => week.employee.name === 'asha').hours, 8);
  assert.equal((await call(boss, 'GET', `/api/worklog/team/weeks/${one._id}`)).data.entries.length, 1);
  assert.deepEqual((await decide(boss, [one, two, own], 'approved')).data, { done: 2, skipped: 1 });
  assert.equal((await decide(boss, [one], 'approved')).status, 409, 'already decided');
  assert.equal((await decide(boss, [one], 'returned', 'Fix Monday')).status, 200, 'an approved week can be reopened');
  // HR is not an approver of timesheets; an administrator's own week waits for another administrator.
  assert.equal((await decide(exec, [own], 'approved')).status, 403);
});

test('late requests are decided only by the right approver', async () => {
  const request = await LateEntryRequest.create({ employeeId: world.asha._id, date: ago(20), reason: 'Travel' });
  const decide = user => call(user, 'POST', `/api/worklog/team/late-requests/${request._id}/decide`, { decision: 'refused' });
  assert.equal((await decide(world.otherBoss)).status, 409);
  assert.equal((await decide(world.boss)).status, 200);
  assert.equal((await decide(world.boss)).status, 409);
});

test('blockers are listed for the team and can be resolved by its supervisor only', async () => {
  const status = await DailyStatus.create({ employeeId: world.asha._id, date: ago(2), blocker: 'No access' });
  assert.equal((await call(world.boss, 'GET', '/api/worklog/team/blockers')).data.blockers.length, 1);
  assert.equal((await call(world.otherBoss, 'GET', '/api/worklog/team/blockers')).data.blockers.length, 0);
  assert.equal((await call(world.otherBoss, 'POST', `/api/worklog/blockers/${status._id}/resolve`)).status, 404);
  assert.equal((await call(world.boss, 'POST', `/api/worklog/blockers/${status._id}/resolve`)).status, 200);
  assert.equal((await call(world.boss, 'GET', '/api/worklog/team/blockers')).data.blockers.length, 0);
});

test('workload compares with the hours expected so far', async () => {
  const last = addDays(thisWeek, -7);
  for (let index = 0; index < 7; index += 1) { await log(world.asha, addDays(last, index), { hours: 11 }); await log(world.ravi, addDays(last, index), { hours: 2 }); }
  const { data } = await call(world.boss, 'GET', `/api/worklog/team/workload?date=${last}`);
  assert.deepEqual(data.people.map(person => person.load), ['high', 'low']);
  assert.equal(data.projects[0].hours, 91);
});

test('reminders go once to people who are missing, and say so when email is not set up', async t => {
  const { boss, asha, ravi } = world;
  assert.equal((await call(boss, 'POST', '/api/worklog/team/remind', { date: today })).status, 503);
  process.env.RESEND_API_KEY = 'test'; process.env.RESEND_FROM = 'test@example.test';
  const sent = [];
  t.mock.method(resend, 'sendEmail', async mail => { sent.push(mail); return { success: true }; });
  try {
    await log(asha, today);
    assert.equal((await call(boss, 'POST', '/api/worklog/team/remind', { date: today })).data.sent, 1);
    assert.deepEqual(sent.map(mail => mail.to), [ravi.email]);
    assert.equal((await call(boss, 'POST', '/api/worklog/team/remind', { date: today })).data.skipped, 1);

    // The automatic job: nothing before the set time, one each after it, never twice.
    const at = time => new Date(`${today}T${time}:00+05:30`);
    assert.equal((await runWorklogEmails({ dryRun: false, now: at('09:00') })).reminders, null);
    const preview = await runWorklogEmails({ now: at('19:00') });
    assert.ok(preview.reminders.recipients > 0);
    assert.equal(sent.length, 1, 'a preview sends nothing');
    const [first, second] = await Promise.all([runWorklogEmails({ dryRun: false, now: at('19:00') }), runWorklogEmails({ dryRun: false, now: at('19:00') })]);
    assert.equal(first.reminders.sent + second.reminders.sent, preview.reminders.recipients);
    const reminded = sent.filter(mail => mail.subject.startsWith('Timesheet reminder')).map(mail => mail.to); // on a Friday the weekly summary goes out too
    assert.ok(![asha.email, world.exec.email].some(email => reminded.includes(email)), 'not to people who logged, nor to exempt roles');
  } finally { delete process.env.RESEND_API_KEY; delete process.env.RESEND_FROM; }
});

test('the Friday summary goes to executives, and escapes what people typed', async t => {
  process.env.RESEND_API_KEY = 'test'; process.env.RESEND_FROM = 'test@example.test';
  const sent = [];
  t.mock.method(resend, 'sendEmail', async mail => { sent.push(mail); return { success: true }; });
  try {
    const friday = addDays(thisWeek, -3);
    await log(world.asha, friday);
    await DailyStatus.create({ employeeId: world.asha._id, date: friday, blocker: '<script>x</script>' });
    const result = await runWorklogEmails({ dryRun: false, now: new Date(`${friday}T17:30:00+05:30`) });
    assert.equal(result.weeklySummary.sent, 1);
    const mail = sent.find(item => item.to === world.exec.email);
    assert.ok(mail.html.includes('Alpha') && !mail.html.includes('<script>'));
    assert.ok(!mail.html.includes('Secret work text'));
  } finally { delete process.env.RESEND_API_KEY; delete process.env.RESEND_FROM; }
});

test('the email job needs its own token and its own switch', async () => {
  const token = 'a'.repeat(40);
  const job = (body, authorization) => call(null, 'POST', '/api/jobs/timesheet-emails', body, authorization ? { Authorization: authorization } : {});
  assert.equal((await job({})).status, 503);
  process.env.TIMESHEET_JOB_TOKEN = token;
  try {
    assert.equal((await job({}, 'Bearer nope')).status, 401);
    assert.equal((await job({}, `Bearer ${token}`)).data.dryRun, true);
    assert.equal((await job({ dryRun: false }, `Bearer ${token}`)).status, 503);
  } finally { delete process.env.TIMESHEET_JOB_TOKEN; }
});

test('company insights total hours and find projects at risk', async () => {
  await log(world.asha, ago(1), { hours: 5 });
  await log(world.ravi, ago(1), { hours: 3 });
  await log(world.asha, ago(40), { projectId: world.beta._id });
  for (const [user, day] of [[world.asha, 1], [world.ravi, 2]]) await DailyStatus.create({ employeeId: user._id, date: ago(day), blocker: 'Stuck', blockerProjectId: world.alpha._id });
  const { data } = await call(world.admin, 'GET', '/api/worklog/insights');
  assert.equal(data.totalHours, 8);
  assert.deepEqual(data.byDepartment, [{ name: 'Engineering', hours: 5 }, { name: 'Design', hours: 3 }]);
  assert.equal(data.trend.length, 8);
  assert.deepEqual(data.atRisk.map(project => project.name), ['Alpha', 'Beta']);
  assert.match(data.atRisk[1].reasons[0], /No time logged since/);
  const capacity = (await call(world.admin, 'GET', '/api/worklog/insights/capacity')).data;
  assert.equal(capacity.weeks.length, 4);
  assert.equal(capacity.people[0].weeks[1].hours, 56);
});

test('settings change the rules at once', async () => {
  const save = body => call(world.admin, 'PUT', '/api/worklog/admin/settings', body);
  assert.equal((await save({ editWindowDays: 99 })).status, 400);
  assert.equal((await save({ reminderTime: '25:00' })).status, 400);
  assert.equal((await save({ editWindowDays: 2 })).status, 200);
  assert.equal((await call(world.asha, 'POST', '/api/timesheets', entryBody({ date: ago(3) }))).status, 400);
  assert.equal((await call(world.asha, 'GET', '/api/timesheets')).data.editableFrom, ago(2));
  assert.equal((await save({ editWindowDays: 7, trackingFrom: ago(1) })).status, 200);
  const { data } = await call(world.admin, 'GET', '/api/worklog/admin/compliance');
  assert.ok(data.people.every(person => person.expectedDays <= 2), 'days before tracking began never count');
  assert.ok(!names(data).includes('exec'));
  await save({ trackingFrom: null });
});

test('compliance counts missing and late days, and ignores imported history', async () => {
  await log(world.asha, ago(5), { createdAt: new Date() });
  await log(world.asha, ago(4), { source: 'import' });
  await log(world.asha, ago(1));
  const { data } = await call(world.admin, 'GET', `/api/worklog/admin/compliance?from=${ago(5)}&to=${ago(1)}`);
  const asha = data.people.find(person => person.name === 'asha');
  assert.deepEqual([asha.expectedDays, asha.filledDays, asha.lateDays], [5, 3, 1]);
  assert.deepEqual(asha.missing, [ago(3), ago(2)]);
});

test('a Manager sees which of their people have days with no timesheet, names and days only', async () => {
  await log(world.asha, ago(5));
  await log(world.asha, ago(4));
  await log(world.asha, ago(1));
  const { data, status } = await call(world.boss, 'GET', `/api/worklog/team/chase?from=${ago(5)}&to=${ago(1)}`);
  assert.equal(status, 200);
  const asha = data.people.find(person => person.name === 'asha');
  assert.ok(asha, 'asha is on the team and has missing days');
  assert.deepEqual(asha.missing, [ago(3), ago(2)]);
  assert.deepEqual(Object.keys(asha).sort(), ['employeeId', 'missing', 'name'], 'no hours or entries are shown');
  assert.ok(data.people.every(person => person.missing.length > 0), 'only people with something missing');
  assert.equal((await call(world.asha, 'GET', '/api/worklog/team/chase')).status, 403, 'an employee cannot read it');
});

test('an administrator corrects locked entries with a reason, and the history shows it without work text', async () => {
  const { admin, asha } = world;
  const entry = await log(asha, ago(30));
  const url = `/api/worklog/admin/entries/${entry._id}`;
  assert.equal((await call(admin, 'PATCH', url, { version: 1, hours: 6 })).status, 400, 'a reason is required');
  assert.equal((await call(admin, 'PATCH', url, { version: 9, hours: 6, reason: 'Wrong hours' })).status, 409);
  assert.equal((await call(admin, 'PATCH', url, { version: 1, hours: 6, reason: 'Wrong hours' })).status, 200);
  assert.equal((await call(admin, 'PATCH', url, { version: 2, hours: 30, reason: 'Too many' })).status, 400);
  const mine = await log(admin, ago(30));
  assert.equal((await call(admin, 'PATCH', `/api/worklog/admin/entries/${mine._id}`, { version: 1, hours: 6, reason: 'My own' })).status, 403);
  for (const id of [String(admin._id), String(admin._id).toUpperCase()]) assert.equal((await call(admin, 'POST', '/api/worklog/admin/entries', { ...entryBody({ date: ago(25) }), employeeId: id, reason: 'My own' })).status, 403, 'however the id is written');
  assert.equal((await call(admin, 'POST', '/api/worklog/admin/entries', { ...entryBody({ date: ago(25) }), employeeId: String(asha._id), reason: 'Forgot' })).status, 201);
  assert.equal((await call(admin, 'DELETE', url, { version: 2, reason: 'Duplicate' })).status, 200);
  const { data } = await call(admin, 'GET', `/api/worklog/admin/history?userId=${asha._id}`);
  assert.deepEqual(data.items.map(item => item.action), ['ADMIN_DELETE_TIMESHEET_ENTRY', 'ADMIN_CREATE_TIMESHEET_ENTRY', 'ADMIN_UPDATE_TIMESHEET_ENTRY']);
  assert.deepEqual([data.items[2].before.hours, data.items[2].after.hours, data.items[2].employee], [8, 6, 'asha']);
  assert.ok(!JSON.stringify(await AuditLog.find().lean()).includes('Secret work text'));
});

test('import files are read the way people write them', () => {
  assert.deepEqual(parseCsv('\uFEFFa,b\r\n"x, ""y""","line\nbreak"\r\n\r\n'), [['a', 'b'], ['x, "y"', 'line\nbreak']]);
  assert.deepEqual(['2026-12-05', '05/12/2026', '5 Dec 2026', 'Sat, 5 Dec 2026', '31/02/2026', 'soon'].map(readDate), ['2026-12-05', '2026-12-05', '2026-12-05', '2026-12-05', null, null]);
  assert.deepEqual(['7.5', '7:30', '7:30:00', '7h 30m', '45m', '', 'x'].map(readHours), [7.5, 7.5, 7.5, 7.5, 0.75, null, null]);
});

test('importing old hours previews, merges, skips what exists and is safe to repeat', async () => {
  const { admin, asha } = world;
  await log(asha, '2026-08-03', { hours: 1 });
  const csv = ['Email,Date,Project,Activity,Tracked Hours,Notes', 'asha@example.test,03/08/2026,Alpha,Meeting,5,', 'asha@example.test,04/08/2026,Alpha,Build,3h 30m,First', 'asha@example.test,04/08/2026,Alpha,Build,1:30,Second', 'ghost@example.test,04/08/2026,Alpha,Build,2,', 'asha@example.test,05/08/2026,Nope,Build,2,', 'asha@example.test,05/08/2026,Alpha,,2,'].join('\n');
  const run = extra => call(admin, 'POST', '/api/worklog/admin/import', { csv, ...extra });
  const preview = (await run({})).data;
  assert.deepEqual([preview.dryRun, preview.created, preview.skipped, preview.problemRows], [true, 1, 1, 3]);
  assert.equal(await TimesheetEntry.countDocuments(), 1);
  assert.equal((await run({ dryRun: false, defaultActivityId: String(world.meeting._id) })).data.created, 2);
  const merged = await TimesheetEntry.findOne({ date: '2026-08-04' });
  assert.deepEqual([merged.hours, merged.description, merged.source], [5, 'First\nSecond', 'import']);
  assert.equal((await run({ dryRun: false, defaultActivityId: String(world.meeting._id) })).data.created, 0);
  assert.equal((await call(admin, 'POST', '/api/worklog/admin/import', { csv: 'a,b\n1,2' })).status, 400);
});

test('an import leaves out the importer and locked weeks, and records whose hours it added', async () => {
  const { admin, asha, ravi } = world;
  await approvals(true);
  await TimesheetWeek.create({ employeeId: asha._id, weekStart: '2026-08-03', status: 'approved', submittedAt: new Date() });
  const csv = ['Email,Date,Project,Activity,Hours', 'admin@example.test,04/08/2026,Alpha,Build,8', 'asha@example.test,04/08/2026,Alpha,Build,8', 'asha@example.test,11/08/2026,Alpha,Build,8', 'ravi@example.test,04/08/2026,Alpha,Build,8'].join('\n');
  const { data } = await call(admin, 'POST', '/api/worklog/admin/import', { csv, dryRun: false });
  assert.deepEqual([data.created, data.problemRows], [2, 2]);
  const saved = await TimesheetEntry.find().sort({ date: 1 }).lean();
  assert.deepEqual(saved.map(entry => [String(entry.employeeId), entry.date]), [[String(ravi._id), '2026-08-04'], [String(asha._id), '2026-08-11']]);
  const { details } = await AuditLog.findOne({ action: 'IMPORT_TIMESHEET_ENTRIES' }).lean();
  assert.deepEqual([...details.employeeIds].sort(), [String(asha._id), String(ravi._id)].sort());
});
