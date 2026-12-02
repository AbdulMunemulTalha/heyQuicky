import { request } from 'node:http';
import { setup } from './helpers.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import { encryptSecret, newTotpSecret, totp, currentStep } from '../admin/server/totp.js';

export const ADMIN_HOST = 'harbor.test';
export const SELLER_HOST = 'heyquicky.test';
export const TOTP_KEY_HEX = 'b'.repeat(64);
export const TOTP_KEY = Buffer.from(TOTP_KEY_HEX, 'hex');

// One HTTP call with a chosen Host header and a tiny cookie jar.
export function call(base, path, { method = 'GET', host = ADMIN_HOST, body, jar, headers = {} } = {}) {
  const url = new URL(path, base);
  const payload = body === undefined ? null : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = request({ host: url.hostname, port: url.port, path: url.pathname + url.search, method, headers: {
      host,
      ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
      ...(method !== 'GET' ? { 'x-hq-admin': '1' } : {}),
      ...(jar?.cookie ? { cookie: jar.cookie } : {}),
      ...headers,
    } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        for (const c of [res.headers['set-cookie'] ?? []].flat()) {
          if (!jar) break;
          const [pair] = c.split(';');
          const [name, value] = pair.split('=');
          if (name === 'hq_admin_sid') jar.cookie = value ? `${name}=${value}` : '';
          jar.raw = c;
        }
        let json = null;
        try { json = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode, headers: res.headers, text, body: json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

export async function startAdmin({ env = {}, adminEnv = {} } = {}) {
  const ctx = await setup({ env: { DRY_RUN: '1', ...env } });
  const appEnv = { ADMIN_HOST, ADMIN_TOTP_KEY: TOTP_KEY_HEX, ADMIN_INSECURE_COOKIES: '1', ADMIN_DIST_DIR: 'test/fixtures/admin-dist', ...adminEnv };
  const made = createApp(ctx.db, ctx.config, { aiProvider: null, env: appEnv });
  await new Promise((r) => made.server.listen(0, '127.0.0.1', r));
  await made.admin.ready;
  const base = `http://127.0.0.1:${made.server.address().port}`;
  let n = 0;
  // A staff member with a password and 2-step sign-in set up; signIn() returns a cookie jar.
  async function addStaff(role = 'founder', { name } = {}) {
    n += 1;
    const secret = newTotpSecret();
    const email = `${role}${n}@heyquicky.test`;
    const id = (await ctx.db.insert(ctx.db.adminUsers, { email, name: name ?? `${role} ${n}`, role, status: 'active', password_hash: hashPassword('correct horse battery'), totp_secret_enc: encryptSecret(TOTP_KEY, secret), totp_enabled: true })).id;
    return { id, email, secret, password: 'correct horse battery' };
  }
  async function signIn(staff) {
    const jar = {};
    const r1 = await call(base, '/admin-api/auth/login', { method: 'POST', body: { email: staff.email, password: staff.password }, jar });
    if (r1.status !== 200) throw new Error(`login ${r1.status} ${r1.text}`);
    // Codes work once: wait for a fresh step if this one was already used by this person.
    const r2 = await call(base, '/admin-api/auth/totp', { method: 'POST', body: { code: totp(staff.secret) }, jar });
    if (r2.status !== 200) throw new Error(`totp ${r2.status} ${r2.text}`);
    return jar;
  }
  async function as(role) {
    const staff = await addStaff(role);
    return { ...staff, jar: await signIn(staff) };
  }
  const api = (path, opts = {}) => call(base, path, opts);
  return { ...ctx, ...made, base, api, addStaff, signIn, as, currentStep, close: () => new Promise((r) => { made.io.close(); made.server.close(r); }) };
}

// For tests that build their own app: pass ADMIN_ENV to createApp, then signedInStaff() for an admin API caller.
export const ADMIN_ENV = { ADMIN_HOST, ADMIN_TOTP_KEY: TOTP_KEY_HEX, ADMIN_INSECURE_COOKIES: '1', ADMIN_DIST_DIR: 'test/fixtures/admin-dist' };
let extra = 0;
export async function signedInStaff(db, base, role = 'founder') {
  extra += 1;
  const secret = newTotpSecret();
  const email = `staff${extra}-${Date.now()}@heyquicky.test`;
  await db.insert(db.adminUsers, { email, name: `Staff ${extra}`, role, status: 'active', password_hash: hashPassword('correct horse battery'), totp_secret_enc: encryptSecret(TOTP_KEY, secret), totp_enabled: true });
  const jar = {};
  await call(base, '/admin-api/auth/login', { method: 'POST', body: { email, password: 'correct horse battery' }, jar });
  const r = await call(base, '/admin-api/auth/totp', { method: 'POST', body: { code: totp(secret) }, jar });
  if (r.status !== 200) throw new Error(`staff sign-in failed: ${r.status} ${r.text}`);
  return (path, opts = {}) => call(base, `/admin-api${path}`, { ...opts, jar });
}
