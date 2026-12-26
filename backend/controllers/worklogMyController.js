// The signed-in employee's own week, plan and blockers, quick fill and summary.
import mongoose from 'mongoose';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import TimesheetEntry from '../models/TimesheetEntry.js';
import TimesheetPreference from '../models/TimesheetPreference.js';
import DailyStatus from '../models/DailyStatus.js';
import Project from '../models/Project.js';
import Activity from '../models/Activity.js';
import { checkLists, overDay, present } from './timesheetController.js';
import { addDays, dayProblem, istToday, roundHours } from '../services/timesheetRules.js';
import { getSettings } from '../services/worklogSettings.js';
import { countedDays, daysIn, loadCalendar, weekStartOf } from '../services/worklogCalendar.js';
import { hoursByProject } from '../services/worklogInsights.js';
import { HttpError, audit, calendarDay, parse, run } from '../services/worklogHttp.js';

const objectId = z.string().refine(value => mongoose.isValidObjectId(value), 'Invalid id');
export const myWeek = run('Load your week', async (req) => {
  const today = istToday();
  const weekStart = weekStartOf(calendarDay(req.query.date || today));
  const weekEnd = addDays(weekStart, 6);
  const me = req.user._id;
  const settings = getSettings();
  const [calendar, logged] = await Promise.all([
    loadCalendar([me], weekStart, weekEnd, settings),
    TimesheetEntry.distinct('date', { employeeId: me, date: { $gte: weekStart, $lte: weekEnd } })
  ]);
  const counted = new Set(settings.exemptRoles.includes(req.user.role) ? [] : countedDays(req.user, weekStart, weekEnd, settings, today));
  const days = daysIn(weekStart, weekEnd).map(day => {
    const { kind, label, expected } = calendar.day(me, day);
    const problem = dayProblem(day);
    return {
      date: day, kind, label, expected, editable: !problem, problem,
      missing: counted.has(day) && expected > 0 && !logged.includes(day)
    };
  });
  return { weekStart, today, expectedDailyHours: settings.expectedDailyHours, editWindowDays: settings.editWindowDays, days };
});

export const myStatus = run('Load your plan', async (req) => {
  const date = calendarDay(req.query.date || istToday());
  const [status, entries, previous] = await Promise.all([
    DailyStatus.findOne({ employeeId: req.user._id, date }).lean(),
    TimesheetEntry.find({ employeeId: req.user._id, date }).sort({ createdAt: 1 }).lean(),
    DailyStatus.findOne({ employeeId: req.user._id, date: { $lt: date, $gte: addDays(date, -7) }, next: { $ne: '' } }, 'date next').sort({ date: -1 }).lean()
  ]);
  const { editWindowDays } = getSettings();
  return {
    date, status, previous: previous ? { date: previous.date, next: previous.next } : null,
    done: (await present(entries)).map(entry => ({ _id: entry._id, project: entry.project?.name || '', activity: entry.activity?.name || '', hours: entry.hours, description: entry.description })),
    editable: date <= istToday() && date >= addDays(istToday(), -editWindowDays)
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
  const { editWindowDays } = getSettings();
  if (date > istToday() || date < addDays(istToday(), -editWindowDays)) throw new HttpError(400, `A status can only be written for the last ${editWindowDays} days`);
  if (blocker && blockerProjectId && !(await Project.exists({ _id: blockerProjectId }))) throw new HttpError(400, 'Project not found');
  const key = { employeeId: req.user._id, date };
  const before = await DailyStatus.findOne(key).lean();
  const changes = { next, blocker, blockerProjectId: blocker ? blockerProjectId : null };
  // A new or reworded blocker is open again; the same text keeps its resolved mark.
  if (blocker !== (before?.blocker || '')) Object.assign(changes, { blockerResolvedAt: null, blockerResolvedBy: null });
  const save = () => DailyStatus.findOneAndUpdate(key, { $set: changes }, { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }).lean();
  let status;
  try { status = await save(); } catch (error) { if (error?.code !== 11000) throw error; status = await save(); }
  return { status };
});

const pinSchema = z.object({ pins: z.array(z.object({ projectId: objectId, activityId: objectId }).strict()).max(12, 'You can pin at most 12') }).strict();
const presentPins = async (employeeId, pins) => {
  const [projects, activities] = await Promise.all([Project.find({ _id: { $in: pins.map(pin => pin.projectId) } }, 'name active').lean(), Activity.find({ _id: { $in: pins.map(pin => pin.activityId) } }, 'name active').lean()]);
  const find = (list, id) => list.find(item => String(item._id) === String(id));
  const shown = await Promise.all(pins.map(async pin => (await checkLists(pin.projectId, pin.activityId)) ? null : ({ projectId: pin.projectId, activityId: pin.activityId, project: find(projects, pin.projectId), activity: find(activities, pin.activityId) })));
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
// Copies the last logged day onto this day. Nothing that is already there is changed.
export const copyEntries = run('Copy entries', async (req) => {
  const { to } = parse(copySchema, req.body);
  calendarDay(to, 'to');
  const me = req.user._id;
  const last = await TimesheetEntry.findOne({ employeeId: me, date: { $lt: to, $gte: addDays(to, -14) } }, 'date').sort({ date: -1 }).lean();
  if (!last) throw new HttpError(404, 'There is nothing in the two weeks before this day to copy');
  const source = await TimesheetEntry.find({ employeeId: me, date: last.date }).sort({ createdAt: 1 }).lean();
  const skipped = [];
  let created = 0;
  for (const entry of source) {
    let problem = dayProblem(to) || await checkLists(entry.projectId, entry.activityId) || await overDay(me, to, entry.hours);
    if (!problem) {
      try {
        const copy = await TimesheetEntry.create({ employeeId: me, date: to, projectId: entry.projectId, activityId: entry.activityId, taskRef: entry.taskRef, hours: entry.hours, description: entry.description, source: 'web', createdBy: me, updatedBy: me });
        await audit(req, 'CREATE_TIMESHEET_ENTRY', 'TIMESHEET_ENTRY', copy._id, { date: to, hours: copy.hours, projectId: String(copy.projectId), activityId: String(copy.activityId), source: 'web', copied: true });
        created += 1;
      } catch (error) {
        if (error?.code !== 11000) throw error;
        problem = 'the same work is already logged';
      }
    }
    if (problem) skipped.push({ date: to, reason: problem });
  }
  return { created, skipped: [...new Map(skipped.map(item => [`${item.date} ${item.reason}`, item])).values()] };
});

const monthRange = (value) => {
  const month = value || istToday().slice(0, 7);
  calendarDay(`${month}-01`, 'month');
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
  sheet.columns = [{ header: 'Date', key: 'date', width: 12 }, { header: 'Project', key: 'project', width: 32 }, { header: 'Activity', key: 'activity', width: 26 }, { header: 'Task', key: 'task', width: 14 }, { header: 'Hours', key: 'hours', width: 9 }, { header: 'Work done', key: 'description', width: 70 }];
  for (const entry of entries) sheet.addRow({ date: entry.date, project: entry.project?.name || '', activity: entry.activity?.name || '', task: entry.taskRef, hours: entry.hours, description: entry.description });
  sheet.addRow({ project: 'Total', hours: roundHours(entries.reduce((sum, entry) => sum + entry.hours, 0)) }).font = { bold: true };
  sheet.getRow(1).font = { bold: true };
  res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="timesheet-${month}.xlsx"` });
  res.send(Buffer.from(await workbook.xlsx.writeBuffer()));
});
