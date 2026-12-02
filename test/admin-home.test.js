import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin } from './admin-helpers.js';
import { monthRange } from '../admin/server/routes/billing.js';
import { periods } from '../admin/server/home.js';

const DAY = 86_400_000;

async function seed(s) {
  const { db, ws } = s;
  await db.workspaces.updateOne({ _id: ws }, { $set: { name: 'Nokshi Threads', category: 'Fashion', credit_balance: 400, ai_mode: 'auto' } });
  const old = (await db.insert(db.workspaces, { name: 'Sleepy Shop', category: 'Food', credit_balance: 120, created_at: new Date(Date.now() - 120 * DAY) })).id;
  await db.insert(db.channels, { workspace_id: old, platform: 'messenger', external_id: 'SLEEP', name: 'Sleepy page', access_token: 't', needs_reconnect: true });
  const pay = await db.insert(db.platformPayments, { shop_id: ws, gateway: 'bkash', purpose: 'topup', amount_bdt: 500, status: 'paid', trx_id: 'TRX1' });
  await db.insert(db.platformPayments, { shop_id: ws, gateway: 'card', purpose: 'plan', amount_bdt: 2499, status: 'paid' });
  await db.insert(db.platformPayments, { shop_id: old, gateway: 'nagad', purpose: 'topup', amount_bdt: 300, status: 'failed', failure_reason: 'callback missing' });
  const conv = (await db.insert(db.conversations, { workspace_id: ws, channel_id: 1, contact_id: 999 })).id;
  for (const [type, cost, charged] of [['text', 0.05, 0.15], ['text', 0.05, 0.15], ['voice', 0.2, 0.3]]) {
    await db.insert(db.aiReplies, { workspace_id: ws, shop_id: ws, conversation_id: conv, kind: 'reply', model: 'main-model', message_type: type, cost_bdt: cost, credit_charged: charged, input_tokens: 100, cache_read_tokens: 300, outcome: 'sent' });
    await db.insert(db.credit, { workspace_id: ws, type: 'ai_reply', amount: -charged, balance_after: 400 });
  }
  await db.insert(db.aiReplies, { workspace_id: old, shop_id: old, kind: 'reply', model: 'main-model', message_type: 'photo', cost_bdt: 2, credit_charged: 0, input_tokens: 100 });
  await db.insert(db.aiReplies, { workspace_id: ws, kind: 'saved', cost: 0 });
  await db.insert(db.orders, { workspace_id: ws, conversation_id: conv, customer_name: 'A', phone: '01711111111', address: 'x', area: 'inside_dhaka', items: [], subtotal: 1000, delivery_charge: 60, discount: 0, cod_amount: 1060, source: 'ai' });
  await db.insert(db.messages, { conversation_id: conv, workspace_id: ws, channel: 'whatsapp', direction: 'out', sender: 'ai', text: 'hi', meta_category: 'utility', meta_fee_bdt: 0.1 });
  await db.insert(db.leads, { _id: 'lead-aaaaaaaaaaaaaaaa', name: 'Sumi', stage: 'captured' });
  return { pay: pay.id, old };
}

test('home: money, shops, banners, attention and the funnel come from live data', async () => {
  const s = await startAdmin();
  try {
    const { old } = await seed(s);
    const analyst = await s.as('analyst');
    const r = await s.api('/admin-api/home?range=today', { jar: analyst.jar });
    assert.equal(r.status, 200);
    const { kpis, banners, attention, funnel, daily, economics, connections } = r.body;
    assert.equal(kpis.cash.value, 2999);
    assert.deepEqual(kpis.cash.byGateway, { bkash: 500, card: 2499 });
    assert.equal(kpis.gmv.value, 1060);
    assert.equal(kpis.gmv.byAi, 100);
    assert.equal(banners.broken.shops, 1);
    assert.equal(banners.payments.count, 1, 'the failed nagad top-up');
    assert.ok(attention.some((a) => a.tag === 'Broken' && a.shopId === old));
    assert.ok(attention.some((a) => a.tag === 'Payment'));
    assert.equal(funnel[0].stage, 'captured');
    assert.equal(funnel[0].n, 1);
    assert.equal(daily.length, 14);
    assert.equal(economics.savedAnswers, 1);
    assert.equal(connections.find((c) => c.key === 'messenger').broken, 1);
    for (const range of ['7d', '30d']) assert.equal((await s.api(`/admin-api/home?range=${range}`, { jar: analyst.jar })).status, 200);
  } finally { await s.close(); }
});

test('billing tabs: summary, payments, ledger, liability, refunds and grants, CSV', async () => {
  const s = await startAdmin();
  try {
    const { pay, old } = await seed(s);
    const billing = await s.as('billing');
    const sum = (await s.api('/admin-api/billing/summary', { jar: billing.jar })).body;
    assert.deepEqual(sum.cash, { total: 2999, plans: 2499, topups: 500 });
    assert.equal(sum.liability, 520);
    assert.equal(sum.waiting.count, 1);
    const pays = (await s.api('/admin-api/billing/payments', { jar: billing.jar })).body.payments;
    assert.equal(pays.length, 3);
    const ledger = (await s.api('/admin-api/billing/ledger', { jar: billing.jar })).body;
    assert.equal(ledger.total, 3);
    const liab = (await s.api('/admin-api/billing/liability', { jar: billing.jar })).body;
    assert.equal(liab.buckets.find((b) => b.key === 'o90').shops[0].id, old, 'never used credit, shop is 120 days old');
    assert.equal(liab.buckets.find((b) => b.key === 'u30').count, 1);

    // BC-05: support can't refund; billing can, and the unused top-up credit comes off.
    const support = await s.as('support');
    assert.equal((await s.api(`/admin-api/billing/payments/${pay}/refund`, { method: 'POST', jar: support.jar, body: { reason: 'x' } })).status, 403);
    assert.equal((await s.api(`/admin-api/billing/payments/${pay}/refund`, { method: 'POST', jar: billing.jar, body: {} })).status, 400);
    const ref = await s.api(`/admin-api/billing/payments/${pay}/refund`, { method: 'POST', jar: billing.jar, body: { reason: 'Paid twice' } });
    assert.equal(ref.status, 200);
    assert.equal(ref.body.creditRemoved, 400, 'only what is left of the balance');
    assert.equal((await s.db.workspaces.findById(s.ws).lean()).credit_balance, 0);
    assert.equal((await s.api(`/admin-api/billing/payments/${pay}/refund`, { method: 'POST', jar: billing.jar, body: { reason: 'again' } })).status, 404, 'once only');
    const rg = (await s.api('/admin-api/billing/refunds-grants', { jar: billing.jar })).body.rows;
    assert.equal(rg[0].kind, 'refund');
    assert.match(rg[0].by, /^billing /);
    const audit = await s.db.adminActions.findOne({ action: 'refunded' }).lean();
    assert.match(audit.summary, /৳500 bkash topup refunded/);

    const file = await s.api('/admin-api/billing/payments.csv', { jar: billing.jar });
    assert.equal(file.status, 200);
    assert.match(file.text, /When \(Dhaka\),Shop ID/);
  } finally { await s.close(); }
});

test('ai cost: per type, per shop margin, per order, models and Meta fees', async () => {
  const s = await startAdmin();
  try {
    const { old } = await seed(s);
    const analyst = await s.as('analyst');
    const r = await s.api('/admin-api/ai-cost?days=30', { jar: analyst.jar });
    assert.equal(r.status, 200);
    const { kpis, byType, shops, perOrder, models, meta, cacheDays } = r.body;
    assert.equal(kpis.replies, 4, 'saved replies are not paid AI replies');
    assert.equal(kpis.aiCost, 2.3);
    assert.equal(kpis.cacheHit, 69, '900 cached of 1300');
    assert.equal(kpis.losingShops, 1);
    const text = byType.find((t) => t.key === 'text');
    assert.deepEqual([text.replies, text.cost, text.charged, text.margin], [2, 0.05, 0.15, 67]);
    assert.equal(byType.find((t) => t.key === 'saved').replies, 1);
    assert.equal(shops[0].id, old, 'worst margin first');
    assert.equal(shops[0].margin, -100);
    assert.equal(perOrder.orders, 1);
    assert.equal(perOrder.all, 0.3);
    assert.equal(models[0].model, 'main-model');
    assert.equal(meta.find((m) => m.category === 'utility').fee, 0.1);
    assert.equal(cacheDays.length, 14);
  } finally { await s.close(); }
});

test('date ranges: Dhaka months and today vs yesterday', () => {
  const m = monthRange('2026-11');
  assert.equal(m.from.toISOString(), '2026-10-31T18:00:00.000Z');
  assert.equal(m.to.toISOString(), '2026-11-30T18:00:00.000Z');
  const now = new Date('2026-12-02T10:00:00Z');
  const p = periods('today', now);
  assert.equal(p.from.toISOString(), '2026-12-01T18:00:00.000Z');
  assert.equal(p.prevTo.toISOString(), '2026-12-01T10:00:00.000Z');
});
