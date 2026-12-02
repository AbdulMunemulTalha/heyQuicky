import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { startAdmin, call, ADMIN_HOST, SELLER_HOST } from './admin-helpers.js';
import { loadAdminConfig } from '../admin/server/config.js';

test('host routing: the admin console answers only on ADMIN_HOST', async () => {
  const s = await startAdmin();
  try {
    // Admin host: the admin front end, robots.txt and noindex everywhere.
    const home = await s.api('/', { host: ADMIN_HOST });
    assert.equal(home.status, 200);
    assert.match(home.text, /admin-console-fixture/);
    assert.equal(home.headers['x-robots-tag'], 'noindex, nofollow');
    assert.equal(home.headers['x-frame-options'], 'DENY');
    assert.equal((await s.api('/staff', { host: ADMIN_HOST })).status, 200, 'client-side routes load the same page');
    const robots = await s.api('/robots.txt', { host: `${ADMIN_HOST}:443` });
    assert.match(robots.text, /Disallow: \//);
    assert.equal((await s.api('/admin-api/auth/me', { host: ADMIN_HOST.toUpperCase() })).status, 401, 'host compared case-insensitively');
    assert.equal((await s.api('/healthz', { host: ADMIN_HOST })).status, 200);

    // Seller routes, webhooks and the seller front end never answer on the admin host.
    for (const path of ['/api/dash/me', '/api/dash/auth/login', '/webhooks/meta', '/app/', '/privacy', '/bn', '/favicon.ico']) {
      const r = await s.api(path, { host: ADMIN_HOST });
      assert.equal(r.status, 404, `${path} on the admin host`);
    }
    assert.equal((await s.api('/api/dash/auth/login', { host: ADMIN_HOST, method: 'POST', body: { login: 'owner@shop.test', password: 'password123' } })).status, 404);

    // Seller host: every admin path is a plain 404 and the admin page is never served.
    for (const path of ['/admin-api', '/admin-api/auth/me', '/admin-api/staff', '/admin-api/auth/login']) {
      for (const method of ['GET', 'POST']) {
        const r = await s.api(path, { host: SELLER_HOST, method, body: method === 'POST' ? {} : undefined });
        assert.equal(r.status, 404, `${method} ${path} on the seller host`);
        assert.ok(!r.text.includes('admin-console-fixture'));
      }
    }
    for (const path of ['/', '/staff', '/audit', '/login']) {
      const r = await s.api(path, { host: SELLER_HOST });
      assert.ok(!r.text.includes('admin-console-fixture'), `${path} on the seller host`);
    }
    assert.equal((await s.api('/healthz', { host: SELLER_HOST })).status, 200);
  } finally { await s.close(); }
});

test('admin is off everywhere without ADMIN_HOST, or with a bad ADMIN_TOTP_KEY', async () => {
  assert.equal(loadAdminConfig({}).enabled, false);
  assert.equal(loadAdminConfig({ ADMIN_HOST: 'x.test', ADMIN_TOTP_KEY: 'short' }).enabled, false);
  assert.equal(loadAdminConfig({ ADMIN_HOST: 'X.test:443', ADMIN_TOTP_KEY: 'c'.repeat(64) }).host, 'x.test');
  const s = await startAdmin({ adminEnv: { ADMIN_TOTP_KEY: '' } });
  try {
    assert.equal((await s.api('/admin-api/auth/me', { host: ADMIN_HOST })).status, 404);
    assert.ok(!(await s.api('/', { host: ADMIN_HOST })).text.includes('admin-console-fixture'));
  } finally { await s.close(); }
});

test('sessions: host-only strict cookie; seller tokens are never accepted; writes need the admin header', async () => {
  const s = await startAdmin();
  try {
    const staff = await s.addStaff('founder');
    const jar = {};
    await s.api('/admin-api/auth/login', { method: 'POST', body: { email: staff.email, password: staff.password }, jar });
    const cookie = jar.raw;
    assert.match(cookie, /^hq_admin_sid=/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Path=\//);
    assert.doesNotMatch(cookie, /Domain=/i, 'host-only: never sent to heyquicky.com');
    const secure = await startAdmin({ adminEnv: { ADMIN_INSECURE_COOKIES: '' } });
    try {
      const st = await secure.addStaff('founder');
      const j2 = {};
      await secure.api('/admin-api/auth/login', { method: 'POST', body: { email: st.email, password: st.password }, jar: j2 });
      assert.match(j2.raw, /; Secure/);
    } finally { await secure.close(); }

    // A seller session token is not a staff session.
    const seller = await call(s.base, '/api/dash/auth/login', { host: SELLER_HOST, method: 'POST', body: { login: 'owner@shop.test', password: 'password123' } });
    assert.ok(seller.body.token);
    assert.equal((await s.api('/admin-api/auth/me', { headers: { authorization: `Bearer ${seller.body.token}` } })).status, 401);
    assert.equal((await s.api('/admin-api/auth/me', { headers: { cookie: `hq_admin_sid=${seller.body.token}` } })).status, 401);
    // An admin session never works on the seller API.
    const signed = await s.as('founder');
    assert.equal((await call(s.base, '/api/dash/me', { host: SELLER_HOST, jar: signed.jar })).status, 401);

    // Writes without the console's header (as a cross-site form would send) are refused.
    const r = await s.api('/admin-api/auth/login', { method: 'POST', body: { email: staff.email, password: staff.password }, headers: { 'x-hq-admin': '' } });
    assert.equal(r.status, 403);
    const wrongOrigin = await s.api('/admin-api/auth/login', { method: 'POST', body: { email: staff.email, password: staff.password }, headers: { origin: 'https://evil.test' } });
    assert.equal(wrongOrigin.status, 403);
  } finally { await s.close(); }
});

test('the seller app never contains the admin host name or admin code', () => {
  // Source check: the seller front end imports nothing from admin/, and the seller server only mounts it.
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
  for (const file of walk('client/src').filter((f) => /\.(jsx?|css)$/.test(f))) {
    const text = readFileSync(file, 'utf8');
    assert.ok(!/admin\/web|admin\/server|admin-api|harbor-v4x/.test(text), `${file} must not reference the admin console`);
  }
  const serverImports = walk('src').filter((f) => f.endsWith('.js')).filter((f) => /from '\.\.\/admin\/|from '\.\.\/\.\.\/admin\//.test(readFileSync(f, 'utf8')));
  assert.deepEqual(serverImports.map((f) => f.replace(/\\/g, '/')), ['src/app.js'], 'only the one mount call');
  for (const file of walk('public')) {
    if (/\.(html|js|txt|xml|json)$/.test(file)) assert.ok(!readFileSync(file, 'utf8').includes('harbor-v4x'), file);
  }
  if (existsSync('client/dist')) {
    for (const file of walk('client/dist').filter((f) => /\.(js|html)$/.test(f))) assert.ok(!/admin-api|harbor-v4x/.test(readFileSync(file, 'utf8')), file);
  }
});
