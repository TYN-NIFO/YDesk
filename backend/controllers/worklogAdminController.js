// Company insights, and the administrator's settings, project access, corrections, compliance, history and import.
import mongoose from 'mongoose';
import { z } from 'zod';
import AuditLog from '../models/AuditLog.js';
import Project from '../models/Project.js';
import ProjectAssignment from '../models/ProjectAssignment.js';
import TimesheetEntry from '../models/TimesheetEntry.js';
import TimesheetSettings from '../models/TimesheetSettings.js';
import User from '../models/User.js';
import { checkLists, hoursProblem, overDay, present } from './timesheetController.js';
import { addDays, daysBetween, isCalendarDay, istToday, roundHours } from '../services/timesheetRules.js';
import { teamOf } from '../services/worklogAccess.js';
import { DEFAULTS, getSettings } from '../services/worklogSettings.js';
import { attendance, capacity, companyInsights, isTracked } from '../services/worklogInsights.js';
import { importHours } from '../services/importHours.js';
import { HttpError, audit, calendarDay, parse, run } from '../services/worklogHttp.js';

const MAX_REPORT_DAYS = 100;
const objectId = z.string().refine(value => mongoose.isValidObjectId(value), 'Invalid id');
const reason = z.string().trim().min(3, 'Give a reason for the correction').max(300, 'The reason is too long (max 300 characters)');
const range = (query, days) => {
  const to = calendarDay(query.to || istToday(), 'to');
  const from = calendarDay(query.from || addDays(to, -(days - 1)), 'from');
  if (from > to) throw new HttpError(400, 'from must not be after to');
  if (daysBetween(from, to) + 1 > MAX_REPORT_DAYS) throw new HttpError(400, `Choose at most ${MAX_REPORT_DAYS} days at a time`);
  return { from, to };
};

export const insights = run('Load the company view', async (req) => {
  const { from, to } = range(req.query, 30);
  return companyInsights(await teamOf(req.user), from, to, await getSettings());
});
export const capacityView = run('Load capacity', async (req) => capacity(await teamOf(req.user), await getSettings()));

export const readSettings = run('Load the settings', async () => ({ settings: await getSettings() }));
const settingsSchema = z.object({
  expectedDailyHours: z.number().min(1, 'Expected hours must be between 1 and 24').max(24, 'Expected hours must be between 1 and 24'),
  workingDays: z.array(z.number().int().min(0).max(6)).min(1, 'Choose at least one working day').max(7),
  editWindowDays: z.number().int().min(0, 'The edit limit must be between 0 and 60 days').max(60, 'The edit limit must be between 0 and 60 days').nullable(),
  reminderEnabled: z.boolean(),
  weeklyApproval: z.boolean(),
  reminderTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'The reminder time must look like 18:30'),
  trackingFrom: z.string().refine(isCalendarDay, 'The start day must be a valid day').nullable(),
  exemptRoles: z.array(z.enum(['employee', 'manager', 'hr', 'finance_manager', 'admin'])).max(5)
}).partial().strict();
export const saveSettings = run('Save the settings', async (req) => {
  const changes = parse(settingsSchema, req.body);
  if (!Object.keys(changes).length) throw new HttpError(400, 'Nothing to update');
  for (const key of ['workingDays', 'exemptRoles']) if (changes[key]) changes[key] = [...new Set(changes[key])].sort();
  const saved = await TimesheetSettings.findOneAndUpdate({ key: 'default' }, { $set: { ...changes, updatedBy: req.user._id }, $setOnInsert: Object.fromEntries(Object.entries(DEFAULTS).filter(([key]) => !(key in changes))) }, { new: true, upsert: true, runValidators: true });
  await audit(req, 'UPDATE_TIMESHEET_SETTINGS', 'TIMESHEET_SETTINGS', saved._id, changes);
  return { settings: await getSettings() };
});

export const assignments = run('Load project access', async () => {
  const [rows, people] = await Promise.all([ProjectAssignment.find({}, 'projectId memberIds').lean(), User.find({ isActive: true }, 'name department role roles').sort({ name: 1 }).lean()]);
  return { assignments: rows, people };
});
export const saveAssignment = run('Save project access', async (req) => {
  if (!mongoose.isValidObjectId(req.params.projectId)) throw new HttpError(400, 'Invalid id');
  const { memberIds } = parse(z.object({ memberIds: z.array(objectId).max(1000) }).strict(), req.body);
  const projectId = req.params.projectId;
  if (!(await Project.exists({ _id: projectId }))) throw new HttpError(404, 'Project not found');
  const unique = [...new Set(memberIds)];
  if ((await User.countDocuments({ _id: { $in: unique } })) !== unique.length) throw new HttpError(400, 'One of these people was not found');
  // Nobody chosen means the project is open to everyone again.
  if (!unique.length) await ProjectAssignment.deleteOne({ projectId });
  else await ProjectAssignment.updateOne({ projectId }, { $set: { memberIds: unique, updatedBy: req.user._id } }, { upsert: true });
  await audit(req, 'UPDATE_PROJECT_ACCESS', 'PROJECT', projectId, { members: unique.length });
  return { projectId, memberIds: unique };
});

export const compliance = run('Load the compliance report', async (req) => {
  const { from, to } = range(req.query, 30);
  const settings = await getSettings();
  const people = (await teamOf(req.user)).filter(person => isTracked(person, settings));
  const rows = (await attendance(people, from, to, settings)).map(({ days, ...row }) => row);
  return { from, to, people: rows.sort((a, b) => b.missing.length - a.missing.length || b.lateDays - a.lateDays || a.name.localeCompare(b.name)) };
});

// What a Manager needs to chase: who in their team has working days with no timesheet. Names and days only, no hours or entries.
export const teamChase = run('Load the people to chase', async (req) => {
  const { from, to } = range(req.query, 7);
  const settings = await getSettings();
  const people = (await teamOf(req.user)).filter(person => isTracked(person, settings) && String(person._id) !== String(req.user._id));
  const rows = await attendance(people, from, to, settings);
  return { from, to, people: rows.filter(row => row.missing.length).map(row => ({ employeeId: row.employeeId, name: row.name, missing: row.missing })).sort((a, b) => b.missing.length - a.missing.length || a.name.localeCompare(b.name)) };
});

// Corrections on someone's behalf. They skip the edit limit and the approval lock, so each needs a reason and is recorded.
const employeeToCorrect = async (req, id) => {
  if (!mongoose.isValidObjectId(id)) throw new HttpError(400, 'Choose an employee');
  const employee = await User.findById(id, 'name').lean();
  if (!employee) throw new HttpError(404, 'Employee not found');
  // Compared with the stored id: the same id can be written in more than one way.
  if (String(employee._id) === String(req.user._id)) throw new HttpError(403, 'You cannot correct your own time here. Use your timesheet, or ask another administrator.');
  return employee;
};
const facts = entry => ({ date: entry.date, hours: entry.hours, projectId: String(entry.projectId), activityId: String(entry.activityId) });
const entryFields = {
  date: z.string().refine(isCalendarDay, 'Date must be a valid day (YYYY-MM-DD)').refine(day => day <= istToday(), 'Future dates are not allowed'),
  projectId: objectId, activityId: objectId, hours: z.number().finite(),
  description: z.string().trim().min(1, 'A work description is required').max(1000)
};

export const employeeEntries = run('Load the entries', async (req) => {
  const employee = await employeeToCorrect(req, req.query.employeeId);
  const { from, to } = range(req.query, 14);
  return { employee, from, to, entries: await present(await TimesheetEntry.find({ employeeId: employee._id, date: { $gte: from, $lte: to } }).sort({ date: -1, createdAt: 1 }).lean()) };
});
export const addCorrection = run('Add the entry', async (req, res) => {
  const { employeeId: chosen, reason: why, ...data } = parse(z.object({ ...entryFields, employeeId: objectId, reason }).strict(), req.body);
  const employeeId = String((await employeeToCorrect(req, chosen))._id);
  const hours = roundHours(data.hours);
  const problem = hoursProblem(data.hours) || await checkLists(employeeId, data.projectId, data.activityId) || await overDay(employeeId, data.date, hours);
  if (problem) throw new HttpError(400, problem);
  let entry;
  try { entry = await TimesheetEntry.create({ ...data, hours, employeeId, source: 'web', createdBy: req.user._id, updatedBy: req.user._id }); } catch (error) {
    if (error?.code === 11000) throw new HttpError(409, 'This work is already logged on that day. Correct that entry instead.');
    throw error;
  }
  await audit(req, 'ADMIN_CREATE_TIMESHEET_ENTRY', 'TIMESHEET_ENTRY', entry._id, { employeeId, reason: why, after: facts(entry) });
  res.status(201);
  return { entry };
});
export const correctEntry = run('Correct the entry', async (req) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(400, 'Invalid id');
  const { version, reason: why, ...changes } = parse(z.object(entryFields).partial().extend({ version: z.number().int().min(1), reason }).strict(), req.body);
  if (!Object.keys(changes).length) throw new HttpError(400, 'Nothing to update');
  const entry = await TimesheetEntry.findById(req.params.id).lean();
  if (!entry) throw new HttpError(404, 'Entry not found');
  await employeeToCorrect(req, entry.employeeId);
  if ('hours' in changes) { const problem = hoursProblem(changes.hours); if (problem) throw new HttpError(400, problem); changes.hours = roundHours(changes.hours); }
  const next = { ...entry, ...changes };
  const problem = await checkLists(entry.employeeId, next.projectId, next.activityId, entry) || await overDay(entry.employeeId, next.date, next.hours, entry._id);
  if (problem) throw new HttpError(400, problem);
  let updated;
  try { updated = await TimesheetEntry.findOneAndUpdate({ _id: entry._id, version }, { $set: { ...changes, updatedBy: req.user._id }, $inc: { version: 1 } }, { new: true, runValidators: true }); } catch (error) {
    if (error?.code === 11000) throw new HttpError(409, 'This work is already logged on that day');
    throw error;
  }
  if (!updated) throw new HttpError(409, 'This entry was changed meanwhile. Reload and try again.');
  await audit(req, 'ADMIN_UPDATE_TIMESHEET_ENTRY', 'TIMESHEET_ENTRY', entry._id, { employeeId: String(entry.employeeId), reason: why, changed: Object.keys(changes), before: facts(entry), after: facts(updated) });
  return { entry: updated };
});
export const removeEntry = run('Delete the entry', async (req) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(400, 'Invalid id');
  const { reason: why, version } = parse(z.object({ reason, version: z.number().int().min(1) }).strict(), req.body);
  const entry = await TimesheetEntry.findById(req.params.id).lean();
  if (!entry) throw new HttpError(404, 'Entry not found');
  await employeeToCorrect(req, entry.employeeId);
  const { deletedCount } = await TimesheetEntry.deleteOne({ _id: entry._id, version });
  if (!deletedCount) throw new HttpError(409, 'This entry was changed meanwhile. Reload and try again.');
  await audit(req, 'ADMIN_DELETE_TIMESHEET_ENTRY', 'TIMESHEET_ENTRY', entry._id, { employeeId: String(entry.employeeId), reason: why, before: facts(entry) });
  return { success: true };
});

// A short line for actions whose details are not about one entry, week or item.
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDay = day => (isCalendarDay(day) ? `${Number(day.slice(8, 10))} ${MONTH_NAMES[Number(day.slice(5, 7)) - 1]}` : '');
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
export const historySummary = (action, details = {}) => {
  if (action === 'IMPORT_TIMESHEET_ENTRIES') {
    const people = Array.isArray(details.employeeIds) ? details.employeeIds.length : 0;
    const span = details.from && details.to ? (details.from === details.to ? shortDay(details.from) : `${shortDay(details.from)}–${shortDay(details.to)}`) : '';
    const year = details.to ? ` ${details.to.slice(0, 4)}` : '';
    const what = `${plural(details.created || 0, 'entry', 'entries')}${people ? ` for ${plural(people, 'person', 'people')}` : ''}`;
    return [what, span && `${span}${year}`, details.skipped ? `${details.skipped} already there` : ''].filter(Boolean).join(', ');
  }
  if (action === 'UPDATE_TIMESHEET_SETTINGS') {
    const changed = Object.keys(details).filter(key => key !== 'updatedBy');
    return changed.length ? `changed: ${changed.join(', ')}` : '';
  }
  return '';
};

const HISTORY = ['TIMESHEET', 'TIMESHEET_ENTRY', 'TIMESHEET_WEEK', 'LATE_ENTRY_REQUEST', 'DAILY_STATUS', 'TIMESHEET_SETTINGS', 'PROJECT', 'CLIENT', 'ACTIVITY'];
export const history = run('Load the history', async (req) => {
  const limit = 50;
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const filter = { resource: HISTORY.includes(req.query.resource) ? req.query.resource : { $in: HISTORY } };
  if (req.query.userId) {
    if (!mongoose.isValidObjectId(req.query.userId)) throw new HttpError(400, 'Invalid id');
    // Changes made by this person, and changes made to their time by someone else.
    filter.$or = [{ userId: req.query.userId }, { 'details.employeeId': String(req.query.userId) }];
  }
  const [rows, total] = await Promise.all([AuditLog.find(filter, 'userId action resource details createdAt').sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).populate('userId', 'name').lean(), AuditLog.countDocuments(filter)]);
  const names = async (Model, key) => {
    const ids = rows.flatMap(row => [row.details, row.details?.before, row.details?.after].map(part => part?.[key])).filter(id => mongoose.isValidObjectId(id));
    return new Map((await Model.find({ _id: { $in: [...new Set(ids)] } }, 'name').lean()).map(item => [String(item._id), item.name]));
  };
  const [people, projects] = await Promise.all([names(User, 'employeeId'), names(Project, 'projectId')]);
  const readable = part => (part ? { date: part.date, hours: part.hours, project: projects.get(String(part.projectId)) } : undefined);
  return {
    page, total, pages: Math.max(Math.ceil(total / limit), 1),
    items: rows.map(({ _id, action, resource, createdAt, userId, details = {} }) => ({
      _id, action, resource, createdAt, by: userId?.name || 'Deleted account', employee: people.get(String(details?.employeeId)) || null,
      // summary is also shown as the name, so screens that show the name get the line without a change.
      summary: historySummary(action, details || {}), reason: details?.reason || '', name: details?.name || historySummary(action, details || {}), weekStart: details?.weekStart || '', ...readable(details), before: readable(details?.before), after: readable(details?.after)
    }))
  };
});

const importSchema = z.object({ csv: z.string().min(1, 'Choose a file').max(5_000_000, 'The file is too large (max 5 MB)'), dryRun: z.boolean().default(true), defaultProjectId: objectId.nullable().default(null), defaultActivityId: objectId.nullable().default(null) }).strict();
export const importOldHours = run('Import the hours', async (req) => {
  const options = parse(importSchema, req.body);
  const { employeeIds, ...result } = await importHours({ ...options, userId: req.user._id });
  if (!options.dryRun && result.created) await audit(req, 'IMPORT_TIMESHEET_ENTRIES', 'TIMESHEET', null, { created: result.created, skipped: result.skipped, from: result.from, to: result.to, employeeIds });
  return result;
});
