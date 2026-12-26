import AuditLog from '../models/AuditLog.js';
import { isCalendarDay } from './timesheetRules.js';

export class HttpError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; }
}

// Wraps a handler: what it returns is sent as JSON, and an HttpError becomes a clear answer.
export const run = (label, handler) => async (req, res) => {
  try {
    const result = await handler(req, res);
    if (!res.headersSent) res.json(result);
  } catch (error) {
    if (error instanceof HttpError) return res.status(error.status).json({ error: error.message, ...error.extra });
    console.error(`${label} failed:`, error.message);
    return res.status(500).json({ error: `Could not complete: ${label.toLowerCase()}` });
  }
};

export const parse = (schema, value) => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues.map(issue => issue.message).join('; '));
  return parsed.data;
};

export const calendarDay = (value, name = 'date') => {
  if (!isCalendarDay(value)) throw new HttpError(400, `${name} must be a valid day (YYYY-MM-DD)`);
  return value;
};

// A calendar month, YYYY-MM.
export const calendarMonth = (value, name = 'month') => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}$/.test(value) || !isCalendarDay(`${value}-01`)) throw new HttpError(400, `${name} must be YYYY-MM`);
  return value;
};

// Never pass work descriptions, plans or blockers in details: they do not belong in the audit trail.
export const audit = async (req, action, resource, resourceId, details = {}) => {
  try {
    await AuditLog.create({ userId: req.user._id, action, resource, resourceId, details, ipAddress: req.ip, userAgent: req.get('user-agent') });
  } catch (error) {
    console.error('Audit log failed:', error.message);
  }
};
