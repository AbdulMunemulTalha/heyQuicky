import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin, call, SELLER_HOST } from './admin-helpers.js';
import { runAlerts, RULES } from '../admin/server/alerts.js';
import { courierHealth, KEY_REJECTED } from '../src/dashboard/orderOps.js';
import { parsePolicyEvents } from '../src/dashboard/pageRestrictions.js';
import { createMetaClient } from '../src/platforms/metaConnect.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
let nextId = 6_000_000;
const id = () => { nextId += 1; return nextId; };
const put = (model, docs) => model.collection.insertMany(docs.map((d) => ({ _id: id(), created_at: new Date(), ...d })));
const team = () => { const sent = []; return { sent, configured: true, async send(text) { sent.push(text); return ['test']; } }; };
// 10:00 in Dhaka, so the 9 AM digests are due.
const at10 = () => { const d = new Date(); d.setUTCHours(4, 0, 0, 0); return d; };
const settle = () => new Promise((r) => setTimeout(r, 150));

test('CH-05: Meta policy webhook restricts and unrestricts a page; subscribing asks for the field only when turned on', async () => {
  assert.deepEqual(parsePolicyEvents({ object: 'whatsapp_business_account', entry: [] }), []);
  const ev = parsePolicyEvents({ object: 'page', entry: [{ id: 'P1', messaging: [{ recipient: { id: 'P1' }, timestamp: 1700000000000, policy_enforcement: { action: 'block', reason: 'Spam reports' } }, { message: { mid: 'm1' } }] }] });
  assert.deepEqual(ev.map((e) => [e.platform, e.externalId, e.action, e.reason]), [['messenger', 'P1', 'block', 'Spam reports']]);

  const posted = [];
  const fetchImpl = async (url, opts) => { posted.push(String(opts?.body ?? '')); return { ok: true, status: 200, json: async () => ({ success: true }) }; };
  await createMetaClient({ appId: 'a', appSecret: 's', graphVersion: 'v23.0', fetchImpl }).subscribePage('P1', 'tok');
  await createMetaClient({ appId: 'a', appSecret: 's', graphVersion: 'v23.0', policyWebhook: true, fetchImpl }).subscribePage('P1', 'tok');
  assert.doesNotMatch(posted[0], /messaging_policy_enforcement/);
  assert.match(posted[1], /messaging_policy_enforcement/);

  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const ch = (await db.insert(db.channels, { workspace_id: ws, platform: 'messenger', external_id: 'PAGE-R', name: 'Restricted page', access_token: 't' })).id;
    const hook = (action) => call(s.base, '/webhooks/meta', { method: 'POST', host: SELLER_HOST,
      body: { object: 'page', entry: [{ id: 'PAGE-R', time: Date.now(), messaging: [{ recipient: { id: 'PAGE-R' }, timestamp: Date.now(), policy_enforcement: { action, reason: 'Too many spam reports' } }] }] } });
    assert.equal((await hook('block')).status, 200);
    await settle();
    assert.equal((await db.channels.findById(ch).lean()).meta_restricted.action, 'block');
    const e = await db.connectionEvents.findOne({ channel_id: ch }).sort({ _id: -1 }).lean();
    assert.deepEqual([e.status, e.event, e.error_code], ['broken', 'restricted', 'policy_block']);
    assert.match(e.error_message, /Restricted by Meta: Too many spam reports/);

    const founder = await s.as('founder');
    const h = await s.api('/admin-api/health', { jar: founder.jar });
    assert.equal(h.body.restricted, 1);
    const row = h.body.problems.find((p) => p.restricted);
    assert.equal(row.status, 'broken');
    assert.equal(row.canNotify, false);

    // AL-09 fires once, and clears when Meta lifts it.
    const t = team();
    const fired = await runAlerts(db, { team: t, now: new Date() });
    assert.ok(fired.some((a) => a.rule === 'AL-09' && /Restricted page/.test(a.title)));
    await hook('unblock');
    await settle();
    assert.equal((await db.channels.findById(ch).lean()).meta_restricted, null);
    await runAlerts(db, { team: t, now: new Date() });
    assert.equal((await db.alerts.findOne({ rule: 'AL-09' }).lean()).status, 'resolved');
  } finally { await s.close(); }
});

test('CH-07: Meta app card, the founder records review and the Graph deadline', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    await put(db.connectionEvents, [
      { kind: 'whatsapp', external_id: 'W1', shop_id: ws, status: 'ok', event: 'connected', token_type: 'system_user' },
      { kind: 'facebook_page', external_id: 'F1', shop_id: ws, status: 'ok', event: 'connected', token_type: 'user' },
      { kind: 'facebook_page', external_id: 'F2', shop_id: ws, status: 'broken', event: 'token_error', token_type: 'user' },
    ]);
    const analyst = await s.as('analyst');
    const support = await s.as('support');
    const founder = await s.as('founder');
    const m = await s.api('/admin-api/health/meta-app?refresh=1', { jar: analyst.jar });
    assert.equal(m.status, 200);
    assert.equal(m.body.graphVersion, 'v23.0');
    assert.ok(m.body.required.includes('pages_messaging'));
    assert.match(m.body.checkError, /Test mode/);
    assert.deepEqual([m.body.tokens.total, m.body.tokens.systemUser, m.body.tokens.systemShare], [2, 1, 50]);

    const deadline = new Date(Date.now() + 60 * DAY).toISOString().slice(0, 10);
    assert.equal((await s.api('/admin-api/health/meta-app', { method: 'POST', jar: support.jar, body: { graphDeadline: deadline } })).status, 403);
    assert.equal((await s.api('/admin-api/health/meta-app', { method: 'POST', jar: founder.jar, body: { review: 'maybe' } })).status, 400);
    const saved = await s.api('/admin-api/health/meta-app', { method: 'POST', jar: founder.jar, body: { graphDeadline: deadline, review: 'in_review', note: 'comments sent for review' } });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.review, 'in_review');
    assert.ok(saved.body.daysLeft >= 59 && saved.body.daysLeft <= 61);
    assert.ok(await db.adminActions.exists({ action: 'meta_app_update' }));
  } finally { await s.close(); }
});

test('CH-08: courier failures become health events and the courier card', async () => {
  assert.ok(KEY_REJECTED.test('Steadfast returned 401'));
  assert.ok(KEY_REJECTED.test('Pathao login failed, check the keys in Settings → Couriers'));
  assert.ok(!KEY_REJECTED.test('Steadfast returned 500'));
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    await db.insert(db.courierAccounts, { workspace_id: ws, courier: 'steadfast', connected: true, webhook_last_at: new Date(Date.now() - 30 * HOUR) });
    await db.insert(db.courierAccounts, { workspace_id: ws, courier: 'pathao', connected: true, webhook_last_at: new Date(Date.now() - HOUR) });
    await put(db.consignments, [1, 2, 3].map((n) => ({ workspace_id: ws, order_id: n, courier: 'steadfast', consignment_id: `C${n}`, status: 'pending', events: [] })));
    await put(db.consignments, [{ workspace_id: ws, order_id: 9, courier: 'pathao', consignment_id: 'P9', status: 'pending', events: [] }]);

    await courierHealth(db, ws, 'steadfast', new Error('Steadfast returned 401'));
    await courierHealth(db, ws, 'pathao', new Error('Pathao returned 500'));
    const ev = await db.connectionEvents.find({ kind: 'courier' }).sort({ _id: 1 }).lean();
    assert.deepEqual(ev.map((e) => [e.external_id, e.status, e.event, e.token_type]), [['steadfast', 'broken', 'key_rejected', 'api_key'], ['pathao', 'warning', 'book_failed', 'api_key']]);
    // A good booking after a failure writes ok once; another good one writes nothing.
    await courierHealth(db, ws, 'pathao', null);
    await courierHealth(db, ws, 'pathao', null);
    assert.equal(await db.connectionEvents.countDocuments({ kind: 'courier', external_id: 'pathao', status: 'ok' }), 1);

    const analyst = await s.as('analyst');
    const c = await s.api('/admin-api/health/couriers', { jar: analyst.jar });
    assert.equal(c.status, 200);
    const sf = c.body.rows.find((r) => r.courier === 'steadfast');
    assert.deepEqual([sf.bookings, sf.failures, sf.failRate, sf.key, sf.trackingLagH], [3, 1, 25, 'rejected', 30]);
    assert.equal(c.body.rows[0].courier, 'steadfast', 'broken keys first');
    const pa = c.body.rows.find((r) => r.courier === 'pathao');
    assert.equal(pa.key, 'ok');
    const sfTotal = c.body.couriers.find((x) => x.courier === 'steadfast');
    assert.deepEqual([sfTotal.rejected, sfTotal.staleTracking], [1, 1]);
  } finally { await s.close(); }
});

test('CH-12 and AL-03: the outage banner groups by error code', async () => {
  const s = await startAdmin();
  try {
    const { db } = s;
    const now = new Date();
    // 5 shops with error 190, 3 with error 10: one outage group.
    await put(db.connectionEvents, [
      ...[1, 2, 3, 4, 5].map((n) => ({ kind: 'facebook_page', status: 'broken', shop_id: 200 + n, external_id: `A${n}`, event: 'token_error', error_code: '190', error_message: 'Session expired', created_at: new Date(now - 10 * MIN) })),
      ...[6, 7, 8].map((n) => ({ kind: 'instagram', status: 'broken', shop_id: 200 + n, external_id: `B${n}`, event: 'token_error', error_code: '10', created_at: new Date(now - 10 * MIN) })),
    ]);
    const founder = await s.as('founder');
    const h = await s.api('/admin-api/health', { jar: founder.jar });
    assert.equal(h.body.outage.active, true);
    assert.equal(h.body.outage.shops, 8);
    assert.deepEqual(h.body.outage.groups.map((g) => [g.code, g.shops]), [['190', 5]]);
    assert.equal(h.body.outage.statusUrl, 'https://metastatus.com');

    const fired = await runAlerts(db, { team: team(), now });
    const a = fired.find((x) => x.rule === 'AL-03');
    assert.equal(a.target, 'code:190');
    assert.match(a.title, /5 shops/);
    // An hour later the errors aged out: it clears.
    await runAlerts(db, { team: team(), now: new Date(now.getTime() + 2 * HOUR) });
    assert.equal((await db.alerts.findOne({ rule: 'AL-03' }).lean()).status, 'resolved');
  } finally { await s.close(); }
});

test('AL-04, AL-06 and AL-11: broken page for an hour, cache drop, paying shop out of credit', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const now = new Date();
    const notes = [];
    const notify = async (n) => { notes.push(n); };
    await db.workspaces.updateOne({ _id: ws }, { $set: { name: 'Rongdhonu', credit_balance: 0 } });
    await db.users.updateOne({ workspace_id: ws, role: 'owner' }, { $set: { phone: '01711000111' } });
    const ch = (await db.insert(db.channels, { workspace_id: ws, platform: 'messenger', external_id: 'PB', name: 'Rongdhonu page', access_token: 't', needs_reconnect: true })).id;
    const fresh = (await db.insert(db.channels, { workspace_id: ws, platform: 'instagram', external_id: 'IB', name: 'Rongdhonu IG', access_token: 't', needs_reconnect: true })).id;
    await put(db.connectionEvents, [
      { kind: 'facebook_page', channel_id: ch, external_id: 'PB', shop_id: ws, status: 'broken', event: 'token_error', error_message: 'Session expired', created_at: new Date(now - 2 * HOUR) },
      { kind: 'instagram', channel_id: fresh, external_id: 'IB', shop_id: ws, status: 'broken', event: 'token_error', created_at: new Date(now - 10 * MIN) },
    ]);
    await put(db.conversations, [1, 2].map((n) => ({ workspace_id: ws, channel_id: ch, contact_id: 7000 + n, status: 'open', unread_count: 1, last_message_at: new Date(now - 30 * MIN) })));
    // AL-11: the shop paid before, has no credit and a customer wrote 5 minutes ago.
    await put(db.platformPayments, [{ shop_id: ws, gateway: 'bkash', purpose: 'topup', amount_bdt: 500, status: 'paid', created_at: new Date(now - 3 * DAY) }]);
    await put(db.messages, [{ conversation_id: 1, workspace_id: ws, direction: 'in', text: 'dam koto?', created_at: new Date(now - 5 * MIN) }]);
    // AL-06: 60 replies in the last hour at 20% cache hit; the week before ran at 80%.
    await put(db.aiReplies, Array.from({ length: 60 }, () => ({ workspace_id: ws, shop_id: ws, kind: 'reply', outcome: 'sent', input_tokens: 800, cache_read_tokens: 200, saved: 0.02, created_at: new Date(now - 20 * MIN) })));
    await put(db.aiReplies, Array.from({ length: 200 }, () => ({ workspace_id: ws, shop_id: ws, kind: 'reply', outcome: 'sent', input_tokens: 200, cache_read_tokens: 800, saved: 0.08, created_at: new Date(now - 2 * DAY) })));

    const fired = await runAlerts(db, { team: team(), now, notify });
    const by = Object.fromEntries(fired.map((a) => [a.rule, a]));
    assert.ok(by['AL-04'], 'page broken for 2 hours');
    assert.equal(fired.filter((a) => a.rule === 'AL-04').length, 1, 'the page broken 10 minutes ago waits');
    assert.match(by['AL-04'].summary, /2 chats waiting\. Owner 01711000111/);
    assert.equal(by['AL-04'].payload.channelId, ch);
    assert.ok(by['AL-06']);
    assert.equal(by['AL-06'].payload.hit, 20);
    assert.equal(by['AL-06'].payload.usual, 66);
    assert.ok(by['AL-06'].payload.extraPerDay > 0);
    assert.ok(by['AL-11']);
    assert.ok(notes.some((n) => n.ref.startsWith(`topup-nudge:${ws}:`) && n.event === 'credit'));

    // Fixed: page reconnected and credit topped up.
    await db.channels.updateOne({ _id: ch }, { $set: { needs_reconnect: false } });
    await db.workspaces.updateOne({ _id: ws }, { $set: { credit_balance: 200 } });
    await runAlerts(db, { team: team(), now: new Date(now.getTime() + MIN), notify });
    assert.equal((await db.alerts.findOne({ rule: 'AL-04' }).lean()).status, 'resolved');
    assert.equal((await db.alerts.findOne({ rule: 'AL-11' }).lean()).status, 'resolved');
  } finally { await s.close(); }
});

test('AL-05 and AL-10: 9 AM digests of shops losing money and shops newly under health 50', async () => {
  assert.ok(RULES['AL-05'] && RULES['AL-10']);
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const now = at10();
    await db.workspaces.updateOne({ _id: ws }, { $set: { name: 'Loss Shop' } });
    await put(db.aiReplies, [{ workspace_id: ws, shop_id: ws, kind: 'reply', outcome: 'sent', cost_bdt: 300, credit_charged: 100, created_at: new Date(now - DAY) }]);
    await put(db.messages, [{ conversation_id: 1, workspace_id: ws, direction: 'out', text: 'x', meta_fee_bdt: 50, created_at: new Date(now - DAY) }]);
    // Broken page and no credit left at this week's spend: health under 50.
    await db.workspaces.updateOne({ _id: ws }, { $set: { credit_balance: 0 } });
    await db.insert(db.channels, { workspace_id: ws, platform: 'messenger', external_id: 'PL', name: 'Loss page', access_token: 't', needs_reconnect: true });
    await put(db.credit, [{ workspace_id: ws, type: 'ai_reply', amount: -100, created_at: new Date(now - DAY) }]);
    // Yesterday's list was empty, so every shop under 50 today is new.
    await db.platformSettings.updateOne({ _id: 'alerts_health_below' }, { $set: { value: { ids: [] } } }, { upsert: true });

    const fired = await runAlerts(db, { team: team(), now });
    const loss = fired.find((a) => a.rule === 'AL-05');
    assert.ok(loss);
    assert.match(loss.detail, /Loss Shop: cost ৳350, paid ৳100/);
    assert.equal((await db.alerts.findById(loss.id).lean()).status, 'resolved', 'a digest is a report');
    const drop = fired.find((a) => a.rule === 'AL-10');
    assert.ok(drop, 'the shop scores under 50');
    assert.ok(drop.payload.shops.some((x) => x.id === ws));

    // Same day: nothing again. Next day: the same shops are not new any more.
    assert.equal((await runAlerts(db, { team: team(), now: new Date(now.getTime() + HOUR) })).filter((a) => ['AL-05', 'AL-10'].includes(a.rule)).length, 0);
    const next = await runAlerts(db, { team: team(), now: new Date(now.getTime() + DAY) });
    assert.equal(next.filter((a) => a.rule === 'AL-10').length, 0);
  } finally { await s.close(); }
});
