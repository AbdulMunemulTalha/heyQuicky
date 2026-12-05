import { Router } from 'express';
import { need } from '../permissions.js';
import { RANGES } from './commerce.js';

// Commerce & messaging P2: order value and upsells (CM-04), fraud and COD-risk checks (CM-07), comments moved to
// DM (CM-11) and follow-up conversions (CM-13).
const DAY = 86_400_000;
const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : null);
const avg = (n, d) => (d ? Math.round((n / d) * 10) / 10 : null);
const FINISHED = ['delivered', 'returned'];

// CM-04. The AI offers a product's add-ons (upsell_ids) when it is ordered; an order that has a product with add-ons
// counts as an offer, and as accepted when one of those add-ons is in the same order.
export async function orderValue(db, at) {
  const orders = await db.orders.find({ created_at: at, draft: { $ne: true }, status: { $ne: 'cancelled' } }, { subtotal: 1, discount: 1, items: 1, product_items: 1, source: 1 }).lean();
  const value = (o) => (o.subtotal ?? 0) - (o.discount ?? 0);
  const qty = (o) => (o.items ?? []).reduce((t, i) => t + (i.qty ?? 1), 0);
  const ai = orders.filter((o) => o.source === 'ai');
  const ids = [...new Set(ai.flatMap((o) => (o.product_items ?? []).map((i) => i.product_id)).filter(Boolean))];
  const addOns = new Map((ids.length ? await db.products.find({ _id: { $in: ids }, 'upsell_ids.0': { $exists: true } }, { upsell_ids: 1 }).lean() : []).map((p) => [p._id, p.upsell_ids]));
  let offers = 0;
  let accepted = 0;
  for (const o of ai) {
    const inOrder = new Set((o.product_items ?? []).map((i) => i.product_id));
    const offered = [...inOrder].filter((id) => addOns.has(id));
    if (!offered.length) continue;
    offers += 1;
    if (offered.some((id) => addOns.get(id).some((u) => u !== id && inOrder.has(u)))) accepted += 1;
  }
  const sum = (list, f) => list.reduce((t, o) => t + f(o), 0);
  return {
    orders: orders.length, aov: avg(sum(orders, value), orders.length), itemsPerOrder: avg(sum(orders, qty), orders.length),
    aiAov: avg(sum(ai, value), ai.length), otherAov: avg(sum(orders.filter((o) => o.source !== 'ai'), value), orders.length - ai.length),
    upsell: { offers, accepted, rate: pct(accepted, offers) },
  };
}

// CM-07. Every order the AI or the team takes gets a return-risk check; high risk, or the shop's advance rules, ask for
// an advance. Returns avoided: high-risk orders that paid an advance, times how often high-risk orders without one came back.
export async function riskChecks(db, at) {
  const orders = await db.orders.find({ created_at: at, draft: { $ne: true }, risk: { $ne: null } }, { risk: 1, advance: 1, advance_paid: 1, status: 1 }).lean();
  const high = orders.filter((o) => o.risk?.level === 'high');
  const asked = orders.filter((o) => o.advance?.requested || o.advance?.amount > 0);
  const paid = (o) => o.advance?.verified === true || (o.advance_paid ?? 0) > 0;
  const highNoAdvance = high.filter((o) => !paid(o) && FINISHED.includes(o.status));
  const returnRate = highNoAdvance.length >= 5 ? highNoAdvance.filter((o) => o.status === 'returned').length / highNoAdvance.length : null;
  const highPaid = high.filter(paid).length;
  const disputes = await db.fraudDisputes.countDocuments({ status: 'open' });
  return {
    checks: orders.length, high: high.length, highPct: pct(high.length, orders.length), medium: orders.filter((o) => o.risk?.level === 'medium').length,
    advancesAsked: asked.length, advancesPaid: asked.filter(paid).length, paidPct: pct(asked.filter(paid).length, asked.length),
    returnsAvoided: returnRate == null ? null : Math.round(highPaid * returnRate), highReturnRate: returnRate == null ? null : Math.round(returnRate * 1000) / 10,
    openDisputes: disputes,
  };
}

// CM-11
export async function commentsToDm(db, at) {
  const [row] = await db.comments.aggregate([
    { $match: { created_at: at } },
    { $group: { _id: null, total: { $sum: 1 }, replied: { $sum: { $cond: [{ $in: ['$status', ['ai_replied', 'replied']] }, 1, 0] } },
      byAi: { $sum: { $cond: [{ $eq: ['$status', 'ai_replied'] }, 1, 0] } }, dm: { $sum: { $cond: ['$dm_sent', 1, 0] } },
      shops: { $addToSet: '$workspace_id' } } },
  ]);
  const r = row ?? { total: 0, replied: 0, byAi: 0, dm: 0, shops: [] };
  return { total: r.total, replied: r.replied, repliedPct: pct(r.replied, r.total), byAi: r.byAi, dm: r.dm, dmPct: pct(r.dm, r.total), shops: r.shops.length };
}

// CM-13. A follow-up led to an order when the chat got an order within 7 days of it being sent.
export async function followupConversions(db, at, now) {
  const sent = await db.followups.find({ sent_at: at }, { conversation_id: 1, sent_at: 1, with_offer: 1, status: 1, workspace_id: 1 }).lean();
  const orders = sent.length ? await db.orders.find({ conversation_id: { $in: [...new Set(sent.map((f) => f.conversation_id))] }, draft: { $ne: true }, created_at: { $gte: at.$gte } }, { conversation_id: 1, created_at: 1 }).lean() : [];
  const byConv = new Map();
  for (const o of orders) { if (!byConv.has(o.conversation_id)) byConv.set(o.conversation_id, []); byConv.get(o.conversation_id).push(+new Date(o.created_at)); }
  const won = (f) => f.status === 'ordered' || (byConv.get(f.conversation_id) ?? []).some((t) => t >= +new Date(f.sent_at) && t <= +new Date(f.sent_at) + 7 * DAY);
  const settled = sent.filter((f) => now - new Date(f.sent_at) >= 7 * DAY || won(f)); // the 7 days are over, or it already converted
  const part = (list) => ({ sent: list.length, ordered: list.filter(won).length, rate: pct(list.filter(won).length, list.length) });
  return { ...part(sent), settled: part(settled), withOffer: part(sent.filter((f) => f.with_offer)), noOffer: part(sent.filter((f) => !f.with_offer)), shops: new Set(sent.map((f) => f.workspace_id)).size };
}

export async function commerceExtras(db, { range = '30d', now = new Date() } = {}) {
  const days = RANGES[range] ?? 30;
  const at = { $gte: new Date(now - days * DAY), $lt: now };
  const [value, risk, comments, followups] = await Promise.all([orderValue(db, at), riskChecks(db, at), commentsToDm(db, at), followupConversions(db, at, now)]);
  return { range, days, value, risk, comments, followups };
}

export function commerceExtraRoutes(db) {
  const router = Router();
  router.get('/commerce/extras', need('view', 'see'), async (req, res) => {
    res.json(await commerceExtras(db, { range: RANGES[req.query.range] ? req.query.range : '30d' }));
  });
  return router;
}
