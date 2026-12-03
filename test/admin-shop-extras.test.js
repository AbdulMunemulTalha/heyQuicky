import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin } from './admin-helpers.js';
import { recheckChannel } from '../admin/server/routes/shopExtras.js';
import { listShops } from '../admin/server/shops.js';
import { publish } from '../src/dashboard/training.js';
import { stampAiMode, stampChannelAi } from '../src/dashboard/aiMode.js';

const DAY = 86_400_000;
const order = (ws, extra = {}) => ({ workspace_id: ws, customer_name: 'Rahim', phone: '01711000000', address: 'Mirpur', area: 'inside_dhaka',
  items: [{ name: 'Shirt', qty: 1, price: 1000 }], subtotal: 1000, delivery_charge: 60, cod_amount: 1060, status: 'delivered', ...extra });

test('global search finds shops, owners, pages, orders, payments and leads; analysts see masked phones', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    await db.workspaces.updateOne({ _id: ws }, { $set: { name: 'Nokshi Threads' } });
    await db.users.updateOne({ workspace_id: ws, role: 'owner' }, { $set: { phone: '01712345678' } });
    const o = await db.insert(db.orders, order(ws, { number: 4821, phone: '01898765432' }));
    await db.insert(db.platformPayments, { shop_id: ws, gateway: 'bkash', purpose: 'topup', amount_bdt: 500, status: 'paid', trx_id: 'BKX9A7Q2' });
    await db.leads.create({ _id: 'lead-searchxxxxxxxxx', name: 'Sumaiya', phone: '01611222333', email: 'sumi@shop.test', stage: 'captured' });
    const founder = await s.as('founder');
    const analyst = await s.as('analyst');
    const find = async (q, jar = founder.jar) => (await s.api(`/admin-api/search?q=${encodeURIComponent(q)}`, { jar })).body;
    const group = (r, key) => r.groups.find((g) => g.key === key)?.items ?? [];

    assert.deepEqual((await find('n')).groups, [], 'two letters at least');
    assert.equal(group(await find('nokshi'), 'shops')[0].to, `/shops/${ws}`);
    // Bangla digits and a +880 number both find the owner.
    const owner = group(await find('০১৭১২৩৪৫৬৭৮'), 'owners');
    assert.equal(owner[0].to, `/shops/${ws}`);
    assert.match(owner[0].sub, /01712345678/);
    assert.equal(group(await find('+880 1712-345678'), 'owners').length, 1);
    assert.equal(group(await find('PAGE1'), 'pages')[0].to, `/shops/${ws}`);
    assert.equal(group(await find('4821'), 'orders')[0].title, 'Order #4821');
    assert.equal(group(await find(`#${o.id}`), 'orders')[0].title, 'Order #4821', 'by the order id too');
    assert.match(group(await find('BKX9A7Q2'), 'payments')[0].sub, /Nokshi Threads/);
    assert.equal(group(await find('sumi@shop'), 'leads')[0].to, '/leads?lead=lead-searchxxxxxxxxx');
    // Analyst: phone numbers masked.
    const masked = group(await find('01712345678', analyst.jar), 'owners');
    assert.doesNotMatch(masked[0].sub, /01712345678/);
    assert.match(masked[0].sub, /017\*{5}678/);
  } finally { await s.close(); }
});

test('saved views are per person; filters for health, broken channels and staff owner', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const support = await s.as('support');
    const billing = await s.as('billing');
    const made = await s.api('/admin-api/views', { method: 'POST', jar: support.jar, body: { page: 'shops', name: 'At risk, Dhaka', filters: { tab: 'at-risk', city: 'Dhaka', bogus: 'x' } } });
    assert.equal(made.status, 201);
    assert.deepEqual(made.body.filters, { tab: 'at-risk', city: 'Dhaka' }, 'unknown keys are dropped');
    assert.equal((await s.api('/admin-api/views', { method: 'POST', jar: support.jar, body: { name: ' ' } })).status, 400);
    assert.equal((await s.api('/admin-api/views', { jar: support.jar })).body.views.length, 1);
    assert.equal((await s.api('/admin-api/views', { jar: billing.jar })).body.views.length, 0, 'only your own views');
    assert.equal((await s.api(`/admin-api/views/${made.body.id}`, { method: 'DELETE', jar: billing.jar })).status, 404, "can't delete someone else's");
    assert.equal((await s.api(`/admin-api/views/${made.body.id}`, { method: 'DELETE', jar: support.jar })).status, 200);

    // Staff owner (SHP-13), logged; filter by owner.
    const set = await s.api(`/admin-api/shops/${ws}/owner`, { method: 'POST', jar: billing.jar, body: { staffId: support.id } });
    assert.equal(set.body.staffOwner.id, support.id);
    assert.equal((await db.adminActions.findOne({ action: 'staff_owner_set' }).lean()).shop_id, ws);
    assert.equal((await s.api(`/admin-api/shops/${ws}/owner`, { method: 'POST', jar: billing.jar, body: { staffId: 999999 } })).status, 400);
    const list = async (qs) => (await s.api(`/admin-api/shops?${qs}`, { jar: billing.jar })).body;
    assert.equal((await list(`owner=${support.id}`)).matching, 1);
    assert.equal((await list('owner=none')).matching, 0);
    assert.equal((await list('')).shops[0].staffOwner.name, 'support 1');

    // Health band and broken connection.
    const health = (await list('')).shops[0].health;
    const band = health < 50 ? 'low' : health < 75 ? 'mid' : 'high';
    assert.equal((await list(`health=${band}`)).matching, 1);
    assert.equal((await list(`health=${band === 'low' ? 'high' : 'low'}`)).matching, 0);
    assert.equal((await list('broken=1')).matching, 0);
    await db.channels.updateOne({ workspace_id: ws, platform: 'instagram' }, { $set: { needs_reconnect: true } });
    assert.equal((await list('broken=1')).matching, 1);
  } finally { await s.close(); }
});

test('brands, modules and the orders tab, for the whole shop or one brand', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const brand = (await db.insert(db.workspaces, { name: 'Nokshi Kids', brand_group: ws })).id;
    await db.insert(db.channels, { workspace_id: brand, platform: 'messenger', external_id: 'KIDS1', name: 'Kids page', access_token: 'tok' });
    await db.workspaces.updateOne({ _id: ws }, { $set: { bkash_number: '01711111111', 'settings.modules': { bookings: true, coupons: false } } });
    await db.insert(db.courierAccounts, { workspace_id: ws, courier: 'steadfast', connected: true, auto_book: true });
    await db.insert(db.courierAccounts, { workspace_id: ws, courier: 'pathao', connected: false });
    const ago = (d) => new Date(Date.now() - d * DAY);
    await db.insert(db.orders, order(ws, { source: 'ai', district: 'Chattogram', status: 'returned', created_at: ago(3), courier: 'steadfast', payment_method: 'cod' }));
    await db.insert(db.orders, order(ws, { source: 'ai', district: 'Chattogram', created_at: ago(4), payment_method: 'bkash', risk: { level: 'high' }, advance: { requested: true } }));
    await db.insert(db.orders, order(ws, { source: 'team', district: 'Dhaka', created_at: ago(5), risk: { level: 'high' } }));
    await db.insert(db.orders, order(ws, { status: 'cancelled', cancel_reason: 'Customer changed mind', created_at: ago(2) }));
    await db.insert(db.orders, order(ws, { created_at: ago(40) }));
    await db.insert(db.orders, order(brand, { source: 'ai', created_at: ago(1) }));
    const analyst = await s.as('analyst');
    const get = async (p) => (await s.api(`/admin-api${p}`, { jar: analyst.jar })).body;

    const d = await get(`/shops/${ws}`);
    assert.deepEqual(d.brands.map((b) => [b.name, b.channels, b.orders30]), [['Shop', 3, 3], ['Nokshi Kids', 1, 1]]);
    const mods = Object.fromEntries(d.setup.modules.map((m) => [m.key, m.on]));
    assert.equal(mods.bookings, true);
    assert.equal(mods.coupons, false);
    assert.equal(mods.inbox, true);
    assert.deepEqual(d.setup.couriers.map((c) => [c.courier, c.connected]), [['steadfast', true], ['pathao', false]]);
    assert.equal(d.setup.payments.find((p) => p.key === 'bkash').on, true);
    assert.equal(d.setup.payments.find((p) => p.key === 'nagad').on, false);

    const o = await get(`/shops/${ws}/orders`);
    assert.equal(o.orders, 4, 'last 30 days, cancelled left out, both brands');
    assert.equal(o.byAi, 3);
    assert.equal(o.byTeam, 1);
    assert.equal(o.cancelled, 1);
    assert.equal(o.cancelReasons[0].reason, 'Customer changed mind');
    assert.equal(o.gmv, 4 * 1060);
    assert.equal(o.average, 1060);
    assert.equal(o.returnRate, 25, '1 of 4 delivered or returned');
    assert.deepEqual(o.worstDistricts.map((x) => [x.district, x.rate]), [['Chattogram', 50]]);
    assert.equal(o.risky, 2);
    assert.equal(o.riskyAskedAdvance, 1);
    assert.equal(o.couriers.length, 2);

    const one = await get(`/shops/${ws}/orders?brand=${brand}`);
    assert.equal(one.orders, 1, 'just the brand');
    assert.equal((await get(`/shops/${ws}/channels?brand=${brand}`)).channels.length, 1);
    assert.equal((await get(`/shops/${ws}/orders?brand=999999`)).orders, 4, 'a brand from another shop is ignored');
    assert.equal((await s.api(`/admin-api/shops/${brand}/orders`, { jar: analyst.jar })).status, 404, 'brands open through their shop');
  } finally { await s.close(); }
});

test('AI off or practice: reasons, since when, the tab, per-channel state and the health score', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const now = new Date();
    const live = async () => (await listShops(db, { tab: 'ai-off' })).shops;
    // A new shop that never went live is in the AI off tab.
    assert.equal((await live())[0].aiOff[0].key, 'owner');
    assert.equal((await live())[0].aiOff[0].reason, 'Never switched on');

    // Live everywhere: out of the tab.
    await db.workspaces.updateOne({ _id: ws }, { $set: { ai_mode: 'auto', went_live_at: new Date(now - 10 * DAY), credit_balance: 500 } });
    assert.equal((await live()).length, 0);

    // The seller switches the AI off on Instagram: stamped once, not again when nothing changes.
    const ig = await db.channels.findOne({ workspace_id: ws, platform: 'instagram' }).lean();
    await stampChannelAi(db, ig._id, ws, false);
    await db.channels.updateOne({ _id: ig._id }, { $set: { ai_enabled: false } });
    const first = (await db.channels.findById(ig._id).lean()).ai_changed_at;
    assert.ok(first);
    await stampChannelAi(db, ig._id, ws, false);
    assert.equal((await db.channels.findById(ig._id).lean()).ai_changed_at.getTime(), first.getTime(), 'same value, same stamp');
    const row = (await live())[0];
    assert.equal(row.aiOff[0].key, 'channel');
    assert.match(row.aiOff[0].reason, /AI off on Instagram/);

    const founder = await s.as('founder');
    const st = (await s.api(`/admin-api/shops/${ws}/ai-state`, { jar: founder.jar })).body;
    assert.equal(st.shopWide, null);
    assert.deepEqual(st.channels.map((c) => c.state).sort(), ['live', 'live', 'off']);
    assert.equal(st.channels.find((c) => c.platform === 'instagram').reason, 'Turned off for this channel by the shop');

    // Off for over a day on a paying shop costs the AI part of the health score.
    const before = (await s.api(`/admin-api/shops/${ws}`, { jar: founder.jar })).body.health.parts.find((p) => p.key === 'ai');
    await db.channels.updateOne({ _id: ig._id }, { $set: { ai_changed_at: new Date(now - 3 * DAY) } });
    await db.insert(db.platformPayments, { shop_id: ws, gateway: 'bkash', purpose: 'plan', amount_bdt: 999, status: 'paid' });
    const after = (await s.api(`/admin-api/shops/${ws}`, { jar: founder.jar })).body.health.parts.find((p) => p.key === 'ai');
    assert.equal(before.points, 15);
    assert.equal(after.points, 0);
    assert.match(after.detail, /AI off on Instagram .* for 3 days/);

    // The owner turns the whole AI off: shop-wide reason with since.
    await stampAiMode(db, ws, 'off');
    await db.workspaces.updateOne({ _id: ws }, { $set: { ai_mode: 'off' } });
    const st2 = (await s.api(`/admin-api/shops/${ws}/ai-state`, { jar: founder.jar })).body;
    assert.equal(st2.shopWide.reason, 'Turned off by the owner');
    assert.ok(st2.shopWide.since);
    assert.ok(st2.channels.every((c) => c.state === 'off'));
  } finally { await s.close(); }
});

test('seller AI switches stamp when they changed', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const login = await fetch(`${s.base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'owner@shop.test', password: 'password123' }) });
    const { token } = await login.json();
    const call = (path, method, body) => fetch(`${s.base}/api${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    const wa = await db.channels.findOne({ workspace_id: ws, platform: 'whatsapp' }).lean();
    assert.equal((await call(`/channels/${wa._id}`, 'PATCH', { aiEnabled: false })).status, 200);
    assert.ok((await db.channels.findById(wa._id).lean()).ai_changed_at);
    assert.equal((await call('/workspace', 'PATCH', { aiMode: 'auto' })).status, 200);
    assert.ok((await db.workspaces.findById(ws).lean()).ai_mode_at);
  } finally { await s.close(); }
});

test('churn reason: plan staff record it, the shop shows as churned, and it can be taken off', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const billing = await s.as('billing');
    const post = (body) => s.api(`/admin-api/shops/${ws}/churn`, { method: 'POST', jar: billing.jar, body });
    assert.equal((await post({ reason: 'Bored' })).status, 400);
    assert.equal((await post({ reason: 'Other' })).status, 400, 'Other needs a note');
    assert.equal((await post({ undo: true })).status, 409);
    assert.equal((await post({ reason: 'Moved to a competitor', note: 'Went to a cheaper bot' })).status, 200);
    const shop = (await s.api(`/admin-api/shops/${ws}`, { jar: billing.jar })).body.shop;
    assert.equal(shop.status, 'churned');
    const bill = (await s.api(`/admin-api/shops/${ws}/billing`, { jar: billing.jar })).body;
    assert.equal(bill.churn.reason, 'Moved to a competitor');
    assert.equal(bill.churn.by, 'billing 1');
    const log = await db.adminActions.findOne({ action: 'churn_recorded' }).lean();
    assert.equal(log.reason, 'Went to a cheaper bot');
    assert.equal((await post({ undo: true, note: 'Came back' })).status, 200);
    assert.notEqual((await s.api(`/admin-api/shops/${ws}`, { jar: billing.jar })).body.shop.status, 'churned');
  } finally { await s.close(); }
});

test('token re-check: working token clears the flag, code 190 sets it, other errors warn; logged', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const ch = await db.channels.findOne({ workspace_id: ws, platform: 'messenger' }).lean();
    const cfg = { dryRun: false, tokenKey: null, meta: { graphVersion: 'v23.0' } };
    const calls = [];
    const reply = (status, body) => async (url, opts) => { calls.push([url, opts.headers.authorization]); return { ok: status === 200, status, json: async () => body }; };

    await db.channels.updateOne({ _id: ch._id }, { $set: { needs_reconnect: true } });
    const ok = await recheckChannel(db, cfg, { ...ch, needs_reconnect: true }, { fetchImpl: reply(200, { id: 'PAGE1', name: 'Page' }) });
    assert.equal(ok.status, 'ok');
    assert.equal(calls[0][0], 'https://graph.facebook.com/v23.0/PAGE1?fields=id,name');
    assert.equal(calls[0][1], 'Bearer tok');
    assert.equal((await db.channels.findById(ch._id).lean()).needs_reconnect, false);

    const bad = await recheckChannel(db, cfg, ch, { fetchImpl: reply(400, { error: { message: 'Session has expired', code: 190 } }) });
    assert.equal(bad.status, 'broken');
    assert.equal((await db.channels.findById(ch._id).lean()).needs_reconnect, true);

    const flaky = await recheckChannel(db, cfg, ch, { fetchImpl: reply(500, { error: { message: 'Temporary', code: 2 } }) });
    assert.equal(flaky.status, 'warning');
    assert.equal((await db.channels.findById(ch._id).lean()).needs_reconnect, true, 'a passing error leaves the flag alone');

    await new Promise((r) => setTimeout(r, 50));
    const events = await db.connectionEvents.find({ channel_id: ch._id, event: 'check' }).sort({ _id: 1 }).lean();
    assert.deepEqual(events.map((e) => e.status), ['ok', 'broken', 'warning']);

    // Through the console: DRY_RUN servers don't call Meta, but the check is logged.
    const support = await s.as('support');
    const r = await s.api(`/admin-api/shops/${ws}/channels/${ch._id}/recheck`, { method: 'POST', jar: support.jar });
    assert.equal(r.body.status, 'skipped');
    assert.ok(await db.adminActions.exists({ action: 'token_rechecked' }));
    assert.equal((await s.api(`/admin-api/shops/${ws}/channels/999999/recheck`, { method: 'POST', jar: support.jar })).status, 404);
  } finally { await s.close(); }
});

test('AI rollback: founder only, needs what the shop asked and where, restores the version and tells the shop', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const user = { workspace_id: ws, id: s.owner, name: 'Owner' };
    await db.insert(db.knowledge, { workspace_id: ws, kind: 'note', title: 'Delivery', text: 'Delivery in 2 days' });
    await publish(db, user, 'First knowledge', 'teach');
    await db.knowledge.updateOne({ workspace_id: ws }, { $set: { text: 'Delivery in 5 days' } });
    const v2 = await publish(db, user, 'Slower delivery', 'teach');
    const founder = await s.as('founder');
    const post = (body) => s.api(`/admin-api/shops/${ws}/ai/rollback`, { method: 'POST', jar: founder.jar, body });

    assert.equal((await post({ number: 1, ticket: 'WA 3 Dec' })).status, 400, 'needs what they asked');
    assert.equal((await post({ number: 1, reason: 'Undo yesterday' })).status, 400, 'needs where they asked');
    assert.equal((await post({ number: v2.number, reason: 'x', ticket: 'y' })).status, 409, 'already live');
    assert.equal((await post({ number: 99, reason: 'x', ticket: 'y' })).status, 404);
    const r = await post({ number: 1, reason: 'Owner asked to undo the delivery change', ticket: 'WhatsApp 3 Dec 10:40' });
    assert.equal(r.status, 200);
    assert.equal(r.body.restored, 1);
    assert.equal(r.body.version, 3);
    assert.equal((await db.knowledge.findOne({ workspace_id: ws }).lean()).text, 'Delivery in 2 days');
    const v3 = await db.aiVersions.findOne({ workspace_id: ws, number: 3 }).lean();
    assert.equal(v3.by_name, 'HeyQuicky support', 'the shop sees who did it in Training › Versions');
    const log = await db.adminActions.findOne({ action: 'ai_rolled_back' }).lean();
    assert.match(log.summary, /WhatsApp 3 Dec 10:40/);
    assert.equal(log.reason, 'Owner asked to undo the delivery change');
    await new Promise((r2) => setTimeout(r2, 50));
    assert.ok(await db.notifications.exists({ workspace_id: ws, title: /rolled your AI back to version 1/ }));
    // The AI tab marks which version is live per brand.
    const ai = (await s.api(`/admin-api/shops/${ws}/ai`, { jar: founder.jar })).body;
    assert.equal(ai.versions[0].number, 3);
    assert.equal(ai.versions[0].brandId, ws);
  } finally { await s.close(); }
});
