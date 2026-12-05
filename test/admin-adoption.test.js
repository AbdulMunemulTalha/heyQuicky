import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin, call, SELLER_HOST } from './admin-helpers.js';
import { featureOf, FEATURES, FEATURE_IDS, WATCHLIST, TRACKED } from '../src/dashboard/featureCatalog.js';
import { flushFeatureUse, trackFeature, dhakaDay } from '../src/dashboard/featureUse.js';
import { adoptionData } from '../admin/server/adoption.js';

const DAY = 86_400_000;
let nextId = 8_700_000;
const id = () => { nextId += 1; return nextId; };
const put = (model, docs) => model.collection.insertMany(docs.map((d) => ({ _id: d._id ?? id(), created_at: new Date(), ...d })));

test('the feature catalog and the route map', () => {
  assert.equal(FEATURES.length, 163);
  assert.equal(FEATURE_IDS.size, 163, 'ids are unique');
  for (const w of WATCHLIST) assert.ok(TRACKED.has(w), `${w} is counted`);
  assert.equal(featureOf('POST', '/inbox/12/takeover'), 'HND-03');
  assert.equal(featureOf('POST', '/training/teach/99'), 'TRN-02');
  assert.equal(featureOf('POST', '/orders/5/book'), 'CRR-01');
  assert.equal(featureOf('POST', '/orders'), 'ORD-09');
  assert.equal(featureOf('GET', '/orders'), 'OMS-01');
  assert.equal(featureOf('POST', '/saved-replies/discover'), 'SR-03');
  assert.equal(featureOf('PATCH', '/saved-replies/library/4'), 'SR-01');
  assert.equal(featureOf('POST', '/notifications/push'), 'INB-12');
  assert.equal(featureOf('GET', '/badges'), null, 'background calls are not a feature');
});

test('FA-01 to FA-04: tracking, the adoption numbers and the request board', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const now = new Date();
    // Seller calls are counted for the shop: two help questions and the help panel opened twice in a minute (counts once).
    const login = await call(s.base, '/api/dash/auth/login', { host: SELLER_HOST, method: 'POST', body: { login: 'owner@shop.test', password: 'password123' } });
    const dash = (path, body) => call(s.base, `/api/dash${path}`, { host: SELLER_HOST, method: body ? 'POST' : 'GET', body, headers: { authorization: `Bearer ${login.body.token}` } });
    for (const _ of [1, 2]) assert.equal((await dash('/help/ask', { question: 'how to connect courier' })).status, 200);
    await dash('/help?path=/'); await dash('/help?path=/');
    await dash('/requests', { text: 'Let me print invoices' });
    await dash('/help/ask', { question: '' }); // a 400 is not a use
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(await flushFeatureUse(db) >= 2);
    const ux3 = await db.featureEvents.findOne({ shop_id: ws, feature: 'UX-03' }).lean();
    assert.equal(ux3.n, 3);
    assert.equal(ux3.day, dhakaDay());
    assert.equal((await db.featureEvents.findOne({ shop_id: ws, feature: 'UX-05' }).lean()).n, 1);
    trackFeature(db, ws, 'NOT-A-FEATURE');
    assert.equal(await flushFeatureUse(db), 0);

    // Three more shops. A, B and the test shop have customers now; C had customers 30 to 60 days ago, then stopped.
    const [a, b, c] = [id(), id(), id()];
    const old = new Date(now - 90 * DAY);
    await put(db.workspaces, [
      { _id: a, name: 'A', category: 'clothing', went_live_at: old, created_at: old, settings: { modules: { bookings: true } } },
      { _id: b, name: 'B', category: 'fashion', went_live_at: old, created_at: old, settings: { modules: { coupons: false } } },
      { _id: c, name: 'C', category: 'salon', went_live_at: old, created_at: old },
    ]);
    const conv = id();
    await put(db.messages, [ws, a, b].map((w) => ({ workspace_id: w, conversation_id: conv, direction: 'in', text: 'hi', created_at: new Date(now - DAY) })));
    await put(db.messages, [a, c].map((w) => ({ workspace_id: w, conversation_id: conv, direction: 'in', text: 'hi', created_at: new Date(now - 45 * DAY) })));
    // A: AI orders now and 45 days ago (a user who stayed). C: no AI orders (a non-user who churned).
    await put(db.orders, [{ workspace_id: a, source: 'ai', status: 'pending', created_at: new Date(now - 2 * DAY) }, { workspace_id: a, source: 'ai', status: 'delivered', created_at: new Date(now - 40 * DAY) },
      { workspace_id: b, source: 'team', status: 'pending', created_at: new Date(now - 2 * DAY) }]);
    await put(db.aiReplies, [{ workspace_id: a, kind: 'voice', outcome: 'sent' }, { workspace_id: b, kind: 'reply', language: 'banglish', outcome: 'sent' }, { workspace_id: b, kind: 'reply', language: 'bn', outcome: 'failed' }]);
    await put(db.featureEvents, [{ shop_id: a, feature: 'TRN-02', day: dhakaDay(new Date(now - 3 * DAY)), n: 4 }, { shop_id: c, feature: 'TRN-02', day: dhakaDay(new Date(now - 3 * DAY)), n: 9 }]);

    const d = await adoptionData(db, { now: new Date() });
    assert.equal(d.active, 3);
    const f = (x) => d.features.find((r) => r.id === x);
    assert.deepEqual([f('ORD-01').shops, f('ORD-01').pct], [1, 33.3]);
    assert.equal(f('ORD-01').source, 'data');
    assert.deepEqual([f('TRN-02').shops, f('TRN-02').usesPerShop], [1, 4], 'only active shops count');
    assert.equal(f('AI-04').shops, 1);
    assert.equal(f('AI-01').shops, 1, 'failed replies do not count');
    assert.equal(f('UX-03').shops, 1);
    assert.equal(f('INT-05').tracked, false);
    const ord = d.watchlist.find((w) => w.id === 'ORD-01');
    assert.equal(d.cohort, 2);
    assert.deepEqual([ord.cohortUsers, ord.churnUsers, ord.cohortNonUsers, ord.churnNonUsers], [1, 0, 1, 100]);
    const byType = Object.fromEntries(d.modules.map((m) => [m.type, m]));
    assert.equal(byType.clothing.shops, 2, 'old type names map to the new ones');
    assert.equal(byType.clothing.modules.bookings, 50);
    assert.equal(byType.clothing.modules.coupons, 50);
    assert.equal(byType.salon.modules.bookings, 0);

    // The admin API, the linked feature and merging.
    const analyst = await s.as('analyst');
    const founder = await s.as('founder');
    const api = (path, body, jar) => s.api(`/admin-api${path}`, { method: body ? 'POST' : 'GET', ...(body ? { body } : {}), jar });
    const page = await api('/adoption?fresh=1', null, analyst.jar);
    assert.equal(page.status, 200);
    assert.equal(page.body.features.length, 163);
    const [r1] = (await api('/requests', null, analyst.jar)).body.requests;
    assert.equal((await api(`/requests/${r1._id}/feature`, { featureId: 'ORD-03' }, analyst.jar)).status, 403);
    assert.equal((await api(`/requests/${r1._id}/feature`, { featureId: 'NOPE-1' }, founder.jar)).status, 400);
    assert.equal((await api(`/requests/${r1._id}/feature`, { featureId: 'ORD-03' }, founder.jar)).status, 200);
    assert.equal((await db.featureRequests.findById(r1._id).lean()).feature_id, 'ORD-03');
    const r2 = await db.insert(db.featureRequests, { workspace_id: a, title: 'Invoice printing', voters: [a] });
    assert.equal((await api(`/requests/${r2.id}/merge`, { into: r1._id }, founder.jar)).status, 200);
    assert.deepEqual((await db.featureRequests.findById(r1._id).lean()).voters.sort(), [ws, a].sort());
    assert.ok(await db.adminActions.exists({ action: 'request_feature_linked' }));
  } finally { await s.close(); }
});
