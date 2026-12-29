// The signed-in employee's own week, plan and blockers, quick fill and summary.
import mongoose from 'mongoose';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import TimesheetEntry from '../models/TimesheetEntry.js';
import TimesheetWeek from '../models/TimesheetWeek.js';
import TimesheetPreference from '../models/TimesheetPreference.js';
import LateEntryRequest from '../models/LateEntryRequest.js';
import DailyStatus from '../models/DailyStatus.js';
import Project from '../models/Project.js';
import Activity from '../models/Activity.js';
import { isExempt } from '../services/worklogInsights.js';
import { checkLists, overAfterWrite, present } from './timesheetController.js';
import { MAX_DAY_HOURS, addDays, istToday, roundHours } from '../services/timesheetRules.js';
import { entryDayProblem } from '../services/worklogGuards.js';
import { decidableIds } from '../services/worklogAccess.js';
import { earliestOpenDay, getSettings, windowText } from '../services/worklogSettings.js';
import { countedDays, daysIn, loadCalendar, weekStartOf } from '../services/worklogCalendar.js';
import { hoursByProject } from '../services/worklogInsights.js';
import { HttpError, audit, calendarDay, calendarMonth, parse, run } from '../services/worklogHttp.js';

const objectId = z.string().refine(value => mongoose.isValidObjectId(value), 'Invalid id');
const monday = (value) => {
  calendarDay(value, 'weekStart');
  if (weekStartOf(value) !== value) throw new HttpError(400, 'weekStart must be a Monday');
  return value;
};

export const myWeek = run('Load your week', async (req) => {
  const today = istToday();
  const weekStart = weekStartOf(calendarDay(req.query.date || today));
  const weekEnd = addDays(weekStart, 6);
  const me = req.user._id;
  const settings = await getSettings();
  const [calendar, week, requests, logged] = await Promise.all([
    loadCalendar([me], weekStart, weekEnd, settings),
    TimesheetWeek.findOne({ employeeId: me, weekStart }).populate('decidedBy', 'name').lean(),
    LateEntryRequest.find({ employeeId: me, date: { $gte: weekStart, $lte: weekEnd } }).sort({ createdAt: 1 }).lean(),
    TimesheetEntry.distinct('date', { employeeId: me, date: { $gte: weekStart, $lte: weekEnd } })
  ]);
  const requestByDay = new Map(requests.map(request => [request.date, request])); // the newest one wins
  const counted = new Set(isExempt(req.user, settings) ? [] : countedDays(req.user, weekStart, weekEnd, settings, today));
  const days = await Promise.all(daysIn(weekStart, weekEnd).map(async day => {
    const { kind, label, expected } = calendar.day(me, day);
    const problem = await entryDayProblem(me, day);
    const request = requestByDay.get(day);
    return {
      date: day, kind, label, expected, editable: !problem, problem,
      missing: counted.has(day) && expected > 0 && !logged.includes(day),
      lateRequest: request ? { status: request.status, comment: request.comment, openUntil: request.openUntil } : null
    };
  }));
  return {
    weekStart, today, expectedDailyHours: settings.expectedDailyHours, editWindowDays: settings.editWindowDays, weeklyApproval: settings.weeklyApproval, days,
    week: settings.weeklyApproval && week ? { status: week.status, comment: week.comment, submittedAt: week.submittedAt, decidedAt: week.decidedAt, decidedBy: week.decidedBy?.name || null } : null
  };
});

const needsApproval = async () => { if (!(await getSettings()).weeklyApproval) throw new HttpError(409, 'Weekly approval is switched off'); };
export const submitWeek = run('Submit your week', async (req) => {
  await needsApproval();
  const weekStart = monday(req.body?.weekStart);
  if (weekStart > istToday()) throw new HttpError(400, 'A future week cannot be submitted');
  const key = { employeeId: req.user._id, weekStart };
  if (!(await TimesheetEntry.exists({ employeeId: req.user._id, date: { $gte: weekStart, $lte: addDays(weekStart, 6) } }))) throw new HttpError(400, 'Nothing is logged in this week yet');
  const fresh = { status: 'submitted', submittedAt: new Date(), decidedBy: null, decidedAt: null, comment: '' };
  // Only a returned week can be sent again; one that is waiting or approved is left alone.
  let week = await TimesheetWeek.findOneAndUpdate({ ...key, status: 'returned' }, { $set: fresh }, { new: true });
  if (!week) {
    try { week = await TimesheetWeek.create({ ...key, ...fresh }); } catch (error) {
      if (error?.code === 11000) throw new HttpError(409, 'This week was already submitted');
      throw error;
    }
  }
  await audit(req, 'SUBMIT_TIMESHEET_WEEK', 'TIMESHEET_WEEK', week._id, { weekStart });
  return { status: week.status };
});

export const recallWeek = run('Take back your week', async (req) => {
  await needsApproval();
  const weekStart = monday(req.body?.weekStart);
  const week = await TimesheetWeek.findOneAndDelete({ employeeId: req.user._id, weekStart, status: 'submitted' });
  if (!week) throw new HttpError(409, 'Only a week that is still waiting for approval can be taken back');
  await audit(req, 'RECALL_TIMESHEET_WEEK', 'TIMESHEET_WEEK', week._id, { weekStart });
  return { status: 'open' };
});

const requestSchema = z.object({ date: z.string(), reason: z.string().trim().min(1, 'Give a reason').max(500, 'The reason is too long (max 500 characters)') }).strict();
export const requestLateEntry = run('Send the late entry request', async (req, res) => {
  const { date, reason } = parse(requestSchema, req.body);
  calendarDay(date);
  if (date > istToday()) throw new HttpError(400, 'Future dates are not allowed');
  if (!(await entryDayProblem(req.user._id, date))) throw new HttpError(400, 'This day is already open, so you can change it now');
  if (await TimesheetWeek.exists({ employeeId: req.user._id, weekStart: weekStartOf(date), status: { $in: ['submitted', 'approved'] } })) throw new HttpError(400, 'This week was already submitted. Take it back, or ask your approver to return it.');
  let request;
  try { request = await LateEntryRequest.create({ employeeId: req.user._id, date, reason }); } catch (error) {
    if (error?.code === 11000) throw new HttpError(409, 'You already have a request waiting for this day');
    throw error;
  }
  await audit(req, 'REQUEST_LATE_ENTRY', 'LATE_ENTRY_REQUEST', request._id, { date });
  res.status(201);
  return { status: request.status };
});

export const myStatus = run('Load your plan', async (req) => {
  const date = calendarDay(req.query.date || istToday());
  const [status, entries, previous] = await Promise.all([
    DailyStatus.findOne({ employeeId: req.user._id, date }).lean(),
    TimesheetEntry.find({ employeeId: req.user._id, date }).sort({ createdAt: 1 }).lean(),
    DailyStatus.findOne({ employeeId: req.user._id, date: { $lt: date, $gte: addDays(date, -7) }, next: { $ne: '' } }, 'date next').sort({ date: -1 }).lean()
  ]);
  const settings = await getSettings();
  return {
    date, status, previous: previous ? { date: previous.date, next: previous.next } : null,
    done: (await present(entries)).map(entry => ({ _id: entry._id, project: entry.project?.name || '', activity: entry.activity?.name || '', hours: entry.hours, description: entry.description })),
    editable: date <= istToday() && date >= earliestOpenDay(settings)
  };
});

const statusSchema = z.object({
  date: z.string(),
  next: z.string().trim().max(1000, 'The plan is too long (max 1000 characters)').default(''),
  blocker: z.string().trim().max(1000, 'The blocker is too long (max 1000 characters)').default(''),
  blockerProjectId: objectId.nullable().default(null)
}).strict();
export const saveStatus = run('Save your plan', async (req) => {
  const { date, next, blocker, blockerProjectId } = parse(statusSchema, req.body);
  calendarDay(date);
  const settings = await getSettings();
  if (date > istToday() || date < earliestOpenDay(settings)) throw new HttpError(400, date > istToday() ? 'A status cannot be written for a future day' : windowText(settings).replace('Entries', 'Statuses'));
  if (blocker && blockerProjectId && !(await Project.exists({ _id: blockerProjectId }))) throw new HttpError(400, 'Project not found');
  const key = { employeeId: req.user._id, date };
  const before = await DailyStatus.findOne(key).lean();
  const changes = { next, blocker, blockerProjectId: blocker ? blockerProjectId : null };
  // A new or reworded blocker is open again; the same text keeps its resolved mark.
  if (blocker !== (before?.blocker || '')) Object.assign(changes, { blockerResolvedAt: null, blockerResolvedBy: null });
  const save = () => DailyStatus.findOneAndUpdate(key, { $set: changes }, { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }).lean();
  let status;
  try { status = await save(); } catch (error) { if (error?.code !== 11000) throw error; status = await save(); }
  // Whether a plan or blocker was written, never their text (it is private).
  await audit(req, 'SAVE_DAILY_STATUS', 'DAILY_STATUS', status._id, { date, plan: Boolean(next), blocker: Boolean(blocker) });
  return { status };
});

export const resolveBlocker = run('Resolve the blocker', async (req) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(400, 'Invalid id');
  const allowed = [req.user._id, ...(await decidableIds(req.user))];
  const status = await DailyStatus.findOneAndUpdate({ _id: req.params.id, employeeId: { $in: allowed }, blocker: { $ne: '' }, blockerResolvedAt: null }, { $set: { blockerResolvedAt: new Date(), blockerResolvedBy: req.user._id } }, { new: true });
  if (!status) throw new HttpError(404, 'Blocker not found, or already resolved');
  await audit(req, 'RESOLVE_BLOCKER', 'DAILY_STATUS', status._id, { date: status.date });
  return { resolved: true };
});

const pinSchema = z.object({ pins: z.array(z.object({ projectId: objectId, activityId: objectId }).strict()).max(12, 'You can pin at most 12') }).strict();
const presentPins = async (employeeId, pins) => {
  const [projects, activities] = await Promise.all([Project.find({ _id: { $in: pins.map(pin => pin.projectId) } }, 'name active').lean(), Activity.find({ _id: { $in: pins.map(pin => pin.activityId) } }, 'name active').lean()]);
  const find = (list, id) => list.find(item => String(item._id) === String(id));
  const shown = await Promise.all(pins.map(async pin => (await checkLists(employeeId, pin.projectId, pin.activityId)) ? null : ({ projectId: pin.projectId, activityId: pin.activityId, project: find(projects, pin.projectId), activity: find(activities, pin.activityId) })));
  return shown.filter(Boolean); // a pin that can no longer be used is not offered
};
export const getPins = run('Load your pinned projects', async (req) => {
  const saved = await TimesheetPreference.findOne({ employeeId: req.user._id }).lean();
  return { pins: await presentPins(req.user._id, saved?.pins || []) };
});
export const savePins = run('Save your pinned projects', async (req) => {
  const { pins } = parse(pinSchema, req.body);
  const unique = [...new Map(pins.map(pin => [`${pin.projectId} ${pin.activityId}`, pin])).values()];
  await TimesheetPreference.updateOne({ employeeId: req.user._id }, { $set: { pins: unique } }, { upsert: true });
  return { pins: await presentPins(req.user._id, unique) };
});

const copySchema = z.object({ to: z.string() }).strict();
const sameWork = (a, b) => String(a.projectId) === String(b.projectId) && String(a.activityId) === String(b.activityId) && (a.taskRef || '') === (b.taskRef || '');
// Copies the last logged day onto this day: all of it or nothing. Work that is already on this day is left as it
// is (and not copied again); anything else that cannot be copied stops the whole copy, with the reason.
export const copyEntries = run('Copy entries', async (req) => {
  const { to } = parse(copySchema, req.body);
  calendarDay(to, 'to');
  const me = req.user._id;
  const last = await TimesheetEntry.findOne({ employeeId: me, date: { $lt: to, $gte: addDays(to, -14) } }, 'date').sort({ date: -1 }).lean();
  if (!last) throw new HttpError(404, 'There is nothing in the two weeks before this day to copy');
  const dayProblem = await entryDayProblem(me, to);
  if (dayProblem) throw new HttpError(400, `Nothing was copied. ${dayProblem}`);
  const [source, there] = await Promise.all([
    TimesheetEntry.find({ employeeId: me, date: last.date }).sort({ createdAt: 1 }).lean(),
    TimesheetEntry.find({ employeeId: me, date: to }).lean()
  ]);
  const skipped = [];
  const toCopy = [];
  for (const entry of source) {
    if (there.some(other => sameWork(other, entry))) { skipped.push({ date: to, reason: 'the same work is already logged' }); continue; }
    const problem = await checkLists(me, entry.projectId, entry.activityId);
    if (problem) throw new HttpError(400, `Nothing was copied. ${problem}.`);
    toCopy.push(entry);
  }
  const adding = roundHours(toCopy.reduce((sum, entry) => sum + entry.hours, 0));
  const already = roundHours(there.reduce((sum, entry) => sum + entry.hours, 0));
  if (roundHours(already + adding) > MAX_DAY_HOURS) throw new HttpError(400, `Nothing was copied. Together this day would have ${roundHours(already + adding)} hours (it already has ${already}); a day cannot have more than ${MAX_DAY_HOURS} hours.`);

  const created = [];
  const undo = () => TimesheetEntry.deleteMany({ _id: { $in: created.map(copy => copy._id) } });
  try {
    for (const entry of toCopy) {
      created.push(await TimesheetEntry.create({ employeeId: me, date: to, projectId: entry.projectId, activityId: entry.activityId, taskRef: entry.taskRef, hours: entry.hours, description: entry.description, source: 'web', createdBy: me, updatedBy: me }));
    }
    // Another save at the same moment may have filled the day meanwhile.
    for (const copy of created) if (await overAfterWrite(me, copy)) throw new HttpError(409, `Nothing was copied. A day cannot have more than ${MAX_DAY_HOURS} hours. Reload and try again.`);
  } catch (error) {
    await undo();
    if (error?.code === 11000) throw new HttpError(409, 'Nothing was copied, because this day changed meanwhile. Reload and try again.');
    throw error;
  }
  for (const copy of created) await audit(req, 'CREATE_TIMESHEET_ENTRY', 'TIMESHEET_ENTRY', copy._id, { date: to, hours: copy.hours, projectId: String(copy.projectId), activityId: String(copy.activityId), source: 'web', copied: true });
  return { created: created.length, skipped: skipped.slice(0, 1) };
});

const monthRange = (value) => {
  const month = calendarMonth(value || istToday().slice(0, 7));
  const [year, number] = month.split('-').map(Number);
  return { month, from: `${month}-01`, to: addDays(new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 10), -1) };
};
export const mySummary = run('Load your summary', async (req) => {
  const { month, from, to } = monthRange(req.query.month);
  const projects = await hoursByProject({ employeeId: req.user._id, date: { $gte: from, $lte: to } });
  const days = await TimesheetEntry.distinct('date', { employeeId: req.user._id, date: { $gte: from, $lte: to } });
  return { month, totalHours: roundHours(projects.reduce((sum, project) => sum + project.hours, 0)), daysLogged: days.length, projects: projects.map(({ name, hours }) => ({ name, hours })) };
});
export const exportSummary = run('Export your summary', async (req, res) => {
  const { month, from, to } = monthRange(req.query.month);
  const entries = await present(await TimesheetEntry.find({ employeeId: req.user._id, date: { $gte: from, $lte: to } }).sort({ date: 1, createdAt: 1 }).lean());
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Timesheet');
  sheet.columns = [{ header: 'Date', key: 'date', width: 12, style: { numFmt: 'yyyy-mm-dd' } }, { header: 'Project', key: 'project', width: 32 }, { header: 'Activity', key: 'activity', width: 26 }, { header: 'Task', key: 'task', width: 14 }, { header: 'Hours', key: 'hours', width: 9 }, { header: 'Work done', key: 'description', width: 70 }];
  // A real Excel date: midnight UTC of the calendar day, so no time zone moves it to the day before.
  for (const entry of entries) sheet.addRow({ date: new Date(`${entry.date}T00:00:00Z`), project: entry.project?.name || '', activity: entry.activity?.name || '', task: entry.taskRef, hours: entry.hours, description: entry.description });
  sheet.addRow({ project: 'Total', hours: roundHours(entries.reduce((sum, entry) => sum + entry.hours, 0)) }).font = { bold: true };
  sheet.getRow(1).font = { bold: true };
  res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="timesheet-${month}.xlsx"` });
  res.send(Buffer.from(await workbook.xlsx.writeBuffer()));
});
