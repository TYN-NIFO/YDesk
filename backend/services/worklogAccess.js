import User from '../models/User.js';
import ProjectAssignment from '../models/ProjectAssignment.js';

import { hasRole } from '../lib/roles.js';
import { teamIdsOf } from './teams.js';

const PERSON = 'name email role roles department assignedSupervisor1 assignedSupervisor2 createdAt isActive';
export const TEAM_ROLES = ['manager', 'admin'];
export const COMPANY_ROLES = ['admin'];

// Whose timesheets this person may look at: a manager sees their team (same definition as leave and claims), administrators see everyone (HR does not use the team and insights screens).
const scopeFilter = async (viewer) => {
  if (hasRole(viewer, COMPANY_ROLES)) return {};
  if (hasRole(viewer, 'manager')) return { _id: { $in: await teamIdsOf(viewer) } };
  return null;
};

export async function teamOf(viewer, { includeInactive = false } = {}) {
  const scope = await scopeFilter(viewer);
  if (!scope) return [];
  return User.find({ ...scope, ...(includeInactive ? {} : { isActive: true }) }, PERSON).sort({ name: 1 }).lean();
}

// Nobody decides on their own time, whatever their role.
export async function decidableIds(viewer) {
  return (await teamOf(viewer, { includeInactive: true })).filter(person => String(person._id) !== String(viewer._id)).map(person => person._id);
}

// Projects that are limited to other people.
export async function hiddenProjectIds(userId) {
  return ProjectAssignment.distinct('projectId', { memberIds: { $ne: userId } });
}
export async function mayUseProject(userId, projectId) {
  return !(await ProjectAssignment.exists({ projectId, memberIds: { $ne: userId } }));
}
