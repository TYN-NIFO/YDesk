import User from '../models/User.js';
import ProjectAssignment from '../models/ProjectAssignment.js';

const PERSON = 'name email role department assignedSupervisor1 assignedSupervisor2 createdAt isActive';
export const TEAM_ROLES = ['supervisor', 'executive', 'admin'];
export const COMPANY_ROLES = ['executive', 'admin'];

// Whose timesheets this person may look at: a supervisor sees assigned employees, executives and administrators see everyone.
const scopeFilter = (viewer) => {
  if (COMPANY_ROLES.includes(viewer.role)) return {};
  if (viewer.role === 'supervisor') return { $or: [{ assignedSupervisor1: viewer._id }, { assignedSupervisor2: viewer._id }] };
  return null;
};

export async function teamOf(viewer, { includeInactive = false } = {}) {
  const scope = scopeFilter(viewer);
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
