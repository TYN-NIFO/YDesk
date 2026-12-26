import mongoose from 'mongoose';
import { z } from 'zod';
import TimesheetEntry from '../models/TimesheetEntry.js';
import Project from '../models/Project.js';
import Activity from '../models/Activity.js';
import AuditLog from '../models/AuditLog.js';
import { MAX_DAY_HOURS, MAX_RANGE_DAYS, addDays, daysBetween, isCalendarDay, istToday, roundHours } from '../services/timesheetRules.js';
import { entryDayProblem } from '../services/worklogGuards.js';
import { earliestOpenDay, getSettings, windowText } from '../services/worklogSettings.js';
import { mayUseProject } from '../services/worklogAccess.js';
import { isInternalMcpRequest } from '../mcp/internal.js';

// Timesheet entries for the signed-in employee. Everything here works on the caller's own entries only.
// Work descriptions are never written to logs or the audit trail (BRD FR-80, privacy).

const objectId = z.string().refine(value => mongoose.isValidObjectId(value), 'Invalid id');
const fields = {
  date: z.string(),
  projectId: objectId,
  activityId: objectId,
  taskRef: z.string().trim().max(40, 'Task reference is too long (max 40 characters)').optional(),
  hours: z.number({ error: issue => (issue.input === undefined ? 'Hours are required' : 'Hours must be a number') }).finite(),
  description: z.string().trim().min(1, 'A work description is required').max(1000, 'Description is too long (max 1000 characters)')
};
const createSchema = z.object(fields).strict();
const updateSchema = z.object({ ...fields, version: z.number().int().min(1, 'version is required') }).partial().required({ version: true }).strict();

const fail = (res, status, error, extra = {}) => res.status(status).json({ error, ...extra });
const issues = parsed => parsed.error.issues.map(issue => issue.message).join('; ');
export const hoursProblem = (hours) => {
  const rounded = roundHours(hours);
  if (!(rounded > 0)) return 'Hours must be greater than 0';
  if (rounded > MAX_DAY_HOURS) return `Hours cannot be more than ${MAX_DAY_HOURS}`;
  return null;
};

const audit = async (req, action, entry, changed) => {
  try {
    await AuditLog.create({
      userId: req.user._id, action, resource: 'TIMESHEET_ENTRY', resourceId: entry._id,
      // No description on purpose.
      details: { date: entry.date, hours: entry.hours, projectId: String(entry.projectId), activityId: String(entry.activityId), source: entry.source, ...(changed ? { changed } : {}) },
      ipAddress: req.ip, userAgent: req.get('user-agent')
    });
  } catch (error) {
    console.error('Audit log failed:', error.message);
  }
};

const dayTotal = async (employeeId, date, excludeId) => {
  const match = { employeeId: new mongoose.Types.ObjectId(String(employeeId)), date };
  if (excludeId) match._id = { $ne: new mongoose.Types.ObjectId(String(excludeId)) };
  const [row] = await TimesheetEntry.aggregate([{ $match: match }, { $group: { _id: null, hours: { $sum: '$hours' } } }]);
  return roundHours(row?.hours || 0);
};

// The project and activity must exist, be active (only if they are being newly picked), and fit together.
export const checkLists = async (employeeId, projectId, activityId, previous) => {
  const [project, activity] = await Promise.all([Project.findById(projectId).lean(), Activity.findById(activityId).lean()]);
  if (!project) return 'Project not found';
  if (!activity) return 'Activity not found';
  if (!project.active && String(previous?.projectId) !== String(projectId)) return 'That project is no longer active';
  if (String(previous?.projectId) !== String(projectId) && !(await mayUseProject(employeeId, projectId))) return 'That project is not assigned to you';
  if (!activity.active && String(previous?.activityId) !== String(activityId)) return 'That activity is no longer active';
  // An unchanged pair stays valid even if an administrator has since moved the activity to another project.
  const unchanged = String(previous?.projectId) === String(projectId) && String(previous?.activityId) === String(activityId);
  if (!unchanged && activity.projectId && String(activity.projectId) !== String(projectId)) return 'That activity does not belong to the chosen project';
  return null;
};

export const present = async (entries) => {
  const [projects, activities] = await Promise.all([
    Project.find({ _id: { $in: [...new Set(entries.map(entry => String(entry.projectId)))] } }, 'name code active').lean(),
    Activity.find({ _id: { $in: [...new Set(entries.map(entry => String(entry.activityId)))] } }, 'name code active').lean()
  ]);
  const projectById = new Map(projects.map(project => [String(project._id), project]));
  const activityById = new Map(activities.map(activity => [String(activity._id), activity]));
  return entries.map(entry => ({ ...entry, project: projectById.get(String(entry.projectId)) || null, activity: activityById.get(String(entry.activityId)) || null }));
};

// 409 answers carry the entry as it is now, so the screen can show it and carry on without losing what was typed.
const changedElsewhere = async (req, res, id) => {
  const current = await TimesheetEntry.findOne({ _id: id, employeeId: req.user._id }).lean();
  if (!current) return fail(res, 404, 'This entry was deleted elsewhere', { code: 'ENTRY_DELETED' });
  const [presented] = await present([current]);
  return fail(res, 409, 'This entry was changed elsewhere', { code: 'VERSION_CONFLICT', current: presented });
};
const alreadyLogged = async (res, entry) => {
  const [presented] = await present([entry.toObject()]);
  return fail(res, 409, 'You already have an entry for this day, project, activity and task', { code: 'ENTRY_EXISTS', current: presented });
};

export const overDay = async (employeeId, date, hours, excludeId) => {
  const others = await dayTotal(employeeId, date, excludeId);
  return roundHours(others + hours) > MAX_DAY_HOURS
    ? `A day cannot have more than ${MAX_DAY_HOURS} hours (this day already has ${others})`
    : null;
};

export const listEntries = async (req, res) => {
  try {
    const today = istToday();
    const to = req.query.to || today;
    if (!isCalendarDay(to)) return fail(res, 400, 'from and to must be valid days (YYYY-MM-DD)');
    const from = req.query.from || addDays(to, -6);
    if (!isCalendarDay(from)) return fail(res, 400, 'from and to must be valid days (YYYY-MM-DD)');
    if (from > to) return fail(res, 400, 'from must not be after to');
    if (daysBetween(from, to) + 1 > MAX_RANGE_DAYS) return fail(res, 400, `Choose at most ${MAX_RANGE_DAYS} days at a time`);
    const entries = await TimesheetEntry.find({ employeeId: req.user._id, date: { $gte: from, $lte: to } }).sort({ date: 1, createdAt: 1 }).lean();
    const totals = {};
    for (const entry of entries) totals[entry.date] = roundHours((totals[entry.date] || 0) + entry.hours);
    // today and editableFrom tell the screen which days can still be changed, so it never has to guess.
    res.json({ from, to, today, editableFrom: earliestOpenDay(await getSettings(), today), items: await present(entries), totals });
  } catch (error) {
    console.error('List timesheet entries failed:', error.message);
    fail(res, 500, 'Failed to fetch timesheet entries');
  }
};

// Adds an entry. The same day, project, activity and task is only ever one entry (BRD FR-23). A second one is
// refused with the existing entry attached, and the caller then edits that one: nothing is replaced silently.
export const saveEntry = async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, issues(parsed));
  const { date, projectId, activityId, description } = parsed.data;
  const taskRef = parsed.data.taskRef || '';
  const hours = roundHours(parsed.data.hours);
  try {
    const problem = (await entryDayProblem(req.user._id, date)) || hoursProblem(parsed.data.hours);
    if (problem) return fail(res, 400, problem);
    const key = { employeeId: req.user._id, date, projectId, activityId, taskRef };
    const existing = await TimesheetEntry.findOne(key);
    if (existing) return await alreadyLogged(res, existing);
    const listProblem = await checkLists(req.user._id, projectId, activityId);
    if (listProblem) return fail(res, 400, listProblem);
    const totalProblem = await overDay(req.user._id, date, hours);
    if (totalProblem) return fail(res, 400, totalProblem);

    let entry;
    try {
      entry = await TimesheetEntry.create({ ...key, hours, description, source: isInternalMcpRequest(req) ? 'bot' : 'web', createdBy: req.user._id, updatedBy: req.user._id });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      // Another save added it a moment ago.
      const winner = await TimesheetEntry.findOne(key);
      if (!winner) throw error;
      return await alreadyLogged(res, winner);
    }
    // Two saves at the same moment could both have passed the check above; make sure the day still fits.
    if ((await dayTotal(req.user._id, date)) > MAX_DAY_HOURS) {
      await TimesheetEntry.deleteOne({ _id: entry._id, version: entry.version });
      return fail(res, 409, `A day cannot have more than ${MAX_DAY_HOURS} hours. Reload and try again.`);
    }
    await audit(req, 'CREATE_TIMESHEET_ENTRY', entry);
    const [presented] = await present([entry.toObject()]);
    res.status(201).json({ entry: presented });
  } catch (error) {
    console.error('Save timesheet entry failed:', error.message);
    fail(res, 500, 'Failed to save the timesheet entry');
  }
};

export const updateEntry = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return fail(res, 400, 'Invalid id');
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, issues(parsed));
  const { version, ...changes } = parsed.data;
  if (!Object.keys(changes).length) return fail(res, 400, 'Nothing to update');
  try {
    const entry = await TimesheetEntry.findOne({ _id: req.params.id, employeeId: req.user._id });
    if (!entry) return fail(res, 404, 'Entry not found', { code: 'ENTRY_DELETED' });
    if (entry.version !== version) return await changedElsewhere(req, res, entry._id);
    // Both the day it is on now and the day it is moving to must be inside the edit window.
    const problem = (await entryDayProblem(req.user._id, entry.date)) || (changes.date && await entryDayProblem(req.user._id, changes.date)) || ('hours' in changes && hoursProblem(changes.hours));
    if (problem) return fail(res, 400, problem);

    const next = {
      date: changes.date ?? entry.date,
      projectId: changes.projectId ?? String(entry.projectId),
      activityId: changes.activityId ?? String(entry.activityId),
      taskRef: 'taskRef' in changes ? (changes.taskRef || '') : entry.taskRef,
      hours: 'hours' in changes ? roundHours(changes.hours) : entry.hours,
      description: changes.description ?? entry.description
    };
    const listProblem = await checkLists(req.user._id, next.projectId, next.activityId, entry);
    if (listProblem) return fail(res, 400, listProblem);
    const totalProblem = await overDay(req.user._id, next.date, next.hours, entry._id);
    if (totalProblem) return fail(res, 400, totalProblem);

    const before = entry.toObject();
    let updated;
    try {
      updated = await TimesheetEntry.findOneAndUpdate({ _id: entry._id, version: entry.version }, { $set: { ...next, updatedBy: req.user._id }, $inc: { version: 1 } }, { new: true, runValidators: true });
    } catch (error) {
      if (error?.code === 11000) return fail(res, 409, 'You already have an entry for this date, project, activity and task');
      throw error;
    }
    if (!updated) return await changedElsewhere(req, res, entry._id);
    if ((await dayTotal(req.user._id, next.date)) > MAX_DAY_HOURS) {
      // Only undo our own write: if someone has changed it since, theirs stands.
      await TimesheetEntry.updateOne({ _id: entry._id, version: updated.version }, { $set: { date: before.date, projectId: before.projectId, activityId: before.activityId, taskRef: before.taskRef, hours: before.hours, description: before.description }, $inc: { version: 1 } });
      return fail(res, 409, `A day cannot have more than ${MAX_DAY_HOURS} hours. Reload and try again.`);
    }
    await audit(req, 'UPDATE_TIMESHEET_ENTRY', updated, Object.keys(changes));
    const [presented] = await present([updated.toObject()]);
    res.json({ entry: presented });
  } catch (error) {
    console.error('Update timesheet entry failed:', error.message);
    fail(res, 500, 'Failed to update the timesheet entry');
  }
};

export const deleteEntry = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return fail(res, 400, 'Invalid id');
  try {
    // Only the caller's own entries are looked at, so an entry that is not there was already removed (in another tab or session).
    const gone = () => fail(res, 404, 'This entry was already deleted elsewhere', { code: 'ENTRY_DELETED' });
    const entry = await TimesheetEntry.findOne({ _id: req.params.id, employeeId: req.user._id });
    if (!entry) return gone();
    const problem = await entryDayProblem(req.user._id, entry.date);
    if (problem) return fail(res, 400, problem);
    if (!(await TimesheetEntry.deleteOne({ _id: entry._id })).deletedCount) return gone();
    await audit(req, 'DELETE_TIMESHEET_ENTRY', entry);
    res.json({ success: true });
  } catch (error) {
    console.error('Delete timesheet entry failed:', error.message);
    fail(res, 500, 'Failed to delete the timesheet entry');
  }
};
