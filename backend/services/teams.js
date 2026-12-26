import User from '../models/User.js';
import Project from '../models/Project.js';

// Who is on a manager's team. A manager is a project manager, so their team is the employees who work on
// the projects they manage. Employees assigned to them on the user record (assignedSupervisor1/2) stay on the team too,
// so nothing that already worked is lost.
export const teamIdsOf = async (manager) => {
  const projects = await Project.find({ managerId: manager._id, active: true }).select('memberIds').lean();
  const fromProjects = projects.flatMap(project => project.memberIds || []);
  const assigned = (await User.find({ $or: [{ assignedSupervisor1: manager._id }, { assignedSupervisor2: manager._id }] }).select('_id').lean()).map(person => person._id);
  const unique = new Map([...fromProjects, ...assigned].map(id => [String(id), id]));
  unique.delete(String(manager._id)); // nobody is on their own team
  return [...unique.values()];
};

// Employees nobody supervises: not assigned to a manager and not on any project that has a manager.
// An admin covers these so their requests never wait for ever.
// A person on a project they manage themselves is not covered by it: nobody else approves for them.
export const unassignedIds = async () => {
  const managed = await Project.find({ managerId: { $ne: null }, active: true }).select('managerId memberIds').lean();
  const covered = new Set(managed.flatMap(project => (project.memberIds || []).map(String).filter(id => id !== String(project.managerId))));
  const people = await User.find({ assignedSupervisor1: { $in: [null] }, assignedSupervisor2: { $in: [null] } }).select('_id').lean();
  return people.map(person => person._id).filter(id => !covered.has(String(id)));
};
