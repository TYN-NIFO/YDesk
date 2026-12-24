// QA regression suite for the feedback (grievance) module. Reviewer: qa04-feedback.
// Covers submission, confidentiality, grievanceAccess levels, attachments,
// status workflow, notifications and the weekly summary. Uses an in-memory
// MongoDB, mocked private storage and mocked email: nothing leaves the process.
import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { Readable } from 'node:stream';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-tests-only-secret-not-for-deployment';
process.env.RATE_LIMIT_MAX_REQUESTS = '5000';
process.env.FRONTEND_URL = 'https://ydesk.example.test';
for (const key of ['RESEND_API_KEY', 'RESEND_FROM', 'SENDGRID_API_KEY', 'WEEKLY_SUMMARY_RECIPIENTS', 'WEEKLY_SUMMARY_ENABLED']) delete process.env[key];

const { app } = await import('../server.js');
const { generateAccessToken } = await import('../controllers/authController.js');
const { default: User } = await import('../models/User.js');
const { default: Grievance, GRIEVANCE_TRANSITIONS, GRIEVANCE_STATUSES } = await import('../models/Grievance.js');
const { default: AuditLog } = await import('../models/AuditLog.js');
const { privateStorageService } = await import('../services/storage.js');
const { default: smtpService } = await import('../services/emailService.js');
const { default: gridService } = await import('../services/sendgridEmailService.js');
const { default: resendService } = await import('../services/resendEmailService.js');
const { notifyGrievanceCreated } = await import('../services/grievanceNotifications.js');
const { buildWeeklyFeedbackSummary, sendWeeklyFeedbackSummary, summaryWeek } = await import('../services/weeklyFeedbackSummary.js');
const { renderWeeklyFeedbackSummary } = await import('../services/weeklyFeedbackTemplate.js');
const { default: WeeklySummaryDelivery } = await import('../models/WeeklySummaryDelivery.js');
const { default: WeeklyReport } = await import('../models/WeeklyReport.js');

let database, server, base;
const users = {};
const mail = [];
let stored = new Map();
let removed = [];
let saveFailOn = null;
let getFails = false;

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const make = async (key, role, grievanceAccess = null) => {
    const user = new User({ _id: new mongoose.Types.ObjectId(), name: `qa04 ${key}`, email: `qa04-${key}@example.test`, role, department: 'QA', grievanceAccess });
    user.createdBy = user._id;
    user.password = 'TestPassword123!';
    users[key] = await user.save();
  };
  await make('employee', 'employee');
  await make('colleague', 'employee');
  await make('handler', 'admin', 'handler');
  await make('handler2', 'supervisor', 'handler');
  await make('leader', 'executive', 'summary');
  await make('finance', 'finance_manager');
  await make('admin', 'admin');
  smtpService.sendEmail = gridService.sendEmail = resendService.sendEmail = async message => { mail.push(message); return { success: true }; };
  let counter = 0;
  privateStorageService.save = async file => {
    counter++;
    if (saveFailOn && counter === saveFailOn) throw new Error('Simulated S3 outage');
    const fileId = `qa04-file-${counter}`;
    const storageKey = `${fileId}.bin`;
    stored.set(storageKey, file.buffer);
    return { fileId, storageKey, name: file.originalname, size: file.size, mime: file.mimetype };
  };
  privateStorageService.remove = async key => { removed.push(key); stored.delete(key); };
  privateStorageService.get = async key => {
    if (getFails) throw new Error('S3 AccessDenied arn:aws:s3:::private-bucket');
    return { body: Readable.from([stored.get(key) || Buffer.from('missing')]), contentType: 'application/octet-stream' };
  };
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

beforeEach(() => { mail.length = 0; removed = []; saveFailOn = null; getFails = false; });

const token = async user => generateAccessToken(await User.findById(user._id));

async function api(path, { user, method = 'GET', body } = {}) {
  const headers = {};
  if (user) headers.Authorization = `Bearer ${await token(user)}`;
  if (body) headers['Content-Type'] = 'application/json';
  return fetch(`${base}/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
}

async function upload(user, fields, files = []) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  for (const file of files) form.append(file.field || 'files', new Blob([file.content ?? 'x'], { type: file.type }), file.name);
  return fetch(`${base}/api/feedback`, { method: 'POST', headers: { Authorization: `Bearer ${await token(user)}` }, body: form });
}

const valid = (overrides = {}) => ({
  category: 'Policy/Process',
  feedbackType: 'suggestion',
  subject: 'qa04 Improve onboarding',
  description: 'qa04 The onboarding checklist should include access to the shared drive.',
  ...overrides
});

async function seed(owner, overrides = {}) {
  return Grievance.create({
    employeeId: owner._id, category: 'Other', subject: 'qa04 seeded subject', description: 'qa04 SEEDED_PRIVATE_DESCRIPTION text', feedbackType: 'concern',
    statusHistory: [{ status: 'submitted', changedBy: owner._id }], ...overrides
  });
}

// ---------------------------------------------------------------- submission
describe('submission', () => {
  test('a valid submission is saved as submitted with a feedback_ reference and one history entry', async () => {
    const response = await api('/feedback', { user: users.employee, method: 'POST', body: valid() });
    assert.equal(response.status, 201);
    const { grievance } = await response.json();
    assert.match(grievance.grievanceId, new RegExp(`^feedback_${new Date().getFullYear()}_\\d{5,}$`));
    assert.equal(grievance.status, 'submitted');
    assert.equal(grievance.statusHistory.length, 1);
    assert.equal(grievance.statusHistory[0].status, 'submitted');
    assert.equal(String(grievance.employeeId), String(users.employee._id));
  });

  test('feedbackType defaults to concern when omitted', async () => {
    const response = await api('/feedback', { user: users.employee, method: 'POST', body: valid({ feedbackType: undefined }) });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).grievance.feedbackType, 'concern');
  });

  test('both /api/feedback and the legacy /api/grievances path accept submissions', async () => {
    assert.equal((await api('/grievances', { user: users.employee, method: 'POST', body: valid() })).status, 201);
  });

  test('unauthenticated submission is rejected', async () => {
    const response = await fetch(`${base}/api/feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(valid()) });
    assert.equal(response.status, 401);
  });

  const invalidCases = [
    ['subject too short', { subject: 'abcd' }],
    ['subject only whitespace padding', { subject: '   abc    ' }],
    ['subject too long', { subject: 'x'.repeat(151) }],
    ['description too short', { description: 'too short text' }],
    ['description too long', { description: 'x'.repeat(5001) }],
    ['unknown category', { category: 'Gossip' }],
    ['legacy category no longer offered', { category: 'Workplace Harassment' }],
    ['unknown feedback type', { feedbackType: 'grievance' }],
    ['non-string subject (object injection)', { subject: { $gt: '' } }],
    ['unparseable incident date', { incidentDate: 'not-a-date' }],
    ['future incident date', { incidentDate: '2999-01-01' }]
  ];
  for (const [name, overrides] of invalidCases) {
    test(`rejects ${name} with 400 and saves nothing`, async () => {
      const before = await Grievance.countDocuments();
      const response = await api('/feedback', { user: users.employee, method: 'POST', body: valid(overrides) });
      assert.equal(response.status, 400);
      const body = await response.json();
      assert.equal(body.error, 'Validation failed');
      assert.ok(body.details.length > 0);
      assert.equal(await Grievance.countDocuments(), before);
    });
  }

  test('boundary lengths (5/150 subject, 20/5000 description) are accepted', async () => {
    for (const overrides of [{ subject: 'x'.repeat(5), description: 'y'.repeat(20) }, { subject: 'x'.repeat(150), description: 'y'.repeat(5000) }]) {
      assert.equal((await api('/feedback', { user: users.employee, method: 'POST', body: valid(overrides) })).status, 201);
    }
  });

  test('client cannot set status, owner, reference or resolution fields on create (mass assignment)', async () => {
    const response = await api('/feedback', { user: users.employee, method: 'POST', body: valid({ status: 'resolved', employeeId: String(users.colleague._id), grievanceId: 'feedback_2020_00001', resolvedAt: '2020-01-01', statusHistory: [] }) });
    assert.equal(response.status, 201);
    const { grievance } = await response.json();
    assert.equal(grievance.status, 'submitted');
    assert.equal(String(grievance.employeeId), String(users.employee._id));
    assert.notEqual(grievance.grievanceId, 'feedback_2020_00001');
    assert.equal(grievance.resolvedAt, undefined);
  });

  test('every role can submit and the reference numbers are unique under concurrent submission', async () => {
    const roles = ['employee', 'colleague', 'handler', 'leader', 'finance', 'admin'];
    const responses = await Promise.all(roles.map(key => api('/feedback', { user: users[key], method: 'POST', body: valid() })));
    assert.deepEqual(responses.map(r => r.status), roles.map(() => 201));
    const ids = await Promise.all(responses.map(async r => (await r.json()).grievance.grievanceId));
    assert.equal(new Set(ids).size, ids.length);
  });

  test("today's date in India is accepted as the relevant date just after midnight IST", async (t) => {
    // 02:00 IST on 25 Dec 2026 is 20:30 UTC on 24 Dec. The form's date picker
    // (max = local today) lets an employee in India choose 2026-12-25.
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-24T20:30:00Z') });
    const response = await api('/feedback', { user: users.employee, method: 'POST', body: valid({ incidentDate: '2026-12-25' }) });
    t.mock.timers.reset();
    const text = await response.text();
    assert.equal(response.status, 201, `expected today's IST date to be accepted, got ${response.status} ${text}`);
  });

  test('a notification outage does not lose the submission', async () => {
    const original = smtpService.sendEmail;
    smtpService.sendEmail = async () => { throw new Error('SMTP down'); };
    try {
      const response = await api('/feedback', { user: users.employee, method: 'POST', body: valid() });
      assert.equal(response.status, 201);
      assert.ok(await Grievance.exists({ grievanceId: (await response.json()).grievance.grievanceId }));
    } finally { smtpService.sendEmail = original; }
  });

  test('submission writes a CREATE_GRIEVANCE audit entry without the description', async () => {
    const response = await api('/feedback', { user: users.colleague, method: 'POST', body: valid({ description: 'qa04 AUDIT_PRIVATE_DESCRIPTION must not be logged' }) });
    const { grievance } = await response.json();
    const log = await AuditLog.findOne({ action: 'CREATE_GRIEVANCE', 'details.grievanceId': grievance.grievanceId });
    assert.ok(log);
    assert.ok(!JSON.stringify(log).includes('AUDIT_PRIVATE_DESCRIPTION'));
  });
});

// --------------------------------------------------------------- attachments
describe('attachments', () => {
  const pdf = (name, extra = {}) => ({ name, type: 'application/pdf', content: '%PDF-1.4 qa04', ...extra });

  test('three PDF/JPEG/PNG files are accepted and stored privately', async () => {
    const response = await upload(users.employee, valid(), [pdf('a.pdf'), { name: 'b.jpg', type: 'image/jpeg' }, { name: 'c.png', type: 'image/png' }]);
    assert.equal(response.status, 201);
    const { grievance } = await response.json();
    assert.equal(grievance.attachments.length, 3);
    const saved = await Grievance.findOne({ grievanceId: grievance.grievanceId });
    assert.ok(saved.attachments.every(a => a.privateStorage === true));
    assert.deepEqual(saved.attachments.map(a => a.name), ['a.pdf', 'b.jpg', 'c.png']);
  });

  test('non-English file names are stored exactly as the user chose them', async () => {
    const names = ['रसीद-मार्च.pdf', 'பில்.png', '发票 2026.jpg'];
    const response = await upload(users.employee, valid(), [pdf(names[0]), { name: names[1], type: 'image/png' }, { name: names[2], type: 'image/jpeg' }]);
    assert.equal(response.status, 201);
    const { grievance } = await response.json();
    assert.deepEqual(grievance.attachments.map(a => a.name), names);
  });

  test('a fourth file is rejected with a clear message and nothing is stored', async () => {
    const before = stored.size;
    const response = await upload(users.employee, valid(), [pdf('1.pdf'), pdf('2.pdf'), pdf('3.pdf'), pdf('4.pdf')]);
    assert.equal(response.status, 400);
    assert.match((await response.json()).details, /at most 3 files/);
    assert.equal(stored.size, before);
  });

  for (const [name, type] of [['notes.txt', 'text/plain'], ['photo.gif', 'image/gif'], ['page.html', 'text/html'], ['doc.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']]) {
    test(`rejects ${type} attachments`, async () => {
      const response = await upload(users.employee, valid(), [{ name, type }]);
      assert.equal(response.status, 400);
      assert.match((await response.json()).details, /PDF, JPEG and PNG/);
    });
  }

  test('a file over 4MB is rejected', async () => {
    const response = await upload(users.employee, valid(), [pdf('big.pdf', { content: new Uint8Array(4 * 1024 * 1024 + 1) })]);
    assert.equal(response.status, 400);
    assert.match((await response.json()).details, /4MB/);
  });

  test('a file exactly 4MB is accepted ("4MB or smaller", as the form allows)', async () => {
    const response = await upload(users.employee, valid(), [pdf('limit.pdf', { content: new Uint8Array(4 * 1024 * 1024) })]);
    const text = await response.text();
    assert.equal(response.status, 201, `exactly 4,194,304 bytes rejected: ${text}`);
  });

  test('an executable renamed with a PDF content type is rejected (type is not only the client claim)', async () => {
    const response = await upload(users.employee, valid(), [{ name: 'payslip.exe', type: 'application/pdf', content: 'MZ\x90\x00 not a pdf' }]);
    assert.equal(response.status, 400, 'server trusts the client-declared MIME type and ignores the .exe extension and content');
  });

  test('an invalid form with attachments uploads nothing to storage', async () => {
    const before = stored.size;
    const response = await upload(users.employee, valid({ subject: 'no' }), [pdf('a.pdf')]);
    assert.equal(response.status, 400);
    assert.equal(stored.size, before);
  });

  test('if storage fails on the second file the first one is removed and no record is saved', async () => {
    const before = await Grievance.countDocuments();
    let calls = 0;
    const original = privateStorageService.save;
    privateStorageService.save = async file => { calls++; if (calls === 2) throw new Error('Simulated S3 outage'); return original(file); };
    try {
      const response = await upload(users.employee, valid(), [pdf('a.pdf'), pdf('b.pdf')]);
      // 503 with a message that names the attachments as the cause (qa04-feedback#7).
      assert.equal(response.status, 503);
      const body = await response.json();
      assert.match(body.error, /Attachments cannot be uploaded/);
      assert.ok(!JSON.stringify(body).includes('S3'));
      assert.equal(removed.length, 1);
      assert.equal(await Grievance.countDocuments(), before);
    } finally { privateStorageService.save = original; }
  });

  describe('download', () => {
    let record, fileId, path;
    before(async () => {
      const response = await upload(users.employee, valid(), [pdf('report.pdf', { content: '%PDF-1.4 qa04 body' }), { name: 'रसीद.png', type: 'image/png', content: 'png' }]);
      record = (await response.json()).grievance;
      fileId = record.attachments[0].fileId;
      path = `/feedback/${record.grievanceId}/attachments/${fileId}`;
    });

    test('owner downloads with private no-store caching and the stored type', async () => {
      const response = await api(path, { user: users.employee });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'application/pdf');
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.match(response.headers.get('content-disposition'), /^attachment; filename="report\.pdf"/);
      assert.equal(await response.text(), '%PDF-1.4 qa04 body');
    });

    test('a handler can download; colleagues, summary users and unauthenticated callers cannot', async () => {
      assert.equal((await api(path, { user: users.handler })).status, 200);
      assert.equal((await api(path, { user: users.colleague })).status, 404);
      assert.equal((await api(path, { user: users.leader })).status, 404);
      assert.equal((await api(path, { user: users.finance })).status, 404);
      assert.equal((await api(path, { user: users.admin })).status, 404, 'admin role alone grants no access');
      assert.equal((await fetch(`${base}/api${path}`)).status, 401);
    });

    test('unknown file id and malformed reference return 404', async () => {
      assert.equal((await api(`/feedback/${record.grievanceId}/attachments/nope`, { user: users.employee })).status, 404);
      assert.equal((await api(`/feedback/${encodeURIComponent('{"$ne":null}')}/attachments/${fileId}`, { user: users.employee })).status, 404);
    });

    test('a storage error returns 500 without leaking bucket details', async () => {
      getFails = true;
      const response = await api(path, { user: users.employee });
      assert.equal(response.status, 500);
      assert.ok(!(await response.text()).includes('arn:aws'));
    });

    test('a legacy attachment in public storage is not served (503)', async () => {
      const legacy = await seed(users.employee, { attachments: [{ fileId: 'qa04-legacy', storageKey: 'legacy.pdf', name: 'legacy.pdf', size: 1, mime: 'application/pdf', privateStorage: false }] });
      assert.equal((await api(`/feedback/${legacy.grievanceId}/attachments/qa04-legacy`, { user: users.employee })).status, 503);
    });

    test('a non-English attachment name survives download (RFC 6266 filename*)', async () => {
      const response = await api(`/feedback/${record.grievanceId}/attachments/${record.attachments[1].fileId}`, { user: users.employee });
      assert.equal(response.status, 200);
      const disposition = response.headers.get('content-disposition');
      assert.ok(disposition.includes(`filename*=UTF-8''${encodeURIComponent('रसीद.png')}`), `got: ${disposition}`);
    });
  });
});

// ---------------------------------------------------------- visibility rules
describe('who can see what', () => {
  let mine, theirs;
  before(async () => {
    mine = await seed(users.employee, { subject: 'qa04 employee subject' });
    theirs = await seed(users.colleague, { subject: 'qa04 colleague subject' });
  });

  test('meta reports each access level', async () => {
    for (const [key, access] of [['employee', null], ['handler', 'handler'], ['leader', 'summary']]) {
      const meta = await (await api('/feedback/meta', { user: users[key] })).json();
      assert.equal(meta.access, access);
      assert.deepEqual(meta.statuses, GRIEVANCE_STATUSES);
    }
  });

  test('"mine" lists only the caller\'s feedback and omits descriptions and history', async () => {
    const { grievances } = await (await api('/feedback', { user: users.employee })).json();
    assert.ok(grievances.length > 0);
    assert.ok(grievances.every(g => g.employeeId._id === String(users.employee._id)));
    assert.ok(grievances.every(g => g.description === undefined && g.statusHistory === undefined));
    assert.ok(!grievances.some(g => g.grievanceId === theirs.grievanceId));
  });

  test('scope=all is for handlers only', async () => {
    for (const key of ['employee', 'leader', 'finance', 'admin']) assert.equal((await api('/feedback?scope=all', { user: users[key] })).status, 403, key);
    const { grievances } = await (await api('/feedback?scope=all', { user: users.handler })).json();
    const ids = grievances.map(g => g.grievanceId);
    assert.ok(ids.includes(mine.grievanceId) && ids.includes(theirs.grievanceId));
    assert.ok(grievances.find(g => g.grievanceId === theirs.grievanceId).employeeId.name, 'handlers see the named reporter');
  });

  test('filters ignore unknown values instead of failing and do not allow operator injection', async () => {
    const response = await api('/feedback?scope=all&status[$ne]=x&category=Bogus', { user: users.handler });
    assert.equal(response.status, 200);
    const filtered = await (await api('/feedback?scope=all&status=submitted&category=Other&feedbackType=concern', { user: users.handler })).json();
    assert.ok(filtered.grievances.every(g => g.status === 'submitted' && g.category === 'Other' && g.feedbackType === 'concern'));
  });

  test('detail: owner and handler 200; colleague, summary user, admin role, finance 404', async () => {
    const path = `/feedback/${theirs.grievanceId}`;
    assert.equal((await api(path, { user: users.colleague })).status, 200);
    assert.equal((await api(path, { user: users.handler })).status, 200);
    for (const key of ['employee', 'leader', 'admin', 'finance']) assert.equal((await api(path, { user: users[key] })).status, 404, key);
  });

  test('removing handler access takes effect on the next request with the same token', async () => {
    const handlerToken = await token(users.handler2);
    const path = `${base}/api/feedback/${theirs.grievanceId}`;
    assert.equal((await fetch(path, { headers: { Authorization: `Bearer ${handlerToken}` } })).status, 200);
    await User.updateOne({ _id: users.handler2._id }, { $set: { grievanceAccess: null } });
    try {
      assert.equal((await fetch(path, { headers: { Authorization: `Bearer ${handlerToken}` } })).status, 404);
    } finally { await User.updateOne({ _id: users.handler2._id }, { $set: { grievanceAccess: 'handler' } }); }
  });

  test('a deactivated handler is locked out', async () => {
    const handlerToken = await token(users.handler2);
    await User.updateOne({ _id: users.handler2._id }, { $set: { isActive: false } });
    try {
      assert.equal((await fetch(`${base}/api/feedback?scope=all`, { headers: { Authorization: `Bearer ${handlerToken}` } })).status, 401);
    } finally { await User.updateOne({ _id: users.handler2._id }, { $set: { isActive: true } }); }
  });

  test('users cannot grant themselves grievance access through profile or admin user updates', async () => {
    await api('/auth/me/', { user: users.employee, method: 'PATCH', body: { grievanceAccess: 'handler', name: 'qa04 employee' } });
    assert.equal((await User.findById(users.employee._id)).grievanceAccess, null);
    await api(`/users/${users.colleague._id}`, { user: users.admin, method: 'PATCH', body: { grievanceAccess: 'handler', name: 'qa04 colleague' } });
    assert.equal((await User.findById(users.colleague._id)).grievanceAccess, null);
  });

  test('summary returns counts and no names, subjects or descriptions', async () => {
    for (const key of ['handler', 'leader']) {
      const response = await api('/feedback/summary', { user: users[key] });
      assert.equal(response.status, 200);
      const text = await response.text();
      const summary = JSON.parse(text);
      assert.equal(summary.total, await Grievance.countDocuments());
      assert.equal(Object.values(summary.byStatus).reduce((a, b) => a + b, 0), summary.total);
      for (const secret of ['qa04 colleague subject', 'SEEDED_PRIVATE_DESCRIPTION', 'qa04 colleague', 'example.test']) assert.ok(!text.includes(secret), secret);
      const ages = summary.open.map(o => new Date(o.createdAt).getTime());
      assert.deepEqual(ages, [...ages].sort((a, b) => a - b), 'oldest open feedback first');
    }
    for (const key of ['employee', 'finance', 'admin']) assert.equal((await api('/feedback/summary', { user: users[key] })).status, 403, key);
  });

  test('summary-only (leadership) users do not receive feedback references, matching the counts-only weekly email', { skip: 'intended: the leadership summary lists references on purpose (finding refuted in verification)' }, async () => {
    const summary = await (await api('/feedback/summary', { user: users.leader })).json();
    assert.ok(summary.open.length > 0);
    assert.ok(summary.open.every(o => o.grievanceId === undefined), 'summary access returns grievanceId for every open item');
  });

  test('average resolution days is computed from resolved items', async () => {
    const created = new Date(Date.now() - 4 * 86400000);
    await Grievance.deleteMany({ subject: 'qa04 avg' });
    await seed(users.employee, { subject: 'qa04 avg', status: 'resolved', createdAt: created, resolvedAt: new Date(created.getTime() + 2 * 86400000) });
    const summary = await (await api('/feedback/summary', { user: users.handler })).json();
    assert.equal(typeof summary.averageResolutionDays, 'number');
    assert.ok(summary.averageResolutionDays >= 0);
  });
});

// ------------------------------------------------------------ status updates
describe('status workflow', () => {
  const patch = (user, id, body) => api(`/feedback/${id}/status`, { user, method: 'PATCH', body });

  test('the full transition matrix matches the published transitions', async () => {
    for (const from of GRIEVANCE_STATUSES) {
      for (const to of GRIEVANCE_STATUSES) {
        const record = await seed(users.employee, { status: from });
        const response = await patch(users.handler, record.grievanceId, { status: to, note: 'qa04 outcome note' });
        const allowed = GRIEVANCE_TRANSITIONS[from].includes(to);
        assert.equal(response.status, allowed ? 200 : 400, `${from} -> ${to}`);
        assert.equal((await Grievance.findById(record._id)).status, allowed ? to : from);
      }
    }
  });

  test('resolved and closed need an outcome note of at least 5 characters; notes over 2000 are rejected', async () => {
    const record = await seed(users.employee);
    assert.equal((await patch(users.handler, record.grievanceId, { status: 'resolved', note: '  ok  ' })).status, 400);
    assert.equal((await patch(users.handler, record.grievanceId, { status: 'closed' })).status, 400);
    assert.equal((await patch(users.handler, record.grievanceId, { status: 'under_review', note: 'x'.repeat(2001) })).status, 400);
    assert.equal((await patch(users.handler, record.grievanceId, { status: 'under_review' })).status, 200, 'note optional for under_review');
  });

  test('resolve sets resolvedAt, reopen clears it, history records who and why', async () => {
    const record = await seed(users.employee);
    assert.equal((await patch(users.handler, record.grievanceId, { status: 'resolved', note: 'qa04 fixed it' })).status, 200);
    assert.ok((await Grievance.findById(record._id)).resolvedAt);
    const reopened = await (await patch(users.handler2, record.grievanceId, { status: 'under_review', note: 'qa04 reopen' })).json();
    assert.equal(reopened.grievance.resolvedAt, undefined);
    const history = reopened.grievance.statusHistory;
    assert.deepEqual(history.map(h => h.status), ['submitted', 'resolved', 'under_review']);
    assert.equal(history[1].changedBy.name, users.handler.name);
    assert.equal(history[1].note, 'qa04 fixed it');
    assert.ok(await AuditLog.exists({ action: 'UPDATE_GRIEVANCE_STATUS', 'details.grievanceId': record.grievanceId }));
  });

  test('only handlers may change status, and never on their own feedback', async () => {
    const record = await seed(users.employee);
    for (const key of ['employee', 'colleague', 'leader', 'admin', 'finance']) assert.equal((await patch(users[key], record.grievanceId, { status: 'under_review' })).status, 403, key);
    const own = await seed(users.handler);
    assert.equal((await patch(users.handler, own.grievanceId, { status: 'under_review' })).status, 403);
    assert.equal((await patch(users.handler2, own.grievanceId, { status: 'under_review' })).status, 200);
  });

  test('unknown or malformed reference returns 404 to a handler', async () => {
    assert.equal((await patch(users.handler, 'feedback_2026_99999999', { status: 'closed', note: 'qa04 note' })).status, 404);
    assert.equal((await patch(users.handler, 'drop table', { status: 'closed', note: 'qa04 note' })).status, 404);
  });

  test('the owner is emailed the new status but never the private note or description', async () => {
    const record = await seed(users.employee);
    await patch(users.handler, record.grievanceId, { status: 'resolved', note: 'qa04 PRIVATE_NOTE_DO_NOT_EMAIL' });
    const toOwner = mail.filter(m => m.to === users.employee.email);
    assert.equal(toOwner.length, 1);
    assert.match(toOwner[0].subject, /Resolved/);
    assert.ok(!JSON.stringify(toOwner[0]).includes('PRIVATE_NOTE_DO_NOT_EMAIL'));
    assert.ok(!JSON.stringify(toOwner[0]).includes('SEEDED_PRIVATE_DESCRIPTION'));
  });

  test('two handlers acting at the same time cannot both succeed with conflicting outcomes', async () => {
    const record = await seed(users.employee);
    const [a, b] = await Promise.all([
      patch(users.handler, record.grievanceId, { status: 'closed', note: 'qa04 closed by handler one' }),
      patch(users.handler2, record.grievanceId, { status: 'resolved', note: 'qa04 resolved by handler two' })
    ]);
    const saved = await Grievance.findById(record._id);
    const statuses = saved.statusHistory.map(h => h.status);
    // Every history step must be a legal transition from the one before it.
    for (let i = 1; i < statuses.length; i++) {
      assert.ok(GRIEVANCE_TRANSITIONS[statuses[i - 1]].includes(statuses[i]), `illegal history ${statuses.join(' -> ')} (responses ${a.status}/${b.status})`);
    }
    assert.equal(saved.status, statuses.at(-1));
  });
});

// ------------------------------------------------------------- notifications
describe('creation notifications', () => {
  test('handlers are told about new feedback; the filer gets a receipt; nobody gets the description', async () => {
    await api('/feedback', { user: users.employee, method: 'POST', body: valid({ description: 'qa04 NOTIFY_PRIVATE_DESCRIPTION is confidential text' }) });
    const recipients = mail.flatMap(m => [].concat(m.to));
    assert.ok(recipients.includes(users.handler.email));
    assert.ok(recipients.includes(users.handler2.email));
    assert.ok(recipients.includes(users.employee.email));
    assert.ok(!recipients.includes(users.leader.email), 'summary users are not emailed per item');
    for (const m of mail) assert.ok(!JSON.stringify(m).includes('NOTIFY_PRIVATE_DESCRIPTION'));
  });

  test('a handler who files feedback is not sent the handler alert for it, and inactive handlers get nothing', async () => {
    await User.updateOne({ _id: users.handler2._id }, { $set: { isActive: false } });
    try {
      const record = await seed(users.handler);
      await notifyGrievanceCreated(record, users.handler);
      const alert = mail.find(m => /^New feedback/.test(m.subject));
      const alertTo = alert ? [].concat(alert.to) : [];
      assert.ok(!alertTo.includes(users.handler.email));
      assert.ok(!alertTo.includes(users.handler2.email));
    } finally { await User.updateOne({ _id: users.handler2._id }, { $set: { isActive: true } }); }
  });

  test('HTML in subjects is escaped in notification emails', async () => {
    const record = await seed(users.employee, { subject: 'qa04 <script>alert(1)</script>' });
    await notifyGrievanceCreated(record, users.employee);
    for (const m of mail) { assert.ok(!m.html.includes('<script>')); }
  });
});

// ----------------------------------------------------------- weekly summary
describe('weekly summary', () => {
  const now = new Date('2031-03-07T12:30:00Z'); // Friday
  const inWeek = new Date('2031-03-04T05:00:00Z');
  const env = {};
  before(async () => {
    for (const key of ['WEEKLY_SUMMARY_ENABLED', 'WEEKLY_SUMMARY_RECIPIENTS']) env[key] = process.env[key];
    await seed(users.employee, { subject: 'qa04 weekly visible subject', description: 'qa04 WEEKLY_PRIVATE_DESCRIPTION', createdAt: inWeek,
      status: 'resolved', resolvedAt: new Date('2031-03-05T05:00:00Z'),
      statusHistory: [
        { status: 'submitted', changedBy: users.employee._id, changedAt: inWeek },
        { status: 'resolved', changedBy: users.handler._id, note: 'qa04 WEEKLY_PRIVATE_NOTE', changedAt: new Date('2031-03-05T05:00:00Z') }
      ] });
  });
  after(() => { for (const [key, value] of Object.entries(env)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });

  test('the handler summary lists subjects and progress but no names, descriptions or notes', async () => {
    const summary = await buildWeeklyFeedbackSummary(now);
    assert.ok(summary.received >= 1 && summary.resolved >= 1);
    for (const part of [summary.text, summary.html]) {
      assert.ok(part.includes('qa04 weekly visible subject'));
      assert.ok(part.includes('Submitted \u2192 Resolved'));
      for (const secret of ['WEEKLY_PRIVATE_DESCRIPTION', 'WEEKLY_PRIVATE_NOTE', users.employee.name, users.employee.email]) assert.ok(!part.includes(secret), secret);
    }
  });

  test('the counts-only version has no references or subjects', async () => {
    const summary = await buildWeeklyFeedbackSummary(now, summaryWeek(now), { includeDetails: false });
    for (const part of [summary.text, summary.html, summary.subject]) {
      assert.ok(!part.includes('feedback_'));
      assert.ok(!part.includes('qa04 weekly visible subject'));
    }
    assert.match(summary.text, /Counts only/);
  });

  test('sending uses the weekly delivery override address, honours the allowlist, and sends counts-only to summary users', async () => {
    process.env.WEEKLY_SUMMARY_ENABLED = 'true';
    await User.updateOne({ _id: users.leader._id }, { $set: { weeklySummaryEmail: 'QA04-Leader-Inbox@Example.test' } });
    process.env.WEEKLY_SUMMARY_RECIPIENTS = ` qa04-leader-inbox@example.test , ${users.handler.email.toUpperCase()} `;
    const sent = [];
    try {
      const result = await sendWeeklyFeedbackSummary({ now, dryRun: false, send: async m => { sent.push(m); } });
      assert.equal(result.recipients, 2);
      assert.equal(result.sent, 2);
      assert.deepEqual(sent.map(m => m.to).sort(), ['qa04-leader-inbox@example.test', users.handler.email].sort());
      const leaderMessage = sent.find(m => m.to === 'qa04-leader-inbox@example.test');
      assert.ok(!JSON.stringify(leaderMessage).includes('qa04 weekly visible subject'));
      assert.ok(sent.every(m => m.idempotencyKey.startsWith('weekly-feedback/')));
      assert.equal(sent.filter(m => m.to === users.handler2.email).length, 0, 'handler2 not in allowlist');
      const again = await sendWeeklyFeedbackSummary({ now, dryRun: false, send: async m => { sent.push(m); } });
      assert.equal(again.sent, 0);
      assert.equal(sent.length, 2, 'no duplicate sends in the same week');
    } finally {
      await User.updateOne({ _id: users.leader._id }, { $set: { weeklySummaryEmail: '' } });
      delete process.env.WEEKLY_SUMMARY_RECIPIENTS;
    }
  });

  test('a dry run reports recipients but writes no delivery or report records', async () => {
    const dryNow = new Date('2031-04-04T12:30:00Z');
    const result = await sendWeeklyFeedbackSummary({ now: dryNow, send: async () => assert.fail('dry run must not send') });
    assert.equal(result.dryRun, true);
    assert.ok(result.recipients >= 3);
    const week = summaryWeek(dryNow).start;
    assert.equal(await WeeklyReport.countDocuments({ week }), 0);
    assert.equal(await WeeklySummaryDelivery.countDocuments({ week }), 0);
  });

  test('an invalid weekly delivery email is rejected by the model', async () => {
    await assert.rejects(User.updateOne({ _id: users.leader._id }, { $set: { weeklySummaryEmail: 'not an email' } }, { runValidators: true }));
  });

  test('empty week renders explicit empty states', () => {
    const rendered = renderWeeklyFeedbackSummary({ start: new Date('2031-05-05T00:00:00Z'), end: new Date('2031-05-06T00:00:00Z'), received: 0, resolved: 0, open: 0 });
    assert.match(rendered.text, /No new feedback this week\./);
    assert.match(rendered.text, /No status changes this week\./);
    assert.match(rendered.html, /<html/);
  });

  test('a non-HTTP portal URL is refused so the email never carries a javascript: link', () => {
    assert.throws(() => renderWeeklyFeedbackSummary({ start: new Date(), end: new Date(), received: 0, resolved: 0, open: 0, frontendUrl: 'javascript:alert(1)//' }));
  });

  test('the job endpoint on the real app refuses calls without a configured token', async () => {
    const saved = process.env.WEEKLY_SUMMARY_JOB_TOKEN;
    delete process.env.WEEKLY_SUMMARY_JOB_TOKEN;
    try {
      const response = await fetch(`${base}/api/jobs/weekly-feedback-summary`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(response.status, 503);
    } finally { if (saved !== undefined) process.env.WEEKLY_SUMMARY_JOB_TOKEN = saved; }
  });
});

// ------------------------------------------------------------- list volume
describe('list volume', () => {
  test('handlers can reach every feedback record, not just the newest 500', async () => {
    const owner = users.colleague;
    const docs = Array.from({ length: 520 }, (_, i) => ({ grievanceId: `feedback_2020_${String(900000 + i)}`, employeeId: owner._id, category: 'Other', subject: `qa04 bulk ${i}`, description: 'qa04 bulk description long enough', createdAt: new Date(Date.UTC(2020, 0, 1) + i * 60000) }));
    await Grievance.insertMany(docs);
    const total = await Grievance.countDocuments();
    const response = await api('/feedback?scope=all', { user: users.handler });
    const body = await response.json();
    assert.ok(body.grievances.length === total || body.total === total || body.hasMore === true || body.nextCursor,
      `list returned ${body.grievances.length} of ${total} with no pagination or total`);
  });
});
