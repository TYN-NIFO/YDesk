import ErrorCode from '../models/ErrorCode.js';
import ErrorEvent from '../models/ErrorEvent.js';
import { isInternalMcpRequest } from '../mcp/internal.js';

// Error codes (BRD 5.8). Every refusal a person sees gets a code and a plain-language message. The wording lives in the
// database so HR can change it; the list below is only the starting set, written into the database on start-up (and never
// over a message HR has already edited).

export const CODE_PATTERN = /^[A-Z]{1,5}-\d{3}$/;
export const PLACEHOLDERS = ['row', 'reason'];

export const DEFAULT_CODES = [
  { code: 'AUTH-001', area: 'Sign-in', title: 'Sign-in refused: email or password not correct', message: 'Email or password is not correct.', whoActs: 'Team member' },
  { code: 'AUTH-002', area: 'Sign-in', title: "The account's role has been removed", message: 'Your role has been removed from YDesk. Please ask HR or an administrator to give you a current role.', whoActs: 'HR' },
  { code: 'AUTH-003', area: 'Sign-in', title: 'A role account tried to raise its own request (retired: one account now holds several roles)', message: 'This account cannot make requests.', whoActs: 'Team member', active: false },
  { code: 'AUTH-004', area: 'Sign-in', title: 'A person opens something their role may not', message: 'You do not have access to this.', whoActs: 'HR if wrong' },
  { code: 'TS-001', area: 'Timesheet', title: 'More than 24 hours in a day', message: 'A day cannot have more than 24 hours.', whoActs: 'Team member' },
  { code: 'TS-002', area: 'Timesheet', title: 'Entry for a future date', message: 'An entry cannot be made for a future date.', whoActs: 'Team member' },
  { code: 'TS-003', area: 'Timesheet', title: 'Project or activity is inactive or unknown', message: 'This project or activity is not available.', whoActs: 'Team member, then HR' },
  { code: 'TS-004', area: 'Timesheet', title: 'The entry was changed elsewhere', message: 'This entry was changed elsewhere. Reload and try again.', whoActs: 'Team member' },
  { code: 'TS-005', area: 'Timesheet', title: 'A row in an uploaded Excel file or the quick-entry sheet is wrong', message: 'Row {row}: {reason}. Nothing was saved.', whoActs: 'Team member' },
  { code: 'TS-006', area: 'Timesheet', title: 'An entry for the same day, project, activity and task already exists', message: 'You already have an entry for this day, project, activity and task.', whoActs: 'Team member' },
  { code: 'TS-007', area: 'Timesheet', title: 'The day is closed for changes (edit window, or the week is waiting for approval or approved)', message: 'This day can no longer be changed.', helpText: 'Ask your approver to return the week, or request a late entry.', whoActs: 'Team member, then Manager' },
  { code: 'LV-001', area: 'Leave', title: 'A request was already decided', message: 'This request has already been decided.', whoActs: 'Manager or HR' },
  { code: 'LV-002', area: 'Leave', title: 'Someone tried to decide their own request', message: 'You cannot decide your own request. Another approver must review it.', whoActs: 'Manager or HR' },
  { code: 'CLM-001', area: 'Claims', title: 'Someone tried to approve or pay their own claim', message: 'You cannot approve or pay your own claim. Another approver must do it.', whoActs: 'Finance manager' },
  { code: 'USR-001', area: 'People', title: 'Onboarding with an email already in use', message: 'An account with this email already exists.', whoActs: 'HR' },
  // The queue codes are for the bot's update queue, which is not built yet. They are listed so HR sees the whole plan.
  { code: 'Q-001', area: 'Queue', title: "The bot's sign-in is refused", message: 'Held for review. Nothing is retried.', whoActs: 'HR or Admin' },
  { code: 'Q-002', area: 'Queue', title: 'Work in a project with no mapping', message: 'Held for review: the project is not mapped.', whoActs: 'HR' },
  { code: 'Q-003', area: 'Queue', title: 'YDesk is slow or down', message: 'Will be tried again later.', whoActs: 'The queue' },
  { code: 'Q-004', area: 'Queue', title: 'All tries used', message: 'Needs review after the last try.', whoActs: 'HR or Admin' }
];

// Which refusal is which code. The first rule that fits wins, so the specific ones come before the general AUTH-004.
// `text` is matched against the response's own wording (error and details); `path` against the route.
const RULES = [
  { code: 'AUTH-001', status: [401], text: /Authentication failed|Invalid credentials/i, path: /\/auth\/token\/?$/ },
  { code: 'AUTH-002', status: [403], text: /Role removed/i },
  { code: 'CLM-001', status: [403], text: /Another (approver|person) must/i },
  { code: 'LV-001', status: [409], text: /already decided/i },
  { code: 'USR-001', status: [400, 409], text: /Email already exists/i },
  { code: 'TS-001', status: [400, 409, 422], text: /more than 24 hours|cannot be more than 24/i },
  { code: 'TS-002', status: [400, 422], text: /Future dates are not allowed|future date/i, path: /\/(timesheets|worklog)/ },
  { code: 'TS-004', status: [404, 409], text: /changed elsewhere|deleted elsewhere/i },
  { code: 'TS-006', status: [409], text: /already have an entry/i },
  { code: 'TS-003', status: [400, 404, 422], text: /Project not found|Activity not found|no longer active|not assigned to you|does not belong to the chosen project/i },
  { code: 'TS-007', status: [400, 403, 409, 422], text: /can only be added or changed for the last|cannot be dated before|waiting for approval|can no longer be changed|window/i, path: /\/(timesheets|worklog)/ },
  { code: 'AUTH-004', status: [403], text: /Insufficient permissions|Access denied|not authorized|do not have access|not allowed/i }
];

let cache = new Map();
let loadedAt = 0;
const REFRESH_MS = 60 * 1000;

const toMap = rows => new Map(rows.map(row => [row.code, row]));
export const defaultMap = () => toMap(DEFAULT_CODES.map(row => ({ active: true, helpText: '', ...row })));

export async function loadErrorCodes() {
  try {
    const rows = await ErrorCode.find().lean();
    // The defaults fill any gap, so a missing database row never leaves a refusal without wording.
    cache = new Map([...defaultMap(), ...toMap(rows)]);
    loadedAt = Date.now();
  } catch (error) {
    console.error('Error codes could not be loaded:', error.message);
    if (!cache.size) cache = defaultMap();
  }
}

// Writes the starting list into the database. Existing rows are never overwritten: HR's wording stays.
export async function seedErrorCodes() {
  // The unique index must exist first, or two start-ups running together could each insert the same code.
  await ErrorCode.init();
  for (const row of DEFAULT_CODES) {
    try {
      await ErrorCode.updateOne({ code: row.code }, { $setOnInsert: { ...row, builtIn: true, active: row.active !== false } }, { upsert: true });
    } catch (error) {
      if (error?.code !== 11000) throw error; // another start-up inserted it a moment ago
    }
  }
  await loadErrorCodes();
}

let seeded = false;
// Used by the admin screens, so the list is complete even before the server's start-up seeding has run (tests, first use).
export async function ensureSeeded() {
  if (!seeded) { await seedErrorCodes(); seeded = true; }
}

const current = () => {
  if (!cache.size) cache = defaultMap();
  if (Date.now() - loadedAt > REFRESH_MS) { loadedAt = Date.now(); loadErrorCodes(); } // refresh in the background
  return cache;
};

export const fillMessage = (template, params = {}) => String(template).replace(/\{(\w+)\}/g, (_, name) => (params[name] === undefined || params[name] === null ? '' : String(params[name]).replace(/[.\s]+$/, '')));

export const lookup = code => current().get(code) || null;

export function classify(status, body, req) {
  const text = `${body?.error || ''} ${body?.details || ''} ${typeof body?.message === 'string' ? body.message : ''}`;
  const path = (req?.originalUrl || '').split('?')[0];
  const rule = RULES.find(entry => entry.status.includes(status) && entry.text.test(text) && (!entry.path || entry.path.test(path)));
  return rule ? rule.code : null;
}

const routeOf = req => (req.originalUrl || '').split('?')[0].replace(/[0-9a-f]{24}/gi, ':id').slice(0, 200);

export async function recordEvent(req, status, code) {
  try {
    await ErrorEvent.create({ code, userId: req.user?._id, status, method: req.method, path: routeOf(req) });
  } catch (error) {
    console.error('Error event not saved:', error.message);
  }
}

// Wraps res.json for /api: a refusal that matches a code gets that code and the managed wording.
export function errorCodeMiddleware(req, res, next) {
  // The assistant tools (MCP) call the API from inside this process and read the raw wording, so they are left alone.
  if (isInternalMcpRequest(req)) return next();
  const send = res.json.bind(res);
  res.json = (body) => {
    try {
      if (res.statusCode >= 400 && body && typeof body === 'object' && !Array.isArray(body)) {
        const code = body.errorCode || classify(res.statusCode, body, req);
        const row = code && lookup(code);
        if (row && row.active !== false) {
          const message = fillMessage(row.message, body.errorParams);
          const { errorParams, ...rest } = body;
          body = { ...rest, errorCode: code, ...(row.helpText ? { help: row.helpText } : {}), ...(rest.error && rest.error !== message && rest.error !== code ? { reason: rest.error } : {}), error: message };
          recordEvent(req, res.statusCode, code);
        }
      }
    } catch (error) {
      console.error('Error code layer failed:', error.message);
    }
    return send(body);
  };
  next();
}

// For call sites that know exactly which code they mean: refuse(res, 422, 'TS-005', { row: 3, reason: '...' }, { rows })
export const refuse = (res, status, code, params, extra = {}) => res.status(status).json({ error: code, errorCode: code, errorParams: params, ...extra });
