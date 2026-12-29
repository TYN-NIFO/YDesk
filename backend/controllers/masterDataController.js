import mongoose from 'mongoose';
import { z } from 'zod';
import Client from '../models/Client.js';
import Project from '../models/Project.js';
import Activity from '../models/Activity.js';
import AuditLog from '../models/AuditLog.js';
import { hiddenProjectIds } from '../services/worklogAccess.js';
import User from '../models/User.js';
import ProjectAssignment from '../models/ProjectAssignment.js';
import { hasRole } from '../lib/roles.js';

// Clients, projects and activities: the lists that timesheet entries are booked against.
// Everyone signed in can read the active ones; HR and administrators change them.
// Nothing is ever deleted: an item is deactivated and stays on old entries (BRD FR-03).

const MAX_PAGE_SIZE = 1000; // the screens load whole lists, so keep the number of requests low
const objectId = z.string().refine(value => mongoose.isValidObjectId(value), 'Invalid id');
const name = z.string().trim().min(1, 'Name is required').max(120);
// The code is optional. An empty code is stored as "no code" and never clashes with another.
const code = z.string().trim().max(40).nullable().optional();
const normalizeCode = data => { if ('code' in data) data.code = data.code ? data.code : null; return data; };
const optionalRef = objectId.nullable().optional();

const schemas = {
  client: z.object({ name, code, active: z.boolean().optional() }).strict(),
  project: z.object({
    name, code, active: z.boolean().optional(),
    clientId: optionalRef,
    managerId: optionalRef,
    memberIds: z.array(objectId).max(300).optional(),
    openProjectId: z.string().trim().max(40).nullable().optional()
  }).strict(),
  activity: z.object({ name, code, active: z.boolean().optional(), projectId: optionalRef }).strict()
};

const SEE_ALL_PROJECTS = ['admin', 'finance_manager', 'manager', 'hr'];

const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const fail = (res, status, error) => res.status(status).json({ error });

const audit = async (req, action, resource, document, details = {}) => {
  try {
    await AuditLog.create({
      userId: req.user._id, action, resource, resourceId: document._id,
      details: { name: document.name, code: document.code, ...details },
      ipAddress: req.ip, userAgent: req.get('user-agent')
    });
  } catch (error) {
    console.error('Audit log failed:', error.message);
  }
};

// Checks that the client or project an item points to exists.
// `current` is the saved item when editing: a manager who is already on the project may stay even if they were deactivated since.
const checkReferences = async (kind, data, current = null) => {
  if (kind === 'project' && data.clientId && !(await Client.exists({ _id: data.clientId }))) return 'Client not found';
  // A project manager is a manager. One who was valid before may stay even if they were deactivated or changed role since.
  if (kind === 'project' && data.managerId && String(current?.managerId || '') !== String(data.managerId)
    && !(await User.exists({ _id: data.managerId, isActive: true, roles: 'manager' }))) return 'The project manager must be an active manager';
  // Team members are employees. Anyone already on the project may stay.
  if (kind === 'project' && data.memberIds) {
    const had = new Set((current?.memberIds || []).map(String));
    const added = [...new Set(data.memberIds.map(String))].filter(id => !had.has(id));
    if (added.length && await User.countDocuments({ _id: { $in: added }, isActive: true, roles: 'employee' }) !== added.length) return 'Team members must be active employees';
  }
  if (kind === 'activity' && data.projectId && !(await Project.exists({ _id: data.projectId }))) return 'Project not found';
  return null;
};

// A project's team is also the list of people who may book time on it, so there is one list to keep (the Groups screen).
// The project manager can always book on it. A project with nobody on its team stays open to everyone.
const syncAccess = async (project, userId) => {
  const members = (project.memberIds || []).map(String);
  if (!members.length) { await ProjectAssignment.deleteOne({ projectId: project._id }); return; }
  const everyone = [...new Set([...members, ...(project.managerId ? [String(project.managerId)] : [])])];
  await ProjectAssignment.updateOne({ projectId: project._id }, { $set: { memberIds: everyone, updatedBy: userId } }, { upsert: true });
};

// Two projects of the same client (or both without a client) may not share a name, whatever the case.
const duplicateProjectName = async (name, clientId, exceptId = null) => {
  const clash = await Project.exists({
    name: new RegExp(`^${escapeRegex(name.trim())}$`, 'i'), clientId: clientId || null,
    ...(exceptId ? { _id: { $ne: exceptId } } : {})
  });
  return clash ? `A project called "${name.trim()}" already exists for this client` : null;
};

const duplicateMessage = (error) => {
  if (error?.code !== 11000) return null;
  return 'openProjectId' in (error.keyPattern || {}) ? 'That OpenProject project is already linked to another YDesk project' : 'That code is already in use';
};

const makeHandlers = (kind, Model, label) => {
  const upper = kind.toUpperCase();

  const list = async (req, res) => {
    try {
      const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), MAX_PAGE_SIZE);
      const filter = {};
      // Inactive items are only for HR and administrators (to manage them); everyone else sees what can be picked.
      const includeInactive = req.query.includeInactive === 'true' && hasRole(req.user, 'admin', 'hr');
      if (!includeInactive) filter.active = true;
      if (kind === 'project' && req.query.clientId && mongoose.isValidObjectId(req.query.clientId)) filter.clientId = req.query.clientId;
      // mine=true leaves out projects that are limited to other people (for the timesheet picker). People who only
      // log their own time always get that view; managers, HR, finance and administrators see every project
      // (the projects screen and the reports need them all) unless they ask for mine=true.
      if (kind === 'project' && (req.query.mine === 'true' || !hasRole(req.user, SEE_ALL_PROJECTS))) filter._id = { $nin: await hiddenProjectIds(req.user._id) };
      if (kind === 'activity' && req.query.projectId && mongoose.isValidObjectId(req.query.projectId)) {
        // Activities for a project = its own plus the shared ones.
        filter.$or = [{ projectId: req.query.projectId }, { projectId: null }];
      }
      if (typeof req.query.q === 'string' && req.query.q.trim()) {
        const pattern = new RegExp(escapeRegex(req.query.q.trim().slice(0, 60)), 'i');
        const search = [{ name: pattern }, { code: pattern }];
        if (filter.$or) { filter.$and = [{ $or: filter.$or }, { $or: search }]; delete filter.$or; } else filter.$or = search;
      }
      const [items, total] = await Promise.all([
        Model.find(filter).sort({ name: 1 }).skip((page - 1) * limit).limit(limit).lean(),
        Model.countDocuments(filter)
      ]);
      // A project shows who manages it, so lists and screens need no second lookup.
      if (kind === 'project') {
        const managers = await User.find({ _id: { $in: items.map(item => item.managerId).filter(Boolean) } }).select('name').lean();
        const managerName = new Map(managers.map(manager => [String(manager._id), manager.name]));
        for (const item of items) item.manager = item.managerId ? { _id: item.managerId, name: managerName.get(String(item.managerId)) || null } : null;
        const memberIds = [...new Set(items.flatMap(item => (item.memberIds || []).map(String)))];
        const people = memberIds.length ? await User.find({ _id: { $in: memberIds } }).select('name').lean() : [];
        const personName = new Map(people.map(person => [String(person._id), person.name]));
        for (const item of items) item.members = (item.memberIds || []).map(id => ({ _id: id, name: personName.get(String(id)) || null }));
      }
      res.json({ items, total, page, limit });
    } catch (error) {
      console.error(`List ${label}s failed:`, error);
      fail(res, 500, `Failed to fetch ${label}s`);
    }
  };

  const create = async (req, res) => {
    const parsed = schemas[kind].safeParse(req.body);
    if (!parsed.success) return fail(res, 400, parsed.error.issues.map(issue => issue.message).join('; '));
    try {
      const data = normalizeCode(parsed.data);
      if (data.memberIds) data.memberIds = [...new Set(data.memberIds)];
      if (data.openProjectId === '') data.openProjectId = null;
      const referenceError = await checkReferences(kind, data);
      if (referenceError) return fail(res, 400, referenceError);
      const sameName = kind === 'project' ? await duplicateProjectName(data.name, data.clientId) : null;
      if (sameName) return fail(res, 409, sameName);
      const document = await Model.create(data);
      if (kind === 'project' && data.memberIds?.length) await syncAccess(document, req.user._id);
      await audit(req, `CREATE_${upper}`, upper, document, { ...(data.managerId ? { managerId: data.managerId } : {}), ...(data.memberIds ? { members: data.memberIds.length } : {}) });
      res.status(201).json(document);
    } catch (error) {
      const duplicate = duplicateMessage(error);
      if (duplicate) return fail(res, 409, duplicate);
      console.error(`Create ${label} failed:`, error);
      fail(res, 500, `Failed to create ${label}`);
    }
  };

  const update = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return fail(res, 400, 'Invalid id');
    const parsed = schemas[kind].partial().safeParse(req.body);
    if (!parsed.success) return fail(res, 400, parsed.error.issues.map(issue => issue.message).join('; '));
    if (!Object.keys(parsed.data).length) return fail(res, 400, 'Nothing to update');
    try {
      const current = kind === 'project' ? await Model.findById(req.params.id).select('name clientId managerId memberIds').lean() : null;
      const referenceError = await checkReferences(kind, parsed.data, current);
      if (referenceError) return fail(res, 400, referenceError);
      if (current && ('name' in parsed.data || 'clientId' in parsed.data)) {
        const sameName = await duplicateProjectName(parsed.data.name ?? current.name, 'clientId' in parsed.data ? parsed.data.clientId : current.clientId, current._id);
        if (sameName) return fail(res, 409, sameName);
      }
      const changes = normalizeCode({ ...parsed.data });
      if (changes.memberIds) changes.memberIds = [...new Set(changes.memberIds)];
      if (changes.openProjectId === '') changes.openProjectId = null;
      const document = await Model.findByIdAndUpdate(req.params.id, { $set: changes }, { new: true, runValidators: true });
      if (!document) return fail(res, 404, `${label[0].toUpperCase()}${label.slice(1)} not found`);
      if (kind === 'project' && changes.memberIds) await syncAccess(document, req.user._id);
      await audit(req, typeof changes.active === 'boolean' && Object.keys(changes).length === 1 ? (changes.active ? `ACTIVATE_${upper}` : `DEACTIVATE_${upper}`) : `UPDATE_${upper}`, upper, document, { changed: Object.keys(changes), ...('managerId' in changes ? { managerId: changes.managerId } : {}), ...('memberIds' in changes ? { members: changes.memberIds.length } : {}) });
      res.json(document);
    } catch (error) {
      const duplicate = duplicateMessage(error);
      if (duplicate) return fail(res, 409, duplicate);
      console.error(`Update ${label} failed:`, error);
      fail(res, 500, `Failed to update ${label}`);
    }
  };

  return { list, create, update };
};

export const clientHandlers = makeHandlers('client', Client, 'client');
export const projectHandlers = makeHandlers('project', Project, 'project');
export const activityHandlers = makeHandlers('activity', Activity, 'activity');
