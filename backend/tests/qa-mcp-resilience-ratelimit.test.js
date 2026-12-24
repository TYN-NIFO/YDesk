// QA regression suite (qa10-mcp-resilience): the API rate limiter and the
// hosted MCP endpoint. Runs with a tiny limit in its own process.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-tests-only-secret-not-for-deployment';
process.env.RATE_LIMIT_MAX_REQUESTS = '12';
delete process.env.RESEND_API_KEY;

const { app } = await import('../server.js');
const { generateAccessToken } = await import('../controllers/authController.js');
const { default: User } = await import('../models/User.js');
const { default: Policy } = await import('../models/Policy.js');
const { validCategories } = await import('../lib/categoryMaster.js');

let database, server, base, employee, token;

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  employee = new User({ _id: new mongoose.Types.ObjectId(), name: 'qa10-rl', email: 'qa10-rl@example.test', role: 'employee' });
  employee.createdBy = employee._id;
  employee.password = 'TestPassword123!';
  await employee.save();
  token = generateAccessToken(employee);
  await Policy.create({ claimCategories: validCategories, requiredDocuments: { default: [] } });
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

const remaining = async () => Number((await fetch(`${base}/api/health`)).headers.get('ratelimit-remaining'));
const rpc = (id, name, args = {}) => fetch(`${base}/mcp`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })
});

test('rate limit: an MCP tool call counts once, not once per internal API call', async () => {
  const start = await remaining();
  for (let i = 0; i < 3; i++) {
    const res = await rpc(i + 1, 'get_claim_stats', { ownOnly: true });
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.match(text, /Total Claims/);
  }
  const end = await remaining();
  // 3 MCP posts + 1 health probe; the 3 loopback /api/claims/stats calls are exempt.
  assert.equal(start - end, 4);
});

test('rate limit: a forged x-mcp-internal header does not skip the limiter', async () => {
  const before = await remaining();
  const res = await fetch(`${base}/api/health`, { headers: { 'x-mcp-internal': 'guess' } });
  assert.equal(Number(res.headers.get('ratelimit-remaining')), before - 1);
});

test('rate limit: once exhausted, the API answers 429 JSON with Retry info and /health stays up', async () => {
  let last;
  for (let i = 0; i < 20; i++) {
    last = await fetch(`${base}/api/health`);
    if (last.status === 429) break;
  }
  assert.equal(last.status, 429);
  const body = await last.json();
  assert.match(body.error, /Too many requests/);
  assert.ok(last.headers.get('ratelimit-reset'));
  const mcp = await rpc(99, 'get_current_user');
  assert.equal(mcp.status, 429);
  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
});
