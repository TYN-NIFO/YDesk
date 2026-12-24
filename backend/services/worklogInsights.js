// Totals behind the timesheet summaries.
import TimesheetEntry from '../models/TimesheetEntry.js';
import Project from '../models/Project.js';
import { roundHours } from './timesheetRules.js';

export async function hoursByProject(match) {
  const rows = await TimesheetEntry.aggregate([{ $match: match }, { $group: { _id: '$projectId', hours: { $sum: '$hours' }, people: { $addToSet: '$employeeId' } } }, { $sort: { hours: -1 } }]);
  const projects = new Map((await Project.find({ _id: { $in: rows.map(row => row._id) } }, 'name code clientId').lean()).map(project => [String(project._id), project]));
  return rows.map(row => ({ projectId: row._id, name: projects.get(String(row._id))?.name || 'Unknown project', clientId: projects.get(String(row._id))?.clientId || null, hours: roundHours(row.hours), people: row.people.length }));
}
