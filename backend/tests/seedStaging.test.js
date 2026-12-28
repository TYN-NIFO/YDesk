// The staging seed must refuse anything that could be the live database.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';

const script = fileURLToPath(new URL('../scripts/seed-staging.js', import.meta.url));
const password = 'staging-test-password';
let server;
const uri = name => server.getUri(name);
// Runs the script without blocking this process: the test database's log pipe must keep draining.
const run = (env, args = []) => new Promise(resolve => {
  const child = spawn(process.execPath, [script, ...args], { env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, NODE_ENV: 'test', ...env } });
  let text = '';
  child.stdout.on('data', chunk => { text += chunk; });
  child.stderr.on('data', chunk => { text += chunk; });
  const timer = setTimeout(() => child.kill(), 120000);
  child.on('close', code => { clearTimeout(timer); resolve({ code, text }); });
});
const staging = (name, extra = {}) => ({ STAGING: 'true', MONGODB_URI: uri(name), STAGING_SEED_PASSWORD: password, ...extra });

before(async () => { server = await MongoMemoryServer.create(); });
after(async () => { await mongoose.disconnect(); await server.stop(); });

test('refuses without STAGING=true, a database address or a long password', async () => {
  assert.match((await run({ MONGODB_URI: uri('ydesk-staging'), STAGING_SEED_PASSWORD: password })).text, /STAGING=true/);
  assert.match((await run({ STAGING: 'true', STAGING_SEED_PASSWORD: password })).text, /MONGODB_URI/);
  assert.match((await run(staging('ydesk-staging', { STAGING_SEED_PASSWORD: 'short' }))).text, /12 characters/);
});

test('refuses a database whose name does not say staging, including MongoDB\'s default "test"', async () => {
  for (const name of ['ydesk', 'test']) {
    const result = await run(staging(name));
    assert.equal(result.code, 1);
    assert.match(result.text, /must contain "staging"/);
  }
});

test('refuses a database holding a real account, even with --reset', async () => {
  const connection = await mongoose.createConnection(uri('real-staging')).asPromise();
  await connection.collection('users').insertOne({ email: 'someone@company.com' });
  const result = await run(staging('real-staging'), ['--reset']);
  assert.equal(result.code, 1);
  assert.match(result.text, /not @example\.test/);
  assert.equal(await connection.collection('users').countDocuments(), 1);
  await connection.close();
});

test('seeds a staging database, refuses a second run, and starts fresh with --reset', async () => {
  const first = await run(staging('ydesk-staging'));
  assert.equal(first.code, 0, first.text);
  assert.match(first.text, /Staging ready in ydesk-staging/);
  const connection = await mongoose.createConnection(uri('ydesk-staging')).asPromise();
  const users = await connection.collection('users').find().toArray();
  assert.ok(users.length >= 10);
  assert.ok(users.every(user => user.email.endsWith('@example.test')));
  for (const role of ['employee', 'manager', 'hr', 'admin', 'finance_manager']) assert.ok(users.some(user => user.roles?.includes(role)), role);
  const entries = await connection.collection('timesheetentries').countDocuments();
  assert.ok(entries > 100);

  const again = await run(staging('ydesk-staging'));
  assert.equal(again.code, 1);
  assert.match(again.text, /already has test data/);

  const fresh = await run(staging('ydesk-staging'), ['--reset']);
  assert.equal(fresh.code, 0, fresh.text);
  assert.equal(await connection.collection('users').countDocuments(), users.length);
  await connection.close();
});
