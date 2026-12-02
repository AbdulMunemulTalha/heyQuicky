import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin, call } from './admin-helpers.js';
import { inbound } from './helpers.js';
import { createInbox } from '../src/inbox.js';
import { createAgent } from '../src/ai/agent.js';
import { listShops, healthOf } from '../admin/server/shops.js';
import { holdBanner } from '../src/dashboard/adminHold.js';

const DAY = 86_400_000;

async function seed(s) {
  const { db, ws, owner } = s;
  await db.workspaces.updateOne({ _id: ws }, { $set: { name: 'Nokshi Threads', category: 'Fashion', plan: 'growth', credit_balance: 412.5, ai_mode: 'auto' } });
  const brand = (await db.insert(db.workspaces, { name: 'Nokshi Kids', brand_group: ws })).id;
  await db.insert(db.channels, { workspace_id: brand, platform: 'messenger', external_id: 'KIDS', name: 'Kids page', access_token: 't', needs_reconnect: true });
  await db.connectionEvents.create({ _id: 1, shop_id: ws, kind: 'facebook_page', external_id: 'KIDS', status: 'broken', event: 'token_error', created_at: new Date(Date.now() - 2 * 3_600_000) });
  const other = (await db.insert(db.workspaces, { name: 'Fake Deals 24', category: 'Gadgets', credit_balance: 0, created_at: new Date(Date.now() - 90 * DAY) })).id;
  for (let i = 0; i < 3; i++) {
    await db.insert(db.orders, { workspace_id: brand, customer_name: 'A', phone: '01711111111', address: 'x', area: 'inside_dhaka', items: [], subtotal: 1000, delivery_charge: 60, discount: 0, cod_amount: 1060, source: i ? 'team' : 'ai' });
  }
  await db.insert(db.credit, { workspace_id: ws, type: 'ai_reply', amount: -10, balance_after: 402.5 });
  await db.insert(db.aiReplies, { workspace_id: ws, kind: 'reply', cost: 10, cost_bdt: 4, outcome: 'sent', created_at: new Date() });
  await db.insert(db.platformPayments, { shop_id: ws, gateway: 'bkash', purpose: 'topup', amount_bdt: 500, status: 'paid' });
  await db.sessions.create({ _id: 'tok-owner', user_id: owner, expires_at: new Date(Date.now() + DAY), last_seen: new Date(Date.now() - 2 * 3_600_000), location: 'Dhaka, Bangladesh', device: 'Android' });
  return { brand, other };
}

test('shops directory: brands roll up, tabs count, search, and the health score explains itself', async () => {
  const s = await startAdmin();
  try {
    const { other } = await seed(s);
    const analyst = await s.as('analyst');
    const r = await s.api('/admin-api/shops', { jar: analyst.jar });
    assert.equal(r.status, 200);
    assert.equal(r.body.total, 2, 'brands are not separate shops');
    const nokshi = r.body.shops.find((x) => x.name === 'Nokshi Threads');
    assert.deepEqual([nokshi.plan, nokshi.credit, nokshi.orders30, nokshi.brands, nokshi.city, nokshi.status], ['growth', 412.5, 3, 2, 'Dhaka', 'active']);
    assert.deepEqual(nokshi.channels.map((c) => [c.name, c.broken]), [['Page', false], ['Insta', false], ['WhatsApp', false], ['Kids page', true]], 'channels of every brand');
    assert.equal(nokshi.margin30, 60, '(10 charged - 4 cost) / 10');
    const fake = r.body.shops.find((x) => x.id === other);
    assert.equal(fake.status, 'churned', 'no customer message in 30 days');
    assert.equal(fake.city, 'unknown');
    assert.equal(r.body.counts.churned, 1);
    assert.equal(r.body.counts.active, 1);
    const found = await s.api('/admin-api/shops?q=kids%20page', { jar: analyst.jar });
    assert.deepEqual(found.body.shops.map((x) => x.name), ['Nokshi Threads'], 'search covers page names');
    const atRisk = await s.api('/admin-api/shops?tab=at-risk', { jar: analyst.jar });
    assert.ok(atRisk.body.shops.every((x) => x.health < 50));

    const detail = await s.api(`/admin-api/shops/${s.ws}`, { jar: analyst.jar });
    assert.equal(detail.status, 200);
    const { health, kpis, brands, owner } = detail.body;
    assert.equal(health.parts.reduce((a, p) => a + p.points, 0), health.score);
    assert.deepEqual(health.parts.map((p) => p.max), [25, 20, 15, 15, 15, 10]);
    const conn = health.parts.find((p) => p.key === 'connections');
    assert.equal(conn.points, 0);
    assert.match(conn.detail, /Facebook token invalid for 2h/);
    assert.match(health.parts.find((p) => p.key === 'team').detail, /Owner logged in 2h ago/);
    assert.deepEqual([kpis.orders, kpis.ordersByAi, kpis.gmv], [3, 1, 3180]);
    assert.deepEqual(brands.map((b) => [b.name, b.broken]), [['Nokshi Threads', false], ['Nokshi Kids', true]]);
    assert.deepEqual([owner.email, owner.city, owner.device], ['owner@shop.test', 'Dhaka', 'Android']);
    assert.equal((await s.api(`/admin-api/shops/${s.ws + 1000}`, { jar: analyst.jar })).status, 404);
    for (const tab of ['team', 'channels', 'billing', 'ai', 'log']) assert.equal((await s.api(`/admin-api/shops/${s.ws}/${tab}`, { jar: analyst.jar })).status, 200, tab);
    const ch = (await s.api(`/admin-api/shops/${s.ws}/channels`, { jar: analyst.jar })).body;
    assert.equal(ch.events[0].event, 'token_error');
  } finally { await s.close(); }
});

test('health score parts follow the rules', () => {
  const now = new Date();
  const base = { chans: new Map(), orders7: new Map(), ordersPrev7: new Map(), charged7: new Map(), team: new Map(), replies7: new Map(), handoffs7: new Map(), escalations7: new Map(), openGaps: new Map(), taught7: new Map() };
  const h = healthOf({ _id: 1, credit_balance: 0 }, base, new Map(), now);
  assert.deepEqual(h.parts.map((p) => p.points), [0, 10, 15, 0, 15, 10]);
  const busy = { ...base, chans: new Map([[1, [{ platform: 'whatsapp' }]]]), orders7: new Map([[1, 5]]), ordersPrev7: new Map([[1, 10]]), charged7: new Map([[1, 70]]),
    team: new Map([[1, [{ role: 'owner', session: { last_seen: new Date(now - 3600_000) } }]]]), replies7: new Map([[1, 10]]), handoffs7: new Map([[1, 5]]), openGaps: new Map([[1, 9]]) };
  const b = healthOf({ _id: 1, credit_balance: 25 }, busy, new Map(), now);
  assert.deepEqual(b.parts.map((p) => p.points), [25, 0, 8, 15, 0, 0]);
  assert.equal(b.score, 48);
});

test('grant credit: within the limit at once; over it waits for a second person; everything is logged', async () => {
  const s = await startAdmin();
  try {
    await seed(s);
    const support = await s.as('support');
    const billing = await s.as('billing');
    const founder = await s.as('founder');
    const grant = (who, body) => s.api(`/admin-api/shops/${s.ws}/credit`, { method: 'POST', body, jar: who.jar });
    assert.equal((await grant(support, { amount: 300, reason: 'Nope' })).status, 400, 'a reason from the list is required');
    const ok = await grant(support, { amount: 300, reason: 'Compensation for downtime', note: 'Facebook token broke 2h' });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.balance, 712.5);
    const row = await s.db.credit.findOne({ type: 'grant' }).lean();
    assert.deepEqual([row.reason, row.amount, row.staff_id, row.note], ['grant', 300, support.id, 'Compensation for downtime: Facebook token broke 2h']);
    assert.ok(await s.db.adminActions.exists({ action: 'credit_granted', shop_id: s.ws }));
    assert.ok(await s.db.notifications.exists({ workspace_id: s.ws, title: /added ৳300 AI credit/ }));

    const big = await grant(support, { amount: 1500, reason: 'Goodwill' });
    assert.equal(big.status, 202, 'over ৳1,000 waits for approval');
    assert.equal((await s.db.workspaces.findById(s.ws).lean()).credit_balance, 712.5);
    const list = (await s.api('/admin-api/billing/grants', { jar: billing.jar })).body.grants;
    assert.equal(list.length, 1);
    assert.equal((await s.api(`/admin-api/billing/grants/${big.body.approvalId}/approve`, { method: 'POST', body: {}, jar: support.jar })).status, 403, 'not the person who asked');
    const approved = await s.api(`/admin-api/billing/grants/${big.body.approvalId}/approve`, { method: 'POST', body: {}, jar: billing.jar });
    assert.deepEqual([approved.status, approved.body.balance], [200, 2212.5]);
    assert.equal((await s.api(`/admin-api/billing/grants/${big.body.approvalId}/approve`, { method: 'POST', body: {}, jar: founder.jar })).status, 404, 'decided once');
    assert.equal((await grant(founder, { amount: 5000, reason: 'Promotion' })).status, 201, 'Founder has no limit');
    assert.equal((await grant(support, { mode: 'remove', amount: 99999, reason: 'Correction' })).status, 400, 'cannot remove more than the balance');
    const removed = await grant(support, { mode: 'remove', amount: 12.5, reason: 'Correction' });
    assert.equal(removed.body.balance, 7200);
    assert.equal((await s.db.credit.findOne({ type: 'adjust' }).lean()).reason, 'correction');

    const note = await s.api(`/admin-api/shops/${s.ws}/notes`, { method: 'POST', body: { text: 'Wants Pathao added.' }, jar: support.jar });
    assert.equal(note.status, 201);
    const detail = (await s.api(`/admin-api/shops/${s.ws}`, { jar: founder.jar })).body;
    assert.equal(detail.notes[0].text, 'Wants Pathao added.');
    const log = (await s.api(`/admin-api/shops/${s.ws}/log`, { jar: founder.jar })).body.actions.map((a) => a.action);
    for (const a of ['credit_granted', 'credit_requested', 'credit_removed', 'note_added']) assert.ok(log.includes(a), a);
  } finally { await s.close(); }
});

test('pause and suspend: the AI and broadcasts stop, the shop sees a banner, resume brings them back', async () => {
  const s = await startAdmin();
  try {
    await seed(s);
    const support = await s.as('support');
    const founder = await s.as('founder');
    const owner = (await call(s.base, '/api/dash/auth/login', { method: 'POST', host: 'heyquicky.test', body: { login: 'owner@shop.test', password: 'password123' } })).body.token;
    const me = async () => (await call(s.base, '/api/dash/me', { host: 'heyquicky.test', headers: { authorization: `Bearer ${owner}` } })).body.workspace.adminHold;
    assert.equal(await me(), null);

    assert.equal((await s.api(`/admin-api/shops/${s.ws}/pause`, { method: 'POST', body: { what: 'both', hours: 2 }, jar: support.jar })).status, 400, 'a reason is required');
    const p = await s.api(`/admin-api/shops/${s.ws}/pause`, { method: 'POST', body: { what: 'both', hours: 2, reason: 'Spam reports from customers' }, jar: support.jar });
    assert.equal(p.status, 200);
    const hold = await me();
    assert.deepEqual([hold.type, hold.what, hold.reason], ['paused', 'both', 'Spam reports from customers']);
    assert.ok(new Date(hold.until) > new Date());

    // The AI doesn't answer while paused.
    const inbox = createInbox(s.db, s.config);
    const agent = createAgent(s.db, inbox, { name: 'fake', model: 'f', async generateJson() { return { data: { reply: 'Hi', handoff: false, handoff_reason: '', intent: 'other' }, usage: {} }; } }, { replyDelayMs: 0, log: { warn() {} } });
    const runs = [];
    inbox.setInboundHandler((c, m) => { const r = agent.onInbound(c, m); runs.push(r); return r; });
    await inbox.ingestMessage(inbound({ text: 'dam koto?', contactExternalId: 'p1' }));
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(await Promise.all(runs), ['admin_paused']);
    assert.equal(await s.db.messages.countDocuments({ direction: 'out' }), 0);

    // Broadcasts are refused.
    const b = await call(s.base, '/api/dash/growth/broadcasts', { method: 'POST', host: 'heyquicky.test', headers: { authorization: `Bearer ${owner}` }, body: { audience: 'all', format: 'text', content: { text: 'Sale!' } } });
    assert.equal(b.status, 423);

    assert.equal((await s.api(`/admin-api/shops/${s.ws}/resume`, { method: 'POST', body: {}, jar: support.jar })).status, 200);
    assert.equal(await me(), null);

    assert.equal((await s.api(`/admin-api/shops/${s.ws}/status`, { method: 'POST', body: { status: 'suspended', reason: 'Meta restricted page' }, jar: support.jar })).status, 403, 'only a Founder suspends');
    assert.equal((await s.api(`/admin-api/shops/${s.ws}/status`, { method: 'POST', body: { status: 'suspended', reason: 'Meta restricted page' }, jar: founder.jar })).status, 200);
    assert.deepEqual(await me(), { type: 'suspended', reason: 'Meta restricted page' });
    const listed = await listShops(s.db, {});
    assert.equal(listed.shops.find((x) => x.id === s.ws).status, 'suspended');
    await s.api(`/admin-api/shops/${s.ws}/status`, { method: 'POST', body: { status: 'active', reason: 'Page restored' }, jar: founder.jar });
    assert.equal(await me(), null);
    const actions = (await s.db.adminActions.find({ shop_id: s.ws }).lean()).map((a) => a.action);
    for (const a of ['paused', 'resumed', 'suspended', 'unsuspended']) assert.ok(actions.includes(a), a);
  } finally { await s.close(); }
});

test('a pause ends by itself at its time', () => {
  const past = new Date(Date.now() - 1000);
  assert.equal(holdBanner({ ai_paused_until: past, pause_reason: 'x' }), null);
  assert.equal(holdBanner({ ai_paused_until: new Date('9999-12-31'), pause_reason: 'x' }).until, null, 'until resumed has no end time');
});
