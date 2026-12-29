import ExcelJS from 'exceljs';
import mongoose from 'mongoose';
import { z } from 'zod';
import TimesheetEntry from '../models/TimesheetEntry.js';
import Project from '../models/Project.js';
import Activity from '../models/Activity.js';
import Client from '../models/Client.js';
import AuditLog from '../models/AuditLog.js';
import { MAX_DAY_HOURS, editWindowDays, isCalendarDay, roundHours } from '../services/timesheetRules.js';
import { entryDayProblem } from '../services/worklogGuards.js';
import { hiddenProjectIds } from '../services/worklogAccess.js';
import { hoursProblem } from './timesheetController.js';

// Adding many entries at once from an Excel sheet: the employee downloads a template (with drop-downs of the
// real projects and activities), fills it in and uploads it. The whole file is checked first with the same
// rules as the add form; if any row is wrong nothing is saved. Uploading never deletes anything, and uploading
// the same sheet again changes nothing. Work descriptions are never written to logs or the audit trail.

export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 500;
const SHEET = 'Timesheet';
const COLUMNS = [
  { key: 'date', header: 'Date', width: 14, required: true },
  { key: 'project', header: 'Project', width: 34, required: true },
  { key: 'activity', header: 'Activity', width: 30, required: true },
  { key: 'taskRef', header: 'Task Ref', width: 14, required: false },
  { key: 'hours', header: 'Hours', width: 10, required: true },
  { key: 'description', header: 'Description', width: 60, required: true }
];

const fail = (res, status, error) => res.status(status).json({ error });
const norm = (text) => String(text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const keyOf = (date, projectId, activityId, taskRef) => `${date}|${projectId}|${activityId}|${taskRef}`;

// ---------- template ----------

export const downloadTemplate = async (req, res) => {
  try {
    // Only what this person may log on: projects limited to other people are left out, with their activities.
    const hidden = await hiddenProjectIds(req.user._id);
    const hiddenSet = new Set(hidden.map(String));
    const [projects, allActivities, clients] = await Promise.all([
      Project.find({ active: true, _id: { $nin: hidden } }).sort({ name: 1 }).lean(),
      Activity.find({ active: true }).sort({ name: 1 }).lean(),
      Client.find({}, 'name').lean()
    ]);
    const activities = allActivities.filter(activity => !activity.projectId || !hiddenSet.has(String(activity.projectId)));
    const clientName = new Map(clients.map(client => [String(client._id), client.name]));
    const projectName = new Map(projects.map(project => [String(project._id), project.name]));

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'YDesk';
    const sheet = workbook.addWorksheet(SHEET, { views: [{ state: 'frozen', ySplit: 1 }] });
    const lists = workbook.addWorksheet('Lists');
    const help = workbook.addWorksheet('How to fill');

    sheet.columns = COLUMNS.map(column => ({ header: column.header, key: column.key, width: column.width }));
    const head = sheet.getRow(1);
    head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E79' } };
    head.alignment = { vertical: 'middle' };
    head.height = 22;

    lists.columns = [{ header: 'Project', width: 40 }, { header: 'Client', width: 30 }, { header: 'Activity', width: 36 }, { header: 'Only for project', width: 40 }];
    lists.getRow(1).font = { bold: true };
    projects.forEach((project, index) => { lists.getCell(index + 2, 1).value = project.name; lists.getCell(index + 2, 2).value = clientName.get(String(project.clientId)) || null; });
    activities.forEach((activity, index) => { lists.getCell(index + 2, 3).value = activity.name; lists.getCell(index + 2, 4).value = activity.projectId ? (projectName.get(String(activity.projectId)) || null) : null; });
    const projectEnd = Math.max(2, projects.length + 1);
    const activityEnd = Math.max(2, activities.length + 1);

    for (let row = 2; row <= MAX_IMPORT_ROWS + 1; row += 1) {
      sheet.getCell(row, 1).numFmt = 'yyyy-mm-dd';
      sheet.getCell(row, 1).dataValidation = { type: 'date', operator: 'greaterThan', allowBlank: true, formulae: [new Date(Date.UTC(2020, 0, 1))], showErrorMessage: true, errorTitle: 'Date', error: 'Enter a real date, for example 2026-12-17.' };
      sheet.getCell(row, 2).dataValidation = { type: 'list', allowBlank: true, formulae: [`Lists!$A$2:$A$${projectEnd}`], showErrorMessage: true, errorTitle: 'Project', error: 'Pick a project from the list.' };
      sheet.getCell(row, 3).dataValidation = { type: 'list', allowBlank: true, formulae: [`Lists!$C$2:$C$${activityEnd}`], showErrorMessage: true, errorTitle: 'Activity', error: 'Pick an activity from the list.' };
      sheet.getCell(row, 4).numFmt = '@';
      sheet.getCell(row, 5).dataValidation = { type: 'decimal', operator: 'between', allowBlank: true, formulae: [0.01, MAX_DAY_HOURS], showErrorMessage: true, errorTitle: 'Hours', error: `Hours must be between 0.01 and ${MAX_DAY_HOURS}, for example 1.5.` };
      sheet.getCell(row, 6).dataValidation = { type: 'textLength', operator: 'lessThanOrEqual', allowBlank: true, formulae: [1000], showErrorMessage: true, errorTitle: 'Description', error: 'At most 1000 characters.' };
      sheet.getCell(row, 6).alignment = { wrapText: true, vertical: 'top' };
    }
    sheet.autoFilter = { from: 'A1', to: 'F1' };

    const lines = [
      ['How to fill this sheet'],
      [''],
      ['1. Use the "Timesheet" sheet. One row for each piece of work: a date, a project, an activity, the hours and a description.'],
      ['2. Pick Project and Activity from the drop-down lists (they come from the "Lists" sheet). Type them exactly as listed if you paste.'],
      ['3. Date: like 2026-12-17 (31-12-2026 also works). Hours: a number such as 1.5, or text such as 1h 30m.'],
      ['4. Task Ref is optional (your OpenProject task number). If you did two pieces of work for the same project and activity on one day, give each its own Task Ref.'],
      [`5. You can fill in any past day${editWindowDays() === null ? '' : `, up to ${editWindowDays()} days back`}, but not future days. A day cannot total more than ${MAX_DAY_HOURS} hours.`],
      ['6. Upload the file on the Timesheet page in YDesk. YDesk checks every row first. If any row has a problem, nothing is saved and you are told which row to fix.'],
      ['7. Uploading the same row again updates it, it does not add a second one. Uploading never deletes anything.'],
      ['8. Do not rename or move the column headings. Do not use formulas.']
    ];
    lines.forEach((line, index) => { help.getCell(index + 1, 1).value = line[0]; });
    help.getCell(1, 1).font = { bold: true, size: 14 };
    help.getColumn(1).width = 130;

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="YDesk-timesheet-template.xlsx"');
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    console.error('Timesheet template failed:', error.message);
    if (!res.headersSent) fail(res, 500, 'Failed to create the template');
  }
};

// ---------- reading the uploaded sheet ----------

// A cell's value as plain text/number/date, or a marker when it can't be used.
const readCell = (cell) => {
  const value = cell?.value;
  if (value === null || value === undefined) return { value: '' };
  if (value instanceof Date) return { value };
  if (typeof value === 'object') {
    if ('formula' in value || 'sharedFormula' in value) return { problem: 'contains a formula, type the value instead' };
    if ('error' in value) return { problem: 'contains an error value' };
    if (Array.isArray(value.richText)) return { value: value.richText.map(part => part.text).join('') };
    if ('text' in value) return { value: String(value.text) };
    return { problem: 'has a value that cannot be read' };
  }
  return { value };
};

// An Excel serial day number (e.g. 46373) to YYYY-MM-DD.
const fromSerial = (serial) => new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000).toISOString().slice(0, 10);

export const parseDate = (value) => {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  if (typeof value === 'number') return Number.isFinite(value) && value > 36526 && value < 80000 ? fromSerial(value) : null;
  const text = String(value).trim();
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(text)) { const [y, m, d] = text.split('-'); return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`; }
  const dayFirst = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (dayFirst) return `${dayFirst[3]}-${dayFirst[2].padStart(2, '0')}-${dayFirst[1].padStart(2, '0')}`;
  return null;
};

// 1.5, "1.5", "1h 30m", "1:30", "90m" -> hours, or null.
export const parseHours = (value) => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value).trim().toLowerCase();
  let match;
  if ((match = text.match(/^(\d+(?:[.,]\d+)?)$/))) return Number(match[1].replace(',', '.'));
  if ((match = text.match(/^(\d+)\s*h(?:ours?|rs?)?(?:\s*(\d+)\s*m(?:in(?:ute)?s?)?)?$/))) return Number(match[1]) + Number(match[2] || 0) / 60;
  if ((match = text.match(/^(\d+)\s*m(?:in(?:ute)?s?)?$/))) return Number(match[1]) / 60;
  if ((match = text.match(/^(\d+):([0-5]\d)$/))) return Number(match[1]) + Number(match[2]) / 60;
  return null;
};

const readSheet = async (buffer) => {
  if (!buffer || buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) return { error: 'This is not an Excel (.xlsx) file. Download the template and fill that in.' };
  const workbook = new ExcelJS.Workbook();
  try { await workbook.xlsx.load(buffer); } catch { return { error: 'Could not read this file. Upload the .xlsx template from YDesk.' }; }
  const sheet = workbook.getWorksheet(SHEET) || workbook.worksheets[0];
  if (!sheet) return { error: 'The file has no sheets.' };
  // Find the heading row (normally row 1) and which column holds what, so column order does not matter.
  for (let rowNumber = 1; rowNumber <= Math.min(10, sheet.rowCount); rowNumber += 1) {
    const columns = {};
    sheet.getRow(rowNumber).eachCell((cell, index) => {
      const found = COLUMNS.find(column => norm(readCell(cell).value) === norm(column.header) || (column.key === 'taskRef' && ['task', 'task ref', 'task reference', 'task id'].includes(norm(readCell(cell).value))));
      if (found && !columns[found.key]) columns[found.key] = index;
    });
    if (COLUMNS.filter(column => column.required).every(column => columns[column.key])) return { sheet, columns, headerRow: rowNumber };
  }
  return { error: `Could not find the column headings (${COLUMNS.filter(column => column.required).map(column => column.header).join(', ')}). Use the YDesk template and do not rename the headings.` };
};

// ---------- checking the rows ----------

// Turns the uploaded sheet into plain rows ({ row, raw, problems }) for check().
const rowsFromSheet = (parsed) => {
  const { sheet, columns, headerRow } = parsed;
  const rows = [];
  for (let rowNumber = headerRow + 1; rowNumber <= Math.min(sheet.rowCount, headerRow + MAX_IMPORT_ROWS * 10); rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    const raw = {};
    let blank = true;
    const problems = [];
    for (const column of COLUMNS) {
      const cell = columns[column.key] ? readCell(row.getCell(columns[column.key])) : { value: '' };
      if (cell.problem) problems.push(`${column.header} ${cell.problem}`);
      raw[column.key] = cell.value ?? '';
      if (String(raw[column.key]).trim() !== '') blank = false;
    }
    if (!blank) rows.push({ row: rowNumber, raw, problems });
  }
  if (!rows.length) return { fileError: 'No rows found. Fill in the Timesheet sheet and upload again.' };
  if (rows.length > MAX_IMPORT_ROWS) return { fileError: `The file has ${rows.length} rows; upload at most ${MAX_IMPORT_ROWS} at a time.` };
  return { rows };
};

// Rows typed into the YDesk sheet screen. Row numbers are the position in the list the screen sent (1, 2, 3...).
const sheetRowSchema = z.object({
  date: z.string().max(40).optional(),
  projectId: z.string().max(40).optional(), project: z.string().max(200).optional(),
  activityId: z.string().max(40).optional(), activity: z.string().max(200).optional(),
  taskRef: z.string().max(200).optional(),
  hours: z.union([z.number(), z.string().max(40)]).optional(),
  description: z.string().max(5000).optional()
}).strict();
const rowsFromBody = (body) => {
  const parsed = z.object({ rows: z.array(sheetRowSchema).max(MAX_IMPORT_ROWS, `Send at most ${MAX_IMPORT_ROWS} rows at a time`) }).strict().safeParse(body);
  if (!parsed.success) return { fileError: parsed.error.issues.map(issue => issue.message).join('; ') };
  const rows = parsed.data.rows.map((entry, index) => ({
    row: index + 1, problems: [],
    raw: { date: entry.date ?? '', project: entry.project ?? '', projectId: entry.projectId ?? '', activity: entry.activity ?? '', activityId: entry.activityId ?? '', taskRef: entry.taskRef ?? '', hours: entry.hours ?? '', description: entry.description ?? '' }
  }));
  // Rows left completely empty are ignored (their numbers stay the same).
  const filled = rows.filter(item => ['project', 'projectId', 'activity', 'activityId', 'taskRef', 'hours', 'description'].some(field => String(item.raw[field]).trim() !== ''));
  if (!filled.length) return { fileError: 'There are no rows to save. Fill in at least one row.' };
  return { rows: filled };
};

// The same rules as the add form (timesheetController): the day must be open for this person (edit window,
// submitted or approved weeks, approved late requests), and a new entry needs a project they may use.
const check = async (employeeId, rows) => {
  const [projects, activities, hidden] = await Promise.all([Project.find({}).lean(), Activity.find({}).lean(), hiddenProjectIds(employeeId)]);
  const hiddenSet = new Set(hidden.map(String));
  const dayProblems = new Map();
  const dayProblemOf = async (date) => {
    if (!dayProblems.has(date)) dayProblems.set(date, await entryDayProblem(employeeId, date));
    return dayProblems.get(date);
  };
  const projectsById = new Map(projects.map(project => [String(project._id), project]));
  const activitiesById = new Map(activities.map(activity => [String(activity._id), activity]));
  const projectsByName = new Map();
  for (const project of projects) { const key = norm(project.name); projectsByName.set(key, [...(projectsByName.get(key) || []), project]); }
  const activitiesByName = new Map();
  for (const activity of activities) { const key = norm(activity.name); activitiesByName.set(key, [...(activitiesByName.get(key) || []), activity]); }

  // Parse each row on its own first.
  const dates = new Set();
  for (const item of rows) {
    const { raw, problems } = item;
    const date = parseDate(raw.date);
    if (!problems.some(text => text.startsWith('Date'))) {
      if (String(raw.date).trim() === '') problems.push('Date is required');
      else if (!date || !isCalendarDay(date)) problems.push('Date is not a valid day (use YYYY-MM-DD)');
      else { const problem = await dayProblemOf(date); if (problem) problems.push(problem); else item.date = date; }
    }
    if (item.date) dates.add(item.date);

    const hoursValue = String(raw.hours).trim() === '' ? null : parseHours(raw.hours);
    if (!problems.some(text => text.startsWith('Hours'))) {
      if (String(raw.hours).trim() === '') problems.push('Hours is required');
      else if (hoursValue === null) problems.push('Hours is not a number (use 1.5 or 1h 30m)');
      else { const problem = hoursProblem(hoursValue); if (problem) problems.push(problem); else item.hours = roundHours(hoursValue); }
    }

    const description = String(raw.description).trim();
    if (!problems.some(text => text.startsWith('Description'))) {
      if (!description) problems.push('A work description is required');
      else if (description.length > 1000) problems.push('Description is too long (max 1000 characters)');
      else item.description = description;
    }
    item.taskRef = String(raw.taskRef).trim();
    if (item.taskRef.length > 40) problems.push('Task reference is too long (max 40 characters)');

    const projectText = String(raw.project).trim();
    if (raw.projectId) {
      item.project = projectsById.get(String(raw.projectId));
      if (!item.project) problems.push('Project was not found. Pick it from the list');
    } else if (!projectText) problems.push('Project is required');
    else {
      const found = projectsByName.get(norm(projectText)) || [];
      if (!found.length) problems.push(`Project "${projectText}" was not found. Pick it from the list`);
      else if (found.length > 1) problems.push(`Project "${projectText}" matches more than one project; ask an admin to rename one`);
      else item.project = found[0];
    }
    const activityText = String(raw.activity).trim();
    if (raw.activityId) {
      item.activity = activitiesById.get(String(raw.activityId));
      if (!item.activity) problems.push('Activity was not found. Pick it from the list');
      else if (item.project && item.activity.projectId && String(item.activity.projectId) !== String(item.project._id)) { problems.push(`Activity "${item.activity.name}" does not belong to the project "${item.project.name}"`); item.activity = undefined; }
    } else if (!activityText) problems.push('Activity is required');
    else {
      const found = activitiesByName.get(norm(activityText)) || [];
      if (!found.length) problems.push(`Activity "${activityText}" was not found. Pick it from the list`);
      else if (item.project) {
        const fitting = found.filter(activity => !activity.projectId || String(activity.projectId) === String(item.project._id));
        const specific = fitting.filter(activity => activity.projectId);
        const chosen = specific.length === 1 ? specific : fitting;
        if (!fitting.length) problems.push(`Activity "${activityText}" does not belong to the project "${item.project.name}"`);
        else if (chosen.length > 1) problems.push(`Activity "${activityText}" matches more than one activity; ask an admin to rename one`);
        else item.activity = chosen[0];
      }
    }
  }

  // Compare with what is already saved for these days.
  const existing = dates.size ? await TimesheetEntry.find({ employeeId, date: { $in: [...dates] } }).lean() : [];
  const existingByKey = new Map(existing.map(entry => [keyOf(entry.date, entry.projectId, entry.activityId, entry.taskRef), entry]));
  const seen = new Map();
  for (const item of rows) {
    if (!item.date || !item.project || !item.activity) continue;
    const key = keyOf(item.date, item.project._id, item.activity._id, item.taskRef);
    item.key = key;
    item.existing = existingByKey.get(key) || null;
    if (!item.existing && !item.project.active) item.problems.push(`Project "${item.project.name}" is no longer active`);
    else if (!item.existing && hiddenSet.has(String(item.project._id))) item.problems.push(`Project "${item.project.name}" is not assigned to you`);
    if (!item.existing && !item.activity.active) item.problems.push(`Activity "${item.activity.name}" is no longer active`);
    if (seen.has(key)) item.problems.push(`Same day, project, activity and task as row ${seen.get(key)}. Combine the hours, or give each its own Task Ref`);
    else seen.set(key, item.row);
  }

  // A day (what is saved from other work plus this file) cannot go over 24 hours.
  const lastRowOfDay = new Map();
  const fileHours = new Map();
  for (const item of rows) {
    if (!item.date || !item.hours || item.problems.length) continue;
    fileHours.set(item.date, roundHours((fileHours.get(item.date) || 0) + item.hours));
    lastRowOfDay.set(item.date, item);
  }
  for (const [date, last] of lastRowOfDay) {
    const keepKeys = new Set(rows.filter(item => item.date === date).map(item => item.key));
    const others = roundHours(existing.filter(entry => entry.date === date && !keepKeys.has(keyOf(entry.date, entry.projectId, entry.activityId, entry.taskRef))).reduce((sum, entry) => sum + entry.hours, 0));
    if (roundHours(others + fileHours.get(date)) > MAX_DAY_HOURS) last.problems.push(`${date} would total ${roundHours(others + fileHours.get(date))} hours (max ${MAX_DAY_HOURS}); ${others} h is already saved from other entries`);
  }

  for (const item of rows) {
    item.action = item.problems.length ? null : !item.existing ? 'create' : (item.existing.hours === item.hours && item.existing.description === item.description ? 'unchanged' : 'update');
  }
  return { rows };
};

const report = (rows, dryRun) => {
  const errors = rows.filter(item => item.problems.length).flatMap(item => item.problems.map(message => ({ row: item.row, message })));
  const count = (action) => rows.filter(item => item.action === action).length;
  return {
    dryRun, ok: errors.length === 0, errors,
    counts: { rows: rows.length, created: count('create'), updated: count('update'), unchanged: count('unchanged') },
    rows: rows.map(item => ({ row: item.row, date: item.date || null, project: item.project?.name || String(item.raw.project).trim(), activity: item.activity?.name || String(item.raw.activity).trim(), taskRef: item.taskRef, hours: item.hours ?? null, action: item.action, savedHours: item.existing?.hours ?? null }))
  };
};

// ---------- saving ----------

const dayTotal = async (employeeId, date) => {
  const [row] = await TimesheetEntry.aggregate([{ $match: { employeeId: new mongoose.Types.ObjectId(String(employeeId)), date } }, { $group: { _id: null, hours: { $sum: '$hours' } } }]);
  return roundHours(row?.hours || 0);
};

export const importTimesheet = async (req, res) => {
  if (!req.file) return fail(res, 400, 'Choose an Excel file to upload');
  try {
    const parsed = await readSheet(req.file.buffer);
    if (parsed.error) return fail(res, 400, parsed.error);
    await saveRows(req, res, rowsFromSheet(parsed), 'upload', 'Fix the rows listed and upload again.');
  } catch (error) {
    console.error('Timesheet import failed:', error.message);
    fail(res, 500, 'Failed to import the timesheet');
  }
};

// The same thing for rows typed into the sheet screen in YDesk.
export const submitSheet = async (req, res) => {
  try {
    await saveRows(req, res, rowsFromBody(req.body), 'sheet', 'Fix the rows listed and submit again.');
  } catch (error) {
    console.error('Timesheet sheet submit failed:', error.message);
    fail(res, 500, 'Failed to save the timesheet');
  }
};

// Checks every row, and (unless it is only a check) saves them all or none.
const saveRows = async (req, res, built, via, retry) => {
  const dryRun = req.query.dryRun === 'true';
  {
    if (built.fileError) return fail(res, 400, built.fileError);
    const checked = await check(req.user._id, built.rows);
    const result = report(checked.rows, dryRun);
    if (dryRun) return res.json(result);
    // TS-005: the first wrong row is named in the message; the full list is in `errors` and `rows`.
    if (!result.ok) return res.status(422).json({ ...result, error: `Nothing was saved. ${retry}`, errorCode: 'TS-005', errorParams: { row: result.errors[0].row, reason: result.errors[0].message }, hint: retry });

    // Save, remembering what we did so a failure part-way can be undone.
    const created = [];
    const changed = [];
    const undo = async () => {
      if (created.length) await TimesheetEntry.deleteMany({ _id: { $in: created.map(entry => entry._id) } });
      for (const before of changed) await TimesheetEntry.updateOne({ _id: before._id }, { $set: { hours: before.hours, description: before.description }, $inc: { version: 1 } });
    };
    try {
      for (const item of checked.rows) {
        if (item.action === 'create') {
          created.push(await TimesheetEntry.create({ employeeId: req.user._id, date: item.date, projectId: item.project._id, activityId: item.activity._id, taskRef: item.taskRef, hours: item.hours, description: item.description, source: 'web', createdBy: req.user._id, updatedBy: req.user._id }));
        } else if (item.action === 'update') {
          const updated = await TimesheetEntry.findOneAndUpdate({ _id: item.existing._id, version: item.existing.version }, { $set: { hours: item.hours, description: item.description, updatedBy: req.user._id }, $inc: { version: 1 } }, { new: true });
          if (!updated) throw Object.assign(new Error('changed elsewhere'), { conflict: true });
          changed.push(item.existing);
        }
      }
      for (const date of new Set(checked.rows.map(item => item.date))) {
        if ((await dayTotal(req.user._id, date)) > MAX_DAY_HOURS) throw Object.assign(new Error('over a day'), { conflict: true });
      }
    } catch (error) {
      await undo().catch(undoError => console.error('Timesheet import undo failed:', undoError.message));
      if (error.conflict || error?.code === 11000) return fail(res, 409, 'Your timesheet changed while the file was being saved, so nothing was saved. Upload the file again.');
      throw error;
    }

    try {
      const trail = [
        ...created.map(entry => ['CREATE_TIMESHEET_ENTRY', entry]),
        ...checked.rows.filter(item => item.action === 'update').map(item => ['UPDATE_TIMESHEET_ENTRY', { _id: item.existing._id, date: item.date, hours: item.hours, projectId: item.project._id, activityId: item.activity._id, source: item.existing.source }])
      ].map(([action, entry]) => ({ userId: req.user._id, action, resource: 'TIMESHEET_ENTRY', resourceId: entry._id, details: { date: entry.date, hours: entry.hours, projectId: String(entry.projectId), activityId: String(entry.activityId), source: entry.source, via }, ipAddress: req.ip, userAgent: req.get('user-agent') }));
      trail.push({ userId: req.user._id, action: 'IMPORT_TIMESHEET', resource: 'TIMESHEET_IMPORT', details: { ...result.counts, via }, ipAddress: req.ip, userAgent: req.get('user-agent') });
      await AuditLog.insertMany(trail);
    } catch (error) {
      console.error('Audit log failed:', error.message);
    }
    res.json(result);
  }
};
