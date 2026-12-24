// QA regression suite (qa05-auth-security): rate limiting. Runs in its own process with a
// small global limit so the limiter state does not affect other suites.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'qa05-isolated-ratelimit-secret';
process.env.RATE_LIMIT_MAX_REQUESTS = '40';
process.env.RATE_LIMIT_WINDOW_MS = '900000';
for (const key of ['RESEND_API_KEY', 'SENDGRID_API_KEY', 'SMTP_HOST']) delete process.env[key];

const { app } = await import('../server.js');
const { default: User } = await import('../models/User.js');
let database, server, base, victim;

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  victim = new User({ _id: new mongoose.Types.ObjectId(), name: 'qa05 victim', email: 'qa05-victim@company.test', role: 'admin' });
  victim.createdBy = victim._id; victim.password = 'QaFixturePassword123!';
  await victim.save();
});
after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

const attempt = (password, headers = {}) => fetch(`${base}/api/auth/token/`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ email: victim.email, password }) });

test('password login has its own brute-force limit (like the MCP sign-in form: 20 per 15 minutes)', async () => {
  // The MCP OAuth sign-in (backend/mcp/oauth.js signInLimiter) stops at 20 attempts; the web login should be no weaker.
  let firstLimited = null;
  for (let i = 1; i <= 25; i++) {
    const res = await attempt(`wrong-${i}`);
    if (res.status === 429) { firstLimited = i; break; }
    assert.equal(res.status, 401);
  }
  assert.ok(firstLimited !== null && firstLimited <= 21, `25 wrong passwords in a row were all accepted for checking (first 429 at ${firstLimited})`);
});

test('the global API limiter answers 429 with a JSON body and standard RateLimit headers', async () => {
  let limited;
  for (let i = 0; i < 60; i++) {
    const res = await fetch(`${base}/api/health`);
    if (res.status === 429) { limited = res; break; }
  }
  assert.ok(limited, 'no 429 within 60 requests while the limit is 40');
  const body = await limited.json();
  assert.equal(body.success, false);
  assert.match(body.error, /Too many requests/);
  assert.ok(limited.headers.get('ratelimit-limit'));
  assert.equal(limited.headers.get('x-ratelimit-limit'), null, 'legacy headers disabled');
});

test('the limiter cannot be bypassed by sending the internal MCP header with a guessed value', async () => {
  const res = await fetch(`${base}/api/health`, { headers: { 'x-mcp-internal': 'guess' } });
  assert.equal(res.status, 429);
});

test('behind one proxy, a client-supplied leading X-Forwarded-For entry does not change the rate-limit key', async () => {
  // Production sits behind one proxy (trust proxy = 1) that appends the real client address last.
  const proxied = spoof => fetch(`${base}/api/health`, { headers: { 'X-Forwarded-For': `${spoof}, 198.51.100.9` } });
  let limited = false;
  for (let i = 0; i < 60 && !limited; i++) limited = (await proxied(`203.0.113.${i}`)).status === 429;
  assert.ok(limited, 'proxied client was never limited');
  assert.equal((await proxied('192.0.2.200')).status, 429, 'changing the spoofed leading entry reset the limit');
});
