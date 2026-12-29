// Numbers behind the team, company and compliance screens.
import TimesheetEntry from '../models/TimesheetEntry.js';
import DailyStatus from '../models/DailyStatus.js';
import Project from '../models/Project.js';
import Client from '../models/Client.js';
import User from '../models/User.js';
import { addDays, istToday, roundHours } from './timesheetRules.js';
import { countedDays, daysIn, loadCalendar, weekStartOf } from './worklogCalendar.js';

const INACTIVE_DAYS = 14;

// Exempt only when every role the person holds beyond employee is exempt (everyone is an employee now).
export const isExempt = (person, settings) => { const extra = (person.roles || []).filter(r => r !== 'employee'); return extra.length ? extra.every(r => settings.exemptRoles.includes(r)) : settings.exemptRoles.includes('employee'); };
export const isTracked = (person, settings) => !isExempt(person, settings);
const share = (part, whole) => (whole ? Math.round((part / whole) * 100) : null);

// Per person: expected and logged hours, missing days and days filled in late.
export async function attendance(people, from, to, settings, today = istToday()) {
  const ids = people.map(person => person._id);
  const [calendar, rows] = await Promise.all([
    loadCalendar(ids, from, to, settings),
    TimesheetEntry.aggregate([
      { $match: { employeeId: { $in: ids }, date: { $gte: from, $lte: to } } },
      // Imported history and corrections made by someone else say nothing about when the employee filled it in.
      { $group: { _id: { employeeId: '$employeeId', date: '$date' }, hours: { $sum: '$hours' },
        firstOwn: { $min: { $cond: [{ $and: [{ $ne: ['$source', 'import'] }, { $eq: ['$createdBy', '$employeeId'] }] }, '$createdAt', null] } } } }
    ])
  ]);
  const byKey = new Map(rows.map(row => [`${row._id.employeeId} ${row._id.date}`, row]));
  return people.map(person => {
    const result = { employeeId: person._id, name: person.name, department: person.department || '', hours: 0, hoursSoFar: 0, todayPending: 0, expectedHours: 0, expectedDays: 0, filledDays: 0, lateDays: 0, missing: [], days: {} };
    for (const day of daysIn(from, to)) {
      const hours = byKey.get(`${person._id} ${day}`)?.hours || 0;
      result.days[day] = roundHours(hours);
      result.hours += hours;
    }
    for (const day of countedDays(person, from, to, settings, today)) {
      const { expected } = calendar.day(person._id, day);
      if (!expected) continue;
      const row = byKey.get(`${person._id} ${day}`);
      // Today is not over yet. It counts like any other day once its hours are in; until then it is left out of
      // both the hours and the expected hours, so a part-logged today makes nobody look low or high.
      if (day === today && (row?.hours || 0) < expected) { result.todayPending = roundHours(row?.hours || 0); continue; }
      result.expectedDays += 1;
      result.expectedHours += expected;
      if (!row) { result.missing.push(day); continue; }
      result.filledDays += 1;
      if (row.firstOwn && istToday(row.firstOwn) > addDays(day, 1)) result.lateDays += 1;
    }
    result.hours = roundHours(result.hours);
    // Hours to compare with expectedHours: everything except a today that is still in progress.
    result.hoursSoFar = roundHours(result.hours - (result.todayPending || 0));
    result.expectedHours = roundHours(result.expectedHours);
    result.filledPercent = share(result.filledDays, result.expectedDays);
    return result;
  });
}

export async function hoursByProject(match) {
  const rows = await TimesheetEntry.aggregate([{ $match: match }, { $group: { _id: '$projectId', hours: { $sum: '$hours' }, people: { $addToSet: '$employeeId' } } }, { $sort: { hours: -1 } }]);
  const projects = new Map((await Project.find({ _id: { $in: rows.map(row => row._id) } }, 'name code clientId').lean()).map(project => [String(project._id), project]));
  return rows.map(row => ({ projectId: row._id, name: projects.get(String(row._id))?.name || 'Unknown project', clientId: projects.get(String(row._id))?.clientId || null, hours: roundHours(row.hours), people: row.people.length }));
}

export async function openBlockers(employeeIds, { limit = 200 } = {}) {
  const filter = { blocker: { $ne: '' }, blockerResolvedAt: null, ...(employeeIds ? { employeeId: { $in: employeeIds } } : {}) };
  const rows = await DailyStatus.find(filter).sort({ date: 1 }).limit(limit).populate('employeeId', 'name department').populate('blockerProjectId', 'name').lean();
  return rows.filter(row => row.employeeId).map(row => ({ _id: row._id, date: row.date, blocker: row.blocker, employee: row.employeeId, project: row.blockerProjectId || null }));
}

export async function companyInsights(people, from, to, settings, today = istToday()) {
  const trendStart = addDays(weekStartOf(today), -7 * 7);
  const [projects, byPerson, trendRows, clients, blockers, lastEntries, activeProjects] = await Promise.all([
    hoursByProject({ date: { $gte: from, $lte: to } }),
    TimesheetEntry.aggregate([{ $match: { date: { $gte: from, $lte: to } } }, { $group: { _id: '$employeeId', hours: { $sum: '$hours' } } }]),
    TimesheetEntry.aggregate([{ $match: { date: { $gte: trendStart, $lte: today } } }, { $group: { _id: '$date', hours: { $sum: '$hours' } } }]),
    Client.find({}, 'name').lean(),
    openBlockers(null, { limit: 500 }),
    TimesheetEntry.aggregate([{ $group: { _id: '$projectId', last: { $max: '$date' } } }]),
    Project.find({ active: true }, 'name clientId').lean()
  ]);
  const clientName = new Map(clients.map(client => [String(client._id), client.name]));
  const add = (map, key, hours) => map.set(key, roundHours((map.get(key) || 0) + hours));
  const list = map => [...map].map(([name, hours]) => ({ name, hours })).sort((a, b) => b.hours - a.hours);

  const byClient = new Map();
  for (const project of projects) add(byClient, clientName.get(String(project.clientId)) || 'No client', project.hours);
  // Hours of people who have left since still belong to their department, so look up everyone who logged time.
  const person = new Map(people.map(row => [String(row._id), row]));
  const others = byPerson.map(row => row._id).filter(id => !person.has(String(id)));
  if (others.length) for (const row of await User.find({ _id: { $in: others } }, 'department').lean()) person.set(String(row._id), row);
  const byDepartment = new Map();
  for (const row of byPerson) add(byDepartment, person.get(String(row._id))?.department || 'No department', row.hours);
  const trend = new Map(Array.from({ length: 8 }, (_, index) => [addDays(trendStart, index * 7), 0]));
  for (const row of trendRows) add(trend, weekStartOf(row._id), row.hours);

  const blockersByProject = new Map();
  for (const blocker of blockers) if (blocker.project) blockersByProject.set(String(blocker.project._id), (blockersByProject.get(String(blocker.project._id)) || 0) + 1);
  const lastByProject = new Map(lastEntries.map(row => [String(row._id), row.last]));
  const atRisk = activeProjects.map(project => {
    const reasons = [];
    const open = blockersByProject.get(String(project._id)) || 0;
    const last = lastByProject.get(String(project._id));
    if (open >= 2) reasons.push(`${open} open blockers`);
    if (last && last < addDays(today, -INACTIVE_DAYS)) reasons.push(`No time logged since ${last}`);
    return { projectId: project._id, name: project.name, client: clientName.get(String(project.clientId)) || '', openBlockers: open, lastEntry: last || null, reasons };
  }).filter(project => project.reasons.length).sort((a, b) => b.openBlockers - a.openBlockers || String(a.lastEntry).localeCompare(String(b.lastEntry)));

  const tracked = await attendance(people.filter(row => isTracked(row, settings)), from, to, settings, today);
  const expectedDays = tracked.reduce((sum, row) => sum + row.expectedDays, 0);
  return {
    from, to,
    totalHours: roundHours(projects.reduce((sum, project) => sum + project.hours, 0)),
    peopleLogging: byPerson.length,
    filledPercent: share(tracked.reduce((sum, row) => sum + row.filledDays, 0), expectedDays),
    openBlockers: blockers.length,
    byClient: list(byClient), byProject: projects.map(({ name, hours, people: count }) => ({ name, hours, people: count })), byDepartment: list(byDepartment),
    trend: [...trend].map(([weekStart, hours]) => ({ weekStart, hours })),
    atRisk, blockers: blockers.slice(0, 20)
  };
}

// The next four weeks: how many hours each person has after holidays and approved leave, next to how busy they have been.
export async function capacity(people, settings, today = istToday()) {
  const tracked = people.filter(person => isTracked(person, settings));
  const first = weekStartOf(today);
  const weeks = Array.from({ length: 4 }, (_, index) => addDays(first, index * 7));
  const ids = tracked.map(person => person._id);
  const pastFrom = addDays(first, -28);
  const pastTo = addDays(first, -1);
  const [calendar, past] = await Promise.all([loadCalendar(ids, today, addDays(first, 27), settings), attendance(tracked, pastFrom, pastTo, settings, today)]);
  return {
    weeks,
    people: tracked.map((person, index) => ({
      employeeId: person._id, name: person.name, department: person.department || '',
      recentLoad: share(past[index].hours, past[index].expectedHours),
      weeks: weeks.map(weekStart => {
        const days = daysIn(weekStart, addDays(weekStart, 6)).filter(day => day >= today).map(day => calendar.day(person._id, day));
        return { weekStart, hours: roundHours(days.reduce((sum, day) => sum + day.expected, 0)), leaveDays: days.filter(day => day.kind === 'leave').length + days.filter(day => day.kind === 'part').length / 2 };
      })
    }))
  };
}
