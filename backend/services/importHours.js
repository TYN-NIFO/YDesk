// Brings old hours (for example a Jibble export saved as CSV) into the timesheet as history.
// Safe to run again: work that is already there is skipped, never changed.
import TimesheetEntry from '../models/TimesheetEntry.js';
import TimesheetWeek from '../models/TimesheetWeek.js';
import Project from '../models/Project.js';
import Activity from '../models/Activity.js';
import ProjectAssignment from '../models/ProjectAssignment.js';
import User from '../models/User.js';
import { MAX_DAY_HOURS, isCalendarDay, istToday, roundHours } from './timesheetRules.js';
import { weekStartOf } from './worklogCalendar.js';
import { getSettings } from './worklogSettings.js';
import { HttpError } from './worklogHttp.js';

const MAX_ROWS = 20000;
// The column names we understand, in order of preference. Case, spaces and punctuation do not matter.
const COLUMNS = {
  email: ['email', 'emailaddress', 'workemail', 'memberemail'],
  name: ['fullname', 'name', 'member', 'person', 'employee', 'membername'],
  date: ['date', 'day', 'entrydate'],
  hours: ['hours', 'trackedhours', 'workedhours', 'duration', 'totalhours', 'payrollhours'],
  project: ['project', 'projectname'],
  activity: ['activity', 'activityname'],
  description: ['description', 'notes', 'note', 'comment', 'comments']
};
const plain = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const input = text.replace(/^\uFEFF/, '');
  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    if (quoted) {
      if (character !== '"') cell += character;
      else if (input[index + 1] === '"') { cell += '"'; index += 1; } else quoted = false;
    } else if (character === '"' && cell === '') quoted = true;
    else if (character === ',') { row.push(cell); cell = ''; }
    else if (character === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (character !== '\r') cell += character;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.map(cells => cells.map(value => value.trim())).filter(cells => cells.some(Boolean));
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// Slashes are read the Indian way, day first: 05/12/2026 is 5 December.
export function readDate(value) {
  const text = String(value || '').trim();
  const make = (year, month, day) => { const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`; return isCalendarDay(date) ? date : null; };
  let match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/);
  if (match) return make(match[1], match[2], match[3]);
  match = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (match) return make(match[3], match[2], match[1]);
  match = text.match(/^(?:[a-z]+,?\s+)?(\d{1,2})[\s-]([a-z]{3})[a-z]*[\s,-]+(\d{4})$/i);
  if (match && MONTHS.includes(match[2].toLowerCase())) return make(match[3], MONTHS.indexOf(match[2].toLowerCase()) + 1, match[1]);
  return null;
}
// 7.5, 7:30, 7:30:00 and "7h 30m" all mean seven and a half hours.
export function readHours(value) {
  const text = String(value || '').trim().toLowerCase();
  if (/^\d+(\.\d+)?$/.test(text)) return roundHours(Number(text));
  let match = text.match(/^(\d+):([0-5]\d)(?::([0-5]\d))?$/);
  if (match) return roundHours(Number(match[1]) + Number(match[2]) / 60 + Number(match[3] || 0) / 3600);
  match = text.match(/^(?:(\d+)\s*h(?:rs?|ours?)?)?\s*(?:(\d+)\s*m(?:ins?|inutes?)?)?$/);
  if (match && (match[1] || match[2])) return roundHours(Number(match[1] || 0) + Number(match[2] || 0) / 60);
  return null;
}

export async function importHours({ csv, dryRun = true, defaultProjectId = null, defaultActivityId = null, userId }) {
  const [header, ...rows] = parseCsv(csv);
  if (!header || !rows.length) throw new HttpError(400, 'The file has no rows');
  if (rows.length > MAX_ROWS) throw new HttpError(400, `The file has more than ${MAX_ROWS} rows. Split it and import the parts.`);
  const headings = header.map(plain);
  const at = Object.fromEntries(Object.entries(COLUMNS).map(([field, names]) => [field, names.map(name => headings.indexOf(name)).find(index => index >= 0) ?? -1]));
  if (at.date < 0 || at.hours < 0) throw new HttpError(400, 'The file needs a date column and an hours column');
  if (at.email < 0 && at.name < 0) throw new HttpError(400, 'The file needs an email or a name column');

  const [users, projects, activities] = await Promise.all([User.find({}, 'name email').lean(), Project.find({}, 'name code active').lean(), Activity.find({}, 'name code projectId').lean()]);
  const byEmail = new Map(users.map(user => [user.email.toLowerCase(), user]));
  // A name shared by two people is never guessed.
  const unique = (items, key) => { const map = new Map(); for (const item of items) { const value = plain(item[key]); if (value) map.set(value, map.has(value) ? null : item); } return map; };
  const byName = unique(users, 'name');
  const projectBy = [unique(projects, 'name'), unique(projects, 'code')];
  // Projects limited to a list of people: project id -> the people on it.
  const assignments = new Map((await ProjectAssignment.find({}, 'projectId memberIds').lean()).map(row => [String(row.projectId), new Set((row.memberIds || []).map(String))]));
  const mayUse = (personId, projectId) => { const members = assignments.get(String(projectId)); return !members || members.has(String(personId)); };
  const projectById = new Map(projects.map(project => [String(project._id), project]));
  const activityById = new Map(activities.map(activity => [String(activity._id), activity]));
  const findActivity = (text, projectId) => {
    const matches = activities.filter(activity => [plain(activity.name), plain(activity.code)].includes(plain(text)));
    return matches.find(activity => String(activity.projectId) === String(projectId)) || matches.find(activity => !activity.projectId) || null;
  };

  const problems = new Map(); // message -> { count, rows }
  const problem = (message, line) => { const item = problems.get(message) || { message, count: 0, rows: [] }; item.count += 1; if (item.rows.length < 5) item.rows.push(line); problems.set(message, item); };
  const entries = new Map();
  rows.forEach((cells, index) => {
    const line = index + 2;
    const get = field => (at[field] < 0 ? '' : cells[at[field]] || '');
    const person = byEmail.get(get('email').toLowerCase()) || (get('email') ? null : byName.get(plain(get('name'))));
    if (!person) return problem(`No YDesk account for "${get('email') || get('name')}"`, line);
    if (String(person._id) === String(userId)) return problem('You cannot import your own hours. Ask another administrator', line);
    const date = readDate(get('date'));
    if (!date) return problem(`Date not understood: "${get('date')}"`, line);
    if (date > istToday()) return problem('The date is in the future', line);
    const hours = readHours(get('hours'));
    if (hours === null) return problem(`Hours not understood: "${get('hours')}"`, line);
    if (!hours) return undefined; // an empty day
    const named = plain(get('project'));
    const project = get('project') ? projectBy[0].get(named) || projectBy[1].get(named) : projectById.get(String(defaultProjectId));
    if (!project) {
      if (!get('project')) return problem('No project given', line);
      // unique() keeps null for a name that more than one project has.
      if (projectBy[0].get(named) === null && !projectBy[1].get(named)) return problem(`"${get('project')}" matches more than one project. Use the project code instead`, line);
      return problem(`No project called "${get('project')}"`, line);
    }
    if (project.active === false) return problem(`${project.name}: the project is inactive`, line);
    if (!mayUse(person._id, project._id)) return problem(`${person.name} is not on project ${project.name}`, line);
    let activity = get('activity') ? findActivity(get('activity'), project._id) : null;
    if (get('activity') && !activity) return problem(`No activity called "${get('activity')}" for ${project.name}`, line);
    activity = activity || activityById.get(String(defaultActivityId));
    if (!activity) return problem('No activity given', line);
    if (activity.projectId && String(activity.projectId) !== String(project._id)) return problem(`${activity.name} does not belong to ${project.name}`, line);
    // Several stretches of the same work on one day become one entry, as everywhere else in the timesheet.
    const key = `${person._id} ${date} ${project._id} ${activity._id}`;
    const entry = entries.get(key) || { employeeId: person._id, date, projectId: project._id, activityId: activity._id, taskRef: '', hours: 0, notes: [], lines: [] };
    entry.hours = roundHours(entry.hours + hours);
    if (get('description') && !entry.notes.includes(get('description'))) entry.notes.push(get('description'));
    entry.lines.push(line);
    entries.set(key, entry);
    return undefined;
  });

  const list = [...entries.values()];
  const people = [...new Set(list.map(entry => String(entry.employeeId)))];
  const dates = list.map(entry => entry.date).sort();
  const existing = list.length ? await TimesheetEntry.find({ employeeId: { $in: people }, date: { $gte: dates[0], $lte: dates[dates.length - 1] } }, 'employeeId date projectId activityId taskRef hours').lean() : [];
  const taken = new Set(existing.filter(entry => !entry.taskRef).map(entry => `${entry.employeeId} ${entry.date} ${entry.projectId} ${entry.activityId}`));
  // A week that is waiting for approval or approved stays as it is.
  const locked = new Set(list.length && (await getSettings()).weeklyApproval
    ? (await TimesheetWeek.find({ employeeId: { $in: people }, status: { $in: ['submitted', 'approved'] } }, 'employeeId weekStart').lean()).map(week => `${week.employeeId} ${week.weekStart}`) : []);
  const totals = new Map();
  for (const entry of existing) totals.set(`${entry.employeeId} ${entry.date}`, (totals.get(`${entry.employeeId} ${entry.date}`) || 0) + entry.hours);

  let skipped = 0;
  const ready = [];
  for (const entry of list) {
    const day = `${entry.employeeId} ${entry.date}`;
    if (taken.has(`${day} ${entry.projectId} ${entry.activityId}`)) { skipped += 1; continue; }
    if (locked.has(`${entry.employeeId} ${weekStartOf(entry.date)}`)) { problem('The week is submitted or approved. Return it first', entry.lines[0]); continue; }
    const total = roundHours((totals.get(day) || 0) + entry.hours);
    if (total > MAX_DAY_HOURS) { problem(`More than ${MAX_DAY_HOURS} hours on one day`, entry.lines[0]); continue; }
    totals.set(day, total);
    ready.push({ employeeId: entry.employeeId, date: entry.date, projectId: entry.projectId, activityId: entry.activityId, taskRef: '', hours: entry.hours, description: (entry.notes.join('\n') || 'Imported from Jibble').slice(0, 1000), source: 'import', createdBy: userId, updatedBy: userId });
  }
  let created = ready.length;
  if (!dryRun && ready.length) {
    try { created = (await TimesheetEntry.insertMany(ready, { ordered: false })).length; } catch (error) {
      if (!error.insertedDocs && error.code !== 11000) throw error;
      created = error.insertedDocs?.length || 0; // someone logged the same work at the same moment
      skipped += ready.length - created;
    }
  }
  return {
    employeeIds: [...new Set(ready.map(entry => String(entry.employeeId)))],
    dryRun, rows: rows.length, created, skipped, people: people.length, hours: roundHours(ready.reduce((sum, entry) => sum + entry.hours, 0)),
    from: dates[0] || null, to: dates[dates.length - 1] || null,
    problemRows: [...problems.values()].reduce((sum, item) => sum + item.count, 0), problems: [...problems.values()].sort((a, b) => b.count - a.count).slice(0, 50)
  };
}
