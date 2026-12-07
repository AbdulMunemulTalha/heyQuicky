import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setup } from './helpers.js';
import { createApp } from '../src/app.js';
import { createAdapters } from '../src/adapters/index.js';
import { cleanupSandboxes, sandboxBlocked } from '../src/dashboard/sandbox.js';

async function start() {
  const ctx = await setup({ env: { DRY_RUN: '1' } });
  const app = createApp(ctx.db, ctx.config, { aiProvider: null, adapters: createAdapters({ ADAPTERS: 'fake' }), clientDir: '/nonexistent' });
  await new Promise((r) => app.server.listen(0, r));
  const root = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (path, { method = 'GET', body, token } = {}) => {
    const res = await fetch(`${root}${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* html or empty */ }
    return { status: res.status, body: json, text };
  };
  return { ...ctx, call, close: () => new Promise((r) => { app.io.close(); app.server.close(r); }) };
}

test('ONB-09: a visitor opens a demo shop that can look around but never reach the real world', async () => {
  const s = await start();
  const before = process.env.FEATURE_SANDBOX;
  try {
    delete process.env.FEATURE_SANDBOX;
    assert.equal((await s.call('/api/demo/start', { method: 'POST', body: {} })).status, 404, 'switched off');
    assert.equal((await s.call('/api/dash/auth/config')).body.demo, false);

    process.env.FEATURE_SANDBOX = '1';
    assert.equal((await s.call('/api/dash/auth/config')).body.demo, true);
    const lead = 'lead_abcdefghijklmnop';
    const r = await s.call('/api/demo/start', { method: 'POST', body: { lead } });
    assert.equal(r.status, 201);
    const token = r.body.token;
    const me = (await s.call('/api/dash/me', { token })).body;
    assert.equal(me.workspace.sandbox, true);
    assert.equal(me.workspace.name, 'Nokshi Threads');
    assert.equal((await s.call('/api/me', { token })).body.workspace.sandbox, true, 'the app shell shows the tour from this');
    const ws = await s.db.workspaces.findById(me.workspace.id).lean();
    assert.equal(ws.settings.sandbox_lead, lead);
    assert.ok(ws.settings.sandbox_expires_at > new Date());

    // Looking and trying things inside the shop works.
    assert.equal((await s.call('/api/dash/catalog', { token })).status, 200);
    assert.ok((await s.call('/api/dash/orders', { token })).status < 400);

    // Inviting people, connecting accounts and calling the AI are refused.
    const team = await s.call('/api/dash/settings/team', { method: 'POST', token, body: { name: 'X', email: 'x@example.com', role: 'moderator' } });
    assert.deepEqual([team.status, team.body.code], [403, 'demo_shop']);
    assert.equal((await s.call('/api/dash/inbox/1/draft', { method: 'POST', token, body: {} })).body.code, 'demo_shop');
    assert.equal((await s.call('/api/connect/whatsapp', { method: 'POST', token, body: {} })).body.code, 'demo_shop');

    // A real shop is untouched by the guard.
    const owner = (await s.call('/api/dash/auth/login', { method: 'POST', body: { login: 'owner@shop.test', password: 'password123' } })).body.token;
    const real = await s.call('/api/dash/settings/team', { method: 'POST', token: owner, body: {} });
    assert.notEqual(real.body?.code, 'demo_shop');

    // Two visitors get two separate shops.
    const other = (await s.call('/api/demo/start', { method: 'POST', body: {} })).body.token;
    assert.notEqual((await s.call('/api/dash/me', { token: other })).body.workspace.id, me.workspace.id);

    // Wiped once their time is up.
    assert.equal(await cleanupSandboxes(s.db), 0, 'not yet');
    assert.equal(await cleanupSandboxes(s.db, { now: new Date(Date.now() + 7 * 3_600_000) }), 2);
    assert.equal(await s.db.workspaces.countDocuments({ 'settings.sandbox': true }), 0);
    assert.equal(await s.db.users.countDocuments({ workspace_id: me.workspace.id }), 0);
    assert.equal((await s.call('/api/dash/me', { token })).status, 401);
    assert.ok(await s.db.workspaces.findById(s.ws).lean(), 'the real shop is still there');
  } finally {
    if (before === undefined) delete process.env.FEATURE_SANDBOX; else process.env.FEATURE_SANDBOX = before;
    await s.close();
  }
});

test('ONB-09: which demo shop writes are refused', () => {
  for (const [method, path, blocked] of [
    ['POST', '/settings/team', true], ['DELETE', '/settings/channels/4', true], ['POST', '/settings/billing/topup', true],
    ['PUT', '/payments/gateway/bkash', true], ['POST', '/profile/delete-request', true], ['POST', '/integrations/api-keys', true],
    ['POST', '/inbox/12/ask', true], ['POST', '/agent/test', true], ['POST', '/content/write', true], ['POST', '/catalog/shopify', true],
    ['GET', '/settings/team', false], ['POST', '/inbox/12/messages', false], ['POST', '/orders', false], ['PATCH', '/catalog/products/3', false],
  ]) assert.equal(sandboxBlocked(method, path), blocked, `${method} ${path}`);
});

test('LD-01: the privacy page has the opt-out form, and the landing pages pass ad tags to sign-up', async () => {
  const s = await start();
  try {
    const privacy = await s.call('/privacy');
    assert.match(privacy.text, /id="opt-out"/);
    assert.match(privacy.text, /<form id="opt-out-form"/);
    assert.match(privacy.text, /fetch\('\/api\/leads\/opt-out'/);
  } finally { await s.close(); }
  for (const f of ['public/index.html', 'public/bn.html']) {
    const html = readFileSync(f, 'utf8');
    assert.match(html, /'utm_source','utm_medium','utm_campaign','utm_content','utm_term','fbclid'/, f);
    assert.match(html, /a\[href="\/app\?signup=1"\]/, f);
  }
});
