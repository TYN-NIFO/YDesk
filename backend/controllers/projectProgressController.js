import mongoose from 'mongoose';
import TimesheetEntry from '../models/TimesheetEntry.js';
import Project from '../models/Project.js';
import Activity from '../models/Activity.js';
import Client from '../models/Client.js';
import User from '../models/User.js';
import { hasRole } from '../lib/roles.js';
import { MAX_EXPORT_DAYS, addDays, daysBetween, isCalendarDay, istToday, roundHours } from '../services/timesheetRules.js';

// Project progress: who logged time on a project and how much. Read-only, built from the timesheets.
//   admin, HR, finance manager: every project      anyone else: only the projects they manage
// Work descriptions are never part of these answers, only people, hours, activities and dates.

const SEE_ALL = ['admin', 'hr', 'finance_manager'];
const fail = (res, status, error) => res.status(status).json({ error });

const readRange = (query) => {
  const today = istToday();
  const to = query.to || today;
  const from = query.from || `${to.slice(0, 8)}01`;
  if (!isCalendarDay(from) || !isCalendarDay(to)) return { error: 'from and to must be valid days (YYYY-MM-DD)' };
  if (from > to) return { error: 'from must not be after to' };
  if (daysBetween(from, to) + 1 > MAX_EXPORT_DAYS) return { error: `Choose at most ${MAX_EXPORT_DAYS} days at a time` };
  return { from, to };
};

// The Monday of the week a day falls in.
const weekStart = (day) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));

// The projects the caller may look at.
const visibleFilter = (user, includeInactive) => {
  const filter = {};
  if (!hasRole(user, SEE_ALL)) filter.managerId = user._id;
  if (!includeInactive) filter.active = true;
  return filter;
};

const describeProjects = async (projects) => {
  const [clients, managers] = await Promise.all([
    Client.find({ _id: { $in: projects.map(project => project.clientId).filter(Boolean) } }).select('name').lean(),
    User.find({ _id: { $in: projects.map(project => project.managerId).filter(Boolean) } }).select('name').lean()
  ]);
  const clientName = new Map(clients.map(client => [String(client._id), client.name]));
  const managerName = new Map(managers.map(manager => [String(manager._id), manager.name]));
  return new Map(projects.map(project => [String(project._id), {
    _id: project._id, name: project.name, code: project.code || null, active: project.active,
    client: project.clientId ? (clientName.get(String(project.clientId)) || null) : null,
    manager: project.managerId ? { _id: project.managerId, name: managerName.get(String(project.managerId)) || null } : null
  }]));
};

// One row per project: hours and people in the range, plus all-time hours and the last day anyone logged time.
export const projectProgressList = async (req, res) => {
  try {
    const range = readRange(req.query);
    if (range.error) return fail(res, 400, range.error);
    const { from, to } = range;
    const includeInactive = req.query.includeInactive === 'true' && hasRole(req.user, SEE_ALL);
    const projects = await Project.find(visibleFilter(req.user, includeInactive)).sort({ name: 1 }).lean();
    const ids = projects.map(project => project._id);
    const [inRange, allTime] = await Promise.all([
      TimesheetEntry.aggregate([
        { $match: { projectId: { $in: ids }, date: { $gte: from, $lte: to } } },
        { $group: { _id: '$projectId', hours: { $sum: '$hours' }, people: { $addToSet: '$employeeId' } } }
      ]),
      TimesheetEntry.aggregate([
        { $match: { projectId: { $in: ids } } },
        { $group: { _id: '$projectId', hours: { $sum: '$hours' }, lastDate: { $max: '$date' } } }
      ])
    ]);
    const rangeBy = new Map(inRange.map(row => [String(row._id), row]));
    const allBy = new Map(allTime.map(row => [String(row._id), row]));
    const described = await describeProjects(projects);
    const items = projects.map(project => {
      const key = String(project._id);
      return {
        project: described.get(key),
        hours: roundHours(rangeBy.get(key)?.hours || 0), people: rangeBy.get(key)?.people.length || 0,
        totalHours: roundHours(allBy.get(key)?.hours || 0), lastDate: allBy.get(key)?.lastDate || null
      };
    });
    res.json({ from, to, items, canSeeAll: hasRole(req.user, SEE_ALL), totalHours: roundHours(items.reduce((sum, item) => sum + item.hours, 0)) });
  } catch (error) {
    console.error('Project progress list failed:', error.message);
    fail(res, 500, 'Failed to build the project progress');
  }
};

// One project: its totals, hours per week, the people who worked on it and what they did.
export const projectProgress = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return fail(res, 400, 'Invalid id');
  try {
    const range = readRange(req.query);
    if (range.error) return fail(res, 400, range.error);
    const { from, to } = range;
    // A project outside your view looks like one that does not exist.
    const project = await Project.findOne({ _id: req.params.id, ...visibleFilter(req.user, true) }).lean();
    if (!project) return fail(res, 404, 'Project not found');
    const projectId = project._id;
    const today = istToday();
    const thisWeek = weekStart(today);
    const thisMonth = `${today.slice(0, 8)}01`;

    const [byPerson, byActivity, byDay, overall] = await Promise.all([
      TimesheetEntry.aggregate([
        { $match: { projectId } },
        { $group: {
          _id: '$employeeId',
          totalHours: { $sum: '$hours' },
          hours: { $sum: { $cond: [{ $and: [{ $gte: ['$date', from] }, { $lte: ['$date', to] }] }, '$hours', 0] } },
          days: { $addToSet: { $cond: [{ $and: [{ $gte: ['$date', from] }, { $lte: ['$date', to] }] }, '$date', null] } },
          lastDate: { $max: '$date' }
        } }
      ]),
      TimesheetEntry.aggregate([
        { $match: { projectId, date: { $gte: from, $lte: to } } },
        { $group: { _id: { employeeId: '$employeeId', activityId: '$activityId' }, hours: { $sum: '$hours' } } }
      ]),
      TimesheetEntry.aggregate([
        { $match: { projectId, date: { $gte: from, $lte: to } } },
        { $group: { _id: '$date', hours: { $sum: '$hours' } } }
      ]),
      TimesheetEntry.aggregate([
        { $match: { projectId } },
        { $group: {
          _id: null, totalHours: { $sum: '$hours' }, firstDate: { $min: '$date' }, lastDate: { $max: '$date' },
          weekHours: { $sum: { $cond: [{ $gte: ['$date', thisWeek] }, '$hours', 0] } },
          monthHours: { $sum: { $cond: [{ $gte: ['$date', thisMonth] }, '$hours', 0] } }
        } }
      ])
    ]);

    const [people, activities] = await Promise.all([
      User.find({ _id: { $in: [...byPerson.map(row => row._id), ...(project.memberIds || [])] } }).select('name email isActive').lean(),
      Activity.find({ _id: { $in: [...new Set(byActivity.map(row => String(row._id.activityId)))] } }).select('name').lean()
    ]);
    const personBy = new Map(people.map(person => [String(person._id), person]));
    const activityName = new Map(activities.map(activity => [String(activity._id), activity.name]));

    const activityHours = new Map();       // activity -> hours (whole project)
    const personActivities = new Map();    // person -> [{ name, hours }]
    for (const row of byActivity) {
      const name = activityName.get(String(row._id.activityId)) || 'Unknown';
      activityHours.set(name, (activityHours.get(name) || 0) + row.hours);
      const list = personActivities.get(String(row._id.employeeId)) || [];
      list.push({ name, hours: roundHours(row.hours) });
      personActivities.set(String(row._id.employeeId), list);
    }

    const weeks = new Map();
    for (const row of byDay) weeks.set(weekStart(row._id), (weeks.get(weekStart(row._id)) || 0) + row.hours);

    // The team (assigned on the project) is always listed, even with no hours yet. Anyone else shows only with hours in the range;
    // people with hours outside the range only are counted in the all-time total.
    const teamIds = new Set((project.memberIds || []).map(String));
    const hoursBy = new Map(byPerson.map(row => [String(row._id), row]));
    const memberRows = [...new Set([...byPerson.filter(row => row.hours > 0).map(row => String(row._id)), ...teamIds])].map(id => {
      const row = hoursBy.get(id) || { _id: id, hours: 0, totalHours: 0, days: [], lastDate: null };
      const person = personBy.get(id);
      return {
        employee: { _id: row._id, name: person?.name || 'Unknown', email: person?.email || null, active: person?.isActive !== false },
        onTeam: teamIds.has(id),
        hours: roundHours(row.hours), totalHours: roundHours(row.totalHours), days: row.days.filter(Boolean).length, lastDate: row.lastDate,
        activities: (personActivities.get(id) || []).sort((a, b) => b.hours - a.hours)
      };
    });
    const members = memberRows.sort((a, b) => b.hours - a.hours || a.employee.name.localeCompare(b.employee.name));

    const total = overall[0] || {};
    const described = await describeProjects([project]);
    res.json({
      project: described.get(String(projectId)), from, to,
      summary: {
        hours: roundHours(members.reduce((sum, member) => sum + member.hours, 0)), people: members.filter(member => member.hours > 0).length, teamSize: teamIds.size,
        thisWeek: roundHours(total.weekHours || 0), thisMonth: roundHours(total.monthHours || 0), totalHours: roundHours(total.totalHours || 0),
        firstDate: total.firstDate || null, lastDate: total.lastDate || null, allTimePeople: byPerson.length
      },
      weeks: [...weeks.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([start, hours]) => ({ start, hours: roundHours(hours) })),
      activities: [...activityHours.entries()].map(([name, hours]) => ({ name, hours: roundHours(hours) })).sort((a, b) => b.hours - a.hours),
      members
    });
  } catch (error) {
    console.error('Project progress failed:', error.message);
    fail(res, 500, 'Failed to build the project progress');
  }
};
