// What supervisors (their own people) and executives and administrators (everyone) can see and decide.
import mongoose from 'mongoose';
import { z } from 'zod';
import TimesheetEntry from '../models/TimesheetEntry.js';
import TimesheetWeek from '../models/TimesheetWeek.js';
import LateEntryRequest from '../models/LateEntryRequest.js';
import DailyStatus from '../models/DailyStatus.js';
import { present } from './timesheetController.js';
import { addDays, istToday, roundHours } from '../services/timesheetRules.js';
import { decidableIds, teamOf } from '../services/worklogAccess.js';
import { getSettings } from '../services/worklogSettings.js';
import { countedDays, loadCalendar, weekStartOf } from '../services/worklogCalendar.js';
import { LATE_OPEN_DAYS } from '../services/worklogGuards.js';
import { attendance, hoursByProject, isTracked, openBlockers } from '../services/worklogInsights.js';
import { sendMissingReminders } from '../services/worklogEmails.js';
import { mailIsConfigured } from '../services/mailService.js';
import { HttpError, audit, calendarDay, parse, run } from '../services/worklogHttp.js';

const objectId = z.string().refine(value => mongoose.isValidObjectId(value), 'Invalid id');

// Everyone's day: who has updated, who has not, who is away.
export async function teamDay(viewer, date) {
  const settings = await getSettings();
  const people = (await teamOf(viewer)).filter(person => String(person._id) !== String(viewer._id));
  const ids = people.map(person => person._id);
  const [calendar, entries, statuses] = await Promise.all([
    loadCalendar(ids, date, date, settings),
    TimesheetEntry.find({ employeeId: { $in: ids }, date }).sort({ createdAt: 1 }).lean().then(present),
    DailyStatus.find({ employeeId: { $in: ids }, date }).populate('blockerProjectId', 'name').lean()
  ]);
  const group = (rows) => { const map = new Map(); for (const row of rows) map.set(String(row.employeeId), [...(map.get(String(row.employeeId)) || []), row]); return map; };
  const entriesBy = group(entries);
  const statusBy = group(statuses);
  return people.map(person => {
    const id = String(person._id);
    const work = entriesBy.get(id) || [];
    const status = statusBy.get(id)?.[0] || null;
    const { kind, label, expected } = calendar.day(id, date);
    const expectedToday = isTracked(person, settings) && expected > 0 && countedDays(person, date, date, settings).length > 0;
    const hasStatus = Boolean(status?.next || status?.blocker);
    // updated: time and status; partial: one of the two; missing: neither
    const state = work.length && hasStatus ? 'updated' : work.length || hasStatus ? 'partial' : expectedToday ? 'missing' : kind === 'leave' ? 'leave' : 'notExpected';
    return {
      employeeId: person._id, name: person.name, department: person.department || '', state, note: label, expected,
      hours: roundHours(work.reduce((sum, entry) => sum + entry.hours, 0)),
      done: work.map(entry => ({ _id: entry._id, project: entry.project?.name || '', activity: entry.activity?.name || '', hours: entry.hours, description: entry.description })),
      next: status?.next || '', blocker: status?.blocker || '', blockerResolved: Boolean(status?.blockerResolvedAt), statusId: status?._id || null, blockerProject: status?.blockerProjectId?.name || ''
    };
  });
}

export const day = run('Load the team day', async (req) => {
  const date = calendarDay(req.query.date || istToday());
  if (date > istToday()) throw new HttpError(400, 'Choose today or an earlier day');
  return { date, today: istToday(), people: await teamDay(req.user, date), canRemind: mailIsConfigured() };
});

export const remind = run('Send reminders', async (req) => {
  const { date, employeeIds } = parse(z.object({ date: z.string(), employeeIds: z.array(objectId).max(500).optional() }).strict(), req.body);
  calendarDay(date);
  if (date > istToday()) throw new HttpError(400, 'Choose today or an earlier day');
  if (!mailIsConfigured()) throw new HttpError(503, 'Email is not set up on this server, so reminders cannot be sent');
  const missing = (await teamDay(req.user, date)).filter(person => person.state === 'missing' && (!employeeIds || employeeIds.includes(String(person.employeeId))));
  const result = await sendMissingReminders(missing.map(person => person.employeeId), date, { kind: 'manual', sender: req.user.name });
  await audit(req, 'REMIND_TIMESHEET', 'TIMESHEET', null, { date, sent: result.sent });
  return result;
});

export const blockers = run('Load blockers', async (req) => ({ blockers: await openBlockers(await decidableIds(req.user)) }));

export const weeks = run('Load submitted weeks', async (req) => {
  const settings = await getSettings();
  if (!settings.weeklyApproval) return { enabled: false, weeks: [] };
  const status = ['submitted', 'approved', 'returned'].includes(req.query.status) ? req.query.status : 'submitted';
  const ids = await decidableIds(req.user);
  const rows = await TimesheetWeek.find({ employeeId: { $in: ids }, status }).sort(status === 'submitted' ? { weekStart: 1 } : { decidedAt: -1 }).limit(200).populate('employeeId', 'name department').populate('decidedBy', 'name').lean();
  if (!rows.length) return { enabled: true, weeks: [] };
  const people = new Map((await teamOf(req.user, { includeInactive: true })).map(person => [String(person._id), person]));
  // One calculation per week start, not per person.
  const totals = new Map();
  await Promise.all([...new Set(rows.map(row => row.weekStart))].map(async weekStart => {
    const members = rows.filter(row => row.weekStart === weekStart && row.employeeId).map(row => people.get(String(row.employeeId._id))).filter(Boolean);
    for (const result of await attendance(members, weekStart, addDays(weekStart, 6), settings)) totals.set(`${result.employeeId} ${weekStart}`, result);
  }));
  return {
    enabled: true,
    weeks: rows.filter(row => row.employeeId).map(row => {
      const total = totals.get(`${row.employeeId._id} ${row.weekStart}`);
      return { _id: row._id, weekStart: row.weekStart, status: row.status, submittedAt: row.submittedAt, decidedAt: row.decidedAt, decidedBy: row.decidedBy?.name || null, comment: row.comment, employee: row.employeeId, hours: total?.hours || 0, expectedHours: total?.expectedHours || 0, missing: total?.missing || [], days: total?.days || {} };
    })
  };
});

export const weekEntries = run('Load the week', async (req) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(400, 'Invalid id');
  const week = await TimesheetWeek.findOne({ _id: req.params.id, employeeId: { $in: await decidableIds(req.user) } }).lean();
  if (!week) throw new HttpError(404, 'Week not found');
  const entries = await TimesheetEntry.find({ employeeId: week.employeeId, date: { $gte: week.weekStart, $lte: addDays(week.weekStart, 6) } }).sort({ date: 1, createdAt: 1 }).lean();
  return { entries: (await present(entries)).map(entry => ({ _id: entry._id, date: entry.date, project: entry.project?.name || '', activity: entry.activity?.name || '', taskRef: entry.taskRef, hours: entry.hours, description: entry.description })) };
});

const decideSchema = z.object({ ids: z.array(objectId).min(1, 'Choose at least one week').max(200), decision: z.enum(['approved', 'returned']), comment: z.string().trim().max(500, 'The comment is too long (max 500 characters)').default('') }).strict();
export const decideWeeks = run('Save the decision', async (req) => {
  const { ids, decision, comment } = parse(decideSchema, req.body);
  if (!(await getSettings()).weeklyApproval) throw new HttpError(409, 'Weekly approval is switched off');
  if (decision === 'returned' && !comment) throw new HttpError(400, 'Say what needs to be corrected');
  const allowed = await decidableIds(req.user);
  // An approved week can still be returned, to let someone correct it.
  const from = decision === 'approved' ? ['submitted'] : ['submitted', 'approved'];
  let done = 0;
  for (const id of new Set(ids)) {
    const week = await TimesheetWeek.findOneAndUpdate({ _id: id, employeeId: { $in: allowed }, status: { $in: from } }, { $set: { status: decision, comment, decidedBy: req.user._id, decidedAt: new Date() } }, { new: true });
    if (!week) continue;
    done += 1;
    await audit(req, decision === 'approved' ? 'APPROVE_TIMESHEET_WEEK' : 'RETURN_TIMESHEET_WEEK', 'TIMESHEET_WEEK', week._id, { weekStart: week.weekStart, employeeId: String(week.employeeId) });
  }
  if (!done) throw new HttpError(409, 'Nothing was changed. These weeks were already decided, taken back, or are not yours to decide.');
  return { done, skipped: new Set(ids).size - done };
});

export const lateRequests = run('Load late entry requests', async (req) => ({
  requests: (await LateEntryRequest.find({ employeeId: { $in: await decidableIds(req.user) }, status: 'pending' }).sort({ createdAt: 1 }).limit(200).populate('employeeId', 'name department').lean())
    .filter(row => row.employeeId).map(row => ({ _id: row._id, date: row.date, reason: row.reason, createdAt: row.createdAt, employee: row.employeeId }))
}));

export const decideLateRequest = run('Save the decision', async (req) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(400, 'Invalid id');
  const { decision, comment } = parse(z.object({ decision: z.enum(['approved', 'refused']), comment: z.string().trim().max(500).default('') }).strict(), req.body);
  const openUntil = decision === 'approved' ? new Date(Date.now() + LATE_OPEN_DAYS * 86400000) : null;
  const request = await LateEntryRequest.findOneAndUpdate({ _id: req.params.id, employeeId: { $in: await decidableIds(req.user) }, status: 'pending' }, { $set: { status: decision, comment, openUntil, decidedBy: req.user._id, decidedAt: new Date() } }, { new: true });
  if (!request) throw new HttpError(409, 'This request was already decided, or is not yours to decide');
  await audit(req, decision === 'approved' ? 'APPROVE_LATE_ENTRY' : 'REFUSE_LATE_ENTRY', 'LATE_ENTRY_REQUEST', request._id, { date: request.date, employeeId: String(request.employeeId) });
  return { status: request.status, openUntil };
});

export const workload = run('Load the workload', async (req) => {
  const today = istToday();
  const weekStart = weekStartOf(calendarDay(req.query.date || today));
  const settings = await getSettings();
  const team = (await teamOf(req.user)).filter(person => String(person._id) !== String(req.user._id));
  const people = team.filter(person => isTracked(person, settings));
  const to = addDays(weekStart, 6);
  const [rows, projects] = await Promise.all([
    attendance(people, weekStart, to, settings, today),
    hoursByProject({ employeeId: { $in: team.map(person => person._id) }, date: { $gte: weekStart, $lte: to } })
  ]);
  return {
    weekStart, today,
    // Compared with the hours expected so far, so nobody looks low on a Monday.
    people: rows.map(row => ({ ...row, load: !row.expectedHours ? 'none' : row.hoursSoFar > row.expectedHours * 1.2 ? 'high' : row.hoursSoFar < row.expectedHours * 0.6 ? 'low' : 'ok' })),
    projects: projects.map(({ name, hours, people: count }) => ({ name, hours, people: count }))
  };
});
