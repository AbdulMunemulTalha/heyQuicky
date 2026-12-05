import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin } from './admin-helpers.js';
import { restrictedMatch } from '../admin/server/restricted.js';
import { commerceExtras } from '../admin/server/routes/commerceExtras.js';
import { integrationHealth } from '../admin/server/routes/integrationHealth.js';

const DAY = 86_400_000;
let nextId = 9_100_000;
const id = () => { nextId += 1; return nextId; };
const put = (model, docs) => model.collection.insertMany(docs.map((d) => ({ _id: d._id ?? id(), created_at: new Date(Date.now() - 3_600_000), ...d })));

test('AB-04: restricted words', () => {
  assert.equal(restrictedMatch('Herbal oil, 100% cure for gastric').category, 'medical');
  assert.equal(restrictedMatch('Original Viagra 100mg').category, 'drugs');
  assert.equal(restrictedMatch('ইয়াবা পাওয়া যায়').category, 'illegal');
  assert.equal(restrictedMatch('Vape juice, mango flavour').category, 'tobacco');
  assert.equal(restrictedMatch('Cotton three-piece, delivery to Gulistan গুলিস্তান'), null, 'place names are fine');
  assert.equal(restrictedMatch('আমদানি করা শাড়ি'), null, 'Bangla words only match the listed terms');
  assert.equal(restrictedMatch('Rumi silk scarf'), null, 'English words match whole words only');
  assert.ok(restrictedMatch('Pistol shaped lighter').excerpt.includes('Pistol'));
});

test('CM-04, CM-07, CM-11, CM-13, CH-10 and AB-04', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const now = new Date();
    const ago = (d) => new Date(now - d * DAY);

    // CM-04: a kurti with a dupatta add-on; one AI order took the add-on, one didn't.
    const [kurti, dupatta, saree] = [id(), id(), id()];
    await put(db.products, [{ _id: kurti, workspace_id: ws, name: 'Kurti', price: 1000, upsell_ids: [dupatta] }, { _id: dupatta, workspace_id: ws, name: 'Dupatta', price: 400 }, { _id: saree, workspace_id: ws, name: 'Saree', price: 2000 }]);
    const order = (extra) => ({ workspace_id: ws, customer_name: 'A', phone: '01700000000', address: 'x', area: 'inside_dhaka', delivery_charge: 60, cod_amount: 0, status: 'delivered', ...extra });
    const [c1, c2] = [id(), id()];
    await put(db.orders, [
      order({ source: 'ai', subtotal: 1400, items: [{ name: 'Kurti', qty: 1, price: 1000 }, { name: 'Dupatta', qty: 1, price: 400 }], product_items: [{ product_id: kurti }, { product_id: dupatta }], conversation_id: c1, created_at: ago(2) }),
      order({ source: 'ai', subtotal: 1000, items: [{ name: 'Kurti', qty: 1, price: 1000 }], product_items: [{ product_id: kurti }], created_at: ago(3),
        risk: { level: 'high', score: 70 }, advance: { amount: 200, requested: true, verified: true } }),
      order({ source: 'team', subtotal: 2000, discount: 100, items: [{ name: 'Saree', qty: 2, price: 1000 }], product_items: [{ product_id: saree }], created_at: ago(4), risk: { level: 'low', score: 5 } }),
      order({ source: 'team', subtotal: 9999, items: [{ name: 'Saree', qty: 1, price: 9999 }], status: 'cancelled', created_at: ago(1), risk: { level: 'high', score: 80 }, advance: { amount: 500, requested: true } }),
    ]);
    // CM-11 and CM-13
    await put(db.comments, [
      { workspace_id: ws, channel_id: 1, post_id: 1, external_id: 'c1', status: 'ai_replied', dm_sent: true, created_at: ago(1) },
      { workspace_id: ws, channel_id: 1, post_id: 1, external_id: 'c2', status: 'replied', dm_sent: false, created_at: ago(1) },
      { workspace_id: ws, channel_id: 1, post_id: 1, external_id: 'c3', status: 'needs_you', created_at: ago(1) },
    ]);
    await put(db.followups, [
      { workspace_id: ws, conversation_id: c1, due_at: ago(10), status: 'sent', sent_at: ago(9), with_offer: true },
      { workspace_id: ws, conversation_id: c2, due_at: ago(10), status: 'sent', sent_at: ago(9) },
      { workspace_id: ws, conversation_id: id(), due_at: ago(1), status: 'sent', sent_at: ago(1) },
    ]);
    // The c1 order came 7 days after its follow-up, so it counts; c2 never ordered.
    await db.orders.updateOne({ conversation_id: c1 }, { $set: { created_at: ago(2) } });

    const x = await commerceExtras(db, { range: '30d', now: new Date() });
    assert.deepEqual([x.value.orders, x.value.aov, x.value.itemsPerOrder], [3, 1433.3, 1.7]);
    assert.deepEqual([x.value.upsell.offers, x.value.upsell.accepted, x.value.upsell.rate], [2, 1, 50]);
    assert.deepEqual([x.risk.checks, x.risk.high, x.risk.advancesAsked, x.risk.advancesPaid, x.risk.returnsAvoided], [3, 2, 2, 1, null]);
    assert.deepEqual([x.comments.total, x.comments.replied, x.comments.byAi, x.comments.dm, x.comments.dmPct], [3, 2, 1, 1, 33.3]);
    assert.deepEqual([x.followups.sent, x.followups.ordered, x.followups.settled.sent, x.followups.settled.rate, x.followups.withOffer.rate], [3, 1, 2, 50, 100]);

    // CH-10
    const [shop2, shop3] = [id(), id()];
    await put(db.workspaces, [
      { _id: shop2, name: 'Store shop', settings: { woo: { url: 'https://a.test', stock_error: 'Wrong key' }, shopify: { domain: 'b.myshopify.com', stock_at: new Date(now - 10 * 60_000) } } },
      { _id: shop3, name: 'Hooks shop', settings: { capi: { pixel_id: '123456789' }, webhooks: [{ id: 'ep1', url: 'https://hooks.test/in', events: ['order.created'] }] } },
    ]);
    await put(db.capiEvents, [{ workspace_id: shop3, key: 'purchase', status: 'sent', created_at: ago(2) }, ...Array.from({ length: 3 }, () => ({ workspace_id: shop3, key: 'purchase', status: 'failed', error: 'Invalid token', created_at: ago(1) }))]);
    await put(db.webhookDeliveries, [{ workspace_id: shop3, endpoint_id: 'ep1', event: 'order.created', status: 'failed', last_code: 500, created_at: ago(1) }]);
    await put(db.channels, [{ workspace_id: ws, platform: 'web', name: 'Website', external_id: 'w1' }]);
    const h = await integrationHealth(db, { now: new Date() });
    const row = (kind) => h.rows.find((r) => r.kind === kind);
    assert.deepEqual([row('woo').status, row('woo').detail], ['failing', 'Wrong key']);
    assert.equal(row('shopify').status, 'ok');
    assert.equal(row('capi').status, 'failing');
    assert.ok(row('capi').detail.startsWith('75% of 4 events failed'));
    assert.deepEqual([row('webhook').status, row('webhook').target], ['failing', 'hooks.test']);
    assert.equal(row('widget').status, 'ok');
    assert.deepEqual(h.counts, { ok: 2, warning: 0, failing: 3 });
    assert.equal(h.rows.at(-1).status, 'ok', 'worst first');

    // The API for all three pages.
    const founder = await s.as('founder');
    const analyst = await s.as('analyst');
    const api = (path, { method = 'GET', body, jar = founder.jar } = {}) => s.api(`/admin-api${path}`, { method, ...(body ? { body } : {}), jar });
    assert.equal((await api('/commerce/extras?range=7d', { jar: analyst.jar })).status, 200);
    assert.equal((await api('/health/integrations', { jar: analyst.jar })).body.rows.length, 5);

    // AB-04: the scan flags a restricted product; staff pause the shop's AI from the flag.
    await put(db.products, [{ workspace_id: ws, name: 'Herbal oil', description: 'Guaranteed cure for joint pain', price: 500 }]);
    const flags = (await api('/abuse/flags?rescan=1', { jar: analyst.jar })).body;
    const f = flags.flags.find((x) => x.kind === 'restricted');
    assert.ok(f, 'flagged');
    assert.equal(flags.counts.restricted, 1);
    assert.deepEqual([f.item.category, f.item.match.toLowerCase(), f.shops[0].id], ['medical', 'guaranteed cure', ws]);
    assert.equal((await api(`/abuse/flags/${f.id}/pause-ai`, { method: 'POST', body: { reason: 'x' }, jar: analyst.jar })).status, 403);
    assert.equal((await api(`/abuse/flags/${f.id}/pause-ai`, { method: 'POST', body: {} })).status, 400);
    assert.equal((await api(`/abuse/flags/${f.id}/pause-ai`, { method: 'POST', body: { reason: 'Cure claims are against Meta rules', hours: 24 } })).status, 200);
    const shop = await db.workspaces.findById(ws).lean();
    assert.ok(new Date(shop.admin_state.ai_paused_until) > now);
    assert.equal((await db.abuseFlags.findById(f.id).lean()).status, 'ai_paused');
    assert.equal((await api('/abuse/flags?status=handled')).body.flags[0].shops[0].state, 'AI paused');
  } finally { await s.close(); }
});
