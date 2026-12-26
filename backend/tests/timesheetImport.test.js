import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import ExcelJS from 'exceljs';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-tests-only-secret-not-for-deployment';
process.env.RATE_LIMIT_MAX_REQUESTS = '5000';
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
const { istToday, addDays } = await import('../services/timesheetRules.js');
const { parseDate, parseHours } = await import('../controllers/timesheetImportController.js');

let database, server, base, ann, admin, alpha, beta, oldProject, shared, onlyBeta;
const today = () => istToday();
const day = (back) => addDays(today(), -back);

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const make = async (name, role) => {
    const user = new User({ _id: new mongoose.Types.ObjectId(), name, email: `${name.toLowerCase().replace(/\s/g, '')}@example.test`, role });
    user.createdBy = user._id;
    user.password = 'TestPassword123!';
    return user.save();
  };
  ann = await make('Ann Employee', 'employee');
  admin = await make('Ada Admin', 'admin');
  const client = await Client.create({ name: 'C-LTV' });
  alpha = await Project.create({ name: 'Alpha Project', clientId: client._id });
  beta = await Project.create({ name: 'Beta Project' });
  oldProject = await Project.create({ name: 'Retired Project', active: false });
  shared = await Activity.create({ name: 'Design Work' });
  onlyBeta = await Activity.create({ name: 'Beta Only', projectId: beta._id });
  await Activity.create({ name: 'Retired Activity', active: false });
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

const tokenOf = async (user) => generateAccessToken(await User.findById(user._id));
const HEAD = ['Date', 'Project', 'Activity', 'Task Ref', 'Hours', 'Description'];
async function sheet(rows, headers = HEAD, name = 'Timesheet') {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet(name);
  worksheet.addRow(headers);
  rows.forEach(row => worksheet.addRow(row));
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
async function upload(user, buffer, query = '', filename = 'timesheet.xlsx') {
  const form = new FormData();
  if (buffer) form.append('file', new Blob([buffer]), filename);
  const response = await fetch(`${base}/api/timesheets/import${query}`, { method: 'POST', headers: { Authorization: `Bearer ${await tokenOf(user)}` }, body: form });
  return { status: response.status, body: await response.json() };
}
const row = (date, project, activity, hours, description = 'Worked on it', taskRef = '') => [date, project, activity, taskRef, hours, description];
const entries = () => TimesheetEntry.find({}).sort({ date: 1, hours: 1 }).lean();

// The edit window is off by default (any past day can be filled in); these tests switch the 7-day limit on.
const withWindow = (days, run) => async (...args) => {
  process.env.TIMESHEET_EDIT_WINDOW_DAYS = String(days);
  try { await run(...args); } finally { delete process.env.TIMESHEET_EDIT_WINDOW_DAYS; }
};
const reset = async () => { await TimesheetEntry.deleteMany({}); await AuditLog.deleteMany({}); };

test('parseDate and parseHours accept the ways people type them', () => {
  assert.equal(parseDate('2026-12-07'), '2026-12-07');
  assert.equal(parseDate('7-12-2026'), '2026-12-07');
  assert.equal(parseDate('07/12/2026'), '2026-12-07');
  assert.equal(parseDate(new Date(Date.UTC(2026, 11, 7))), '2026-12-07');
  assert.equal(parseDate(46363), '2026-12-07');
  assert.equal(parseDate('tomorrow'), null);
  assert.equal(parseDate(5), null);
  assert.equal(parseHours(1.5), 1.5);
  assert.equal(parseHours('2'), 2);
  assert.equal(parseHours('1,5'), 1.5);
  assert.equal(parseHours('1h 30m'), 1.5);
  assert.equal(parseHours('5H'), 5);
  assert.equal(parseHours('1:30'), 1.5);
  assert.equal(parseHours('45m'), 0.75);
  assert.equal(parseHours('lots'), null);
});

test('the template has the headings, drop-down lists of real projects and activities, and instructions', async () => {
  const response = await fetch(`${base}/api/timesheets/template`, { headers: { Authorization: `Bearer ${await tokenOf(ann)}` } });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-disposition'), /YDesk-timesheet-template\.xlsx/);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(await response.arrayBuffer()));
  assert.deepEqual(workbook.worksheets.map(item => item.name), ['Timesheet', 'Lists', 'How to fill']);
  const main = workbook.getWorksheet('Timesheet');
  assert.deepEqual(main.getRow(1).values.slice(1), HEAD);
  assert.equal(main.getCell('B2').dataValidation.type, 'list');
  assert.equal(main.getCell('E2').dataValidation.type, 'decimal');
  const lists = workbook.getWorksheet('Lists');
  const projects = lists.getColumn(1).values.slice(2).filter(Boolean);
  const activities = lists.getColumn(3).values.slice(2).filter(Boolean);
  assert.deepEqual(projects.sort(), ['Alpha Project', 'Beta Project']);
  assert.ok(!projects.includes('Retired Project'));
  assert.deepEqual(activities.sort(), ['Beta Only', 'Design Work']);
  assert.equal(lists.getCell('B2').value, 'C-LTV');
  // The template is read back by the importer: an unfilled template has no rows to import.
  const empty = await upload(ann, Buffer.from(await (async () => { const out = new ExcelJS.Workbook(); await out.xlsx.load(Buffer.from(await (await fetch(`${base}/api/timesheets/template`, { headers: { Authorization: `Bearer ${await tokenOf(ann)}` } })).arrayBuffer())); return out.xlsx.writeBuffer(); })()));
  assert.equal(empty.status, 400);
  assert.match(empty.body.error, /No rows found/);
});

test('the template and the upload need a signed-in account (every role is also an employee)', async () => {
  assert.equal((await fetch(`${base}/api/timesheets/template`, { headers: { Authorization: `Bearer ${await tokenOf(admin)}` } })).status, 200);
  assert.equal((await fetch(`${base}/api/timesheets/template`)).status, 401);
  assert.equal((await upload(admin, Buffer.from('not a spreadsheet'))).status === 401, false);
  assert.equal(await TimesheetEntry.countDocuments(), 0);
});

test('a check-only run reports what would happen and saves nothing', async () => {
  await reset();
  const file = await sheet([row(day(0), 'Alpha Project', 'Design Work', 2), row(day(1), 'beta project', ' design   work ', '1h 30m', 'Other', 'OP-9')]);
  const { status, body } = await upload(ann, file, '?dryRun=true');
  assert.equal(status, 200);
  assert.equal(body.dryRun, true);
  assert.equal(body.ok, true);
  assert.deepEqual(body.counts, { rows: 2, created: 2, updated: 0, unchanged: 0 });
  assert.equal(body.rows[1].hours, 1.5);
  assert.equal(body.rows[1].project, 'Beta Project', 'names match without regard to capitals or spaces');
  assert.equal(await TimesheetEntry.countDocuments(), 0);
});

test('uploading saves the entries; uploading the same file again changes nothing; a changed row updates', async () => {
  await reset();
  const rows = [row(day(0), 'Alpha Project', 'Design Work', 2, 'Wireframes'), row(day(0), 'Beta Project', 'Beta Only', 3.25, 'Beta work', '1234'), row(new Date(Date.UTC(...day(2).split('-').map((n, i) => (i === 1 ? Number(n) - 1 : Number(n))))), 'Alpha Project', 'Design Work', '4:15', 'Date cell')];
  const first = await upload(ann, await sheet(rows));
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.counts, { rows: 3, created: 3, updated: 0, unchanged: 0 });
  const saved = await entries();
  assert.equal(saved.length, 3);
  assert.deepEqual(saved.map(entry => [entry.date, entry.hours, entry.taskRef, String(entry.employeeId)]), [[day(2), 4.25, '', String(ann._id)], [day(0), 2, '', String(ann._id)], [day(0), 3.25, '1234', String(ann._id)]]);
  assert.ok(saved.every(entry => entry.source === 'web' && entry.version === 1));

  const again = await upload(ann, await sheet(rows));
  assert.deepEqual(again.body.counts, { rows: 3, created: 0, updated: 0, unchanged: 3 });
  assert.equal(await TimesheetEntry.countDocuments(), 3);
  assert.ok((await entries()).every(entry => entry.version === 1), 'unchanged rows are not touched');

  rows[0] = row(day(0), 'Alpha Project', 'Design Work', 2.5, 'Wireframes v2');
  const changed = await upload(ann, await sheet(rows));
  assert.deepEqual(changed.body.counts, { rows: 3, created: 0, updated: 1, unchanged: 2 });
  const updated = await TimesheetEntry.findOne({ date: day(0), hours: 2.5 });
  assert.equal(updated.description, 'Wireframes v2');
  assert.equal(updated.version, 2);
  assert.equal(await TimesheetEntry.countDocuments(), 3, 'no duplicate was made');
});

test('if any row is wrong nothing is saved, and every problem names its row', withWindow(7, async () => {
  await reset();
  const file = await sheet([
    row(day(0), 'Alpha Project', 'Design Work', 2),            // row 2 fine
    row(day(0), 'Nowhere', 'Design Work', 2),                  // row 3 unknown project
    row(day(0), 'Alpha Project', 'Beta Only', 2),              // row 4 activity of another project
    row(day(0), 'Alpha Project', 'Design Work', 25),           // row 5 too many hours
    row(addDays(today(), 1), 'Alpha Project', 'Design Work', 1), // row 6 future
    row(day(30), 'Alpha Project', 'Design Work', 1),           // row 7 too old
    row(day(1), 'Alpha Project', 'Design Work', 'lots'),       // row 8 bad hours
    row(day(1), 'Alpha Project', 'Design Work', 1, ''),        // row 9 no description
    row(day(1), 'Retired Project', 'Design Work', 1),          // row 10 inactive project
    row(day(1), 'Alpha Project', 'Retired Activity', 1),       // row 11 inactive activity
    row('not a date', 'Alpha Project', 'Design Work', 1),      // row 12 bad date
    row(day(3), 'Alpha Project', 'Design Work', 1),            // row 13 fine
    row(day(3), 'Alpha Project', 'Design Work', 2, 'again'),   // row 14 same key as 13
    [day(1), 'Alpha Project', 'Design Work', '', 1, { formula: 'A1&"x"', result: 'x' }] // row 15 formula
  ]);
  const { status, body } = await upload(ann, file);
  assert.equal(status, 422);
  assert.equal(body.ok, false);
  const text = (n) => body.errors.filter(error => error.row === n).map(error => error.message).join(' | ');
  assert.equal(text(2), '');
  assert.match(text(3), /Project "Nowhere" was not found/);
  assert.match(text(4), /does not belong to the project/);
  assert.match(text(5), /cannot be more than 24/);
  assert.match(text(6), /Future dates/);
  assert.match(text(7), /last 7 days/);
  assert.match(text(8), /Hours is not a number/);
  assert.match(text(9), /description is required/);
  assert.match(text(10), /no longer active/);
  assert.match(text(11), /no longer active/);
  assert.match(text(12), /not a valid day/);
  assert.equal(text(13), '');
  assert.match(text(14), /as row 13/);
  assert.match(text(15), /formula/);
  assert.equal(await TimesheetEntry.countDocuments(), 0, 'the good rows were not saved either');
  assert.equal(await AuditLog.countDocuments({ resource: 'TIMESHEET_ENTRY' }), 0);
}));

test('a day cannot go over 24 hours, counting what is already saved', async () => {
  await reset();
  await TimesheetEntry.create({ employeeId: ann._id, date: day(1), projectId: alpha._id, activityId: shared._id, taskRef: 'KEEP', hours: 20, description: 'Existing', source: 'web', createdBy: ann._id, updatedBy: ann._id });
  const over = await upload(ann, await sheet([row(day(1), 'Beta Project', 'Design Work', 5)]));
  assert.equal(over.status, 422);
  assert.match(over.body.errors[0].message, /would total 25 hours.*20 h is already saved/);
  // Re-sending the saved row with new hours replaces it, so it is not counted twice.
  const fine = await upload(ann, await sheet([row(day(1), 'Alpha Project', 'Design Work', 24, 'Longer day', 'KEEP')]));
  assert.equal(fine.status, 200);
  assert.deepEqual(fine.body.counts, { rows: 1, created: 0, updated: 1, unchanged: 0 });
  // Rows in one file add up too.
  const together = await upload(ann, await sheet([row(day(2), 'Alpha Project', 'Design Work', 20, 'a', 'A'), row(day(2), 'Beta Project', 'Design Work', 5, 'b')]));
  assert.equal(together.status, 422);
  assert.match(together.body.errors[0].message, /would total 25/);
});

test('an entry on a project that was retired since can still be corrected, but not newly added', async () => {
  await reset();
  await TimesheetEntry.create({ employeeId: ann._id, date: day(1), projectId: oldProject._id, activityId: shared._id, hours: 2, description: 'Old work', source: 'web', createdBy: ann._id, updatedBy: ann._id });
  const fix = await upload(ann, await sheet([row(day(1), 'Retired Project', 'Design Work', 3, 'Corrected')]));
  assert.equal(fix.status, 200);
  assert.equal((await TimesheetEntry.findOne({})).hours, 3);
  const add = await upload(ann, await sheet([row(day(2), 'Retired Project', 'Design Work', 1)]));
  assert.equal(add.status, 422);
});

test('only the signed-in employee is affected, and the audit trail has no descriptions', async () => {
  await reset();
  const other = new User({ _id: new mongoose.Types.ObjectId(), name: 'Bob Other', email: 'bobother@example.test', role: 'employee' });
  other.createdBy = other._id; other.password = 'TestPassword123!'; await other.save();
  await TimesheetEntry.create({ employeeId: other._id, date: day(0), projectId: alpha._id, activityId: shared._id, hours: 8, description: 'Bobs work', source: 'web', createdBy: other._id, updatedBy: other._id });
  const result = await upload(ann, await sheet([row(day(0), 'Alpha Project', 'Design Work', 8, 'Secret planning notes')]));
  assert.equal(result.status, 200, 'Bob\'s 8 hours do not count against Ann\'s day');
  assert.equal(await TimesheetEntry.countDocuments({ employeeId: other._id }), 1);
  assert.equal((await TimesheetEntry.findOne({ employeeId: other._id })).hours, 8);
  const trail = await AuditLog.find({}).lean();
  assert.ok(trail.some(item => item.action === 'CREATE_TIMESHEET_ENTRY' && item.details.via === 'upload'));
  const summary = trail.find(item => item.action === 'IMPORT_TIMESHEET');
  assert.deepEqual(summary.details, { rows: 1, created: 1, updated: 0, unchanged: 0, via: 'upload' });
  assert.ok(!JSON.stringify(trail).includes('Secret planning notes'));
});

test('files that cannot be used are refused with a clear message', async () => {
  await reset();
  assert.equal((await upload(ann, null)).body.error, 'Choose an Excel file to upload');
  assert.match((await upload(ann, Buffer.from('Date,Project\n1,2'), '', 'x.csv')).body.error, /not an Excel/);
  assert.match((await upload(ann, Buffer.from('PK\u0003\u0004 not really a zip'))).body.error, /Could not read this file/);
  assert.match((await upload(ann, await sheet([row(day(0), 'Alpha Project', 'Design Work', 1)], ['When', 'What', 'Hours']))).body.error, /column headings/);
  assert.match((await upload(ann, await sheet([]))).body.error, /No rows found/);
  const many = await upload(ann, await sheet(Array.from({ length: 501 }, (_, index) => row(day(index % 5), 'Alpha Project', 'Design Work', 0.01, `r${index}`, `T${index}`))));
  assert.equal(many.status, 400);
  assert.match(many.body.error, /at most 500/);
  const big = await upload(ann, Buffer.concat([Buffer.from('PK'), Buffer.alloc(3 * 1024 * 1024)]));
  assert.equal(big.status, 400);
  assert.match(big.body.error, /too large/);
  assert.equal(await TimesheetEntry.countDocuments(), 0);
});

test('column order and a differently named first sheet do not matter', async () => {
  await reset();
  const file = await sheet([['Ordered', 'Alpha Project', 'Design Work', 2, day(0)]], ['Description', 'Project', 'Activity', 'Hours', 'Date'], 'My hours');
  const result = await upload(ann, file);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const [entry] = await entries();
  assert.deepEqual([entry.date, entry.hours, entry.description], [day(0), 2, 'Ordered']);
});

// ---------- the sheet screen (rows sent as JSON) ----------

async function sheetPost(user, rows, query = '') {
  const response = await fetch(`${base}/api/timesheets/sheet${query}`, { method: 'POST', headers: { Authorization: `Bearer ${await tokenOf(user)}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ rows }) });
  return { status: response.status, body: await response.json() };
}
const typed = (date, project, activity, hours, description = 'Typed in YDesk', taskRef = '') => ({ date, projectId: String(project._id), activityId: String(activity._id), hours, description, taskRef });

test('the sheet screen saves the typed rows with the same rules, by id, and tells which would replace saved entries', async () => {
  await reset();
  const rows = [typed(day(0), alpha, shared, '1h 30m'), typed(day(0), beta, onlyBeta, 2, 'Beta bits', 'T-1'), { date: day(0), hours: '' }];
  const check = await sheetPost(ann, rows, '?dryRun=true');
  assert.equal(check.status, 200);
  assert.deepEqual(check.body.counts, { rows: 2, created: 2, updated: 0, unchanged: 0 }, 'the empty row is ignored');
  assert.equal(await TimesheetEntry.countDocuments(), 0);
  const saved = await sheetPost(ann, rows);
  assert.equal(saved.status, 200);
  assert.deepEqual((await entries()).map(entry => [entry.date, entry.hours, entry.taskRef, entry.source]), [[day(0), 1.5, '', 'web'], [day(0), 2, 'T-1', 'web']]);
  // The same day, project, activity and task again: the check says it would replace the saved 1.5 h.
  const again = await sheetPost(ann, [typed(day(0), alpha, shared, 4, 'Replaced')], '?dryRun=true');
  assert.equal(again.body.rows[0].action, 'update');
  assert.equal(again.body.rows[0].savedHours, 1.5);
  assert.equal((await TimesheetEntry.findOne({ hours: 1.5 })).description, 'Typed in YDesk', 'a check changes nothing');
  assert.equal((await sheetPost(ann, [typed(day(0), alpha, shared, 4, 'Replaced')])).status, 200);
  assert.equal((await TimesheetEntry.findOne({ hours: 4 })).description, 'Replaced');
  assert.ok((await AuditLog.find({ action: 'IMPORT_TIMESHEET' }).lean()).every(item => item.details.via === 'sheet' || item.details.via === 'upload'));
});

test('the sheet screen refuses everything when one row is wrong, and numbers the rows as sent', async () => {
  await reset();
  const result = await sheetPost(ann, [
    typed(day(0), alpha, shared, 2),
    typed(day(0), alpha, onlyBeta, 2),                       // row 2: activity of another project
    { ...typed(day(0), alpha, shared, 2), projectId: String(new mongoose.Types.ObjectId()) }, // row 3: unknown project id
    { ...typed(day(0), alpha, shared, 30), description: '' }, // row 4
    { ...typed(day(0), alpha, shared, 1), projectId: '', activityId: '' } // row 5: no project or activity
  ]);
  assert.equal(result.status, 422);
  const text = (n) => result.body.errors.filter(error => error.row === n).map(error => error.message).join(' | ');
  assert.equal(text(1), '');
  assert.match(text(2), /does not belong to the project/);
  assert.match(text(3), /Project was not found/);
  assert.match(text(4), /cannot be more than 24/);
  assert.match(text(5), /Project is required/);
  assert.equal(await TimesheetEntry.countDocuments(), 0);
});

test('the sheet screen is open to every account and rejects bad bodies', async () => {
  assert.equal((await sheetPost(admin, [])).status, 400, 'an admin gets the same checks as anyone, not a refusal');
  const empty = await sheetPost(ann, []);
  assert.equal(empty.status, 400);
  assert.match(empty.body.error, /no rows/);
  assert.equal((await sheetPost(ann, [{ date: day(0), hours: '' }])).status, 400);
  const many = await sheetPost(ann, Array.from({ length: 501 }, () => typed(day(0), alpha, shared, 0.01)));
  assert.equal(many.status, 400);
  assert.match(many.body.error, /at most 500/);
  const odd = await fetch(`${base}/api/timesheets/sheet`, { method: 'POST', headers: { Authorization: `Bearer ${await tokenOf(ann)}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ rows: [{ hours: 1, surprise: 'x' }] }) });
  assert.equal(odd.status, 400);
  assert.equal(await TimesheetEntry.countDocuments(), 0);
});
