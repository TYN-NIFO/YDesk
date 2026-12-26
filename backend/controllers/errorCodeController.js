import mongoose from 'mongoose';
import { z } from 'zod';
import ErrorCode from '../models/ErrorCode.js';
import ErrorEvent from '../models/ErrorEvent.js';
import User from '../models/User.js';
import AuditLog from '../models/AuditLog.js';
import { CODE_PATTERN, PLACEHOLDERS, ensureSeeded, loadErrorCodes } from '../services/errorCodes.js';

// HR and admin manage the error codes (BRD 5.8). Messages are plain language and never carry work descriptions: the only
// variable parts are the placeholders below, filled by the system.

const fail = (res, status, error) => res.status(status).json({ error });
const text = (max, min = 0) => z.string().trim().min(min).max(max);
const placeholdersOk = message => [...message.matchAll(/\{(\w+)\}/g)].every(([, name]) => PLACEHOLDERS.includes(name));
const message = text(300, 3).refine(placeholdersOk, `Only these placeholders are allowed: ${PLACEHOLDERS.map(name => `{${name}}`).join(', ')}`);

const createSchema = z.object({
  code: z.string().trim().toUpperCase().regex(CODE_PATTERN, 'A code looks like TS-001: up to five letters, a dash and three digits'),
  area: text(40, 2),
  title: text(200, 3),
  message,
  helpText: text(600).optional(),
  whoActs: text(100).optional()
}).strict();
// A code keeps its meaning, so its name, area and "when it happens" cannot be changed.
const updateSchema = z.object({ message: message.optional(), helpText: text(600).optional(), whoActs: text(100).optional(), active: z.boolean().optional() }).strict();

const audit = async (req, action, code, details) => {
  try {
    await AuditLog.create({ userId: req.user._id, action, resource: 'ERROR_CODE', details: { code, ...details }, ipAddress: req.ip, userAgent: req.get('user-agent') });
  } catch (error) {
    console.error('Audit log failed:', error.message);
  }
};

const since = days => new Date(Date.now() - days * 24 * 60 * 60 * 1000);

export const listCodes = async (req, res) => {
  try {
    await ensureSeeded();
    const filter = {};
    if (req.query.area) filter.area = String(req.query.area);
    if (req.query.active === 'true' || req.query.active === 'false') filter.active = req.query.active === 'true';
    const [codes, counts] = await Promise.all([
      ErrorCode.find(filter).sort({ code: 1 }).lean(),
      ErrorEvent.aggregate([{ $match: { createdAt: { $gte: since(7) } } }, { $group: { _id: '$code', count: { $sum: 1 } } }])
    ]);
    const byCode = new Map(counts.map(row => [row._id, row.count]));
    const search = String(req.query.q || '').trim().toLowerCase();
    const items = codes
      .filter(row => !search || `${row.code} ${row.title} ${row.message}`.toLowerCase().includes(search))
      .map(row => ({ ...row, last7Days: byCode.get(row.code) || 0 }));
    res.json({ items, areas: [...new Set(codes.map(row => row.area))].sort(), placeholders: PLACEHOLDERS });
  } catch (error) {
    console.error('List error codes failed:', error.message);
    fail(res, 500, 'Failed to fetch the error codes');
  }
};

export const createCode = async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, parsed.error.issues.map(issue => issue.message).join('; '));
  try {
    await ensureSeeded();
    if (await ErrorCode.exists({ code: parsed.data.code })) return fail(res, 409, 'That code already exists');
    const created = await ErrorCode.create({ ...parsed.data, updatedBy: req.user._id });
    await loadErrorCodes();
    await audit(req, 'CREATE_ERROR_CODE', created.code, { area: created.area });
    res.status(201).json({ item: created });
  } catch (error) {
    console.error('Create error code failed:', error.message);
    fail(res, 500, 'Failed to add the error code');
  }
};

export const updateCode = async (req, res) => {
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, parsed.error.issues.map(issue => issue.message).join('; '));
  if (!Object.keys(parsed.data).length) return fail(res, 400, 'Nothing to update');
  try {
    await ensureSeeded();
    const before = await ErrorCode.findOne({ code: String(req.params.code).toUpperCase() });
    if (!before) return fail(res, 404, 'Error code not found');
    const changed = Object.keys(parsed.data).filter(key => before[key] !== parsed.data[key]);
    Object.assign(before, parsed.data, { updatedBy: req.user._id });
    await before.save();
    await loadErrorCodes();
    // The wording is recorded as changed, not copied: the trail shows who changed what and when.
    await audit(req, parsed.data.active === false && changed.includes('active') ? 'RETIRE_ERROR_CODE' : 'UPDATE_ERROR_CODE', before.code, { changed });
    res.json({ item: before });
  } catch (error) {
    console.error('Update error code failed:', error.message);
    fail(res, 500, 'Failed to update the error code');
  }
};

export const listEvents = async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const filter = {};
    if (req.query.code) filter.code = String(req.query.code).toUpperCase();
    if (req.query.userId) {
      if (!mongoose.isValidObjectId(req.query.userId)) return fail(res, 400, 'Invalid person');
      filter.userId = req.query.userId;
    }
    // Free-text person search: by name or email.
    const person = String(req.query.person || '').trim();
    if (person) {
      const escaped = person.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const users = await User.find({ $or: [{ name: new RegExp(escaped, 'i') }, { email: new RegExp(escaped, 'i') }] }, '_id').limit(200).lean();
      filter.userId = { $in: users.map(user => user._id) };
    }
    const dayStart = value => (/^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00+05:30`) : null);
    const from = req.query.from ? dayStart(String(req.query.from)) : null;
    const to = req.query.to ? dayStart(String(req.query.to)) : null;
    if ((req.query.from && !from) || (req.query.to && !to)) return fail(res, 400, 'Dates must be written YYYY-MM-DD');
    if (from || to) filter.createdAt = { ...(from ? { $gte: from } : {}), ...(to ? { $lt: new Date(to.getTime() + 24 * 60 * 60 * 1000) } : {}) };
    const [items, total] = await Promise.all([
      ErrorEvent.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).populate('userId', 'name email').lean(),
      ErrorEvent.countDocuments(filter)
    ]);
    res.json({ items: items.map(({ userId, ...event }) => ({ ...event, person: userId ? { _id: userId._id, name: userId.name, email: userId.email } : null })), pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) } });
  } catch (error) {
    console.error('List error events failed:', error.message);
    fail(res, 500, 'Failed to fetch the errors');
  }
};

// How many errors each code caused each week (Monday to Sunday, India time), for the last N weeks.
export const weeklyCounts = async (req, res) => {
  try {
    const weeks = Math.min(26, Math.max(1, parseInt(req.query.weeks, 10) || 8));
    const rows = await ErrorEvent.aggregate([
      { $match: { createdAt: { $gte: since(weeks * 7 + 7) } } },
      { $group: { _id: { code: '$code', week: { $dateTrunc: { date: '$createdAt', unit: 'week', startOfWeek: 'monday', timezone: 'Asia/Kolkata' } } }, count: { $sum: 1 } } },
      { $sort: { '_id.week': -1, count: -1 } }
    ]);
    const toDay = date => new Date(date.getTime() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const items = rows.map(row => ({ code: row._id.code, weekStart: toDay(row._id.week), count: row.count }));
    const starts = [...new Set(items.map(item => item.weekStart))].sort().reverse().slice(0, weeks);
    res.json({ weeks: starts, items: items.filter(item => starts.includes(item.weekStart)) });
  } catch (error) {
    console.error('Weekly error counts failed:', error.message);
    fail(res, 500, 'Failed to build the weekly counts');
  }
};
