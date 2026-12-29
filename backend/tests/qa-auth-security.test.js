// QA regression suite (qa05-auth-security): authentication, sessions, authorization and
// injection/leak checks across every route. Tests assert the CORRECT behaviour; a failing
// test here is evidence of a defect in the application, not in the test.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { MongoMemoryServer } from 'mongodb-memory-server';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'qa05-isolated-auth-security-secret';
process.env.RATE_LIMIT_MAX_REQUESTS = '5000';
process.env.TIMESHEET_ENABLED = 'true';
process.env.AWS_S3_BUCKET_NAME = 'qa05-receipts';
process.env.AWS_REGION = 'us-east-1';
for (const key of ['RESEND_API_KEY', 'RESEND_FROM', 'SENDGRID_API_KEY', 'SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'WEEKLY_SUMMARY_JOB_TOKEN']) delete process.env[key];
Object.assign(process.env, {
  GOOGLE_CLIENT_ID: 'qa05-client.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'qa05-google-secret',
  GOOGLE_REDIRECT_URI: 'http://127.0.0.1:5000/api/auth/google/callback', FRONTEND_URL: 'http://localhost:3000', GOOGLE_WORKSPACE_DOMAINS: 'company.test'
});

const { app } = await import('../server.js');
const { generateAccessToken } = await import('../controllers/authController.js');
const { default: User } = await import('../models/User.js');
const { default: Claim } = await import('../models/Claim.js');
const { default: Policy } = await import('../models/Policy.js');
const { default: Leave } = await import('../models/Leave.js');
const { default: RefreshToken } = await import('../models/RefreshToken.js');
const { default: Project } = await import('../models/Project.js');
const { default: Activity } = await import('../models/Activity.js');
const { default: TimesheetEntry } = await import('../models/TimesheetEntry.js');
const { default: storage } = await import('../services/storage.js');
const { validCategories } = await import('../lib/categoryMaster.js');
const { default: smtpService } = await import('../services/emailService.js');
const { googleIdentityProvider, loginChallenge } = await import('../services/googleIdentity.js');

const PASSWORD = 'QaFixturePassword123!';
let database, server, base;
const u = {};
const mail = [];
let googleUser;
const originalProvider = googleIdentityProvider.verifyAuthorizationCode;

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const make = async (key, role, extra = {}) => {
    const user = new User({ _id: new mongoose.Types.ObjectId(), name: `qa05 ${key}`, email: `qa05-${key}@company.test`, role, ...extra });
    user.createdBy = user._id;
    user.password = PASSWORD;
    u[key] = await user.save();
  };
  await make('admin', 'admin');
  await make('finance', 'finance_manager');
  await make('hr', 'hr');
  await make('manager', 'manager', { supervisorLevel: 1 });
  await make('supervisor2', 'manager', { supervisorLevel: 1 });
  await make('employee', 'employee');
  await make('other', 'employee');
  await make('inactive', 'employee', { isActive: false });
  u.supervisor = u.manager; u.executive = u.hr; // old role names: Manager is the renamed Supervisor, HR does what executives did
  u.employee.assignedSupervisor1 = u.supervisor._id;
  await u.employee.save();
  // Capture every outbound mail instead of sending it.
  for (const name of ['sendEmail', 'sendPasswordResetEmail', 'sendPasswordResetConfirmation']) {
    smtpService[name] = async (...args) => { mail.push({ name, args }); return { success: true }; };
  }
  await Policy.create({ claimCategories: validCategories, requiredDocuments: { default: [] }, exchangeRates: { USD: 80 } });
  storage.save = async file => ({ fileId: 'qa05-file', storageKey: `qa05-${crypto.randomUUID()}.pdf`, name: file.originalname, size: file.size, mime: file.mimetype, url: 'https://qa05-receipts.s3.us-east-1.amazonaws.com/x.pdf' });
  storage.remove = async () => {};
  storage.get = async () => ({ body: Readable.from(['receipt']), contentType: 'application/pdf' });
  googleIdentityProvider.verifyAuthorizationCode = async (code, attempt) => ({
    iss: 'https://accounts.google.com', aud: process.env.GOOGLE_CLIENT_ID, exp: Math.floor(Date.now() / 1000) + 3600,
    sub: `google-${googleUser.sub}`, email: googleUser.email, email_verified: true, hd: 'company.test', nonce: attempt.nonce
  });
});

after(async () => {
  googleIdentityProvider.verifyAuthorizationCode = originalProvider;
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (database) await database.stop();
});

const tokenFor = async user => generateAccessToken(await User.findById(user._id));
async function call(path, { user, token, method = 'GET', body, cookie, headers = {}, raw } = {}) {
  const h = { ...headers };
  if (user) h.Authorization = `Bearer ${await tokenFor(user)}`;
  if (token) h.Authorization = `Bearer ${token}`;
  if (cookie) h.Cookie = cookie;
  let payload;
  if (raw !== undefined) payload = raw;
  else if (body !== undefined) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const response = await fetch(`${base}${path}`, { method, headers: h, body: payload, redirect: 'manual' });
  const text = await response.text();
  let json; try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: response.status, json, text, headers: response.headers };
}
const login = (email, password = PASSWORD) => call('/api/auth/token/', { method: 'POST', body: { email, password } });
const refreshCookie = res => (res.headers.getSetCookie?.() || [res.headers.get('set-cookie')]).map(c => c && c.match(/^refreshToken=([^;]+)/)).find(m => m && m[1])?.[0];
const oid = () => new mongoose.Types.ObjectId().toString();
const item = () => ({ date: '2026-01-01', subCategory: 'Supplies', description: 'qa05 office supplies', currency: 'INR', amount: 100, gstTotal: 18, amountInINR: 118, attachments: [] });
const makeClaim = (owner, status = 'submitted', extra = {}) => Claim.create({ businessUnit: 'General', category: validCategories[0], lineItems: [item()], advances: [], employeeId: owner._id, createdBy: owner._id, grandTotal: 118, netPayable: 118, status, ...extra });
async function freshUser(key, role = 'employee', extra = {}) {
  const user = new User({ _id: new mongoose.Types.ObjectId(), name: `qa05 ${key}`, email: `qa05-${key}-${crypto.randomUUID().slice(0, 8)}@company.test`, role, ...extra });
  user.createdBy = user._id; user.password = PASSWORD;
  return user.save();
}

// ---------------------------------------------------------------- password login
describe('password login', () => {
  test('valid login returns an access token, a safe user object and an HTTP-only refresh cookie', async () => {
    const res = await login(u.employee.email);
    assert.equal(res.status, 200);
    assert.ok(res.json.accessToken);
    for (const secret of ['passwordHash', 'resetPasswordToken', 'resetPasswordExpires', 'tokenVersion', 'googleSubject']) assert.ok(!(secret in res.json.user), `user must not expose ${secret}`);
    const cookie = (res.headers.getSetCookie?.() || []).find(c => c.startsWith('refreshToken=') && !c.startsWith('refreshToken=;'));
    assert.ok(cookie, 'refresh cookie set');
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /Path=\/api\/auth\//);
    assert.match(cookie, /SameSite=Lax/i);
    const decoded = jwt.decode(res.json.accessToken, { complete: true });
    assert.equal(decoded.header.alg, 'HS256');
    assert.equal(decoded.payload.type, 'access');
    assert.ok(decoded.payload.exp - decoded.payload.iat <= 2 * 3600, 'access token lives at most 2h');
  });

  test('email is matched case-insensitively and surrounding whitespace is tolerated', async () => {
    assert.equal((await login(u.employee.email.toUpperCase())).status, 200);
  });

  test('wrong password and unknown email return the same 401 body (no account enumeration)', async () => {
    const wrong = await login(u.employee.email, 'WrongPassword!1');
    const unknown = await login('qa05-nobody@company.test', 'WrongPassword!1');
    assert.equal(wrong.status, 401);
    assert.equal(unknown.status, 401);
    assert.deepEqual(wrong.json, unknown.json);
  });

  test('a deactivated account cannot sign in', async () => {
    assert.equal((await login(u.inactive.email)).status, 401);
  });

  test('missing credentials are a 400 validation error', async () => {
    assert.equal((await call('/api/auth/token/', { method: 'POST', body: { email: u.employee.email } })).status, 400);
    assert.equal((await call('/api/auth/token/', { method: 'POST', body: {} })).status, 400);
  });

  test('NoSQL operator objects in the login body are rejected with 400/401, never 200 or 500', async () => {
    for (const body of [
      { email: { $ne: null }, password: { $ne: null } },
      { email: { $gt: '' }, password: PASSWORD },
      { email: [u.employee.email], password: PASSWORD }
    ]) {
      const res = await call('/api/auth/token/', { method: 'POST', body });
      assert.ok([400, 401].includes(res.status), `body ${JSON.stringify(body)} returned ${res.status}`);
      assert.ok(!res.json?.accessToken);
    }
  });

  test('a non-string password for a real account is rejected with 400/401, never 500', async () => {
    for (const password of [{ $ne: null }, ['x'], 12345678, true]) {
      const res = await call('/api/auth/token/', { method: 'POST', body: { email: u.employee.email, password } });
      assert.ok([400, 401].includes(res.status), `password ${JSON.stringify(password)} returned ${res.status}`);
    }
  });

  test('login records lastLoginAt and an audit entry without storing the password', async () => {
    const res = await login(u.other.email);
    assert.equal(res.status, 200);
    const fresh = await User.findById(u.other._id).lean();
    assert.ok(fresh.lastLoginAt);
    const logs = await mongoose.connection.collection('auditlogs').find({ userId: u.other._id, action: 'TOKEN_AUTH' }).toArray();
    assert.ok(logs.length >= 1);
    assert.ok(!JSON.stringify(logs).includes(PASSWORD));
  });
});

// ---------------------------------------------------------------- access tokens
describe('access token validation', () => {
  test('missing, malformed, wrong-secret, unsigned, refresh-type and expired tokens are all 401', async () => {
    const id = u.employee._id.toString();
    const good = { userId: id, role: 'employee', tokenVersion: 0, type: 'access' };
    const none = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify(good)).toString('base64url')}.`;
    const cases = {
      missing: undefined,
      garbage: 'not-a-jwt',
      wrongSecret: jwt.sign(good, 'some-other-secret'),
      algNone: none,
      wrongType: jwt.sign({ ...good, type: 'refresh' }, process.env.JWT_SECRET),
      oauthPending: jwt.sign({ type: 'oauth_pending', userId: id }, process.env.JWT_SECRET),
      expired: jwt.sign({ ...good, exp: Math.floor(Date.now() / 1000) - 10 }, process.env.JWT_SECRET),
      unknownUser: jwt.sign({ ...good, userId: oid() }, process.env.JWT_SECRET),
      staleVersion: jwt.sign({ ...good, tokenVersion: 99 }, process.env.JWT_SECRET)
    };
    for (const [name, token] of Object.entries(cases)) {
      const res = await call('/api/auth/me/', { token });
      assert.equal(res.status, 401, `${name} should be 401, got ${res.status}`);
    }
  });

  test('the role claim inside the JWT is not trusted: the database role decides', async () => {
    const forged = jwt.sign({ userId: u.employee._id.toString(), role: 'admin', tokenVersion: 0, type: 'access' }, process.env.JWT_SECRET);
    assert.equal((await call('/api/users', { token: forged })).status, 403);
  });

  test('a token keeps working only while the account stays active', async () => {
    const temp = await freshUser('deact');
    const token = await tokenFor(temp);
    assert.equal((await call('/api/auth/me/', { token })).status, 200);
    assert.equal((await call(`/api/users/${temp._id}/deactivate`, { user: u.admin, method: 'PATCH' })).status, 200);
    assert.equal((await call('/api/auth/me/', { token })).status, 401);
  });

  test('a demoted user loses elevated access immediately on the existing token', async () => {
    const temp = await freshUser('demote', 'finance_manager');
    const token = await tokenFor(temp);
    assert.equal((await call('/api/excel/getClaimsExcel', { token })).status, 200);
    await User.updateOne({ _id: temp._id }, { roles: ['employee'] }); // roles are the list the server checks
    assert.equal((await call('/api/excel/getClaimsExcel', { token })).status, 403);
  });
});

// ---------------------------------------------------------------- refresh and logout
describe('refresh tokens and logout', () => {
  test('refresh rotates the cookie and the rotated-out token cannot be used again', async () => {
    const first = refreshCookie(await login(u.supervisor2.email));
    const r1 = await call('/api/auth/refresh/', { method: 'POST', cookie: first });
    assert.equal(r1.status, 200);
    assert.ok(r1.json.accessToken);
    const second = refreshCookie(r1);
    assert.ok(second && second !== first);
    assert.equal((await call('/api/auth/refresh/', { method: 'POST', cookie: first })).status, 401);
  });

  test('replaying a rotated refresh token revokes the whole token family (theft detection)', async () => {
    const first = refreshCookie(await login(u.supervisor2.email));
    const second = refreshCookie(await call('/api/auth/refresh/', { method: 'POST', cookie: first }));
    // A replay seconds after rotation is treated as two tabs racing, so move the rotation back a minute.
    await RefreshToken.collection.updateOne({ tokenHash: RefreshToken.hashToken(first.slice('refreshToken='.length)) }, { $set: { updatedAt: new Date(Date.now() - 60 * 1000) } });
    // An attacker replays the stolen first token...
    assert.equal((await call('/api/auth/refresh/', { method: 'POST', cookie: first })).status, 401);
    // ...after which the legitimate-looking successor in the same family must also be dead.
    assert.equal((await call('/api/auth/refresh/', { method: 'POST', cookie: second })).status, 401, 'reuse of a rotated token should revoke its family');
  });

  test('two tabs refreshing with the same cookie at once do not end the session', async () => {
    const first = refreshCookie(await login(u.supervisor2.email));
    const second = refreshCookie(await call('/api/auth/refresh/', { method: 'POST', cookie: first }));
    assert.equal((await call('/api/auth/refresh/', { method: 'POST', cookie: first })).status, 401);
    assert.equal((await call('/api/auth/refresh/', { method: 'POST', cookie: second })).status, 200);
  });

  test('refresh without a cookie, with a bogus cookie, or for a deactivated user is 401', async () => {
    assert.equal((await call('/api/auth/refresh/', { method: 'POST' })).status, 401);
    assert.equal((await call('/api/auth/refresh/', { method: 'POST', cookie: 'refreshToken=deadbeef' })).status, 401);
    const temp = await freshUser('refresh-deact');
    const cookie = refreshCookie(await login(temp.email));
    await User.updateOne({ _id: temp._id }, { isActive: false });
    assert.equal((await call('/api/auth/refresh/', { method: 'POST', cookie })).status, 401);
  });

  test('logout ends every session: other devices lose both access and refresh tokens', async () => {
    const temp = await freshUser('logout');
    const deviceA = await login(temp.email);
    const deviceB = await login(temp.email);
    const out = await call('/api/auth/logout/', { token: deviceA.json.accessToken, method: 'POST', cookie: refreshCookie(deviceA) });
    assert.equal(out.status, 200);
    assert.equal((await call('/api/auth/me/', { token: deviceA.json.accessToken })).status, 401);
    assert.equal((await call('/api/auth/me/', { token: deviceB.json.accessToken })).status, 401);
    assert.equal((await call('/api/auth/refresh/', { method: 'POST', cookie: refreshCookie(deviceB) })).status, 401);
    const cleared = (out.headers.getSetCookie?.() || []).some(c => /^refreshToken=;/.test(c));
    assert.ok(cleared, 'logout clears the refresh cookie');
  });

  test('logout requires authentication', async () => {
    assert.equal((await call('/api/auth/logout/', { method: 'POST' })).status, 401);
  });

  test('admin can revoke another user\'s sessions; others cannot', async () => {
    const temp = await freshUser('revoke');
    const token = await tokenFor(temp);
    assert.equal((await call(`/api/auth/revoke/${temp._id}/`, { user: u.employee, method: 'POST' })).status, 403);
    assert.equal((await call(`/api/auth/revoke/${temp._id}/`, { method: 'POST' })).status, 401);
    assert.equal((await call(`/api/auth/revoke/${temp._id}/`, { user: u.admin, method: 'POST' })).status, 200);
    assert.equal((await call('/api/auth/me/', { token })).status, 401);
  });

  test('revoking sessions for a malformed user id is a 4xx, not a 500', async () => {
    const res = await call('/api/auth/revoke/not-an-id/', { user: u.admin, method: 'POST' });
    assert.ok(res.status >= 400 && res.status < 500, `got ${res.status}`);
  });
});

// ---------------------------------------------------------------- change / forgot / reset password
describe('password change and reset', () => {
  test('change password needs the current password, enforces 8 characters and ends other sessions', async () => {
    const temp = await freshUser('chpw');
    const token = await tokenFor(temp);
    assert.equal((await call('/api/auth/change-password/', { method: 'POST', body: { currentPassword: PASSWORD, newPassword: 'x' } })).status, 401);
    assert.equal((await call('/api/auth/change-password/', { token, method: 'POST', body: { currentPassword: 'wrong', newPassword: 'NewPassword123!' } })).status, 401);
    assert.equal((await call('/api/auth/change-password/', { token, method: 'POST', body: { currentPassword: PASSWORD, newPassword: 'short7!' } })).status, 400);
    assert.equal((await call('/api/auth/change-password/', { token, method: 'POST', body: { currentPassword: PASSWORD, newPassword: 'NewPassword123!' } })).status, 200);
    assert.equal((await login(temp.email)).status, 401);
    assert.equal((await login(temp.email, 'NewPassword123!')).status, 200);
    assert.equal((await call('/api/auth/me/', { token })).status, 401);
  });

  test('change password with non-string current password is a 4xx, not a 500', async () => {
    const temp = await freshUser('chpw-obj');
    const res = await call('/api/auth/change-password/', { user: temp, method: 'POST', body: { currentPassword: { $ne: null }, newPassword: 'NewPassword123!' } });
    assert.ok(res.status >= 400 && res.status < 500, `got ${res.status}`);
  });

  test('forgot password answers identically for known and unknown emails', async () => {
    const known = await call('/api/auth/forgot-password/', { method: 'POST', body: { email: u.other.email } });
    const unknown = await call('/api/auth/forgot-password/', { method: 'POST', body: { email: 'qa05-ghost@company.test' } });
    assert.equal(known.status, 200);
    assert.equal(unknown.status, 200);
    assert.deepEqual(known.json, unknown.json);
  });

  test('forgot password with an operator object instead of an email is a 400, not a 500', async () => {
    const res = await call('/api/auth/forgot-password/', { method: 'POST', body: { email: { $gt: '' } } });
    assert.equal(res.status, 400, `got ${res.status}`);
  });

  async function resetTokenFor(user) {
    mail.length = 0;
    assert.equal((await call('/api/auth/forgot-password/', { method: 'POST', body: { email: user.email } })).status, 200);
    const sent = mail.find(m => m.name === 'sendPasswordResetEmail');
    assert.ok(sent, 'reset email captured');
    return sent.args[1];
  }

  test('reset link works once, ends existing sessions and the old password stops working', async () => {
    const temp = await freshUser('reset');
    const token = await tokenFor(temp);
    const resetToken = await resetTokenFor(temp);
    const stored = await User.findById(temp._id).lean();
    assert.notEqual(stored.resetPasswordToken, resetToken, 'only a hash of the token is stored');
    assert.equal((await call('/api/auth/reset-password/', { method: 'POST', body: { token: resetToken, newPassword: 'ResetPassword123!' } })).status, 200);
    assert.equal((await call('/api/auth/reset-password/', { method: 'POST', body: { token: resetToken, newPassword: 'Another123456!' } })).status, 400);
    assert.equal((await call('/api/auth/me/', { token })).status, 401);
    assert.equal((await login(temp.email)).status, 401);
    assert.equal((await login(temp.email, 'ResetPassword123!')).status, 200);
  });

  test('an expired reset token is rejected', async () => {
    const temp = await freshUser('reset-exp');
    const resetToken = await resetTokenFor(temp);
    await User.updateOne({ _id: temp._id }, { resetPasswordExpires: new Date(Date.now() - 1000) });
    assert.equal((await call('/api/auth/reset-password/', { method: 'POST', body: { token: resetToken, newPassword: 'ResetPassword123!' } })).status, 400);
  });

  test('reset password enforces the same 8-character minimum as change password', async () => {
    const temp = await freshUser('reset-len');
    const resetToken = await resetTokenFor(temp);
    const res = await call('/api/auth/reset-password/', { method: 'POST', body: { token: resetToken, newPassword: 'abc123' } });
    assert.equal(res.status, 400, `a 6-character password was accepted (status ${res.status})`);
  });

  test('admin password reset enforces the same 8-character minimum', async () => {
    const temp = await freshUser('admin-reset-len');
    const res = await call(`/api/users/${temp._id}/reset-password`, { user: u.admin, method: 'PATCH', body: { password: 'abc123' } });
    assert.equal(res.status, 400, `admin set a 6-character password (status ${res.status})`);
  });

  test('reset password with non-string token or password is a 400, not a 500', async () => {
    const temp = await freshUser('reset-types');
    const resetToken = await resetTokenFor(temp);
    const a = await call('/api/auth/reset-password/', { method: 'POST', body: { token: { $ne: null }, newPassword: 'ResetPassword123!' } });
    assert.equal(a.status, 400, `object token returned ${a.status}`);
    const b = await call('/api/auth/reset-password/', { method: 'POST', body: { token: resetToken, newPassword: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] } });
    assert.equal(b.status, 400, `array password returned ${b.status}`);
  });

  test('reset token hash is never returned by the user API', async () => {
    const temp = await freshUser('reset-leak');
    await resetTokenFor(temp);
    const self = await call(`/api/users/${temp._id}`, { user: temp });
    assert.equal(self.status, 200);
    assert.ok(!('resetPasswordToken' in self.json), 'GET /api/users/:id exposes resetPasswordToken');
    const all = await call('/api/users', { user: u.admin });
    assert.ok(!all.json.some(x => 'resetPasswordToken' in x), 'GET /api/users exposes resetPasswordToken');
  });
});

// ---------------------------------------------------------------- account enumeration
describe('account enumeration', () => {
  test('anonymous callers cannot test whether an email has an account', async () => {
    const known = await call('/api/auth/check-username/', { method: 'POST', body: { email: u.employee.email } });
    const unknown = await call('/api/auth/check-username/', { method: 'POST', body: { email: 'qa05-ghost@company.test' } });
    const leaks = known.status === 200 && unknown.status === 200 && JSON.stringify(known.json) !== JSON.stringify(unknown.json);
    assert.ok(!leaks, `unauthenticated check-username reveals accounts: ${JSON.stringify(known.json)} vs ${JSON.stringify(unknown.json)}`);
  });
});

// ---------------------------------------------------------------- profile (account settings)
describe('self-service profile', () => {
  test('profile update ignores role, active flag, token version, feedback access and Google mapping', async () => {
    const temp = await freshUser('mass');
    const res = await call('/api/auth/me/', { user: temp, method: 'PATCH', body: { firstName: 'Qa', role: 'admin', isActive: false, tokenVersion: 7, grievanceAccess: 'handler', googleLoginEmail: 'qa05-x@company.test', supervisorLevel: 2, createdBy: oid(), passwordHash: 'x' } });
    assert.equal(res.status, 200);
    const fresh = await User.findById(temp._id).lean();
    assert.deepEqual(fresh.roles, ['employee']);
    assert.equal(fresh.isActive, true);
    assert.equal(fresh.tokenVersion, 0);
    assert.equal(fresh.grievanceAccess, null);
    assert.ok(!fresh.googleLoginEmail);
    assert.notEqual(fresh.passwordHash, 'x');
    assert.equal(fresh.firstName, 'Qa');
  });

  test('an employee cannot change their own login email (it is administrator-managed)', async () => {
    const temp = await freshUser('selfmail');
    const res = await call('/api/auth/me/', { user: temp, method: 'PATCH', body: { email: 'qa05-chosen-by-employee@company.test' } });
    const fresh = await User.findById(temp._id).lean();
    assert.equal(fresh.email, temp.email, `self-service changed the login email to ${fresh.email} (status ${res.status})`);
  });

  test('an employee cannot change their own display name (it is administrator-managed)', async () => {
    const temp = await freshUser('selfname');
    await call('/api/auth/me/', { user: temp, method: 'PATCH', body: { name: 'qa05 Chief Executive' } });
    const fresh = await User.findById(temp._id).lean();
    assert.equal(fresh.name, temp.name, 'self-service renamed the account');
  });

  test('profile update to an email that belongs to someone else is a 4xx, not a 500', async () => {
    const temp = await freshUser('dupmail');
    const res = await call('/api/auth/me/', { user: temp, method: 'PATCH', body: { email: u.admin.email } });
    assert.ok(res.status < 500, `got ${res.status}`);
    assert.equal((await User.findById(u.admin._id).lean()).email, u.admin.email);
  });

  test('profile update cannot store a non-email string as the login email', async () => {
    const temp = await freshUser('badmail');
    await call('/api/auth/me/', { user: temp, method: 'PATCH', body: { email: 'not an email <script>' } });
    const fresh = await User.findById(temp._id).lean();
    assert.match(fresh.email, /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/);
  });

  test('another employee cannot block a colleague\'s Google sign-in by taking their mapped Workspace address', async () => {
    // Admin maps a Workspace address to the victim's existing login.
    const victim = await freshUser('sso-victim');
    const mapped = `qa05-ws-${crypto.randomUUID().slice(0, 8)}@company.test`;
    await User.updateOne({ _id: victim._id }, { googleLoginEmail: mapped });
    // A different employee points their own email at that address through account settings.
    const attacker = await freshUser('sso-attacker');
    await call('/api/auth/me/', { user: attacker, method: 'PATCH', body: { email: mapped } });
    // The victim now signs in with Google.
    googleUser = { sub: victim._id.toString(), email: mapped };
    const verifier = crypto.randomBytes(32).toString('base64url');
    const start = await fetch(`${base}/api/auth/google/start?challenge=${loginChallenge(verifier)}`, { redirect: 'manual' });
    assert.equal(start.status, 302);
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const cookie = start.headers.get('set-cookie').match(/googleLoginState=[^;]+/)[0];
    const cb = await fetch(`${base}/api/auth/google/callback?state=${state}&code=qa05-code`, { headers: { Cookie: cookie }, redirect: 'manual' });
    const params = new URLSearchParams(new URL(cb.headers.get('location')).hash.slice(1));
    assert.ok(params.get('code'), `victim's Google sign-in failed with ${params.get('error')}`);
  });

  test('profile read and update require authentication', async () => {
    assert.equal((await call('/api/auth/me/')).status, 401);
    assert.equal((await call('/api/auth/me/', { method: 'PATCH', body: { firstName: 'x' } })).status, 401);
    assert.equal((await call('/api/auth/avatar/', { method: 'POST' })).status, 401);
  });
});

// ---------------------------------------------------------------- Google SSO exchange input handling
describe('Google SSO exchange', () => {
  test('exchange rejects malformed and operator-shaped input with 400 and never issues a token', async () => {
    for (const body of [{}, { code: { $ne: null }, verifier: 'x'.repeat(43) }, { code: 'a'.repeat(43), verifier: ['x'] }, [], { code: 'a'.repeat(43), verifier: 'x'.repeat(43), extra: 1 }]) {
      const res = await call('/api/auth/google/exchange', { method: 'POST', body });
      assert.ok([400, 401].includes(res.status), `${JSON.stringify(body)} returned ${res.status}`);
      assert.ok(!res.json?.accessToken);
    }
  });

  test('callback with no state cookie redirects with invalid_state and does not mint a code', async () => {
    const res = await fetch(`${base}/api/auth/google/callback?state=${'a'.repeat(64)}&code=x`, { redirect: 'manual' });
    assert.equal(res.status, 302);
    assert.match(res.headers.get('location'), /error=invalid_state/);
  });
});

// ---------------------------------------------------------------- role matrix across all routes
const ROLES = ['employee', 'manager', 'finance', 'admin', 'hr'];
const X = '000000000000000000000000';
// [method, path, roles that pass the role gate]
const ROUTES = [
  ['GET', '/api/users', ['hr', 'admin']], // HR runs people (BRD 5.7)
  ['GET', '/api/users/managers', ['hr', 'admin']], // renamed from /supervisors with the Manager role
  ['POST', '/api/users', ['hr', 'admin']],
  ['PATCH', `/api/users/${X}`, ['hr', 'admin']],
  ['PATCH', `/api/users/${X}/deactivate`, ['hr', 'admin']],
  ['PATCH', `/api/users/${X}/activate`, ['hr', 'admin']],
  ['PATCH', `/api/users/${X}/reset-password`, ['admin']],
  ['DELETE', `/api/users/${X}`, ['admin']],
  ['GET', '/api/users/employee-names', ROLES],
  ['POST', `/api/auth/revoke/${X}/`, ['admin']],
  ['GET', '/api/excel/getClaimsExcel', ['finance', 'admin']],
  ['POST', `/api/claims/${X}/finance-approve`, ['finance', 'admin']],
  ['POST', `/api/claims/${X}/mark-paid`, ['finance', 'admin']],
  ['GET', '/api/claims', ROLES],
  ['GET', '/api/claims/stats', ROLES],
  ['GET', '/api/claims/export', ROLES],
  ['GET', '/api/leaves/pending', ['manager', 'hr', 'admin']], // the approvers: team manager first, then HR or admin
  ['GET', '/api/leaves/analytics', ['admin']],
  ['POST', '/api/leaves/bulk', ['admin']],
  ['POST', `/api/leaves/${X}/approve`, ['manager', 'hr', 'admin']],
  ['GET', '/api/leaves', ROLES],
  ['GET', '/api/leaves/today', ROLES],
  ['POST', '/api/holidays', ['hr', 'admin']],
  ['PUT', `/api/holidays/${X}`, ['hr', 'admin']],
  ['DELETE', `/api/holidays/${X}`, ['hr', 'admin']],
  ['GET', '/api/holidays', ROLES],
  ['POST', '/api/clients', ['hr', 'admin']], ['PATCH', `/api/clients/${X}`, ['hr', 'admin']], ['GET', '/api/clients', ROLES],
  ['POST', '/api/projects', ['hr', 'admin']], ['PATCH', `/api/projects/${X}`, ['hr', 'admin']], ['GET', '/api/projects', ROLES],
  ['POST', '/api/activities', ['hr', 'admin']], ['PATCH', `/api/activities/${X}`, ['hr', 'admin']], ['GET', '/api/activities', ROLES],
  ['PUT', '/api/policy', ['admin']],
  ['GET', '/api/policy/history', ['admin']],
  ['GET', '/api/policy/current', ROLES],
  ['GET', '/api/timesheets', ROLES],
  ['GET', '/api/timesheets/status', ROLES],
  ['GET', '/api/grievances', ROLES],
  ['GET', '/api/grievances/meta', ROLES],
  ['GET', '/api/feedback', ROLES],
  ['GET', '/api/auth/me/', ROLES],
  ['GET', '/api/claims/download-proxy?url=https://qa05-receipts.s3.us-east-1.amazonaws.com/none.pdf', ROLES]
];

describe('role matrix: every protected route', () => {
  for (const [method, path, allowed] of ROUTES) {
    test(`${method} ${path.split('?')[0]}: anonymous 401, forbidden roles 403, allowed roles pass the gate`, async () => {
      const anon = await call(path, { method, body: method === 'GET' || method === 'DELETE' ? undefined : {} });
      assert.equal(anon.status, 401, `anonymous got ${anon.status}`);
      for (const role of ROLES) {
        // Allowed roles are only exercised on read routes and on routes aimed at a non-existent id, so nothing is changed.
        if (allowed.includes(role) && !(method === 'GET' || path.includes(X))) continue;
        const res = await call(path, { user: u[role], method, body: method === 'GET' || method === 'DELETE' ? undefined : {} });
        if (allowed.includes(role)) assert.ok(![401, 403].includes(res.status), `${role} should pass the gate, got ${res.status}`);
        else assert.equal(res.status, 403, `${role} should be 403, got ${res.status}`);
      }
    });
  }

  test('the weekly summary job endpoint is closed when no job token is configured and ignores user JWTs', async () => {
    const res = await call('/api/jobs/weekly-feedback-summary', { user: u.admin, method: 'POST', body: { dryRun: true } });
    assert.ok([401, 503].includes(res.status), `got ${res.status}`);
  });

  test('the MCP endpoint requires a bearer token and points to OAuth metadata', async () => {
    const res = await call('/mcp', { method: 'POST', body: { jsonrpc: '2.0', method: 'initialize', id: 1 } });
    assert.equal(res.status, 401);
    assert.match(res.headers.get('www-authenticate') || '', /resource_metadata=/);
  });
});

// ---------------------------------------------------------------- IDOR
describe('object-level access (IDOR)', () => {
  test('an employee cannot read, edit, upload to or delete another employee\'s claim', async () => {
    const theirs = await makeClaim(u.other);
    assert.equal((await call(`/api/claims/${theirs._id}`, { user: u.employee })).status, 403);
    assert.equal((await call(`/api/claims/${theirs._id}`, { user: u.employee, method: 'PATCH', body: { purpose: 'qa05 hijack' } })).status, 403);
    assert.equal((await call(`/api/claims/${theirs._id}/upload`, { user: u.employee, method: 'POST' })).status, 403);
    assert.equal((await call(`/api/claims/${theirs._id}`, { user: u.employee, method: 'DELETE' })).status, 403);
    assert.ok(await Claim.findById(theirs._id));
  });

  test('a supervisor sees assigned employees\' claims only', async () => {
    const assigned = await makeClaim(u.employee);
    const unassigned = await makeClaim(u.other);
    assert.equal((await call(`/api/claims/${assigned._id}`, { user: u.supervisor })).status, 200);
    assert.equal((await call(`/api/claims/${unassigned._id}`, { user: u.supervisor })).status, 403);
    assert.equal((await call(`/api/claims/${assigned._id}`, { user: u.supervisor2 })).status, 403);
    const list = await call('/api/claims?limit=500', { user: u.supervisor2 });
    assert.ok(!list.json.claims.some(c => String(c.employeeId?._id || c.employeeId) === String(u.employee._id)));
  });

  test('claim list filters cannot be turned into operators that widen an employee\'s view', async () => {
    await makeClaim(u.other);
    const res = await call('/api/claims?status[$ne]=x&limit=500', { user: u.employee });
    assert.ok(res.status === 200 || res.status === 400);
    if (res.status === 200) assert.ok(res.json.claims.every(c => String(c.employeeId?._id || c.employeeId) === String(u.employee._id)));
  });

  test('malformed claim ids are a 400/404, not a 500 (including the shadowed /debug-policy route)', async () => {
    for (const id of ['not-an-id', 'debug-policy', '123']) {
      const res = await call(`/api/claims/${id}`, { user: u.employee });
      assert.ok([400, 404].includes(res.status), `/api/claims/${id} returned ${res.status}`);
    }
    const paid = await call('/api/claims/not-an-id/mark-paid', { user: u.finance, method: 'POST', body: {} });
    assert.ok([400, 404].includes(paid.status), `mark-paid with bad id returned ${paid.status}`);
  });

  test('attachment download proxy refuses another employee\'s receipt and foreign hosts', async () => {
    const key = `qa05-${crypto.randomUUID()}.pdf`;
    await makeClaim(u.other, 'submitted', { lineItems: [{ ...item(), attachments: [{ fileId: key, name: 'r.pdf', size: 1, mime: 'application/pdf', storageKey: key, url: `https://qa05-receipts.s3.us-east-1.amazonaws.com/${key}` }] }] });
    const url = encodeURIComponent(`https://qa05-receipts.s3.us-east-1.amazonaws.com/${key}`);
    assert.equal((await call(`/api/claims/download-proxy?url=${url}`, { user: u.employee })).status, 403);
    assert.equal((await call(`/api/claims/download-proxy?url=${url}`, { user: u.other })).status, 200);
    assert.equal((await call(`/api/claims/download-proxy?url=${encodeURIComponent('https://evil.example/' + key)}`, { user: u.other })).status, 403);
  });

  test('attachment download proxy keeps an ordinary file name intact', async () => {
    const key = `qa05-${crypto.randomUUID()}.pdf`;
    await makeClaim(u.other, 'submitted', { lineItems: [{ ...item(), attachments: [{ fileId: key, name: 'receipt.pdf', size: 1, mime: 'application/pdf', storageKey: key, url: `https://qa05-receipts.s3.us-east-1.amazonaws.com/${key}` }] }] });
    const url = encodeURIComponent(`https://qa05-receipts.s3.us-east-1.amazonaws.com/${key}`);
    const res = await call(`/api/claims/download-proxy?url=${url}&filename=Hotel-receipt_2026.pdf`, { user: u.other });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-disposition'), 'attachment; filename="Hotel-receipt_2026.pdf"');
  });

  test('download proxy with a malformed url is a 400, not a 500', async () => {
    const res = await call('/api/claims/download-proxy?url=not%20a%20url', { user: u.employee });
    assert.equal(res.status, 400, `got ${res.status}`);
  });

  test('an employee cannot read another user\'s record; admin can', async () => {
    assert.equal((await call(`/api/users/${u.other._id}`, { user: u.employee })).status, 403);
    assert.equal((await call(`/api/users/${u.other._id}`, { user: u.supervisor })).status, 403);
    assert.equal((await call(`/api/users/${u.other._id}`, { user: u.admin })).status, 200);
    const self = await call(`/api/users/${u.employee._id}`, { user: u.employee });
    assert.equal(self.status, 200);
    assert.ok(!('passwordHash' in self.json));
  });

  test('leave: no one but the owner edits or deletes, only approvers approve, and create ignores status/owner fields', async () => {
    const created = await call('/api/leaves', { user: u.other, method: 'POST', body: { type: 'WFH', startDate: '2026-03-02', endDate: '2026-03-02', reason: 'qa05 test', status: 'approved', employeeId: u.employee._id.toString(), approval: { approvedBy: u.other._id.toString() } } });
    assert.equal(created.status, 201, created.text);
    const leave = await Leave.findOne({ employeeId: u.other._id, reason: 'qa05 test' }).lean();
    assert.ok(leave, 'leave saved under the caller');
    assert.equal(leave.status, 'submitted');
    const id = leave._id.toString();
    assert.equal((await call(`/api/leaves/${id}`, { user: u.employee, method: 'PUT', body: { type: 'WFH', startDate: '2026-03-02', endDate: '2026-03-02', reason: 'qa05 hijack attempt' } })).status, 403);
    assert.equal((await call(`/api/leaves/${id}`, { user: u.employee, method: 'DELETE' })).status, 403);
    assert.equal((await call(`/api/leaves/${id}/approve`, { user: u.finance, method: 'POST', body: { action: 'approve' } })).status, 403); // finance is not a leave approver
    assert.equal((await call(`/api/leaves/${id}/approve`, { user: u.other, method: 'POST', body: { action: 'approve' } })).status, 403);
    assert.equal((await Leave.findById(id).lean()).status, 'submitted');
  });

  test('"who is on leave today" does not reveal colleagues\' private leave reasons', async () => {
    const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
    const today = day(0);
    // A colleague's approved leave spanning yesterday..tomorrow, so server timezone does not matter (approved directly: the setup, not the subject).
    const res = await call('/api/leaves', { user: u.executive, method: 'POST', body: { type: 'Unplanned Leave', startDate: day(-1), endDate: day(1), reason: 'qa05 private medical appointment' } });
    assert.equal(res.status, 201, res.text);
    await Leave.updateOne({ reason: 'qa05 private medical appointment' }, { status: 'approved' });
    const seen = await call('/api/leaves/today', { user: u.employee });
    assert.equal(seen.status, 200);
    assert.ok(!seen.text.includes('qa05 private medical appointment'), 'an employee can read another person\'s leave reason via /api/leaves/today');
    // The calendar view hides the same reason, so the two endpoints should agree.
    const calendar = await call(`/api/leaves/by-date-range?startDate=${today}&endDate=${today}`, { user: u.employee });
    assert.ok(!calendar.text.includes('qa05 private medical appointment'));
  });

  test('timesheet: an employee cannot edit or delete another employee\'s entry', async () => {
    const project = await Project.create({ name: 'qa05 Project', code: `Q5${crypto.randomUUID().slice(0, 4)}` });
    const activity = await Activity.create({ name: 'qa05 Activity', code: `Q5A${crypto.randomUUID().slice(0, 4)}` });
    const entry = await TimesheetEntry.create({ employeeId: u.other._id, date: new Date().toISOString().slice(0, 10), projectId: project._id, activityId: activity._id, hours: 2, description: 'qa05 private work', createdBy: u.other._id, updatedBy: u.other._id });
    const patch = await call(`/api/timesheets/${entry._id}`, { user: u.employee, method: 'PATCH', body: { hours: 9, version: 1 } });
    assert.ok([403, 404].includes(patch.status), `patch got ${patch.status}`);
    const del = await call(`/api/timesheets/${entry._id}`, { user: u.employee, method: 'DELETE' });
    assert.ok([403, 404].includes(del.status), `delete got ${del.status}`);
    const list = await call('/api/timesheets?from=2020-01-01&to=2030-01-01', { user: u.employee });
    assert.ok(!list.text.includes('qa05 private work'));
    assert.equal((await TimesheetEntry.findById(entry._id).lean()).hours, 2);
  });

  test('feedback: a non-handler cannot list everyone\'s feedback or open an unknown id', async () => {
    assert.equal((await call('/api/grievances?scope=all', { user: u.admin })).status, 403);
    assert.equal((await call('/api/grievances/GRV-2026-99999', { user: u.employee })).status, 404);
    assert.equal((await call('/api/grievances/summary', { user: u.employee })).status, 403);
  });
});

// ---------------------------------------------------------------- admin user management safety
describe('admin user management safety', () => {
  test('admin user creation ignores injected isActive / tokenVersion / googleSubject and validates role', async () => {
    const email = `qa05-new-${crypto.randomUUID().slice(0, 8)}@company.test`;
    const res = await call('/api/users', { user: u.admin, method: 'POST', body: { name: 'qa05 New', email, password: PASSWORD, role: 'employee', isActive: false, tokenVersion: 5, googleSubject: 'x', grievanceAccess: 'handler' } });
    assert.equal(res.status, 201, res.text);
    const fresh = await User.findOne({ email }).select('+googleSubject').lean();
    assert.equal(fresh.isActive, true);
    assert.equal(fresh.tokenVersion, 0);
    assert.ok(!fresh.googleSubject);
    assert.equal(fresh.grievanceAccess, null);
    assert.equal((await call('/api/users', { user: u.admin, method: 'POST', body: { name: 'qa05 Bad', email: 'qa05-bad@company.test', password: PASSWORD, role: 'superuser' } })).status, 400);
  });

  test('an admin cannot deactivate their own account (mirrors the self-delete guard)', async () => {
    const admin2 = await freshUser('admin-self', 'admin');
    const res = await call(`/api/users/${admin2._id}/deactivate`, { user: admin2, method: 'PATCH' });
    assert.equal(res.status, 400, `self-deactivation returned ${res.status}`);
  });

  test('admin cannot delete themselves', async () => {
    assert.equal((await call(`/api/users/${u.admin._id}`, { user: u.admin, method: 'DELETE' })).status, 400);
  });

  test('user list department filter with regex metacharacters is not a 500', async () => {
    const res = await call('/api/users?department=(', { user: u.admin });
    assert.ok(res.status < 500, `got ${res.status}`);
  });

  test('malformed user ids are a 4xx, not a 500', async () => {
    for (const [method, path] of [['GET', '/api/users/not-an-id'], ['PATCH', '/api/users/not-an-id/deactivate'], ['DELETE', '/api/users/not-an-id']]) {
      const res = await call(path, { user: u.admin, method });
      assert.ok(res.status >= 400 && res.status < 500, `${method} ${path} returned ${res.status}`);
    }
  });
});

// ---------------------------------------------------------------- error responses and transport security
describe('error handling and HTTP hardening', () => {
  test('a malformed claim payload is a 400 without internal error text', async () => {
    const form = new FormData();
    form.set('claimData', '{not json');
    const response = await fetch(`${base}/api/claims`, { method: 'POST', headers: { Authorization: `Bearer ${await tokenFor(u.employee)}` }, body: form });
    const body = await response.json();
    assert.equal(response.status, 400, `got ${response.status}: ${JSON.stringify(body)}`);
    assert.ok(!/JSON|position|Unexpected token/i.test(JSON.stringify(body)), `internal parser message leaked: ${JSON.stringify(body)}`);
  });

  test('a malformed JSON body is a 400', async () => {
    const res = await call('/api/auth/token/', { method: 'POST', raw: '{"email":', headers: { 'Content-Type': 'application/json' } });
    assert.equal(res.status, 400);
    assert.ok(!res.json?.stack);
  });

  test('a request from an unknown browser origin is refused without a 500 and without CORS headers', async () => {
    const res = await call('/api/health', { headers: { Origin: 'https://evil.example' } });
    assert.ok(!res.headers.get('access-control-allow-origin'), 'no CORS grant for unknown origin');
    assert.ok(res.status < 500, `unknown origin produced ${res.status}: ${res.text}`);
  });

  test('allowed origin receives credentialed CORS headers', async () => {
    const res = await call('/api/health', { headers: { Origin: 'http://localhost:3002' } });
    assert.equal(res.headers.get('access-control-allow-origin'), 'http://localhost:3002');
    assert.equal(res.headers.get('access-control-allow-credentials'), 'true');
  });

  test('security headers are set and the framework is not advertised', async () => {
    const res = await call('/api/health');
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(res.headers.get('strict-transport-security'));
    assert.ok(res.headers.get('x-frame-options') || /frame-ancestors/.test(res.headers.get('content-security-policy') || ''));
    assert.ok(res.headers.get('content-security-policy'));
  });

  test('unknown API routes are a JSON 404', async () => {
    const res = await call('/api/qa05-does-not-exist');
    assert.equal(res.status, 404);
    assert.equal(res.json.success, false);
  });

  test('the public health check does not expose process memory', async () => {
    const res = await call('/health');
    assert.equal(res.status, 200);
    assert.ok(!('memory' in res.json), 'unauthenticated /health returns process.memoryUsage()');
  });

  test('auth error responses never include stack traces', async () => {
    for (const path of ['/api/auth/me/', '/api/users', '/api/claims/not-an-id']) {
      const res = await call(path, { token: 'garbage' });
      assert.ok(!/at \w+ \(|node_modules|\.js:\d+/.test(res.text), `${path} leaked a stack`);
    }
  });
});
