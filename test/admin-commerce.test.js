import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin } from './admin-helpers.js';
import { commerceData, STOP_WORDS } from '../admin/server/routes/commerce.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
let nextId = 7_500_000;
const id = () => { nextId += 1; return nextId; };
const put = (model, docs) => model.collection.insertMany(docs.map((d) => ({ _id: d._id ?? id(), created_at: new Date(), ...d })));

test('CM-01 to CM-12: GMV, statuses, sources, courier cash, returns, messages, reply speed and broadcasts', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const now = new Date();
    const ago = (ms) => new Date(now - ms);
    await db.workspaces.updateOne({ _id: ws }, { $set: { 'settings.team.reply_min': 10 } });
    const [fb, ig] = [id(), id()];
    await put(db.channels, [{ _id: fb, workspace_id: ws, platform: 'messenger', external_id: 'CMF', name: 'f', access_token: '' },
      { _id: ig, workspace_id: ws, platform: 'instagram', external_id: 'CMI', name: 'i', access_token: '' }]);
    const [c1, c2, c3, c4] = [id(), id(), id(), id()];
    await put(db.conversations, [
      { _id: c1, contact_id: c1, workspace_id: ws, channel_id: fb, created_at: ago(3 * DAY) },
      { _id: c2, contact_id: c2, workspace_id: ws, channel_id: ig, created_at: ago(3 * DAY) },
      { _id: c3, contact_id: c3, workspace_id: ws, channel_id: fb, source_post_id: 'post1', created_at: ago(3 * DAY) },
      { _id: c4, contact_id: c4, workspace_id: ws, channel_id: fb, created_at: ago(40 * DAY) },
    ]);
    const o = (x) => ({ workspace_id: ws, subtotal: 1000, delivery_charge: 0, discount: 0, payment_method: 'cod', created_at: ago(2 * DAY), ...x });
    const [delivered1, delivered2] = [id(), id()];
    await put(db.orders, [
      o({ _id: delivered1, source: 'ai', status: 'delivered', conversation_id: c1, courier: 'pathao', district: 'Dhaka', cod_amount: 1000 }),
      o({ _id: delivered2, source: 'ai', status: 'delivered', conversation_id: c2, courier: 'pathao', district: 'Dhaka', cod_amount: 1000, payment_method: 'bkash', advance_paid: 1000 }),
      o({ source: 'team', status: 'returned', conversation_id: c3, courier: 'pathao', district: 'Bogura' }),
      o({ source: 'team', status: 'cancelled', cancel_reason: 'customer_changed_mind', district: 'Bogura' }),
      o({ source: 'product_page', status: 'pending', subtotal: 500 }),
      // The period before: one AI order of 2000.
      o({ source: 'ai', status: 'delivered', subtotal: 2000, created_at: ago(40 * DAY) }),
    ]);
    await put(db.consignments, [{ order_id: delivered1, courier: 'pathao', cod_collected: 1000, payout_id: 77 }, { order_id: delivered2, courier: 'pathao', cod_collected: 600 }]);
    await put(db.returns, [{ workspace_id: ws, order_id: id(), type: 'return', reason: 'Wrong size', created_at: ago(DAY) }]);
    await put(db.aiReplies, [{ workspace_id: ws, shop_id: ws, cost_bdt: 20, created_at: ago(DAY) }]);
    await put(db.messages, [{ workspace_id: ws, conversation_id: c1, direction: 'out', sender: 'ai', channel: 'messenger', meta_fee_bdt: 5, created_at: ago(DAY) }]);

    // Reply speed: c1 customer then AI after 30s; handoff on c2 answered by a person in 5 min (inside the 10 min target), handoff on c3 in 20 min.
    const t0 = ago(3 * DAY);
    await put(db.messages, [
      { workspace_id: ws, conversation_id: c1, direction: 'in', sender: 'customer', channel: 'messenger', created_at: t0 },
      { workspace_id: ws, conversation_id: c1, direction: 'out', sender: 'ai', channel: 'messenger', created_at: new Date(+t0 + 30_000) },
      { workspace_id: ws, conversation_id: c2, direction: 'in', sender: 'customer', channel: 'instagram', created_at: t0 },
      { workspace_id: ws, conversation_id: c2, direction: 'out', sender: 'human', channel: 'instagram', created_at: new Date(+t0 + 6 * MIN) },
      { workspace_id: ws, conversation_id: c3, direction: 'out', sender: 'human', channel: 'messenger', created_at: new Date(+t0 + 21 * MIN) },
    ]);
    await put(db.handoffEvents, [{ shop_id: ws, conversation_id: c2, to_actor: 'team', created_at: new Date(+t0 + MIN) },
      { shop_id: ws, conversation_id: c3, to_actor: 'team', created_at: new Date(+t0 + MIN) }]);

    // A broadcast to c1 and c4 five days ago: both delivered, c4 replies "stop", c1 orders.
    const b = id();
    const sentAt = ago(5 * DAY);
    await put(db.broadcasts, [{ _id: b, workspace_id: ws, status: 'sent', sent_at: sentAt, recipients: [c1, c4], stats: { recipients: 2, sent: 2 } }]);
    await put(db.messages, [
      { workspace_id: ws, conversation_id: c1, direction: 'out', sender: 'automation', kind: 'broadcast', channel: 'messenger', status: 'read', payload: { broadcastId: b }, created_at: sentAt },
      { workspace_id: ws, conversation_id: c4, direction: 'out', sender: 'automation', kind: 'broadcast', channel: 'messenger', status: 'delivered', payload: { broadcastId: b }, created_at: sentAt },
      { workspace_id: ws, conversation_id: c4, direction: 'in', sender: 'customer', channel: 'messenger', text: 'Stop', created_at: new Date(+sentAt + HOUR) },
    ]);
    await put(db.alerts, [{ rule: 'AL-08', target: `broadcast:${b}`, title: 'Broadcast much bigger than usual', shop_id: ws, created_at: ago(5 * DAY) }]);

    const d = await commerceData(db, { range: '30d', now });
    // CM-01: 4 non-cancelled orders = 1000 + 1000 + 1000 + 500; AI took 2000. Before: 2000.
    assert.equal(d.gmv.value, 3500);
    assert.equal(d.gmv.byAi, 2000);
    assert.equal(d.gmv.byTeam, 1500);
    assert.equal(d.gmv.prev, 2000);
    assert.equal(d.gmv.change, 75);
    // CM-08: 3500 / (20 AI + 5 Meta).
    assert.equal(d.perTaka.value, 140);
    // CM-02.
    const st = Object.fromEntries(d.statuses.map((x) => [x.key, x.count]));
    assert.deepEqual(st, { to_confirm: 1, confirmed: 0, shipped: 0, delivered: 2, returned: 1, cancelled: 1 });
    // CM-03.
    const src = Object.fromEntries(d.sources.map((x) => [x.key, x.count]));
    assert.deepEqual(src, { messenger: 1, instagram: 1, comment: 1, manual: 1, product_page: 1 });
    // CM-05: 4 of 5 are COD with no advance; Pathao paid out 1000, still holds 600.
    assert.equal(d.cod.cod, 4);
    assert.deepEqual(d.cod.couriers.map((c) => [c.courier, c.parcels, c.collected, c.held]), [['pathao', 2, 1000, 600]]);
    // CM-06: Pathao 1 returned of 3 parcels that reached the customer or came back; Bogura above 10%.
    assert.equal(d.returns.couriers[0].returnRate, 33.3);
    const bogura = d.returns.districts.find((x) => x.name === 'Bogura');
    assert.equal(bogura.returnRate, 100);
    assert.equal(bogura.cancelRate, 50);
    assert.deepEqual(d.returns.reasons.map((r) => r.reason).sort(), ['Cancelled: customer changed mind', 'Returned: Wrong size']);
    // CM-09: messages by channel and heatmap total match.
    assert.deepEqual(d.messages.channels, ['instagram', 'messenger']);
    assert.equal(d.messages.heat.flat().reduce((a, x) => a + x, 0), d.messages.total);
    assert.equal(d.messages.volume.length, 30);
    // CM-10.
    assert.equal(d.replies.aiMedianSec, 30);
    assert.equal(d.replies.handoffs, 2);
    assert.equal(d.replies.answered, 2);
    assert.equal(d.replies.withinTarget, 50);
    // CM-12.
    assert.equal(d.broadcasts.count, 1);
    assert.equal(d.broadcasts.deliveredPct, 100);
    assert.equal(d.broadcasts.repliedPct, 100, 'c1 wrote 2 days after the broadcast, c4 wrote stop');
    assert.equal(d.broadcasts.orderedPct, 50);
    assert.equal(d.broadcasts.optOutPct, 50);
    assert.equal(d.broadcasts.spam[0].shopId, ws);

    // The route: every staff role can see it.
    const analyst = await s.as('analyst');
    const r = await s.api('/admin-api/commerce?range=7d', { jar: analyst.jar });
    assert.equal(r.status, 200);
    assert.equal(r.body.days, 7);
  } finally { await s.close(); }
});

test('CM-12: stop words', () => {
  for (const t of ['stop', 'STOP!', 'lagbe na', 'লাগবে না', 'unsubscribe']) assert.ok(STOP_WORDS.test(t), t);
  for (const t of ['stop the delivery till friday', 'dam koto?']) assert.ok(!STOP_WORDS.test(t), t);
});
