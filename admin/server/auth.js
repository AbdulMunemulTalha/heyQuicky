import { createHash, randomBytes } from 'node:crypto';
import { Router } from 'express';
import QRCode from 'qrcode';
import { hashPassword, verifyPassword } from '../../src/auth.js';
import { normalizeEmail } from '../../src/db.js';
import { decryptSecret, encryptSecret, newTotpSecret, otpauthUrl, verifyTotp } from './totp.js';
import { clientIp, record } from './audit.js';
import { permissionsFor, ROLE_LABELS } from './permissions.js';

export const COOKIE = 'hq_admin_sid';
const PASSWORD_STAGE_MS = 10 * 60_000;
const SESSION_MS = 12 * 3_600_000;
const IDLE_MS = 30 * 60_000;
export const INVITE_DAYS = 7;
export const MIN_PASSWORD = 12;

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

export function readCookie(req, name = COOKIE) {
  for (const part of String(req.get('cookie') ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
}

function setCookie(res, value, { secure, maxAgeMs }) {
  // Host-only (no Domain), so it never goes to heyquicky.com.
  const parts = [`${COOKIE}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Strict'];
  if (secure) parts.push('Secure');
  parts.push(maxAgeMs > 0 ? `Max-Age=${Math.floor(maxAgeMs / 1000)}` : 'Max-Age=0');
  res.append('Set-Cookie', parts.join('; '));
}

// Login rate limit: 10 tries per 15 minutes per IP and per email, kept in memory.
export function createLimiter({ max = 10, windowMs = 15 * 60_000 } = {}) {
  const hits = new Map();
  return {
    blocked(key, now = Date.now()) {
      const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
      hits.set(key, list);
      return list.length >= max;
    },
    hit(key, now = Date.now()) {
      const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
      list.push(now);
      hits.set(key, list);
      if (hits.size > 10_000) hits.clear();
    },
    clear(key) { hits.delete(key); },
  };
}

export const staffView = (u) => ({
  id: u._id,
  email: u.email,
  name: u.name,
  role: u.role,
  roleLabel: ROLE_LABELS[u.role],
  totp: u.totp_enabled,
  permissions: permissionsFor(u.role),
});

async function newSession(db, staffId, stage, req) {
  const token = randomBytes(32).toString('base64url');
  const ttl = stage === 'full' ? SESSION_MS : PASSWORD_STAGE_MS;
  await db.adminSessions.create({ _id: sha256(token), staff_id: staffId, stage, ip: clientIp(req), user_agent: String(req.get('user-agent') ?? '').slice(0, 300), expires_at: new Date(Date.now() + ttl) });
  return { token, ttl };
}

async function sessionFor(db, req) {
  const token = readCookie(req);
  if (!token) return null;
  const s = await db.adminSessions.findOne({ _id: sha256(token), expires_at: { $gt: new Date() } }).lean();
  if (!s) return null;
  if (s.stage === 'full' && Date.now() - new Date(s.last_seen_at).getTime() > IDLE_MS) {
    await db.adminSessions.deleteOne({ _id: s._id });
    return null;
  }
  return s;
}

// Puts the signed-in staff member (2-step done) on req.staff. Seller tokens are never looked at.
export function loadStaff(db) {
  return async (req, _res, next) => {
    try {
      const s = await sessionFor(db, req);
      if (s?.stage === 'full') {
        const u = await db.adminUsers.findOne({ _id: s.staff_id, status: 'active', totp_enabled: true }).lean();
        if (u) {
          req.staff = { id: u._id, name: u.name, email: u.email, role: u.role };
          req.adminSession = s;
          if (Date.now() - new Date(s.last_seen_at).getTime() > 60_000) {
            await db.adminSessions.updateOne({ _id: s._id }, { $set: { last_seen_at: new Date() } });
          }
        }
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

export const requireStaff = (req, res, next) => (req.staff ? next() : res.status(401).json({ error: 'Not signed in' }));

export function inviteToken() {
  const token = randomBytes(24).toString('base64url');
  return { token, hash: sha256(token), expires: new Date(Date.now() + INVITE_DAYS * 86_400_000) };
}

export function inviteLink(cfg, token) {
  return `https://${cfg.host}/invite#${token}`;
}

// The first Founder: when no staff exist and ADMIN_BOOTSTRAP_EMAIL is set, an invite link is printed once.
export async function bootstrapFounder(db, cfg, { log = console.log } = {}) {
  if (!cfg.bootstrapEmail || await db.adminUsers.estimatedDocumentCount()) return null;
  const { token, hash, expires } = inviteToken();
  try {
    await db.insert(db.adminUsers, { email: cfg.bootstrapEmail, name: cfg.bootstrapEmail.split('@')[0], role: 'founder', status: 'invited', invite_hash: hash, invite_expires_at: expires });
  } catch {
    return null; // another start got there first
  }
  log(`Admin console: first Founder invite for ${cfg.bootstrapEmail} (valid ${INVITE_DAYS} days): ${inviteLink(cfg, token)}`);
  return token;
}

export function authRoutes(db, cfg) {
  const router = Router();
  const limiter = createLimiter();
  const secure = cfg.secureCookies;

  async function setupPayload(user) {
    let secret;
    if (user.totp_secret_enc && !user.totp_enabled) secret = decryptSecret(cfg.totpKey, user.totp_secret_enc);
    else {
      secret = newTotpSecret();
      await db.adminUsers.updateOne({ _id: user._id }, { $set: { totp_secret_enc: encryptSecret(cfg.totpKey, secret), totp_enabled: false, totp_last_step: 0 } });
    }
    const url = otpauthUrl({ secret, email: user.email });
    return { step: 'setup', secret, otpauth: url, qrSvg: await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) };
  }

  async function startPasswordStage(res, req, user) {
    const { token, ttl } = await newSession(db, user._id, 'password', req);
    setCookie(res, token, { secure, maxAgeMs: ttl });
    return user.totp_enabled ? { step: 'code' } : setupPayload(user);
  }

  router.post('/auth/login', async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const password = String(req.body?.password ?? '');
    const ipKey = `ip:${clientIp(req)}`;
    const emailKey = `email:${email}`;
    if (limiter.blocked(ipKey) || limiter.blocked(emailKey)) return res.status(429).json({ error: 'Too many tries. Wait 15 minutes and try again.' });
    const user = email ? await db.adminUsers.findOne({ email, status: 'active' }).lean() : null;
    if (!user || !user.password_hash || !verifyPassword(password, user.password_hash)) {
      limiter.hit(ipKey);
      limiter.hit(emailKey);
      await record(db, req, { action: 'login_failed', staff: user ? { id: user._id, name: user.name } : null, summary: `Wrong email or password for ${email.slice(0, 120) || '(blank)'}` });
      return res.status(401).json({ error: 'Wrong email or password' });
    }
    res.json(await startPasswordStage(res, req, user));
  });

  router.post('/auth/totp', async (req, res) => {
    const s = await sessionFor(db, req);
    if (!s || s.stage !== 'password') return res.status(401).json({ error: 'Start again with your email and password' });
    const key = `totp:${s.staff_id}`;
    if (limiter.blocked(key)) return res.status(429).json({ error: 'Too many tries. Wait 15 minutes and try again.' });
    const user = await db.adminUsers.findOne({ _id: s.staff_id, status: 'active' }).lean();
    if (!user?.totp_secret_enc) return res.status(401).json({ error: 'Start again with your email and password' });
    const step = verifyTotp(decryptSecret(cfg.totpKey, user.totp_secret_enc), req.body?.code, { lastStep: user.totp_last_step });
    if (!step) {
      limiter.hit(key);
      await record(db, req, { action: 'login_failed', staff: { id: user._id, name: user.name }, summary: 'Wrong 2-step code' });
      return res.status(401).json({ error: "That code didn't work. Check the time on your phone and try the newest code." });
    }
    limiter.clear(key);
    limiter.clear(`email:${user.email}`);
    const firstSetup = !user.totp_enabled;
    await db.adminUsers.updateOne({ _id: user._id }, { $set: { totp_enabled: true, totp_last_step: step, last_login_at: new Date() } });
    await db.adminSessions.deleteOne({ _id: s._id });
    const { token, ttl } = await newSession(db, user._id, 'full', req);
    setCookie(res, token, { secure, maxAgeMs: ttl });
    await record(db, req, { action: 'login', staff: { id: user._id, name: user.name }, summary: firstSetup ? 'Signed in · 2-step sign-in set up' : 'Signed in' });
    res.json({ staff: staffView({ ...user, totp_enabled: true }) });
  });

  // An invited person sets a password, then sets up 2-step sign-in.
  router.post('/auth/invite', async (req, res) => {
    const token = String(req.body?.token ?? '');
    const password = String(req.body?.password ?? '');
    const user = token ? await db.adminUsers.findOne({ invite_hash: sha256(token), status: 'invited', invite_expires_at: { $gt: new Date() } }).lean() : null;
    if (!user) return res.status(400).json({ error: 'This invite link has expired or was already used. Ask a Founder for a new one.' });
    if (password.length < MIN_PASSWORD) return res.status(400).json({ error: `Use at least ${MIN_PASSWORD} characters` });
    const name = String(req.body?.name ?? '').trim().slice(0, 80) || user.name;
    await db.adminUsers.updateOne({ _id: user._id }, { $set: { status: 'active', name, password_hash: hashPassword(password), invite_hash: '', invite_expires_at: null, totp_enabled: false, totp_secret_enc: '' } });
    await record(db, req, { action: 'invite_accepted', staff: { id: user._id, name }, targetType: 'staff', targetId: user._id, summary: `Joined as ${ROLE_LABELS[user.role]}` });
    const fresh = await db.adminUsers.findById(user._id).lean();
    res.json(await startPasswordStage(res, req, fresh));
  });

  router.get('/auth/invite/:token', async (req, res) => {
    const user = await db.adminUsers.findOne({ invite_hash: sha256(req.params.token), status: 'invited', invite_expires_at: { $gt: new Date() } }, { email: 1, name: 1, role: 1 }).lean();
    if (!user) return res.status(404).json({ error: 'This invite link has expired or was already used. Ask a Founder for a new one.' });
    res.json({ email: user.email, name: user.name, role: ROLE_LABELS[user.role] });
  });

  router.post('/auth/logout', async (req, res) => {
    const token = readCookie(req);
    if (token) await db.adminSessions.deleteOne({ _id: sha256(token) });
    if (req.staff) await record(db, req, { action: 'logout', summary: 'Signed out' });
    setCookie(res, '', { secure, maxAgeMs: 0 });
    res.json({ ok: true });
  });

  router.get('/auth/me', async (req, res) => {
    if (!req.staff) return res.status(401).json({ error: 'Not signed in' });
    const u = await db.adminUsers.findById(req.staff.id).lean();
    res.json({ staff: staffView(u) });
  });

  return router;
}
