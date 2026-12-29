// QA regression suite (reviewer qa07-api-data): dates and time zones in stored data.
// The organisation works on the India calendar (Asia/Kolkata). Production runs on UTC servers,
// developers on IST machines. These tests pin the clock and the process time zone to check that
// what the API returns does not depend on where the server runs.
import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';

process.env.TZ = 'UTC';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-tests-only-secret-not-for-deployment';
process.env.RATE_LIMIT_MAX_REQUESTS = '2000';
delete process.env.RESEND_API_KEY;
delete process.env.RESEND_FROM;

const { app } = await import('../server.js');
const { generateAccessToken } = await import('../controllers/authController.js');
const { default: User } = await import('../models/User.js');
const { default: Leave } = await import('../models/Leave.js');
const { default: Claim } = await import('../models/Claim.js');
const { validCategories } = await import('../lib/categoryMaster.js');

let database, server, base, employee, executive;

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const makeUser = async (role, name) => {
    const user = new User({ _id: new mongoose.Types.ObjectId(), name, email: `${name}@example.test`, role });
    user.createdBy = user._id;
    user.password = 'TestPassword123!';
    return user.save();
  };
  employee = await makeUser('employee', 'qa07tzemployee');
  executive = await makeUser('hr', 'qa07tzexecutive');
});

after(async () => {
  mock.timers.reset();
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

async function get(path, user) {
  const response = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${generateAccessToken(await User.findById(user._id))}` } });
  return { status: response.status, body: await response.json() };
}

// Leaves exactly as the leave form stores them: the form posts YYYY-MM-DD, createLeave does new Date(value).
async function approvedLeave(day, name) {
  return Leave.create({ leaveId: `leave_qa07_${name}`, employeeId: employee._id, type: 'WFH', startDate: new Date(day), endDate: new Date(day), status: 'approved', reason: `qa07 ${name}`, createdBy: employee._id });
}

async function atClock(iso, tz, fn) {
  process.env.TZ = tz;
  mock.timers.enable({ apis: ['Date'], now: new Date(iso) });
  try { return await fn(); } finally { mock.timers.reset(); process.env.TZ = 'UTC'; }
}

test('"who is on leave today" uses the India day on a UTC server, just after midnight IST', async () => {
  await Leave.deleteMany({});
  await approvedLeave('2026-12-24', 'yesterday');
  await approvedLeave('2026-12-25', 'today');
  // 20:00 UTC on the 24th is 01:30 on the 25th in India.
  const { status, body } = await atClock('2026-12-24T20:00:00Z', 'UTC', () => get('/api/leaves/today', employee));
  assert.equal(status, 200);
  const reasons = body.employees.map(e => e.reason).sort();
  assert.equal(body.date, '2026-12-25', `the response says today is ${body.date}`);
  assert.deepEqual(reasons, ['qa07 today'], `on-leave list at 01:30 IST was ${JSON.stringify(reasons)}`);
});

test('"who is on leave today" shows today\'s leave on a server running in IST (Asia/Kolkata)', async () => {
  await Leave.deleteMany({});
  await approvedLeave('2026-12-24', 'today-ist');
  // Noon in India on the 24th.
  const { status, body } = await atClock('2026-12-24T06:30:00Z', 'Asia/Kolkata', () => get('/api/leaves/today', employee));
  assert.equal(status, 200);
  assert.deepEqual(body.employees.map(e => e.reason), ['qa07 today-ist'], `on-leave list at noon IST was ${JSON.stringify(body.employees.map(e => e.reason))}`);
});

test('"who is on leave today" at midday on a UTC server shows today\'s leave (regression guard)', async () => {
  await Leave.deleteMany({});
  await approvedLeave('2026-12-24', 'midday');
  const { body } = await atClock('2026-12-24T06:30:00Z', 'UTC', () => get('/api/leaves/today', employee));
  assert.deepEqual(body.employees.map(e => e.reason), ['qa07 midday']);
});

test('a claim created at 00:30 IST on 1 January carries the new year in its claim id', async () => {
  const claim = await atClock('2026-12-31T19:00:00Z', 'UTC', () => Claim.create({
    businessUnit: 'General', category: validCategories[0], employeeId: employee._id, createdBy: employee._id,
    lineItems: [{ date: new Date('2026-12-31'), subCategory: 'Supplies', description: 'qa07 new year claim', amount: 1, amountInINR: 1 }],
    grandTotal: 1, netPayable: 1
  }));
  assert.match(claim.claimId, /^claim_2027_/, `claim id ${claim.claimId} uses the server's UTC year`);
});

test('the leave calendar range query is the same whichever time zone the server runs in', async () => {
  await Leave.deleteMany({});
  await approvedLeave('2026-12-31', 'year-end');
  // Asked as the owner: HR sees a private reason only on requests it decides (YD-BUG-010), and this check reads the reason.
  const utc = await atClock('2026-12-24T06:30:00Z', 'UTC', () => get('/api/leaves/by-date-range?startDate=2026-12-31&endDate=2026-12-31', employee));
  const ist = await atClock('2026-12-24T06:30:00Z', 'Asia/Kolkata', () => get('/api/leaves/by-date-range?startDate=2026-12-31&endDate=2026-12-31', employee));
  assert.equal(utc.status, 200);
  assert.deepEqual(utc.body.leaves.map(l => l.reason), ['qa07 year-end']);
  assert.deepEqual(ist.body.leaves.map(l => l.reason), ['qa07 year-end']);
});
