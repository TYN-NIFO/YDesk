import mongoose from 'mongoose';
import ExcelJS from 'exceljs';
import TimesheetEntry from '../models/TimesheetEntry.js';
import Project from '../models/Project.js';
import Activity from '../models/Activity.js';
import Client from '../models/Client.js';
import User from '../models/User.js';
import { hasRole } from '../lib/roles.js';
import AuditLog from '../models/AuditLog.js';
import { MAX_EXPORT_DAYS, addDays, daysBetween, durationText, isCalendarDay, istToday, roundHours } from '../services/timesheetRules.js';
import Leave from '../models/Leave.js';
import { getSettings } from '../services/worklogSettings.js';
import { countedDays, loadCalendar } from '../services/worklogCalendar.js';
import { isTracked } from '../services/worklogInsights.js';
import { calendarDayStart } from '../services/leaveDates.js';
import { teamIdsOf } from '../services/teams.js';
import { present } from './timesheetController.js';

// Read-only views of other people's timesheets, and the Excel export. Only employees log time; everyone
// else (manager, finance manager, admin) looks at it here and cannot change a single entry.
//   admin, HR, finance manager: all employees      manager (project manager): their team only (see services/teams.js)

const MAX_EXPORT_ROWS = 50000;
const fail = (res, status, error) => res.status(status).json({ error });

// The people the caller may look at.
const visibleEmployeeFilter = async (user) => {
  // Everybody with an account logs their own time (every account holds the employee role).
  const filter = { roles: 'employee', isActive: true };
  // A manager sees their team only. Someone who is also admin, HR or finance sees everyone.
  if (hasRole(user, 'manager') && !hasRole(user, 'admin', 'hr', 'finance_manager')) filter._id = { $in: await teamIdsOf(user) };
  return filter;
};

// Reads from/to; the default is the current month so far.
const readRange = (query, maxDays) => {
  const today = istToday();
  const to = query.to || today;
  const from = query.from || `${to.slice(0, 8)}01`;
  if (!isCalendarDay(from) || !isCalendarDay(to)) return { error: 'from and to must be valid days (YYYY-MM-DD)' };
  if (from > to) return { error: 'from must not be after to' };
  if (daysBetween(from, to) + 1 > maxDays) return { error: `Choose at most ${maxDays} days at a time` };
  return { from, to };
};

const audit = async (req, action, details) => {
  try {
    await AuditLog.create({ userId: req.user._id, action, resource: 'TIMESHEET_REPORT', details, ipAddress: req.ip, userAgent: req.get('user-agent') });
  } catch (error) {
    console.error('Audit log failed:', error.message);
  }
};

// One row per employee: hours, entries and days logged in the range. Employees with nothing logged are listed too.
export const timesheetSummary = async (req, res) => {
  try {
    const range = readRange(req.query, MAX_EXPORT_DAYS);
    if (range.error) return fail(res, 400, range.error);
    const { from, to } = range;
    const people = await User.find(await visibleEmployeeFilter(req.user)).select('name email').sort({ name: 1 }).lean();
    const rows = await TimesheetEntry.aggregate([
      { $match: { employeeId: { $in: people.map(person => person._id) }, date: { $gte: from, $lte: to } } },
      { $group: { _id: '$employeeId', hours: { $sum: '$hours' }, entries: { $sum: 1 }, days: { $addToSet: '$date' }, lastDate: { $max: '$date' } } }
    ]);
    const byPerson = new Map(rows.map(row => [String(row._id), row]));
    const items = people.map(person => {
      const row = byPerson.get(String(person._id));
      return { employee: person, hours: roundHours(row?.hours || 0), entries: row?.entries || 0, days: row?.days.length || 0, lastDate: row?.lastDate || null };
    });
    res.json({ from, to, items, totalHours: roundHours(items.reduce((sum, item) => sum + item.hours, 0)) });
  } catch (error) {
    console.error('Timesheet summary failed:', error.message);
    fail(res, 500, 'Failed to build the timesheet summary');
  }
};

// The team's daily status report (DSR) for one day: for each person, what they reported, or why there is nothing
// (approved leave, a holiday, the weekend) or that it is still missing.
export const teamDsr = async (req, res) => {
  try {
    const date = req.query.date || istToday();
    if (!isCalendarDay(date)) return fail(res, 400, 'date must be a valid day (YYYY-MM-DD)');
    // Same rules as the worklog team day: the configured working days, holidays (not optional ones), approved leave,
    // people who are exempt, and days before someone joined or before tracking began.
    const settings = await getSettings();
    const found = await User.find(await visibleEmployeeFilter(req.user)).select('name email roles createdAt').sort({ name: 1 }).lean();
    const ids = found.map(person => person._id);
    const dayStart = calendarDayStart(date);
    const dayEnd = calendarDayStart(addDays(date, 1));
    const [entries, leaves, calendar] = await Promise.all([
      TimesheetEntry.find({ employeeId: { $in: ids }, date }).sort({ createdAt: 1 }).lean(),
      Leave.find({ employeeId: { $in: ids }, status: 'approved', startDate: { $lt: dayEnd }, endDate: { $gte: dayStart } }).select('employeeId type isFullDay hours').lean(),
      loadCalendar(ids, date, date, settings)
    ]);
    const presented = await present(entries);
    const entriesBy = new Map();
    for (const entry of presented) entriesBy.set(String(entry.employeeId), [...(entriesBy.get(String(entry.employeeId)) || []), entry]);
    const leaveBy = new Map(leaves.map(leave => [String(leave.employeeId), leave]));
    // The day as a whole: a holiday or a weekly day off for everyone. Leave is per person.
    const whole = calendar.day(null, date);
    const dayOff = whole.kind === 'holiday' ? `Holiday: ${whole.label}` : whole.kind === 'off' ? 'Weekend' : null;
    const items = found.map(({ _id, name, email, ...person }) => {
      const mine = entriesBy.get(String(_id)) || [];
      const leave = leaveBy.get(String(_id));
      const { kind, expected } = calendar.day(_id, date);
      const expectedToday = isTracked(person, settings) && expected > 0 && countedDays({ _id, ...person }, date, date, settings).length > 0;
      const status = mine.length ? 'reported' : kind === 'leave' ? 'leave' : expectedToday ? 'missing' : 'off';
      return {
        employee: { _id, name, email }, status, hours: roundHours(mine.reduce((sum, entry) => sum + entry.hours, 0)), entries: mine,
        leave: leave ? { type: leave.type, fullDay: leave.isFullDay !== false && leave.type !== 'Permission' } : null
      };
    });
    const count = (status) => items.filter(item => item.status === status).length;
    res.json({ date, dayOff, items, summary: { people: items.length, reported: count('reported'), missing: count('missing'), onLeave: count('leave') }, totalHours: roundHours(items.reduce((sum, item) => sum + item.hours, 0)) });
  } catch (error) {
    console.error('Team DSR failed:', error.message);
    fail(res, 500, 'Failed to fetch the team reports');
  }
};

// One employee's entries, read-only.
export const employeeTimesheet = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return fail(res, 400, 'Invalid id');
  try {
    const range = readRange(req.query, MAX_EXPORT_DAYS);
    if (range.error) return fail(res, 400, range.error);
    const { from, to } = range;
    // Same rule as the list: an employee outside your view looks like one that does not exist.
    const employee = await User.findOne({ $and: [await visibleEmployeeFilter(req.user), { _id: req.params.id }] }).select('name email').lean();
    if (!employee) return fail(res, 404, 'Employee not found');
    const entries = await TimesheetEntry.find({ employeeId: employee._id, date: { $gte: from, $lte: to } }).sort({ date: 1, createdAt: 1 }).lean();
    const totals = {};
    for (const entry of entries) totals[entry.date] = roundHours((totals[entry.date] || 0) + entry.hours);
    res.json({ employee, from, to, items: await present(entries), totals, totalHours: roundHours(entries.reduce((sum, entry) => sum + entry.hours, 0)) });
  } catch (error) {
    console.error('Employee timesheet failed:', error.message);
    fail(res, 500, 'Failed to fetch the timesheet');
  }
};

// Excel file in the same layout as the Jibble export: Date, Full Name, Duration, Project, Activity, Client, Notes.
// A numeric Hours column is added at the end so the file can be summed and pivoted.
export const exportTimesheet = async (req, res) => {
  try {
    const range = readRange(req.query, 366);
    if (range.error) return fail(res, 400, range.error);
    const { from, to } = range;
    const match = { date: { $gte: from, $lte: to } };
    if (req.query.employeeId) {
      if (!mongoose.isValidObjectId(req.query.employeeId)) return fail(res, 400, 'Invalid employeeId');
      match.employeeId = new mongoose.Types.ObjectId(req.query.employeeId);
    }
    if (req.query.projectId) {
      if (!mongoose.isValidObjectId(req.query.projectId)) return fail(res, 400, 'Invalid projectId');
      match.projectId = new mongoose.Types.ObjectId(req.query.projectId);
    }
    if (await TimesheetEntry.countDocuments(match) > MAX_EXPORT_ROWS) return fail(res, 400, 'Too many entries for one file. Choose a shorter period.');
    const entries = await TimesheetEntry.find(match).lean();
    const [people, projects, activities] = await Promise.all([
      User.find({ _id: { $in: [...new Set(entries.map(entry => String(entry.employeeId)))] } }).select('name').lean(),
      Project.find({ _id: { $in: [...new Set(entries.map(entry => String(entry.projectId)))] } }).select('name clientId').lean(),
      Activity.find({ _id: { $in: [...new Set(entries.map(entry => String(entry.activityId)))] } }).select('name').lean()
    ]);
    const clients = await Client.find({ _id: { $in: projects.map(project => project.clientId).filter(Boolean) } }).select('name').lean();
    const personName = new Map(people.map(person => [String(person._id), person.name]));
    const projectById = new Map(projects.map(project => [String(project._id), project]));
    const activityName = new Map(activities.map(activity => [String(activity._id), activity.name]));
    const clientName = new Map(clients.map(client => [String(client._id), client.name]));

    const rows = entries
      .map(entry => {
        const project = projectById.get(String(entry.projectId));
        return {
          entry, name: personName.get(String(entry.employeeId)) || '',
          project: project?.name || '', activity: activityName.get(String(entry.activityId)) || '',
          client: (project?.clientId && clientName.get(String(project.clientId))) || ''
        };
      })
      .sort((a, b) => a.entry.date.localeCompare(b.entry.date) || a.name.localeCompare(b.name) || new Date(a.entry.createdAt) - new Date(b.entry.createdAt));

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Timesheet', { views: [{ state: 'frozen', ySplit: 1 }] });
    sheet.columns = [
      { header: 'Date', key: 'date', width: 12, style: { numFmt: 'yyyy-mm-dd' } },
      { header: 'Full Name', key: 'name', width: 26 },
      { header: 'Duration', key: 'duration', width: 10 },
      { header: 'Project', key: 'project', width: 28 },
      { header: 'Activity', key: 'activity', width: 28 },
      { header: 'Client', key: 'client', width: 22 },
      { header: 'Notes', key: 'notes', width: 90, style: { alignment: { wrapText: true, vertical: 'top' } } },
      { header: 'Hours', key: 'hours', width: 8, style: { numFmt: '0.00' } }
    ];
    sheet.getRow(1).font = { bold: true };
    for (const row of rows) {
      sheet.addRow({
        // Missing names are left as truly blank cells, like in the Jibble file.
        date: new Date(`${row.entry.date}T00:00:00Z`), name: row.name || null, duration: durationText(row.entry.hours),
        project: row.project || null, activity: row.activity || null, client: row.client || null, notes: row.entry.description, hours: row.entry.hours
      });
    }
    sheet.autoFilter = { from: 'A1', to: 'H1' };

    await audit(req, 'EXPORT_TIMESHEET', { from, to, rows: rows.length, employeeId: req.query.employeeId || null, projectId: req.query.projectId || null });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="YDesk-timesheet_${from}_to_${to}.xlsx"`);
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    console.error('Timesheet export failed:', error.message);
    if (!res.headersSent) fail(res, 500, 'Failed to export the timesheet');
  }
};
