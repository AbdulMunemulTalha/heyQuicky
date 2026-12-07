import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { setup } from './helpers.js';

let server;
let base;

let ctx;
before(async () => {
  ctx = await setup();
  ({ server } = createApp(ctx.db, ctx.config));
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((resolve) => server.close(resolve)));

async function call(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    redirect: 'manual',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* html */ }
  return { status: res.status, data, type: res.headers.get('content-type') };
}

test('serves the landing page at / and the app at /app', async () => {
  const landing = await call('/');
  assert.equal(landing.status, 200);
  assert.match(landing.data, /Start free/);
  assert.match(landing.data, /href="\/app\?signup=1"/, 'sign-up buttons open the dashboard');
  assert.match(landing.data, /href="\/app"/, 'log in opens the dashboard');
  assert.match(landing.data, /href="\/bn"/, 'English page links to the Bangla one');
  const bangla = await call('/bn');
  assert.equal(bangla.status, 200);
  assert.match(bangla.data, /<html lang="bn">/);
  assert.match(bangla.data, /শুরু করুন/);
  assert.match(bangla.data, /href="\/app\?signup=1"/);
});

test('serves the built React dashboard at /app', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'quicky-client-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<div id="root"></div>');
  writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)');
  const built = createApp(ctx.db, ctx.config, { clientDir: dir });
  await new Promise((resolve) => built.server.listen(0, resolve));
  const url = `http://127.0.0.1:${built.server.address().port}`;
  try {
    for (const path of ['/app', '/app/', '/app?connect=abc']) {
      const res = await fetch(url + path);
      assert.equal(res.status, 200, path);
      assert.match(await res.text(), /id="root"/);
    }
    assert.equal((await fetch(`${url}/app/assets/app.js`)).status, 200);
    // UX-12: an old screen file after a deploy is a 404, not the page, so the app offers a reload and nothing caches it.
    const gone = await fetch(`${url}/app/assets/Orders-old123.js`);
    assert.equal(gone.status, 404);
    assert.doesNotMatch(await gone.text(), /id="root"/);
    assert.equal((await fetch(`${url}/app/orders/1051`)).status, 200, 'page links still load the app');
    rmSync(join(dir, 'index.html'));
    assert.equal((await fetch(`${url}/app`)).status, 503, 'explains a missing build');
  } finally {
    await new Promise((resolve) => built.server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a new shop starts onboarding and walks through the steps', async () => {
  const signup = await call('/api/auth/signup', {
    method: 'POST', body: { businessName: 'Rupa Fashion', name: 'Rupa', email: 'rupa@shop.test', password: 'password123' },
  });
  const token = signup.data.token;
  const me = await call('/api/me', { token });
  assert.equal(me.data.workspace.onboardingStep, 'channels', 'sign-up is step 1; setup continues with channels');

  const bad = [
    [{ phone: '12345' }, /Bangladeshi mobile/],
    [{ category: 'weapons' }, /what you sell/],
    [{ onboardingStep: 'launch' }, /Unknown onboarding step/],
    [{ name: '  ' }, /Business name/],
    [{ deliveryInsideDhaka: -5 }, /whole number/],
  ];
  for (const [body, message] of bad) {
    const res = await call('/api/workspace', { method: 'PATCH', token, body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.match(res.data.error, message);
  }

  const saved = await call('/api/workspace', {
    method: 'PATCH', token,
    body: { name: 'Rupa Fashion House', phone: '+880 1711-111111', category: 'fashion', deliveryInsideDhaka: 60, deliveryOutsideDhaka: 120, onboardingStep: 'channels' },
  });
  assert.deepEqual(
    { ...saved.data, id: undefined },
    { ...saved.data, id: undefined, name: 'Rupa Fashion House', phone: '01711111111', category: 'fashion', onboardingStep: 'channels', deliveryInsideDhaka: 60, deliveryOutsideDhaka: 120, aiMode: 'off', shopNotes: '' },
  );

  await call('/api/team', { method: 'POST', token, body: { name: 'Mim', email: 'mim@shop.test', password: 'password123' } });
  const login = await call('/api/auth/login', { method: 'POST', body: { email: 'mim@shop.test', password: 'password123' } });
  assert.equal((await call('/api/workspace', { method: 'PATCH', token: login.data.token, body: { onboardingStep: 'done' } })).status, 403,
    'moderators cannot change onboarding');

  const done = await call('/api/workspace', { method: 'PATCH', token, body: { onboardingStep: 'done' } });
  assert.equal(done.data.onboardingStep, 'done');
});

test('shops created before onboarding existed are treated as set up', async () => {
  const { freshDb } = await import('./helpers.js');
  const db = await freshDb();
  // A workspace document written before the onboarding fields existed.
  await db.workspaces.collection.insertOne({ _id: 1, name: 'Old shop' });
  const ws = await db.workspaces.findById(1);
  assert.equal(ws.onboarding_step, 'done');
  assert.equal(ws.delivery_inside_dhaka, 70);
  assert.equal(ws.delivery_outside_dhaka, 130);
});
