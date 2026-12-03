import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin } from './admin-helpers.js';
import { runAlerts } from '../admin/server/alerts.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
let nextId = 5_000_000;
const id = () => { nextId += 1; return nextId; };
// Raw inserts: many rows fast, with chosen times.
const put = (model, docs) => model.collection.insertMany(docs.map((d) => ({ _id: id(), created_at: new Date(), ...d })));
const team = () => { const sent = []; return { sent, configured: true, async send(text) { sent.push(text); return ['test']; } }; };
// 10:00 in Dhaka (UTC+6), so the daily summary is due.
const at10 = () => { const d = new Date(); d.setUTCHours(4, 0, 0, 0); return d; };

test('alerts: AL-01, 02, 03 and 07 fire once and clear by themselves', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const now = at10();
    const t = team();
    // AL-01: busy platform (1,500 messages in 24h), nothing for 8 minutes.
    await put(db.messages, Array.from({ length: 1500 }, (_, i) => ({ conversation_id: 1, workspace_id: ws, direction: 'in', text: 'x', created_at: new Date(now - 8 * MIN - i * 50_000) })));
    // AL-02: 20 replies, 2 failed, in the last 10 minutes.
    await put(db.aiReplies, Array.from({ length: 20 }, (_, i) => ({ workspace_id: ws, shop_id: ws, kind: 'reply', outcome: i < 2 ? 'failed' : 'sent', error: i < 2 ? 'Request timed out' : null, created_at: new Date(now - 2 * MIN) })));
    // AL-03: 5 shops broke in the last hour.
    await put(db.connectionEvents, [1, 2, 3, 4, 5].map((n) => ({ kind: 'facebook_page', status: 'broken', shop_id: 100 + n, external_id: `P${n}`, event: 'token_invalid', created_at: new Date(now - 20 * MIN) })));
    // AL-07: the last 3 bKash payments failed.
    await put(db.platformPayments, [1, 2, 3].map((n) => ({ shop_id: ws, gateway: 'bkash', purpose: 'topup', amount_bdt: 500, status: 'failed', failure_reason: 'callback missing', created_at: new Date(now - n * MIN) })));

    const fired = await runAlerts(db, { team: t, now, host: 'harbor.test' });
    const rules = fired.map((a) => a.rule).sort();
    assert.deepEqual(rules, ['AL-01', 'AL-02', 'AL-03', 'AL-07', 'AL-12']);
    assert.equal(t.sent.length, 5);
    assert.match(t.sent.find((m) => m.includes('AL-07')), /bKash/);
    assert.match(t.sent[0], /https:\/\/harbor\.test\//);

    // A second run fires nothing new.
    assert.equal((await runAlerts(db, { team: t, now: new Date(now.getTime() + MIN), host: 'harbor.test' })).length, 0);
    assert.equal(await db.alerts.countDocuments({ rule: 'AL-07' }), 1);

    // Everything recovers: a message arrives, the failures age out, a bKash payment goes through.
    // The shop has credit, so the customer message doesn't trip AL-11 (paying shop out of credit).
    await db.workspaces.updateOne({ _id: ws }, { $set: { credit_balance: 100 } });
    await put(db.messages, [{ conversation_id: 1, workspace_id: ws, direction: 'in', text: 'y', created_at: new Date(now.getTime() + 74 * MIN) }]);
    await put(db.platformPayments, [{ shop_id: ws, gateway: 'bkash', purpose: 'topup', amount_bdt: 500, status: 'paid', created_at: new Date(now.getTime() + 2 * MIN) }]);
    await runAlerts(db, { team: t, now: new Date(now.getTime() + 75 * MIN) });
    const open = await db.alerts.find({ status: { $ne: 'resolved' } }).lean();
    assert.deepEqual(open.map((a) => a.rule), []);
    assert.equal((await db.alerts.findOne({ rule: 'AL-07' }).lean()).resolved_by, 'Cleared by itself');
  } finally { await s.close(); }
});

test('alerts: AL-08 pauses broadcasts after 10 minutes unless someone stops it', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const now = new Date();
    const t = team();
    const other = (await db.insert(db.workspaces, { name: 'Other Shop' })).id;
    await put(db.broadcasts, [
      { workspace_id: ws, name: 'Big', status: 'sending', stats: { recipients: 4000 } },
      { workspace_id: other, name: 'Big too', status: 'sending', stats: { recipients: 900 } },
      { workspace_id: other, name: 'Small', status: 'sending', stats: { recipients: 300 } },
    ]);
    const fired = await runAlerts(db, { team: t, now });
    const spam = fired.filter((a) => a.rule === 'AL-08');
    assert.equal(spam.length, 2, 'the 300-person broadcast is too small to count');
    const mine = spam.find((a) => a.shop_id === ws);
    const theirs = spam.find((a) => a.shop_id === other);

    // Support stops the automatic pause for the other shop.
    const support = await s.as('support');
    const analyst = await s.as('analyst');
    assert.equal((await s.api(`/admin-api/alerts/${theirs.id}/cancel-pause`, { method: 'POST', jar: analyst.jar })).status, 403);
    assert.equal((await s.api(`/admin-api/alerts/${theirs.id}/cancel-pause`, { method: 'POST', jar: support.jar })).status, 200);

    // Not yet due.
    await runAlerts(db, { team: t, now: new Date(now.getTime() + 5 * MIN) });
    assert.equal((await db.workspaces.findById(ws).lean()).admin_state?.broadcasts_paused_until ?? null, null);

    await runAlerts(db, { team: t, now: new Date(now.getTime() + 11 * MIN) });
    const paused = (await db.workspaces.findById(ws).lean()).admin_state;
    assert.ok(paused.broadcasts_paused_until > now, 'broadcasts paused');
    assert.match(paused.pause_reason, /automatically/);
    assert.equal((await db.workspaces.findById(other).lean()).admin_state?.broadcasts_paused_until ?? null, null, 'cancelled one stays on');
    const audit = await db.adminActions.findOne({ action: 'paused', shop_id: ws }).lean();
    assert.ok(audit, 'the automatic pause is in the audit log');
    const a = await db.alerts.findById(mine.id).lean();
    assert.equal(a.payload.paused, true);
    assert.ok(a.timeline.some((x) => /paused for 24h automatically/.test(x.text)));
    assert.equal((await s.api(`/admin-api/alerts/${mine.id}/cancel-pause`, { method: 'POST', jar: support.jar })).status, 409);

    // Pause now, from the inbox, on the other shop.
    const r = await s.api(`/admin-api/alerts/${theirs.id}/pause-now`, { method: 'POST', jar: support.jar, body: { reason: 'Customers complained' } });
    assert.equal(r.status, 200);
    assert.equal((await db.workspaces.findById(other).lean()).admin_state.pause_reason, 'Customers complained');
  } finally { await s.close(); }
});

test('alerts: AL-12 daily summary goes out once a day after 9:00', async () => {
  const s = await startAdmin();
  try {
    const { db } = s;
    const t = team();
    const early = at10();
    early.setUTCHours(2, 0, 0, 0); // 8:00 Dhaka
    assert.equal((await runAlerts(db, { team: t, now: early })).length, 0);
    const fired = await runAlerts(db, { team: t, now: at10() });
    assert.equal(fired.length, 1);
    assert.equal(fired[0].rule, 'AL-12');
    assert.match(t.sent[0], /Cash in yesterday/);
    const row = await db.alerts.findById(fired[0].id).lean();
    assert.equal(row.status, 'resolved');
    assert.equal(row.kind, 'digest');
    assert.equal((await runAlerts(db, { team: t, now: new Date(at10().getTime() + 3 * HOUR) })).length, 0, 'once a day');
  } finally { await s.close(); }
});

test('alerts inbox: list, counts, handle, snooze, resolve and who may act', async () => {
  const s = await startAdmin();
  try {
    const { db } = s;
    const now = at10();
    await put(db.platformPayments, [1, 2, 3].map((n) => ({ shop_id: s.ws, gateway: 'nagad', purpose: 'topup', amount_bdt: 300, status: 'failed', created_at: new Date(now - n * MIN) })));
    await runAlerts(db, { team: team(), now });
    const analyst = await s.as('analyst');
    const support = await s.as('support');
    const list = await s.api('/admin-api/alerts', { jar: analyst.jar });
    assert.equal(list.status, 200);
    assert.equal(list.body.alerts.length, 1, 'open by default; the summary is already resolved');
    assert.equal(list.body.counts.new, 1);
    assert.equal(list.body.counts.resolved, 1);
    const a = list.body.alerts[0];
    assert.equal(a.rule, 'AL-07');
    assert.match(a.message, /Nagad/);
    assert.equal((await s.api('/admin-api/alerts/count', { jar: analyst.jar })).body.open, 1);

    assert.equal((await s.api(`/admin-api/alerts/${a.id}/handle`, { method: 'POST', jar: analyst.jar })).status, 403);
    const h = await s.api(`/admin-api/alerts/${a.id}/handle`, { method: 'POST', jar: support.jar });
    assert.equal(h.status, 200);
    assert.equal(h.body.status, 'handling');
    assert.match(h.body.handler, /support/);
    assert.equal((await s.api('/admin-api/alerts/count', { jar: analyst.jar })).body.open, 0, 'the bell counts only new alerts');
    assert.equal((await s.api('/admin-api/alerts?status=handling', { jar: analyst.jar })).body.alerts.length, 1);

    const z = await s.api(`/admin-api/alerts/${a.id}/snooze`, { method: 'POST', jar: support.jar, body: { hours: 2 } });
    assert.ok(new Date(z.body.snoozedUntil) > new Date(Date.now() + HOUR));
    assert.equal((await s.api(`/admin-api/alerts/${a.id}/cancel-pause`, { method: 'POST', jar: support.jar })).status, 400, 'only broadcast alerts');

    const r = await s.api(`/admin-api/alerts/${a.id}/resolve`, { method: 'POST', jar: support.jar, body: { note: 'Nagad fixed the callback' } });
    assert.equal(r.body.status, 'resolved');
    assert.ok(r.body.timeline.some((x) => /Nagad fixed the callback/.test(x.text)));
    assert.ok(await db.adminActions.exists({ action: 'alert_resolved', target_id: String(a.id) }));
    assert.equal((await s.api(`/admin-api/alerts/${a.id}/handle`, { method: 'POST', jar: support.jar })).status, 409);
    assert.equal((await s.api('/admin-api/alerts/99999/resolve', { method: 'POST', jar: support.jar })).status, 404);
  } finally { await s.close(); }
});

test('connection health: tiles, problems, outage banner and asking shops to reconnect', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    await db.workspaces.updateOne({ _id: ws }, { $set: { name: 'Nokshi Threads' } });
    const brand = (await db.insert(db.workspaces, { name: 'Nokshi Kids', brand_group: ws })).id;
    const fine = (await db.insert(db.workspaces, { name: 'Fine Shop' })).id;
    await db.insert(db.channels, { workspace_id: brand, platform: 'messenger', external_id: 'PAGEZ', name: 'Nokshi Kids page', access_token: 't', needs_reconnect: true });
    await db.insert(db.channels, { workspace_id: fine, platform: 'instagram', external_id: 'IGZ', name: 'Fine IG', access_token: 't' });
    await db.insert(db.channels, { workspace_id: fine, platform: 'whatsapp', external_id: 'WAZ', name: 'Fine WA', access_token: 't' });
    await put(db.connectionEvents, [
      { kind: 'facebook_page', external_id: 'PAGEZ', shop_id: ws, brand_id: brand, status: 'broken', event: 'token_invalid', error_code: '190', error_message: 'Session expired', token_type: 'page', created_at: new Date(Date.now() - 2 * HOUR) },
      { kind: 'instagram', external_id: 'IGZ', shop_id: fine, status: 'warning', event: 'rate_limited', error_code: '4', error_message: 'Too many calls' },
      { kind: 'courier', external_id: 'steadfast', shop_id: fine, status: 'broken', error_message: 'API key rejected' },
    ]);
    await put(db.platformPayments, [{ shop_id: fine, gateway: 'nagad', purpose: 'topup', amount_bdt: 300, status: 'failed', failure_reason: 'callback missing' }]);
    await db.workspaces.updateOne({ _id: fine }, { $set: { 'settings.shopify': { domain: 'fine.myshopify.com', stock_error: 'Token revoked', stock_at: new Date() } } });

    const analyst = await s.as('analyst');
    const r = await s.api('/admin-api/health', { jar: analyst.jar });
    assert.equal(r.status, 200);
    const d = r.body;
    assert.equal(d.tiles.facebook.broken, 1);
    assert.equal(d.tiles.facebook.topError, '190');
    assert.ok(d.tiles.facebook.total >= 1);
    assert.equal(d.tiles.instagram.broken, 0);
    assert.ok(d.tiles.whatsapp.total >= 1);
    assert.equal(d.tiles.couriers.broken, 1);
    assert.equal(d.tiles.payments.failed, 1);
    assert.equal(d.tiles.integrations.storeErrors, 1);
    assert.equal(d.outage.active, false);
    const fb = d.problems.find((p) => p.group === 'facebook');
    assert.equal(fb.shopId, ws, 'brands roll up to their shop');
    assert.equal(fb.brand, 'Nokshi Kids');
    assert.match(fb.error, /190.*Session expired/);
    assert.equal(fb.token, 'page');
    assert.equal(d.problems[0].status, 'broken', 'broken first');
    assert.ok(d.problems.some((p) => p.group === 'instagram' && p.status === 'warning'));
    assert.ok(d.problems.some((p) => p.group === 'couriers' && /steadfast/.test(p.connection)));
    assert.equal(d.stores[0].kind, 'shopify');
    assert.equal(d.meta.graphVersion, 'v23.0');

    // CH-11: Support can nudge; Analyst can't; a shop with nothing broken gets nothing.
    const support = await s.as('support');
    assert.equal((await s.api(`/admin-api/shops/${ws}/notify`, { method: 'POST', jar: analyst.jar })).status, 403);
    assert.equal((await s.api(`/admin-api/shops/${ws}/notify`, { method: 'POST', jar: support.jar })).status, 200);
    assert.ok(await db.adminActions.exists({ action: 'reconnect_nudge', shop_id: ws }));
    assert.ok(await db.notifications.exists({ workspace_id: ws, title: /Reconnect/ }), 'the owner sees it in the app');
    assert.equal((await s.api(`/admin-api/shops/${fine}/notify`, { method: 'POST', jar: support.jar })).status, 400);
    assert.equal((await s.api(`/admin-api/shops/${brand}/notify`, { method: 'POST', jar: support.jar })).status, 404, 'brands are nudged through their shop');
    assert.equal((await s.api('/admin-api/health/notify-all', { method: 'POST', jar: support.jar })).body.sent, 1);

    // CH-09: five shops breaking in an hour shows the outage banner.
    await put(db.connectionEvents, [1, 2, 3, 4].map((n) => ({ kind: 'facebook_page', status: 'broken', shop_id: 200 + n, external_id: `X${n}` })));
    await put(db.connectionEvents, [{ kind: 'facebook_page', status: 'broken', shop_id: ws, external_id: 'PAGEZ' }]);
    assert.equal((await s.api('/admin-api/health', { jar: analyst.jar })).body.outage.active, true);
  } finally { await s.close(); }
});

test('AI provider card: error rate, timeouts and reply times for the last hour', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const analyst = await s.as('analyst');
    assert.equal((await s.api('/admin-api/ai-quality/provider', { jar: analyst.jar })).body.status, 'quiet');
    await put(db.aiReplies, Array.from({ length: 40 }, (_, i) => ({ workspace_id: ws, shop_id: ws, kind: 'reply', provider: 'anthropic', took_ms: (i + 1) * 100,
      outcome: i < 2 ? 'failed' : 'sent', error: i === 0 ? 'Request timed out' : i === 1 ? 'overloaded' : null, created_at: new Date(Date.now() - 10 * MIN) })));
    await put(db.aiReplies, [{ workspace_id: ws, kind: 'reply', outcome: 'failed', created_at: new Date(Date.now() - 3 * HOUR) }, { workspace_id: ws, kind: 'saved', outcome: 'sent' }]);
    const d = (await s.api('/admin-api/ai-quality/provider', { jar: analyst.jar })).body;
    assert.equal(d.replies, 40);
    assert.equal(d.errorRate, 5);
    assert.equal(d.status, 'down');
    assert.equal(d.timeouts, 1);
    assert.equal(d.p50, 2100);
    assert.equal(d.p95, 3900);
    assert.deepEqual(d.byProvider, [{ provider: 'anthropic', replies: 40, failed: 2 }]);
    assert.equal(d.recentErrors.length, 2);
  } finally { await s.close(); }
});
