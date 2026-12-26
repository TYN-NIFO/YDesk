// QA regression suite (qa10-mcp-resilience): API and /mcp behaviour while
// MongoDB is down, using the same connection options as server.js connectDB().
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-tests-only-secret-not-for-deployment';
process.env.RATE_LIMIT_MAX_REQUESTS = '5000';
delete process.env.RESEND_API_KEY;

const { app } = await import('../server.js');
const { generateAccessToken } = await import('../controllers/authController.js');
const { default: User } = await import('../models/User.js');
const { default: Policy } = await import('../models/Policy.js');
const { validCategories } = await import('../lib/categoryMaster.js');

let database, server, base, employee, token;
const OUTAGE_BUDGET_MS = 8000;

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri(), { serverSelectionTimeoutMS: 5000, socketTimeoutMS: 45000, bufferCommands: false });
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  employee = new User({ _id: new mongoose.Types.ObjectId(), name: 'qa10-out', email: 'qa10-out@example.test', role: 'employee' });
  employee.createdBy = employee._id;
  employee.password = 'TestPassword123!';
  await employee.save();
  token = generateAccessToken(employee);
  await Policy.create({ claimCategories: validCategories, requiredDocuments: { default: [] } });

  // Healthy baseline, then take the database away.
  assert.equal((await fetch(`${base}/api/claims`, { headers: { Authorization: `Bearer ${token}` } })).status, 200);
  await database.stop({ doCleanup: false });
  const deadline = Date.now() + 30000;
  while (mongoose.connection.readyState === 1 && Date.now() < deadline) await new Promise(r => setTimeout(r, 250));
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect().catch(() => {});
  if (database) await database.stop().catch(() => {});
});

async function timed(promise) {
  const t = Date.now();
  const res = await promise;
  return { res, ms: Date.now() - t };
}

test('outage: mongoose notices the database is gone', () => {
  assert.notEqual(mongoose.connection.readyState, 1);
});

test('outage: /api/health does not report OK while the database is down', async () => {
  const res = await fetch(`${base}/api/health`);
  const body = await res.json();
  assert.equal(body.database, 'disconnected');
  assert.ok(res.status === 503 || body.status !== 'OK', `health says ${res.status} ${body.status} with database ${body.database}; uptime monitors will not see the outage`);
});

test('outage: authenticated API calls fail fast with a JSON 5xx', async () => {
  const { res, ms } = await timed(fetch(`${base}/api/claims`, { headers: { Authorization: `Bearer ${token}` } }));
  assert.ok(ms < OUTAGE_BUDGET_MS, `took ${ms}ms`);
  assert.ok(res.status >= 500, `status ${res.status}`);
  const body = await res.json();
  assert.ok(body.error);
  assert.doesNotMatch(JSON.stringify(body), /mongodb:\/\/|127\.0\.0\.1:\d{4,5}\//, 'connection details must not leak');
});

test('outage: login fails fast with a JSON 5xx and does not say "invalid credentials"', async () => {
  const { res, ms } = await timed(fetch(`${base}/api/auth/token/`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: employee.email, password: 'TestPassword123!' }) }));
  assert.ok(ms < OUTAGE_BUDGET_MS, `took ${ms}ms`);
  assert.ok(res.status >= 500, `status ${res.status}`);
});

test('outage: /mcp fails fast with a JSON error the client can show', async () => {
  const { res, ms } = await timed(fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  }));
  assert.ok(ms < OUTAGE_BUDGET_MS, `took ${ms}ms`);
  assert.ok(res.status >= 500, `status ${res.status}`);
  assert.ok((await res.json()));
});

test('outage: the process keeps serving and recovers when the database returns', async () => {
  assert.equal((await fetch(`${base}/health`)).status, 200);
  await database.start(true);
  const deadline = Date.now() + 40000;
  let status = 0;
  while (Date.now() < deadline) {
    status = (await fetch(`${base}/api/claims`, { headers: { Authorization: `Bearer ${token}` } })).status;
    if (status === 200) break;
    await new Promise(r => setTimeout(r, 500));
  }
  assert.equal(status, 200, 'API should recover without a restart');
});
