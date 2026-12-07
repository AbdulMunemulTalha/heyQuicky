import { Router } from 'express';
import { need } from '../permissions.js';
import { teamSettings } from '../../../src/dashboard/team.js';
import { notDemo, notDemoMessages } from '../sandbox.js';

// Commerce & messaging (CM-01, 02, 03, 05, 06, 08, 09, 10, 12). Read live from the seller collections.
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
export const RANGES = { '7d': 7, '30d': 30, '90d': 90 };
export const HIGH_RATE = 10;
const VALUE = { $subtract: [{ $add: [{ $ifNull: ['$subtotal', 0] }, { $ifNull: ['$delivery_charge', 0] }] }, { $ifNull: ['$discount', 0] }] };
export const STATUS_GROUPS = [
  ['to_confirm', 'To confirm', ['pending', 'on_hold']],
  ['confirmed', 'Confirmed', ['approved', 'processing', 'ready_to_ship', 'confirmed']],
  ['shipped', 'Shipped', ['in_transit', 'shipped']],
  ['delivered', 'Delivered', ['delivered']],
  ['returned', 'Returned', ['returned']],
  ['cancelled', 'Cancelled', ['cancelled']],
];
export const SOURCES = { messenger: 'Messenger', instagram: 'Instagram DM', whatsapp: 'WhatsApp', comment: 'Facebook comments', product_page: 'Product page checkout', website: 'Website widget', manual: 'Added by the team' };
// Replies that usually mean "stop sending me these" (English, Banglish, Bangla).
export const STOP_WORDS = /^\s*(stop|unsubscribe|na|lagbe na|ar pathaben na|message diben na|বন্ধ|লাগবে না|আর পাঠাবেন না)\s*[.!]*\s*$/i;
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
const change = (a, b) => (b ? Math.round(((a - b) / b) * 100) : null);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const round = (n) => Math.round(n ?? 0);

// CM-01 / CM-08: GMV (not cancelled) for a window, by AI or not, and what the AI and Meta cost.
async function gmvFor(db, from, to) {
  const at = { $gte: from, $lt: to };
  const demo = await notDemo(db);
  const demoMsg = await notDemoMessages(db);
  const [rows, ai, meta] = await Promise.all([
    db.orders.aggregate([{ $match: { ...demo, created_at: at, status: { $ne: 'cancelled' }, draft: { $ne: true } } }, { $group: { _id: '$source', gmv: { $sum: VALUE }, n: { $sum: 1 } } }]),
    db.aiReplies.aggregate([{ $match: { ...demo, created_at: at } }, { $group: { _id: null, n: { $sum: { $ifNull: ['$cost_bdt', 0] } } } }]),
    db.messages.aggregate([{ $match: { ...demoMsg, created_at: at, meta_fee_bdt: { $gt: 0 } } }, { $group: { _id: null, n: { $sum: '$meta_fee_bdt' } } }]),
  ]);
  const total = rows.reduce((s, r) => s + r.gmv, 0);
  const byAi = rows.filter((r) => r._id === 'ai').reduce((s, r) => s + r.gmv, 0);
  return { gmv: round(total), byAi: round(byAi), byTeam: round(total - byAi), orders: rows.reduce((s, r) => s + r.n, 0), aiOrders: rows.find((r) => r._id === 'ai')?.n ?? 0,
    cost: (ai[0]?.n ?? 0) + (meta[0]?.n ?? 0) };
}

export async function commerceData(db, { range = '30d', now = new Date() } = {}) {
  const days = RANGES[range] ?? 30;
  const from = new Date(now - days * DAY);
  const prevFrom = new Date(now - 2 * days * DAY);
  const at = { $gte: from, $lt: now };
  const demo = await notDemo(db);
  const demoMsg = await notDemoMessages(db);
  const [cur, prev] = await Promise.all([gmvFor(db, from, now), gmvFor(db, prevFrom, from)]);

  // CM-02 / CM-03 / CM-06: orders created in the window.
  const orders = await db.orders.find({ ...demo, created_at: at, draft: { $ne: true } }, { status: 1, source: 1, conversation_id: 1, payment_method: 1, advance_paid: 1, courier: 1, district: 1, cancel_reason: 1, cod_amount: 1 }).lean();
  const statusCount = Object.fromEntries(STATUS_GROUPS.map(([k, , list]) => [k, orders.filter((o) => list.includes(o.status)).length]));
  const convIds = [...new Set(orders.map((o) => o.conversation_id).filter(Boolean))];
  const convs = convIds.length ? await db.conversations.find({ _id: { $in: convIds } }, { channel_id: 1, source_post_id: 1 }).lean() : [];
  const chans = convs.length ? await db.channels.find({ _id: { $in: [...new Set(convs.map((c) => c.channel_id))] } }, { platform: 1 }).lean() : [];
  const platformOf = new Map(chans.map((c) => [c._id, c.platform]));
  const convOf = new Map(convs.map((c) => [c._id, c]));
  const sourceOf = (o) => {
    if (o.source === 'product_page' || o.source === 'website') return o.source;
    const c = convOf.get(o.conversation_id);
    if (!c) return 'manual';
    if (c.source_post_id) return 'comment';
    return ['messenger', 'instagram', 'whatsapp'].includes(platformOf.get(c.channel_id)) ? platformOf.get(c.channel_id) : 'manual';
  };
  const srcCount = {};
  for (const o of orders) { const k = sourceOf(o); srcCount[k] = (srcCount[k] ?? 0) + 1; }

  // CM-05: COD share, and courier cash for parcels delivered in the last 90 days: paid out to the shop or still with the courier.
  const cod = orders.filter((o) => o.payment_method === 'cod' && !(o.advance_paid > 0)).length;
  const cons = await db.consignments.find({ ...demo, created_at: { $gte: new Date(now - 90 * DAY) } }, { order_id: 1, courier: 1, cod_collected: 1, payout_id: 1, status: 1 }).lean();
  const consOrders = cons.length ? await db.orders.find({ _id: { $in: cons.map((c) => c.order_id) } }, { status: 1, cod_amount: 1 }).lean() : [];
  const orderOf = new Map(consOrders.map((o) => [o._id, o]));
  const cash = {};
  for (const c of cons) {
    const o = orderOf.get(c.order_id);
    if (o?.status !== 'delivered') continue;
    const amount = c.cod_collected || o.cod_amount || 0;
    const row = (cash[c.courier] ??= { courier: c.courier, parcels: 0, collected: 0, held: 0 });
    row.parcels += 1;
    if (c.payout_id) row.collected += amount; else row.held += amount;
  }

  // CM-06: return rate by courier (returned out of delivered + returned), cancel and return rates by district, top reasons.
  const byCourier = {};
  for (const o of orders.filter((x) => x.courier)) {
    const r = (byCourier[o.courier] ??= { name: o.courier, orders: 0, delivered: 0, returned: 0, cancelled: 0 });
    r.orders += 1;
    if (o.status === 'delivered') r.delivered += 1;
    if (o.status === 'returned') r.returned += 1;
    if (o.status === 'cancelled') r.cancelled += 1;
  }
  const byDistrict = {};
  for (const o of orders) {
    const k = o.district || 'Not given';
    const r = (byDistrict[k] ??= { name: k, orders: 0, returned: 0, cancelled: 0 });
    r.orders += 1;
    if (o.status === 'returned') r.returned += 1;
    if (o.status === 'cancelled') r.cancelled += 1;
  }
  const rates = (r) => ({ ...r, returnRate: pct(r.returned, (r.delivered ?? r.orders - r.cancelled - r.returned) + r.returned), cancelRate: pct(r.cancelled, r.orders) });
  const returns = await db.returns.find({ created_at: at }, { reason: 1, type: 1 }).lean();
  const reasons = {};
  for (const o of orders.filter((x) => x.status === 'cancelled' && x.cancel_reason)) reasons[`Cancelled: ${o.cancel_reason.replace(/_/g, ' ')}`] = (reasons[`Cancelled: ${o.cancel_reason.replace(/_/g, ' ')}`] ?? 0) + 1;
  for (const r of returns.filter((x) => x.reason)) reasons[`Returned: ${r.reason}`] = (reasons[`Returned: ${r.reason}`] ?? 0) + 1;

  // CM-09: messages and conversations per day by channel, and the busy-hours heatmap (Dhaka time).
  const dayKey = { $dateToString: { format: '%Y-%m-%d', date: '$created_at', timezone: 'Asia/Dhaka' } };
  const [perDay, convDay, heat] = await Promise.all([
    db.messages.aggregate([{ $match: { ...demoMsg, created_at: at } }, { $group: { _id: { d: dayKey, c: { $ifNull: ['$channel', 'other'] } }, n: { $sum: 1 } } }]),
    db.messages.aggregate([{ $match: { ...demoMsg, created_at: at, direction: 'in' } }, { $group: { _id: { d: dayKey, conv: '$conversation_id' } } }, { $group: { _id: '$_id.d', n: { $sum: 1 } } }]),
    db.messages.aggregate([{ $match: { ...demoMsg, created_at: at } }, { $group: { _id: { w: { $isoDayOfWeek: { date: '$created_at', timezone: 'Asia/Dhaka' } }, h: { $hour: { date: '$created_at', timezone: 'Asia/Dhaka' } } }, n: { $sum: 1 } } }]),
  ]);
  const dayList = Array.from({ length: days }, (_, i) => new Date(now - (days - 1 - i) * DAY + 6 * HOUR).toISOString().slice(0, 10));
  const channelsSeen = [...new Set(perDay.map((r) => r._id.c))].sort();
  const volume = dayList.map((d) => ({ day: d, conversations: convDay.find((r) => r._id === d)?.n ?? 0,
    ...Object.fromEntries(channelsSeen.map((c) => [c, perDay.find((r) => r._id.d === d && r._id.c === c)?.n ?? 0])) }));
  // Rows Monday to Sunday, 12 columns of 2 hours.
  const grid = Array.from({ length: 7 }, () => Array(12).fill(0));
  for (const r of heat) grid[r._id.w - 1][Math.floor(r._id.h / 2)] += r.n;

  // CM-10: first AI reply in new chats, first human reply after a handoff, and handoffs answered within the shop's reply target.
  const newConvs = await db.conversations.find({ ...demo, created_at: at }, { _id: 1, created_at: 1 }).sort({ created_at: -1 }).limit(3000).lean();
  const firstMsgs = newConvs.length ? await db.messages.aggregate([{ $match: { conversation_id: { $in: newConvs.map((c) => c._id) } } },
    { $group: { _id: { c: '$conversation_id', s: { $cond: [{ $eq: ['$direction', 'in'] }, 'in', { $ifNull: ['$sender', 'other'] }] } }, at: { $min: '$created_at' } } }]) : [];
  const firstOf = new Map(firstMsgs.map((m) => [`${m._id.c}|${m._id.s}`, m.at]));
  const aiFirst = newConvs.map((c) => { const i = firstOf.get(`${c._id}|in`); const a = firstOf.get(`${c._id}|ai`); return i && a && a >= i ? (a - i) / 1000 : null; }).filter((x) => x != null);
  const handoffs = await db.handoffEvents.find({ ...(demo.workspace_id ? { shop_id: demo.workspace_id } : {}), created_at: at, to_actor: 'team' }, { shop_id: 1, conversation_id: 1, created_at: 1 }).sort({ created_at: -1 }).limit(3000).lean();
  const shops = handoffs.length ? await db.workspaces.find({ _id: { $in: [...new Set(handoffs.map((h) => h.shop_id))] } }, { settings: 1 }).lean() : [];
  const targetOf = new Map(shops.map((w) => [w._id, teamSettings(w).replyMin]));
  let within = 0;
  const humanGaps = [];
  for (const h of handoffs) {
    const reply = await db.messages.findOne({ conversation_id: h.conversation_id, direction: 'out', sender: 'human', created_at: { $gte: h.created_at } }, { created_at: 1 }).sort({ created_at: 1 }).lean();
    if (!reply) continue;
    const gap = (reply.created_at - h.created_at) / MIN;
    humanGaps.push(gap);
    if (gap <= (targetOf.get(h.shop_id) ?? 15)) within += 1;
  }

  // CM-12: broadcasts sent in the window.
  const casts = await db.broadcasts.find({ ...demo, status: 'sent', sent_at: at }, { workspace_id: 1, sent_at: 1, recipients: 1, stats: 1 }).lean();
  let recipients = 0; let sent = 0; let delivered = 0; let failed = 0; let tracked = 0; let replied = 0; let ordered = 0; let optOut = 0;
  for (const b of casts) {
    const ids = b.recipients ?? [];
    recipients += b.stats?.recipients ?? ids.length;
    sent += b.stats?.sent ?? 0;
    const msgs = await db.messages.aggregate([{ $match: { 'payload.broadcastId': b._id } }, { $group: { _id: '$conversation_id', st: { $addToSet: '$status' } } }]);
    tracked += msgs.length;
    delivered += msgs.filter((m) => m.st.some((x) => x === 'delivered' || x === 'read')).length;
    failed += msgs.filter((m) => m.st.includes('failed')).length;
    if (!ids.length) continue;
    const after = { $gt: b.sent_at, $lt: new Date(b.sent_at.getTime() + 3 * DAY) };
    const back = await db.messages.find({ conversation_id: { $in: ids }, direction: 'in', created_at: after }, { conversation_id: 1, text: 1 }).lean();
    replied += new Set(back.map((m) => m.conversation_id)).size;
    optOut += new Set(back.filter((m) => STOP_WORDS.test(m.text ?? '')).map((m) => m.conversation_id)).size;
    ordered += new Set((await db.orders.find({ conversation_id: { $in: ids }, created_at: { $gt: b.sent_at, $lt: new Date(b.sent_at.getTime() + 7 * DAY) } }, { conversation_id: 1 }).lean()).map((o) => o.conversation_id)).size;
  }
  const spamAlerts = await db.alerts.find({ rule: 'AL-08', created_at: at }, { shop_id: 1, title: 1, created_at: 1 }).sort({ created_at: -1 }).limit(10).lean();

  return {
    range, days,
    gmv: { value: cur.gmv, prev: prev.gmv, change: change(cur.gmv, prev.gmv), byAi: cur.byAi, byTeam: cur.byTeam, aiShare: cur.gmv ? Math.round((cur.byAi / cur.gmv) * 100) : null,
      orders: cur.orders, aiOrders: cur.aiOrders, prevByAi: prev.byAi },
    perTaka: { value: cur.cost > 0 ? Math.round(cur.gmv / cur.cost) : null, prev: prev.cost > 0 ? Math.round(prev.gmv / prev.cost) : null, cost: Math.round(cur.cost) },
    statuses: STATUS_GROUPS.map(([key, label]) => ({ key, label, count: statusCount[key] })),
    sources: Object.entries(srcCount).map(([key, n]) => ({ key, label: SOURCES[key] ?? key, count: n, share: pct(n, orders.length) })).sort((a, b) => b.count - a.count),
    cod: { orders: orders.length, cod, share: pct(cod, orders.length), couriers: Object.values(cash).sort((a, b) => b.held - a.held) },
    returns: {
      couriers: Object.values(byCourier).map(rates).sort((a, b) => (b.returnRate ?? 0) - (a.returnRate ?? 0)),
      districts: Object.values(byDistrict).map((r) => ({ ...r, returnRate: pct(r.returned, r.orders - r.cancelled), cancelRate: pct(r.cancelled, r.orders) }))
        .filter((r) => r.orders >= 1).sort((a, b) => (b.returnRate ?? 0) + (b.cancelRate ?? 0) - (a.returnRate ?? 0) - (a.cancelRate ?? 0)).slice(0, 15),
      reasons: Object.entries(reasons).map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n).slice(0, 8),
      high: HIGH_RATE,
    },
    messages: { channels: channelsSeen, volume, heat: grid, total: perDay.reduce((s, r) => s + r.n, 0) },
    replies: { aiMedianSec: median(aiFirst), aiChats: aiFirst.length, humanMedianMin: median(humanGaps), handoffs: handoffs.length, answered: humanGaps.length, withinTarget: pct(within, handoffs.length) },
    broadcasts: { count: casts.length, recipients, sent, delivered, failed, deliveredPct: pct(delivered, tracked), repliedPct: pct(replied, sent), orderedPct: pct(ordered, sent), optOutPct: pct(optOut, sent),
      failedPct: pct(failed, tracked), spam: spamAlerts.map((a) => ({ shopId: a.shop_id, title: a.title, at: a.created_at })) },
  };
}

export function commerceRoutes(db) {
  const router = Router();
  router.get('/commerce', need('view', 'see'), async (req, res) => {
    res.json(await commerceData(db, { range: RANGES[req.query.range] ? req.query.range : '30d' }));
  });
  return router;
}
