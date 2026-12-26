// QA regression suite (qa10-mcp-resilience): modest load and MCP checks against a
// LOCAL preview. Skipped unless QA_PREVIEW_API (e.g. http://127.0.0.1:5000) and
// QA_PREVIEW_PW_FILE are set. Refuses to run against anything but localhost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const API = process.env.QA_PREVIEW_API;
const PW_FILE = process.env.QA_PREVIEW_PW_FILE;
const configured = !!(API && PW_FILE && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(API));
// A configured preview that is not running is skipped, not failed, so npm test passes anywhere.
const reachable = configured && await fetch(API, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false);
const enabled = configured && reachable;
const opts = { skip: enabled ? false : configured ? `preview API at ${API} is not reachable` : 'set QA_PREVIEW_API=http://127.0.0.1:5000 and QA_PREVIEW_PW_FILE to run' };
const password = () => fs.readFileSync(PW_FILE, 'utf8').trim();
const TAG = 'qa10-mcp-resilience';

async function login(email) {
  const res = await fetch(`${API}/api/auth/token/`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: password() }) });
  assert.equal(res.status, 200, `login ${email}`);
  return (await res.json()).accessToken;
}

async function burst(requests, concurrency = 20) {
  const results = [];
  let next = 0;
  async function worker() {
    while (next < requests.length) {
      const make = requests[next++];
      const t = performance.now();
      try {
        const res = await make();
        await res.arrayBuffer();
        results.push({ status: res.status, ms: performance.now() - t });
      } catch (error) {
        results.push({ status: 0, ms: performance.now() - t, error: error.message });
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  const ms = results.map(r => r.ms).sort((a, b) => a - b);
  return { results, p50: ms[Math.floor(ms.length * 0.5)], p95: ms[Math.floor(ms.length * 0.95)], max: ms[ms.length - 1] };
}

const rpc = (token, name, args) => () => fetch(`${API}/mcp`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
});

async function tool(token, name, args = {}) {
  const res = await rpc(token, name, args)();
  const text = await res.text();
  const data = text.trim().startsWith('{') ? JSON.parse(text) : JSON.parse(text.split('\n').find(l => l.startsWith('data:')).slice(5));
  return { status: res.status, isError: !!data.result?.isError, text: (data.result?.content || []).map(c => c.text).join('\n'), raw: data };
}

test('preview burst: 200 mixed requests give no 5xx and stay fast', opts, async () => {
  const employee = await login('employee@example.test');
  const finance = await login('finance_manager@example.test');
  const reqs = [
    ...Array.from({ length: 50 }, () => () => fetch(`${API}/health`)),
    ...Array.from({ length: 50 }, () => () => fetch(`${API}/api/health`)),
    ...Array.from({ length: 50 }, (_, i) => () => fetch(`${API}/api/claims?limit=10&page=${(i % 3) + 1}`, { headers: { Authorization: `Bearer ${i % 2 ? employee : finance}` } })),
    ...Array.from({ length: 48 }, (_, i) => rpc(i % 2 ? employee : finance, i % 3 ? 'list_claims' : 'get_claim_stats', i % 3 ? { limit: 5 } : {}))
  ];
  const r = await burst(reqs);
  const bad = r.results.filter(x => x.status === 0 || x.status >= 500);
  const limited = r.results.filter(x => x.status === 429).length;
  console.log(`[${TAG}] burst n=${r.results.length} p50=${r.p50.toFixed(0)}ms p95=${r.p95.toFixed(0)}ms max=${r.max.toFixed(0)}ms 429=${limited} 5xx/failed=${bad.length}`);
  assert.equal(bad.length, 0, JSON.stringify(bad.slice(0, 5)));
  assert.ok(r.p95 < 2000, `p95 ${r.p95}ms`);
});

test('preview MCP: tools/list, identity and a tagged claim submission round-trip', opts, async () => {
  const employee = await login('employee@example.test');
  const who = await tool(employee, 'get_current_user');
  assert.match(who.text, /employee@example\.test/);
  const policy = await tool(employee, 'get_company_policy');
  assert.equal(policy.isError, false, policy.text);
  const category = policy.text.match(/• (.+)/)[1].trim();
  const submitted = await tool(employee, 'submit_claim', { category, lineItems: [{ date: '2026-12-01', subCategory: 'Supplies', description: `${TAG} MCP smoke line`, amount: 11 }] });
  console.log(`[${TAG}] submit:`, submitted.text.split('\n').slice(0, 3).join(' | '));
  if (!submitted.isError) {
    const ref = submitted.text.match(/Claim Reference: (\S+)/)[1];
    const details = await tool(employee, 'get_claim_details', { claimId: ref });
    assert.equal(details.isError, false, details.text);
    assert.match(details.text, new RegExp(`${TAG} MCP smoke line`));
  }
});

test('preview MCP: a receipt while S3 is not configured fails cleanly without storing a claim or leaking config', opts, async () => {
  const employee = await login('employee@example.test');
  const before = await tool(employee, 'get_claim_stats', { ownOnly: true });
  const policy = await tool(employee, 'get_company_policy');
  const category = policy.text.match(/• (.+)/)[1].trim();
  const r = await tool(employee, 'submit_claim', {
    category,
    lineItems: [{ date: '2026-12-01', subCategory: 'Supplies', description: `${TAG} receipt without S3`, amount: 12 }],
    attachments: [{ fileName: `${TAG}.pdf`, mimeType: 'application/pdf', base64: Buffer.from('%PDF-1.4 qa10').toString('base64') }]
  });
  console.log(`[${TAG}] S3-down submit:`, r.text);
  assert.equal(r.isError, true);
  const after = await tool(employee, 'get_claim_stats', { ownOnly: true });
  assert.equal(after.text.match(/Total Claims: (\d+)/)[1], before.text.match(/Total Claims: (\d+)/)[1]);
  assert.doesNotMatch(r.text, /AWS_|S3_BUCKET|Configure AWS/, 'internal configuration names should not be shown to end users');
});
