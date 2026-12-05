import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin, call, SELLER_HOST } from './admin-helpers.js';
import { bucket, flagOn, clearFlagCache } from '../src/dashboard/featureFlags.js';
import { dhakaDay } from '../src/dashboard/featureUse.js';

test('AC-03: flag rules', () => {
  assert.equal(bucket(42, 'TKT-01'), bucket(42, 'TKT-01'), 'the same shop always lands in the same bucket');
  const inTen = [...Array(1000).keys()].filter((i) => flagOn({ feature: 'TKT-01', mode: 'percent', percent: 10 }, { _id: i + 1 })).length;
  assert.ok(inTen > 60 && inTen < 140, `about 10% of shops (${inTen} of 1000)`);
  const inTwenty = [...Array(1000).keys()].filter((i) => flagOn({ feature: 'TKT-01', mode: 'percent', percent: 20 }, { _id: i + 1 }));
  assert.ok([...Array(1000).keys()].filter((i) => flagOn({ feature: 'TKT-01', mode: 'percent', percent: 10 }, { _id: i + 1 })).every((i) => inTwenty.includes(i)), 'raising the % only adds shops');
  assert.equal(flagOn(null, { _id: 1 }), true, 'no flag, on as usual');
  assert.equal(flagOn({ mode: 'off' }, { _id: 1 }), false);
  assert.equal(flagOn({ mode: 'everyone' }, { _id: 1 }), true);
  assert.equal(flagOn({ mode: 'shops', shops: [1] }, { _id: 1 }), true);
  assert.equal(flagOn({ mode: 'shops', shops: [1] }, { _id: 2 }), false);
  assert.equal(flagOn({ mode: 'types', types: ['clothing'] }, { _id: 2, category: 'fashion' }), true, 'old type names map to the new ones');
  assert.equal(flagOn({ mode: 'types', types: ['clothing'] }, { _id: 2, category: 'salon' }), false);
});

test('AC-03 and AC-06: flags gate seller features; announcements reach their audience, wait for their time and count views', async () => {
  const s = await startAdmin();
  clearFlagCache();
  try {
    const { db, ws } = s;
    const analyst = await s.as('analyst');
    const founder = await s.as('founder');
    const api = (path, { method = 'GET', body, jar = founder.jar } = {}) => s.api(`/admin-api${path}`, { method, ...(body ? { body } : {}), jar });
    const login = await call(s.base, '/api/dash/auth/login', { host: SELLER_HOST, method: 'POST', body: { login: 'owner@shop.test', password: 'password123' } });
    const dash = (path, method = 'GET', body) => call(s.base, `/api/dash${path}`, { host: SELLER_HOST, method, body, headers: { authorization: `Bearer ${login.body.token}` } });

    // No flags: tickets work, nothing flagged.
    assert.equal((await dash('/tickets')).status, 200);
    assert.deepEqual((await dash('/me')).body.features, {});

    // Only the Founder sets flags, for real seller features, with a valid rollout.
    assert.equal((await api('/flags/TKT-01', { method: 'PUT', body: { mode: 'off' }, jar: analyst.jar })).status, 403);
    assert.equal((await api('/flags/NOPE-1', { method: 'PUT', body: { mode: 'off' } })).status, 400);
    assert.equal((await api('/flags/TKT-01', { method: 'PUT', body: { mode: 'shops', shops: [] } })).status, 400);
    assert.equal((await api('/flags/TKT-01', { method: 'PUT', body: { mode: 'percent', percent: 100 } })).status, 400);
    assert.equal((await api('/flags/TKT-01', { method: 'PUT', body: { mode: 'shops', shops: [999_999] } })).status, 400);

    // Tickets off for everyone: the seller is refused and the app hides it.
    assert.equal((await api('/flags/TKT-01', { method: 'PUT', body: { mode: 'off', note: 'beta not ready' } })).status, 200);
    const refused = await dash('/tickets');
    assert.equal(refused.status, 403);
    assert.equal(refused.body.code, 'feature_off');
    assert.deepEqual((await dash('/me')).body.features, { 'TKT-01': false });
    assert.equal((await dash('/orders')).status, 200, 'features without a flag still work');

    // Shop detail: give this shop the feature.
    const shopFlags = await api(`/shops/${ws}/flags`, { jar: analyst.jar });
    assert.deepEqual(shopFlags.body.flags.map((f) => [f.feature, f.on]), [['TKT-01', false]]);
    assert.equal((await api(`/shops/${ws}/flags/TKT-01`, { method: 'POST', body: { on: true }, jar: analyst.jar })).status, 403);
    assert.equal((await api(`/shops/${ws}/flags/TKT-01`, { method: 'POST', body: { on: true } })).status, 200);
    assert.equal((await dash('/tickets')).status, 200);
    assert.deepEqual((await dash('/me')).body.features, { 'TKT-01': true });

    // The switch: off keeps the rollout, on brings it back.
    await api('/flags/TKT-01', { method: 'PUT', body: { mode: 'off' } });
    assert.equal((await dash('/tickets')).status, 403);
    const back = await api('/flags/TKT-01', { method: 'PUT', body: { mode: 'shops' } });
    assert.deepEqual([back.body.mode, back.body.shops], ['shops', [ws]]);
    assert.equal((await dash('/tickets')).status, 200);

    // Business types and the table: reach, uses and errors over 7 days.
    await api('/flags/BKG-01', { method: 'PUT', body: { mode: 'types', types: ['salon'] } });
    await db.featureEvents.collection.insertMany([{ shop_id: ws, feature: 'TKT-01', day: dhakaDay(), n: 19, e: 1 }]);
    const table = await api('/flags', { jar: analyst.jar });
    assert.equal(table.status, 200);
    const t1 = table.body.flags.find((f) => f.feature === 'TKT-01');
    assert.deepEqual([t1.reach, t1.uses7d, t1.errorRate, t1.shopNames[0].name], [1, 19, 5, 'Shop']);
    assert.equal(table.body.flags.find((f) => f.feature === 'BKG-01').reach, 0);
    assert.equal((await api(`/shops/${ws}/flags/BKG-01`, { method: 'POST', body: { on: true } })).status, 400, 'type rollouts are changed on the Flags page');

    // Removing a flag launches the feature for everyone; each change is in the audit log.
    assert.equal((await api('/flags/TKT-01', { method: 'DELETE' })).status, 200);
    assert.deepEqual((await dash('/me')).body.features, { 'BKG-01': false });
    for (const action of ['flag_created', 'flag_changed', 'flag_removed']) assert.ok(await db.adminActions.exists({ action }), action);

    // AC-06. The shop is on the starter plan, type other, no courier.
    const post = (body) => api('/announcements', { method: 'POST', body: { kind: 'new', bodyEn: 'Body', ...body } });
    assert.equal((await post({ titleEn: 'Pro only', audience: { kind: 'plan', values: [] } })).status, 400, 'a plan audience needs a plan');
    assert.equal((await post({ titleEn: 'Too late', publishAt: new Date(Date.now() + 400 * 86_400_000).toISOString() })).status, 400);
    const everyone = (await post({ titleEn: 'For everyone', link: '/inbox' })).body;
    await post({ titleEn: 'Pro only', audience: { kind: 'plan', values: ['pro'] } });
    await post({ titleEn: 'Starter shops', audience: { kind: 'plan', values: ['starter'] }, helpDot: false });
    await post({ titleEn: 'Other shops', audience: { kind: 'type', values: ['other'] } });
    await post({ titleEn: 'Courier users', audience: { kind: 'courier' } });
    const later = (await post({ titleEn: 'Next week', publishAt: new Date(Date.now() + 7 * 86_400_000).toISOString() })).body;
    assert.ok(await db.adminActions.exists({ action: 'announcement_scheduled' }));

    await db.users.updateMany({ workspace_id: ws }, { $set: { whats_new_seen_at: new Date(Date.now() - 60_000) } });
    const news = (await dash('/whats-new')).body;
    const titles = news.items.filter((i) => i.id.startsWith('a-')).map((i) => i.title).sort();
    assert.deepEqual(titles, ['For everyone', 'Other shops', 'Starter shops']);
    assert.equal(news.unread, 2, 'the one without the Help dot shows as new but does not light the dot');
    assert.equal((await dash('/badges')).body.whatsNew, 2);

    // Seen when What's new is opened, clicked when its link is used.
    assert.equal((await dash('/whats-new/seen', 'POST')).status, 200);
    assert.equal((await dash(`/whats-new/a-${everyone._id}/click`, 'POST')).status, 200);
    const list = (await api('/announcements', { jar: analyst.jar })).body;
    const row = (id) => list.added.find((a) => a._id === id);
    assert.deepEqual([row(everyone._id).seen, row(everyone._id).clicked, row(everyone._id).reach], [1, 1, 1]);
    assert.deepEqual([row(later._id).scheduled, row(later._id).seen], [true, 0]);
    assert.equal(list.added.find((a) => a.title.en === 'Pro only').reach, 0);
    assert.deepEqual(list.plans, ['starter', 'growth', 'pro']);

    // A courier connected: the courier announcement now reaches the shop.
    await db.courierAccounts.collection.insertOne({ _id: 8_800_001, workspace_id: ws, courier: 'steadfast', connected: true, created_at: new Date() });
    assert.ok((await dash('/whats-new')).body.items.some((i) => i.title === 'Courier users'));
  } finally { clearFlagCache(); await s.close(); }
});
