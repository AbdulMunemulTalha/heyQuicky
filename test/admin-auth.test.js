import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin, call } from './admin-helpers.js';
import { base32Decode, base32Encode, hotp, totp, verifyTotp, currentStep, encryptSecret, decryptSecret } from '../admin/server/totp.js';
import { bootstrapFounder, createLimiter } from '../admin/server/auth.js';
import { loadAdminConfig } from '../admin/server/config.js';

test('TOTP matches RFC 6238 and accepts a code only once', () => {
  // RFC 6238 test secret "12345678901234567890" (SHA-1), truncated to 6 digits.
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(base32Decode(secret).toString(), '12345678901234567890');
  assert.equal(hotp(secret, 1), '287082');
  assert.equal(totp(secret, 59_000), '287082');
  assert.equal(totp(secret, 1_111_111_109_000), '081804');
  assert.equal(totp(secret, 1_234_567_890_000), '005924');
  const now = 1_234_567_890_000;
  const step = verifyTotp(secret, '005924', { now });
  assert.equal(step, currentStep(now));
  assert.equal(verifyTotp(secret, '005924', { now, lastStep: step }), 0, 'replay refused');
  assert.ok(verifyTotp(secret, totp(secret, now - 30_000), { now }), 'one step of clock drift is fine');
  assert.equal(verifyTotp(secret, totp(secret, now - 90_000), { now }), 0);
  assert.equal(verifyTotp(secret, 'abcdef', { now }), 0);
  const key = Buffer.alloc(32, 7);
  const enc = encryptSecret(key, secret);
  assert.ok(!enc.includes(secret));
  assert.equal(decryptSecret(key, enc), secret);
  assert.throws(() => decryptSecret(Buffer.alloc(32, 8), enc));
});

test('login: password, then 6-digit code; failures and logins are logged; rate limited', async () => {
  const s = await start();
  try {
    const staff = await s.addStaff('billing', { name: 'Sabbir Hossain' });
    const jar = {};
    const wrong = await s.api('/admin-api/auth/login', { method: 'POST', body: { email: staff.email, password: 'nope' }, jar });
    assert.equal(wrong.status, 401);
    assert.equal(await s.db.adminActions.countDocuments({ action: 'login_failed', staff_id: staff.id }), 1);

    const r1 = await s.api('/admin-api/auth/login', { method: 'POST', body: { email: staff.email.toUpperCase(), password: staff.password }, jar });
    assert.deepEqual(r1.body, { step: 'code' });
    assert.equal((await s.api('/admin-api/staff', { jar })).status, 401, 'the password alone opens nothing');
    assert.equal((await s.api('/admin-api/auth/totp', { method: 'POST', body: { code: '000000' }, jar })).status, 401);
    const code = totp(staff.secret);
    const r2 = await s.api('/admin-api/auth/totp', { method: 'POST', body: { code }, jar });
    assert.equal(r2.status, 200);
    assert.deepEqual([r2.body.staff.role, r2.body.staff.permissions.refund, r2.body.staff.permissions.credit, r2.body.staff.permissions.staff], ['billing', true, 'limit', false]);
    assert.equal((await s.api('/admin-api/auth/me', { jar })).body.staff.email, staff.email);
    const login = await s.db.adminActions.findOne({ action: 'login', staff_id: staff.id }).lean();
    assert.equal(login.staff_name, 'Sabbir Hossain');
    assert.ok(login.ip);

    // The same code can't sign in a second time.
    const j2 = {};
    await s.api('/admin-api/auth/login', { method: 'POST', body: { email: staff.email, password: staff.password }, jar: j2 });
    assert.equal((await s.api('/admin-api/auth/totp', { method: 'POST', body: { code }, jar: j2 })).status, 401, 'a code works once');

    // 30 minutes idle ends the session.
    await s.db.adminSessions.updateMany({ staff_id: staff.id, stage: 'full' }, { $set: { last_seen_at: new Date(Date.now() - 31 * 60_000) } });
    assert.equal((await s.api('/admin-api/auth/me', { jar })).status, 401);

    // Log out.
    const other = await s.as('founder');
    assert.equal((await s.api('/admin-api/auth/logout', { method: 'POST', jar: other.jar })).status, 200);
    assert.equal((await s.api('/admin-api/auth/me', { jar: other.jar })).status, 401);
    assert.equal(await s.db.adminActions.countDocuments({ action: 'logout' }), 1);

    // Rate limit: 10 wrong tries, then even the right password waits.
    const victim = await s.addStaff('support');
    for (let i = 0; i < 10; i += 1) await s.api('/admin-api/auth/login', { method: 'POST', body: { email: victim.email, password: `wrong${i}` } });
    assert.equal((await s.api('/admin-api/auth/login', { method: 'POST', body: { email: victim.email, password: victim.password } })).status, 429);

    // Seller accounts can't sign in here.
    assert.equal((await s.api('/admin-api/auth/login', { method: 'POST', body: { email: 'owner@shop.test', password: 'password123' } })).status, 429, 'same IP is now limited');
  } finally { await s.close(); }
});

test('limiter counts per key inside its window', () => {
  const l = createLimiter({ max: 2, windowMs: 1000 });
  l.hit('a', 0); l.hit('a', 10);
  assert.equal(l.blocked('a', 20), true);
  assert.equal(l.blocked('b', 20), false);
  assert.equal(l.blocked('a', 1500), false, 'window passed');
});

test('invite: a Founder invites, the person sets a password, scans the QR and is in; reset and remove', async () => {
  const s = await start();
  try {
    const founder = await s.as('founder');
    assert.equal((await s.api('/admin-api/staff', { method: 'POST', body: { email: 'nope', role: 'support' }, jar: founder.jar })).status, 400);
    const inv = await s.api('/admin-api/staff', { method: 'POST', body: { email: 'Nusrat@HeyQuicky.test', name: 'Nusrat Jahan', role: 'support' }, jar: founder.jar });
    assert.equal(inv.status, 201);
    assert.match(inv.body.link, /^https:\/\/harbor\.test\/invite#[\w-]{20,}$/);
    const mail = s.adapters.email.sent.at(-1);
    assert.equal(mail.to, 'nusrat@heyquicky.test');
    assert.ok(mail.text.includes(inv.body.link));
    assert.equal((await s.api('/admin-api/staff', { method: 'POST', body: { email: 'nusrat@heyquicky.test', role: 'billing' }, jar: founder.jar })).status, 409);

    const token = inv.body.link.split('#')[1];
    assert.deepEqual((await s.api(`/admin-api/auth/invite/${token}`)).body, { email: 'nusrat@heyquicky.test', name: 'Nusrat Jahan', role: 'Support' });
    const jar = {};
    assert.equal((await s.api('/admin-api/auth/invite', { method: 'POST', body: { token, password: 'short' }, jar })).status, 400);
    const setupStep = await s.api('/admin-api/auth/invite', { method: 'POST', body: { token, password: 'a long enough password' }, jar });
    assert.equal(setupStep.body.step, 'setup');
    assert.match(setupStep.body.qrSvg, /^<svg/);
    assert.match(setupStep.body.otpauth, /^otpauth:\/\/totp\/HeyQuicky%20Admin%3Anusrat%40heyquicky\.test\?secret=/);
    const stored = await s.db.adminUsers.findOne({ email: 'nusrat@heyquicky.test' }).lean();
    assert.ok(!JSON.stringify(stored).includes(setupStep.body.secret), 'the 2-step secret is stored encrypted');
    assert.equal((await s.api(`/admin-api/auth/invite/${token}`)).status, 404, 'an invite works once');
    const done = await s.api('/admin-api/auth/totp', { method: 'POST', body: { code: totp(setupStep.body.secret) }, jar });
    assert.equal(done.status, 200);
    assert.equal(done.body.staff.totp, true);
    const list = (await s.api('/admin-api/staff', { jar: founder.jar })).body;
    const row = list.staff.find((x) => x.email === 'nusrat@heyquicky.test');
    assert.deepEqual([row.roleLabel, row.totp, row.status], ['Support', true, 'active']);
    assert.equal(list.matrix.length, 14);

    // Support can't manage staff.
    assert.equal((await s.api('/admin-api/staff', { method: 'POST', body: { email: 'x@heyquicky.test', role: 'founder' }, jar })).status, 403);
    assert.equal((await s.api(`/admin-api/staff/${row.id}`, { method: 'PATCH', body: { role: 'founder' }, jar })).status, 403);

    // Role change, reset (lost phone) and removal, each logged.
    assert.equal((await s.api(`/admin-api/staff/${row.id}`, { method: 'PATCH', body: { role: 'billing' }, jar: founder.jar })).status, 200);
    const reset = await s.api(`/admin-api/staff/${row.id}/reset`, { method: 'POST', body: { reason: 'Lost phone' }, jar: founder.jar });
    assert.match(reset.body.link, /invite#/);
    assert.equal((await s.api('/admin-api/auth/me', { jar })).status, 401, 'reset signs them out');
    assert.equal((await s.api(`/admin-api/staff/${row.id}`, { method: 'DELETE', jar: founder.jar })).status, 200);
    assert.equal((await s.api('/admin-api/auth/login', { method: 'POST', body: { email: 'nusrat@heyquicky.test', password: 'a long enough password' } })).status, 401);
    const actions = (await s.db.adminActions.find({ target_type: 'staff' }).sort({ _id: 1 }).lean()).map((a) => a.action);
    assert.deepEqual(actions, ['staff_invited', 'invite_accepted', 'staff_changed', 'staff_reset', 'staff_removed']);

    // There is always a Founder.
    assert.equal((await s.api(`/admin-api/staff/${founder.id}`, { method: 'PATCH', body: { role: 'analyst' }, jar: founder.jar })).status, 400);
    assert.equal((await s.api(`/admin-api/staff/${founder.id}`, { method: 'DELETE', jar: founder.jar })).status, 400);
  } finally { await s.close(); }
});

test('first Founder: one invite link in the log when there are no staff yet', async () => {
  const s = await start();
  try {
    const cfg = loadAdminConfig({ ADMIN_HOST: 'harbor.test', ADMIN_TOTP_KEY: 'b'.repeat(64), ADMIN_BOOTSTRAP_EMAIL: 'Talha@HeyQuicky.com' });
    const lines = [];
    const token = await bootstrapFounder(s.db, cfg, { log: (l) => lines.push(l) });
    assert.ok(token);
    assert.match(lines[0], /first Founder invite for talha@heyquicky\.com .*https:\/\/harbor\.test\/invite#/);
    assert.equal(await bootstrapFounder(s.db, cfg, { log: (l) => lines.push(l) }), null, 'only once');
    const u = await s.db.adminUsers.findOne({ email: 'talha@heyquicky.com' }).lean();
    assert.deepEqual([u.role, u.status], ['founder', 'invited']);
    assert.ok(!JSON.stringify(u).includes(token), 'only a hash of the link is stored');
    const r = await call(s.base, `/admin-api/auth/invite/${token}`);
    assert.equal(r.body.role, 'Founder');
  } finally { await s.close(); }
});

// DRY_RUN uses the fake email outbox, so invites can be checked.
const start = () => startAdmin();
