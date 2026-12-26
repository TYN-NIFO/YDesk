// QA regression suite (qa10-mcp-resilience): the standalone stdio MCP server in
// mcp-server/ (index.js, client.js, tools/*.js) driven against an in-process API.
import { register } from 'node:module';
register(new URL('./qa-mcp-resilience-resolve-hook.mjs', import.meta.url));

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-tests-only-secret-not-for-deployment';
process.env.AWS_S3_BUCKET_NAME = 'test-receipts';
process.env.AWS_REGION = 'us-east-1';
process.env.RATE_LIMIT_MAX_REQUESTS = '5000';
delete process.env.RESEND_API_KEY;
delete process.env.RESEND_FROM;
delete process.env.AUTH_TOKEN;
delete process.env.API_BASE_URL;

const here = path.dirname(fileURLToPath(import.meta.url));
const mcpDir = path.resolve(here, '../../mcp-server');

const { app } = await import('../server.js');
const { default: User } = await import('../models/User.js');
const { default: Claim } = await import('../models/Claim.js');
const { default: Policy } = await import('../models/Policy.js');
const { default: storage } = await import('../services/storage.js');
const { validCategories } = await import('../lib/categoryMaster.js');
const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
const { ClaimApiClient } = await import('../../mcp-server/client.js');
const { registerAuthTools } = await import('../../mcp-server/tools/authTools.js');
const { registerPolicyTools } = await import('../../mcp-server/tools/policyTools.js');
const { registerClaimTools } = await import('../../mcp-server/tools/claimTools.js');

const PASSWORD = 'TestPassword123!';
let database, server, base, employee, other, finance, admin, supervisor, executive;
const saved = [];

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const makeUser = async (role, name, extra = {}) => {
    const user = new User({ _id: new mongoose.Types.ObjectId(), name, email: `${name}@example.test`, role, ...extra });
    user.createdBy = user._id;
    user.password = PASSWORD;
    return user.save();
  };
  supervisor = await makeUser('manager', 'qa10-sup');
  employee = await makeUser('employee', 'qa10-emp', { assignedSupervisor1: supervisor._id });
  other = await makeUser('employee', 'qa10-oth');
  finance = await makeUser('finance_manager', 'qa10-fin');
  admin = await makeUser('admin', 'qa10-adm');
  executive = await makeUser('hr', 'qa10-exe');
  await Policy.create({ claimCategories: validCategories, requiredDocuments: { default: [] } });
  storage.save = async file => {
    saved.push(file.originalname);
    return { fileId: file.originalname, storageKey: `k-${saved.length}`, name: file.originalname, size: file.size, mime: file.mimetype, url: 'https://x.example/k' };
  };
  storage.remove = async () => {};
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

async function session(baseUrl = base) {
  const api = new ClaimApiClient(baseUrl);
  const mcp = new McpServer({ name: 'qa10', version: '1.0.0' });
  registerAuthTools(mcp, api);
  registerPolicyTools(mcp, api);
  registerClaimTools(mcp, api);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await mcp.connect(serverSide);
  const client = new Client({ name: 'qa10-client', version: '1.0.0' });
  await client.connect(clientSide);
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: !!r.isError, text: r.content.map(c => c.text).join('\n') };
  };
  const login = user => call('login', { email: user.email, password: PASSWORD });
  return { api, client, call, login, close: () => client.close() };
}

const line = (extra = {}) => ({ date: '2026-03-02', subCategory: 'Supplies', description: 'qa10 standalone supplies line', amount: 120, ...extra });
async function dbClaim(user = employee, status = 'submitted', extra = {}) {
  return Claim.create({
    businessUnit: 'General', category: validCategories[0], employeeId: user._id, createdBy: user._id,
    lineItems: [{ ...line(), currency: 'INR', amountInINR: 120, gstTotal: 0, attachments: [] }], grandTotal: 120, netPayable: 120, status, ...extra
  });
}

// ---------------------------------------------------------------- session tools

test('standalone: lists the documented tools', async () => {
  const s = await session();
  const { tools } = await s.client.listTools();
  assert.deepEqual(tools.map(t => t.name).sort(), ['finance_review_claim', 'get_claim_details', 'get_claim_stats', 'get_company_policy', 'get_current_user', 'list_all_claims', 'list_my_claims', 'login', 'logout', 'settle_claim_payment', 'submit_claim']);
  await s.close();
});

test('standalone: every data tool refuses to run before login', async () => {
  const s = await session();
  for (const [name, args] of [['submit_claim', { category: 'x', lineItems: [line()] }], ['list_my_claims', {}], ['get_claim_details', { claimId: 'x' }], ['finance_review_claim', { claimId: 'x', action: 'approve' }], ['settle_claim_payment', { claimId: 'x' }], ['list_all_claims', {}], ['get_claim_stats', {}], ['get_company_policy', {}]]) {
    const r = await s.call(name, args);
    assert.equal(r.isError, true, name);
    assert.match(r.text, /log in|login|Authentication required/i, name);
  }
  const who = await s.call('get_current_user');
  assert.match(who.text, /not logged in/);
  await s.close();
});

test('standalone: login, get_current_user and logout', async () => {
  const s = await session();
  const r = await s.login(finance);
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /Role: FINANCE_MANAGER/);
  assert.match((await s.call('get_current_user')).text, /qa10-fin@example\.test/);
  await s.call('logout');
  assert.equal(s.api.isAuthenticated, false);
  assert.equal((await s.call('list_my_claims')).isError, true);
  await s.close();
});

test('standalone: a wrong password is a readable tool error and leaves no session', async () => {
  const s = await session();
  const r = await s.call('login', { email: employee.email, password: 'wrong-password' });
  assert.equal(r.isError, true);
  assert.match(r.text, /Invalid credentials/);
  assert.equal(s.api.isAuthenticated, false);
  await s.close();
});

test('standalone: login reports the HTTP status when the API answers with an HTML error page', async () => {
  const proxy = http.createServer((req, res) => { res.writeHead(502, { 'Content-Type': 'text/html' }); res.end('<html><body>Bad Gateway</body></html>'); });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  try {
    const s = await session(`http://127.0.0.1:${proxy.address().port}`);
    const r = await s.call('login', { email: employee.email, password: PASSWORD });
    assert.equal(r.isError, true);
    assert.doesNotMatch(r.text, /Unexpected token|is not valid JSON/, 'raw JSON parser errors are not a useful message');
    assert.match(r.text, /502|Bad Gateway|unavailable/i);
    await s.close();
  } finally { proxy.close(); }
});

test('standalone: a request to an API that never answers times out instead of hanging the tool', async () => {
  const sockets = [];
  const blackhole = net.createServer(socket => { sockets.push(socket); });
  await new Promise(resolve => blackhole.listen(0, '127.0.0.1', resolve));
  try {
    process.env.API_TIMEOUT_MS = '2000'; // the 30 s default is longer than this test waits
    const api = new ClaimApiClient(`http://127.0.0.1:${blackhole.address().port}`);
    delete process.env.API_TIMEOUT_MS;
    api.setToken('anything');
    const outcome = await Promise.race([
      api.request('/api/policy/current').then(() => 'answered', () => 'failed'),
      new Promise(resolve => setTimeout(() => resolve('still waiting after 8s'), 8000))
    ]);
    assert.equal(outcome, 'failed', 'ClaimApiClient passes no timeout/AbortSignal to fetch, so a stuck API hangs the tool call');
    await assert.rejects(api.request('/api/policy/current'), /did not respond within 2 s/);
  } finally {
    sockets.forEach(s => s.destroy());
    blackhole.close();
  }
});

test('standalone: an unreachable API gives a readable error', async () => {
  const s = await session('http://127.0.0.1:1');
  const r = await s.call('login', { email: employee.email, password: PASSWORD });
  assert.equal(r.isError, true);
  assert.match(r.text, /Authentication failed: .+/);
  await s.close();
});

// ---------------------------------------------------------------- claims

test('standalone submit_claim: creates the claim for the logged-in user', async () => {
  const s = await session();
  await s.login(employee);
  const r = await s.call('submit_claim', { category: validCategories[0], lineItems: [line({ gstTotal: 10 })] });
  assert.equal(r.isError, false, r.text);
  const ref = r.text.match(/Claim Reference: (\S+)/)[1];
  const claim = await Claim.findOne({ claimId: ref }).lean();
  assert.equal(String(claim.employeeId), String(employee._id));
  assert.equal(claim.grandTotal, 130);
  await s.close();
});

test('standalone submit_claim: attaches readable receipt files from disk', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa10-'));
  const file = path.join(dir, 'receipt.pdf');
  fs.writeFileSync(file, '%PDF-1.4 qa10');
  saved.length = 0;
  const s = await session();
  await s.login(employee);
  const r = await s.call('submit_claim', { category: validCategories[0], lineItems: [line()], filePaths: [file] });
  assert.equal(r.isError, false, r.text);
  const ref = r.text.match(/Claim Reference: (\S+)/)[1];
  const claim = await Claim.findOne({ claimId: ref }).lean();
  assert.deepEqual(claim.lineItems[0].attachments.map(a => a.name), ['receipt.pdf']);
  await s.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('standalone submit_claim: a receipt path that does not exist is reported, not counted as attached', async () => {
  const s = await session();
  await s.login(employee);
  const missing = path.join(os.tmpdir(), 'qa10-does-not-exist', 'hotel.pdf');
  const r = await s.call('submit_claim', { category: validCategories[0], lineItems: [line()], filePaths: [missing] });
  if (!r.isError) {
    const ref = r.text.match(/Claim Reference: (\S+)/)[1];
    const claim = await Claim.findOne({ claimId: ref }).lean();
    assert.equal(claim.lineItems[0].attachments.length, 0);
    assert.doesNotMatch(r.text, /Attachments: 1 file\(s\) attached/, 'the tool claims a receipt was attached when it was silently skipped');
  }
  await s.close();
});

test('standalone submit_claim: receipts for a multi-line claim can reach lines other than the first', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa10-'));
  const a = path.join(dir, 'flight.pdf');
  const b = path.join(dir, 'hotel.pdf');
  fs.writeFileSync(a, '%PDF a'); fs.writeFileSync(b, '%PDF b');
  const s = await session();
  await s.login(employee);
  // Per-file line choice is given with receipts[].lineItemIndex (as in the hosted MCP).
  const r = await s.call('submit_claim', { category: validCategories[0], lineItems: [line({ description: 'qa10 flight line item' }), line({ description: 'qa10 hotel line item' })], receipts: [{ path: a, lineItemIndex: 0 }, { path: b, lineItemIndex: 1 }] });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /Attachments: 2 file\(s\) attached/);
  const ref = r.text.match(/Claim Reference: (\S+)/)[1];
  const claim = await Claim.findOne({ claimId: ref }).lean();
  assert.ok(claim.lineItems[1].attachments.length > 0, 'all files are pinned to line 0 (fileMapping[name] = 0); line 2 can never get its receipt');
  assert.deepEqual(claim.lineItems[1].attachments.map(x => x.name), ['hotel.pdf']);
  await s.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('standalone list_my_claims: shows only the caller\'s own claims, even for finance', async () => {
  const theirs = await dbClaim(other);
  const mine = await dbClaim(finance);
  const s = await session();
  await s.login(finance);
  const r = await s.call('list_my_claims', { limit: 100 });
  assert.match(r.text, new RegExp(mine.claimId));
  assert.doesNotMatch(r.text, new RegExp(theirs.claimId), '"List claims submitted by the current user" returns every company claim for finance/admin');
  await s.close();
});

test('standalone list_all_claims: finance and admin allowed, employee and HR refused', async () => {
  const theirs = await dbClaim(other);
  for (const user of [finance, admin]) {
    const s = await session();
    await s.login(user);
    const r = await s.call('list_all_claims', { limit: 100 });
    assert.equal(r.isError, false, user.role);
    assert.match(r.text, new RegExp(theirs.claimId));
    await s.close();
  }
  for (const user of [employee, executive]) {
    const s = await session();
    await s.login(user);
    assert.equal((await s.call('list_all_claims')).isError, true, user.role);
    await s.close();
  }
});

test('standalone get_claim_details: resolves a reference and refuses another employee\'s claim', async () => {
  const mine = await dbClaim(employee);
  const theirs = await dbClaim(other);
  const s = await session();
  await s.login(employee);
  const ok = await s.call('get_claim_details', { claimId: mine.claimId });
  assert.equal(ok.isError, false, ok.text);
  assert.match(ok.text, new RegExp(String(mine._id)));
  const denied = await s.call('get_claim_details', { claimId: String(theirs._id) });
  assert.equal(denied.isError, true);
  assert.match(denied.text, /Access denied|do not have access/);
  await s.close();
});

test('standalone get_claim_details: an unknown reference says "not found", not a server error', async () => {
  const s = await session();
  await s.login(employee);
  const r = await s.call('get_claim_details', { claimId: 'claim_2099_00001' });
  assert.equal(r.isError, true);
  assert.match(r.text, /not found/i);
  assert.doesNotMatch(r.text, /Error checking claim access/);
  await s.close();
});

test('standalone get_claim_details: references older than the 100 newest claims still resolve', async () => {
  const oldest = await dbClaim(employee);
  await Claim.updateOne({ _id: oldest._id }, { createdAt: new Date('2020-01-01') }, { timestamps: false });
  const filler = [];
  for (let i = 0; i < 101; i++) filler.push(dbClaim(other));
  await Promise.all(filler);
  const s = await session();
  await s.login(finance);
  const r = await s.call('get_claim_details', { claimId: oldest.claimId });
  assert.equal(r.isError, false, `resolveClaimMongoId only scans /api/claims?limit=100: ${r.text}`);
  await s.close();
});

test('standalone supervisor_review_claim: the tool is not offered, because the API has no supervisor approval route', async () => {
  // It called POST /api/claims/:id/approve, which does not exist, so it could never succeed.
  const s = await session();
  await s.login(supervisor);
  const { tools } = await s.client.listTools();
  assert.ok(!tools.some(t => t.name === 'supervisor_review_claim'));
  await s.close();
});

test('standalone finance flow: approve, settle and the role checks', async () => {
  const claim = await dbClaim(employee);
  const s = await session();
  await s.login(employee);
  assert.match((await s.call('finance_review_claim', { claimId: claim.claimId, action: 'approve' })).text, /Access Denied/);
  assert.match((await s.call('settle_claim_payment', { claimId: claim.claimId })).text, /Access Denied/);
  await s.call('logout');
  await s.login(finance);
  assert.equal((await s.call('finance_review_claim', { claimId: claim.claimId, action: 'reject' })).isError, true);
  const approve = await s.call('finance_review_claim', { claimId: claim.claimId, action: 'approve' });
  assert.equal(approve.isError, false, approve.text);
  const pay = await s.call('settle_claim_payment', { claimId: claim.claimId, channel: 'Cash' });
  assert.equal(pay.isError, false, pay.text);
  const fresh = await Claim.findById(claim._id).lean();
  assert.equal(fresh.status, 'paid');
  assert.equal(fresh.payment.channel, 'Cash');
  await s.close();
});

test('standalone get_claim_stats and get_company_policy work for an employee', async () => {
  const s = await session();
  await s.login(employee);
  const stats = await s.call('get_claim_stats');
  assert.equal(stats.isError, false);
  assert.match(stats.text, /Total Claims: \d+/);
  const policy = await s.call('get_company_policy');
  assert.equal(policy.isError, false);
  assert.match(policy.text, /Allowed Expense Categories/);
  await s.close();
});

test('standalone: an expired session tells the user to log in again', async () => {
  const s = await session();
  await s.login(employee);
  const jwt = (await import('jsonwebtoken')).default;
  s.api.setToken(jwt.sign({ userId: employee._id, type: 'access', tokenVersion: 0 }, process.env.JWT_SECRET, { expiresIn: -5 }));
  const r = await s.call('list_my_claims');
  assert.equal(r.isError, true);
  assert.match(r.text, /expired|log in/i);
  await s.close();
});

// ---------------------------------------------------------------- process start-up (stdio)

async function startStdio(env) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'qa10-cwd-'));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', pathToFileURL(path.join(here, 'qa-mcp-resilience-register.mjs')).href, path.join(mcpDir, 'index.js')],
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot || '', ...env },
    cwd,
    stderr: 'pipe'
  });
  let stderr = '';
  transport.stderr?.on('data', d => { stderr += d; });
  const client = new Client({ name: 'qa10-stdio', version: '1.0.0' });
  await client.connect(transport);
  return { client, stderr: () => stderr, close: async () => { await client.close(); fs.rmSync(cwd, { recursive: true, force: true }); } };
}

test('stdio: the server starts with no optional env vars and stays logged out', async () => {
  const p = await startStdio({});
  try {
    const { tools } = await p.client.listTools();
    assert.equal(tools.length, 11);
    const r = await p.client.callTool({ name: 'get_current_user', arguments: {} });
    assert.match(r.content[0].text, /not logged in/);
  } finally { await p.close(); }
});

test('stdio: auto-login from env credentials, and a bad AUTH_TOKEN does not stop start-up', async () => {
  const p = await startStdio({ API_BASE_URL: base, CLAIM_USER_EMAIL: employee.email, CLAIM_USER_PASSWORD: PASSWORD });
  try {
    const r = await p.client.callTool({ name: 'get_current_user', arguments: {} });
    assert.match(r.content[0].text, /qa10-emp@example\.test/);
    assert.doesNotMatch(p.stderr(), new RegExp(PASSWORD), 'password must not be logged');
  } finally { await p.close(); }
  const q = await startStdio({ API_BASE_URL: base, AUTH_TOKEN: 'garbage' });
  try {
    const { tools } = await q.client.listTools();
    assert.equal(tools.length, 11);
    assert.match(q.stderr(), /Token validation failed/);
  } finally { await q.close(); }
});

test('stdio: auto-login against an unreachable API still starts the server', async () => {
  const p = await startStdio({ API_BASE_URL: 'http://127.0.0.1:1', CLAIM_USER_EMAIL: employee.email, CLAIM_USER_PASSWORD: PASSWORD });
  try {
    const { tools } = await p.client.listTools();
    assert.equal(tools.length, 11);
    assert.match(p.stderr(), /Auto-login failed/);
  } finally { await p.close(); }
});
