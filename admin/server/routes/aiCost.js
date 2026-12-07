import { Router } from 'express';
import { dhakaDayStart } from '../../../src/dashboard/util.js';
import { need } from '../permissions.js';
import { shopRows } from '../shops.js';
import { notDemo } from '../sandbox.js';

const DAY = 86_400_000;
const round = (n, d = 2) => Math.round((n ?? 0) * 10 ** d) / 10 ** d;
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
export const MARGIN_TARGET = 70;
// AIC-08: an AI order costing more than this in AI is flagged.
export const ORDER_COST_FLAG = 3;
const TYPE_LABEL = { text: 'Text reply', voice: 'Voice note', photo: 'Photo search' };

// AIC-09: what each model is for. There is no small routing or fallback model yet; anything else is shown as other.
export function modelRole(model, ai = {}) {
  if (model && model === ai.model) return 'Main (chat replies)';
  if (model && model === ai.transcribeModel) return 'Voice notes to text';
  return 'Other or older model';
}

// AI cost & margin (AIC-02 to AIC-09): what every reply costs HeyQuicky and which shops pay for themselves.
export function aiCostRoutes(db, { config = {} } = {}) {
  const router = Router();

  router.get('/ai-cost', need('view', 'see'), async (req, res) => {
    const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    const now = new Date();
    const from = new Date(now - days * DAY);
    const prevFrom = new Date(now - 2 * days * DAY);
    const at = { $gte: from, $lt: now };
    const demo = await notDemo(db);
    const totals = (match) => db.aiReplies.aggregate([{ $match: match }, { $group: { _id: null, n: { $sum: 1 }, cost: { $sum: { $ifNull: ['$cost_bdt', 0] } }, charged: { $sum: { $ifNull: ['$credit_charged', 0] } },
      input: { $sum: '$input_tokens' }, cached: { $sum: '$cache_read_tokens' }, saved: { $sum: '$saved' } } }]);
    const dayKey = { $dateToString: { format: '%Y-%m-%d', date: '$created_at', timezone: 'Asia/Dhaka' } };
    const paid = { kind: { $ne: 'saved' } };
    // AIC-04 / AIC-08: AI cost for chats that ended in an AI order, per shop, for a window.
    const ordersIn = (window) => db.orders.aggregate([{ $match: { ...demo, created_at: window, source: 'ai', status: { $ne: 'cancelled' }, conversation_id: { $ne: null } } },
      { $lookup: { from: 'ai_replies', localField: 'conversation_id', foreignField: 'conversation_id', as: 'r', pipeline: [{ $project: { cost_bdt: 1 } }] } },
      { $group: { _id: '$workspace_id', orders: { $sum: 1 }, cost: { $sum: { $sum: '$r.cost_bdt' } }, gmv: { $sum: { $ifNull: ['$subtotal', 0] } } } }]);
    const [cur, prev, byType, saved, spam, spamComments, cacheDays, byModel, metaAll, metaWa, rows, aiOrders, prevOrders] = await Promise.all([
      totals({ ...demo, created_at: at, ...paid }),
      totals({ ...demo, created_at: { $gte: prevFrom, $lt: from }, ...paid }),
      db.aiReplies.aggregate([{ $match: { ...demo, created_at: at, ...paid } }, { $group: { _id: { $ifNull: ['$message_type', 'text'] }, n: { $sum: 1 }, cost: { $sum: { $ifNull: ['$cost_bdt', 0] } }, charged: { $sum: { $ifNull: ['$credit_charged', 0] } } } }]),
      db.aiReplies.countDocuments({ ...demo, created_at: at, kind: 'saved' }),
      db.conversations.countDocuments({ ...demo, spam: true, created_at: at }),
      db.comments.countDocuments({ status: 'hidden', hidden_reason: 'Spam', created_at: at }),
      db.aiReplies.aggregate([{ $match: { ...demo, created_at: { $gte: dhakaDayStart(now, -13) }, ...paid } }, { $group: { _id: dayKey, input: { $sum: '$input_tokens' }, cached: { $sum: '$cache_read_tokens' } } }, { $sort: { _id: 1 } }]),
      db.aiReplies.aggregate([{ $match: { ...demo, created_at: at, ...paid } }, { $group: { _id: { provider: { $ifNull: ['$provider', ''] }, model: { $ifNull: ['$model', ''] } }, n: { $sum: 1 }, cost: { $sum: { $ifNull: ['$cost_bdt', 0] } } } }, { $sort: { n: -1 } }]),
      db.messages.aggregate([{ $match: { ...demo, created_at: at, meta_fee_bdt: { $gt: 0 } } }, { $group: { _id: { $ifNull: ['$workspace_id', 0] }, n: { $sum: 1 }, fee: { $sum: '$meta_fee_bdt' } } }]),
      db.messages.aggregate([{ $match: { ...demo, created_at: at, channel: 'whatsapp', direction: 'out' } }, { $group: { _id: { $ifNull: ['$meta_category', 'service'] }, n: { $sum: 1 }, fee: { $sum: { $ifNull: ['$meta_fee_bdt', 0] } } } }]),
      shopRows(db, now),
      ordersIn(at),
      ordersIn({ $gte: prevFrom, $lt: from }),
    ]);
    const c = cur[0] ?? { n: 0, cost: 0, charged: 0, input: 0, cached: 0, saved: 0 };
    const p = prev[0] ?? { n: 0, cost: 0 };
    const metaFees = metaAll.reduce((s, m) => s + m.fee, 0);
    const avg = c.n ? c.cost / c.n : null;
    const prevAvg = p.n ? p.cost / p.n : null;

    // Meta fees per main shop for the margin table.
    const brands = await db.workspaces.find({ brand_group: { $ne: null } }, { brand_group: 1 }).lean();
    const rootOf = new Map(brands.map((b) => [b._id, b.brand_group]));
    const metaByShop = new Map();
    for (const m of metaAll) { const r = rootOf.get(m._id) ?? m._id; metaByShop.set(r, (metaByShop.get(r) ?? 0) + m.fee); }
    const typeByShop = await db.aiReplies.aggregate([{ $match: { ...demo, created_at: at, ...paid } }, { $group: { _id: { shop: '$shop_id', t: '$message_type' }, n: { $sum: 1 }, input: { $sum: '$input_tokens' }, cached: { $sum: '$cache_read_tokens' } } }]);
    const mix = new Map();
    for (const t of typeByShop) {
      const m = mix.get(t._id.shop) ?? { n: 0, voicePhoto: 0, input: 0, cached: 0 };
      m.n += t.n; m.input += t.input; m.cached += t.cached;
      if (t._id.t === 'voice' || t._id.t === 'photo') m.voicePhoto += t.n;
      mix.set(t._id.shop, m);
    }
    const why = (r, margin) => {
      const m = mix.get(r.id);
      if (r.status === 'suspended') return 'Suspended';
      if (r.charged30 === 0 && r.cost30 > 0) return r.status === 'trial' ? 'Trial, on free credit' : 'AI used with no credit charged';
      if (m && m.voicePhoto / m.n > 0.3) return 'Many voice notes and photo searches';
      if ((metaByShop.get(r.id) ?? 0) > r.cost30) return 'WhatsApp fees heavy';
      if (m && m.input + m.cached > 0 && m.cached / (m.input + m.cached) < 0.5) return `Low cache hit (${Math.round((m.cached / (m.input + m.cached)) * 100)}%)`;
      return margin != null && margin < 25 ? 'Long chats per order' : 'Normal';
    };
    const shops = rows.filter((r) => r.cost30 > 0 || r.charged30 > 0).map((r) => {
      const meta = metaByShop.get(r.id) ?? 0;
      const margin = r.charged30 > 0 ? Math.round(((r.charged30 - r.cost30 - meta) / r.charged30) * 100) : (r.cost30 + meta > 0 ? -100 : null);
      return { id: r.id, name: r.name, status: r.status, paid: round(r.charged30), aiCost: round(r.cost30), metaFees: round(meta), margin, why: why(r, margin) };
    }).sort((a, b) => (a.margin ?? 0) - (b.margin ?? 0));

    // Cost per AI order, by shop category.
    const cat = new Map(rows.map((r) => [r.id, r]));
    const byCat = new Map();
    let worst = null;
    const perShop = new Map();
    for (const o of aiOrders) {
      const r = cat.get(rootOf.get(o._id) ?? o._id);
      const k = r?.category || 'Other';
      const b = byCat.get(k) ?? { orders: 0, cost: 0, gmv: 0 };
      b.orders += o.orders; b.cost += o.cost; b.gmv += o.gmv;
      byCat.set(k, b);
      const per = o.cost / o.orders;
      if (r && per > 0 && (!worst || per > worst.perOrder)) worst = { id: r.id, name: r.name, perOrder: round(per) };
      if (r) { const s = perShop.get(r.id) ?? { id: r.id, name: r.name, category: r.category || 'Other', orders: 0, cost: 0 }; s.orders += o.orders; s.cost += o.cost; perShop.set(r.id, s); }
    }
    const allOrders = aiOrders.reduce((s, o) => s + o.orders, 0);
    const allCost = aiOrders.reduce((s, o) => s + o.cost, 0);
    const prevOrderCount = prevOrders.reduce((s, o) => s + o.orders, 0);
    const prevPer = prevOrderCount ? prevOrders.reduce((s, o) => s + o.cost, 0) / prevOrderCount : null;
    const allPer = allOrders ? allCost / allOrders : null;
    // AIC-07: what skipping the AI saved, at this period's average cost per reply.
    const savedBy = (n) => (avg == null ? null : round(n * avg));

    res.json({
      days,
      kpis: {
        aiCost: round(c.cost), replies: c.n, metaFees: round(metaFees), metaMessages: metaAll.reduce((s, m) => s + m.n, 0),
        margin: pct(c.charged - c.cost - metaFees, c.charged), target: MARGIN_TARGET,
        avgPerReply: avg == null ? null : round(avg, 3), avgChange: avg != null && prevAvg ? Math.round(((avg - prevAvg) / prevAvg) * 100) : null,
        cacheHit: c.input + c.cached > 0 ? Math.round((c.cached / (c.input + c.cached)) * 100) : null, cacheSaved: round(c.saved),
        losingShops: shops.filter((s) => s.margin != null && s.margin < 0).length,
      },
      byType: [
        ...['text', 'voice', 'photo'].map((t) => { const r = byType.find((x) => x._id === t) ?? { n: 0, cost: 0, charged: 0 };
          return { key: t, label: TYPE_LABEL[t], replies: r.n, cost: r.n ? round(r.cost / r.n, 3) : null, charged: r.n ? round(r.charged / r.n, 3) : null, margin: r.charged > 0 ? Math.round(((r.charged - r.cost) / r.charged) * 100) : null }; }),
        { key: 'saved', label: 'Saved-reply auto-answer', replies: saved, cost: 0, charged: 0, margin: 'free', moneySaved: savedBy(saved) },
        { key: 'spam', label: 'Spam chats filtered before AI', replies: spam, cost: 0, charged: 0, margin: 'saved', unit: 'chats', moneySaved: savedBy(spam) },
        { key: 'spamComments', label: 'Spam comments hidden before AI', replies: spamComments, cost: 0, charged: 0, margin: 'saved', unit: 'comments', moneySaved: savedBy(spamComments) },
      ],
      cacheDays: Array.from({ length: 14 }, (_, i) => {
        const d = new Date(dhakaDayStart(now, -13).getTime() + i * DAY + 6 * 3_600_000).toISOString().slice(0, 10);
        const r = cacheDays.find((x) => x._id === d);
        return { day: d, hit: r && r.input + r.cached > 0 ? Math.round((r.cached / (r.input + r.cached)) * 100) : null };
      }),
      shops: shops.slice(0, 200),
      moneySaved: savedBy(saved + spam + spamComments),
      perOrder: {
        all: allPer == null ? null : round(allPer), orders: allOrders, flag: ORDER_COST_FLAG,
        prev: prevPer == null ? null : round(prevPer), change: allPer != null && prevPer ? Math.round(((allPer - prevPer) / prevPer) * 100) : null,
        categories: [...byCat.entries()].map(([k, b]) => ({ category: k, orders: b.orders, perOrder: round(b.cost / b.orders), avgOrder: Math.round(b.gmv / b.orders) })).sort((a, b) => a.perOrder - b.perOrder),
        worst,
        over: [...perShop.values()].map((s) => ({ ...s, cost: undefined, perOrder: round(s.cost / s.orders) })).filter((s) => s.perOrder > ORDER_COST_FLAG).sort((a, b) => b.perOrder - a.perOrder).slice(0, 20),
      },
      models: byModel.map((m) => ({ provider: m._id.provider || 'unknown', model: m._id.model || 'unknown', role: modelRole(m._id.model, config.ai), replies: m.n,
        share: c.n ? Math.round((m.n / c.n) * 100) : 0, cost: round(m.cost), costShare: c.cost > 0 ? Math.round((m.cost / c.cost) * 100) : 0 })),
      meta: ['service', 'utility', 'marketing', 'authentication'].map((k) => { const r = metaWa.find((x) => x._id === k) ?? { n: 0, fee: 0 }; return { category: k, messages: r.n, fee: round(r.fee) }; }),
    });
  });

  return router;
}
