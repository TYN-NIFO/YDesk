// Shared setup for the worklog tests: an isolated in-memory database and one account per role.
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-tests-only-secret-not-for-deployment';
process.env.RATE_LIMIT_MAX_REQUESTS = '5000';
process.env.TIMESHEET_ENABLED = 'true';
process.env.FRONTEND_URL = 'http://localhost:3000';
for (const key of ['TIMESHEET_EDIT_WINDOW_DAYS', 'RESEND_API_KEY', 'RESEND_FROM', 'EMAIL_FROM', 'SENDGRID_API_KEY', 'SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'TIMESHEET_EMAILS_ENABLED', 'TIMESHEET_JOB_TOKEN']) delete process.env[key];

const { app } = await import('../server.js');
const { generateAccessToken } = await import('../controllers/authController.js');
const { default: User } = await import('../models/User.js');
const { default: Project } = await import('../models/Project.js');
const { default: Activity } = await import('../models/Activity.js');
const { default: TimesheetEntry } = await import('../models/TimesheetEntry.js');
const { default: TimesheetSettings } = await import('../models/TimesheetSettings.js');
const rules = await import('../services/timesheetRules.js');
const { weekStartOf } = await import('../services/worklogCalendar.js');

export const today = rules.istToday();
export const ago = days => rules.addDays(today, -days);
export const thisWeek = weekStartOf(today);
export const world = {};
let database;
let server;

export async function start() {
  database = await MongoMemoryServer.create({ instance: { launchTimeout: 60000 } });
  await mongoose.connect(database.getUri());
  await Promise.all(['TimesheetEntry', 'TimesheetWeek', 'LateEntryRequest', 'DailyStatus', 'TimesheetEmail', 'ProjectAssignment', 'TimesheetPreference', 'TimesheetSettings'].map(name => mongoose.model(name).init())); // the unique indexes must exist before the tests rely on them
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  world.base = `http://127.0.0.1:${server.address().port}`;
  const make = async (name, role, extra = {}) => {
    const user = new User({ _id: new mongoose.Types.ObjectId(), name, email: `${name}@example.test`, role, passwordHash: 'not-used', createdAt: new Date(Date.now() - 200 * 86400000), ...extra });
    user.createdBy = user._id;
    return user.save();
  };
  world.boss = await make('boss', 'manager');
  world.otherBoss = await make('otherboss', 'manager');
  world.asha = await make('asha', 'employee', { assignedSupervisor1: world.boss._id, department: 'Engineering' });
  world.ravi = await make('ravi', 'employee', { assignedSupervisor2: world.boss._id, department: 'Design' });
  world.outsider = await make('outsider', 'employee', { assignedSupervisor1: world.otherBoss._id });
  world.finance = await make('finance', 'finance_manager');
  world.exec = await make('exec', 'hr'); // the retired executive role's duties are HR's now
  world.admin = await make('admin', 'admin');
  world.alpha = await Project.create({ name: 'Alpha', code: 'ALP' });
  world.beta = await Project.create({ name: 'Beta', code: 'BET' });
  world.meeting = await Activity.create({ name: 'Meeting', code: 'MTG' });
  world.build = await Activity.create({ name: 'Build', code: 'BLD' });
  // Every day is a working day in the tests, so they pass whatever weekday they run on.
  await TimesheetSettings.create({ key: 'default', workingDays: [0, 1, 2, 3, 4, 5, 6] });
}

export const approvals = on => TimesheetSettings.updateOne({ key: 'default' }, { weeklyApproval: on });

export async function stop() {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
}

export async function call(user, method, path, body, headers = {}) {
  const response = await fetch(`${world.base}${path}`, {
    method, headers: { ...(user ? { Authorization: `Bearer ${generateAccessToken(await User.findById(user._id))}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined
  });
  const type = response.headers.get('content-type') || '';
  return { status: response.status, type, data: type.includes('json') ? await response.json() : await response.arrayBuffer() };
}
export const tokenFor = async user => generateAccessToken(await User.findById(user._id));
// Writes an entry straight to the database, for days the API would refuse.
export const log = (user, date, over = {}) => TimesheetEntry.create({ employeeId: user._id, date, projectId: world.alpha._id, activityId: world.meeting._id, hours: 8, description: 'Secret work text', source: 'web', createdBy: user._id, updatedBy: user._id, ...over });
export const entryBody = (over = {}) => ({ date: today, projectId: String(world.alpha._id), activityId: String(world.meeting._id), hours: 2, description: 'Planning', ...over });
