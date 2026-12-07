import { dhakaDayStart } from '../../src/dashboard/util.js';
import { plansFrom } from '../../src/dashboard/plans.js';
import { STAGES } from '../../src/leads.js';
import { AT_RISK_BELOW, shopRows } from './shops.js';
import { dayKey, perDay, rollupsFrom } from './rollups.js';
import { REAL_SHOP, notDemo } from './sandbox.js';

// Home (HOME-01 to HOME-09): today's money, cost, shops, activation and what needs a person.
// Period numbers are read live; the 14-day chart and the shop list read the daily rollups for finished days.

const DAY = 86_400_000;
export const RANGES = { today: 'Today', '7d': '7 days', '30d': '30 days' };
const PLATFORM = { messenger: 'Facebook', instagram: 'Instagram', whatsapp: 'WhatsApp', web: 'Website' };
const round = (n, d = 2) => Math.round((n ?? 0) * 10 ** d) / 10 ** d;
const change = (a, b) => (b ? Math.round(((a - b) / b) * 100) : null);
const first = (rows, key = 'n') => rows[0]?.[key] ?? 0;

// The period and the one before it. "Today" compares with yesterday up to the same time.
export function periods(range, now = new Date()) {
  if (range === '7d' || range === '30d') {
    const ms = (range === '7d' ? 7 : 30) * DAY;
    return { from: new Date(now - ms), to: now, prevFrom: new Date(now - 2 * ms), prevTo: new Date(now - ms) };
  }
  const from = dhakaDayStart(now);
  return { from, to: now, prevFrom: new Date(from - DAY), prevTo: new Date(now - DAY) };
}

async function money(db, from, to) {
  const at = { $gte: from, $lt: to };
  const demo = await notDemo(db);
  const [paid, ai, meta, gmv] = await Promise.all([
    db.platformPayments.aggregate([{ $match: { status: 'paid', created_at: at } }, { $group: { _id: '$gateway', n: { $sum: '$amount_bdt' } } }]),
    db.aiReplies.aggregate([{ $match: { ...demo, created_at: at } }, { $group: { _id: null, cost: { $sum: { $ifNull: ['$cost_bdt', 0] } }, charged: { $sum: { $ifNull: ['$credit_charged', 0] } },
      input: { $sum: '$input_tokens' }, cached: { $sum: '$cache_read_tokens' }, saved: { $sum: '$saved' }, n: { $sum: 1 } } }]),
    db.messages.aggregate([{ $match: { ...demo, created_at: at, meta_fee_bdt: { $gt: 0 } } }, { $group: { _id: null, n: { $sum: '$meta_fee_bdt' } } }]),
    db.orders.aggregate([{ $match: { ...demo, created_at: at, status: { $ne: 'cancelled' } } },
      { $group: { _id: { $eq: ['$source', 'ai'] }, n: { $sum: { $subtract: [{ $add: [{ $ifNull: ['$subtotal', 0] }, { $ifNull: ['$delivery_charge', 0] }] }, { $ifNull: ['$discount', 0] }] } }, c: { $sum: 1 } } }]),
  ]);
  const a = ai[0] ?? {};
  const cash = paid.reduce((s, p) => s + p.n, 0);
  const cost = (a.cost ?? 0) + first(meta);
  const gmvAll = gmv.reduce((s, g) => s + g.n, 0);
  return {
    cash, byGateway: Object.fromEntries(paid.map((p) => [p._id, p.n])),
    aiCost: round(a.cost), metaFees: round(first(meta)), cost: round(cost), charged: round(a.charged), replies: a.n ?? 0,
    margin: a.charged > 0 ? Math.round(((a.charged - cost) / a.charged) * 1000) / 10 : null,
    cacheHit: a.input + a.cached > 0 ? Math.round((a.cached / (a.input + a.cached)) * 100) : null, cacheSaved: round(a.saved),
    gmv: gmvAll, gmvByAi: gmv.find((g) => g._id === true)?.n ?? 0,
  };
}

// MRR from the plan prices set on the server (PLAN_PRICES). Null until prices exist.
function mrrOf(rows, env) {
  const price = Object.fromEntries(plansFrom(env).map((p) => [p.key, p.monthly]));
  if (!Object.values(price).some(Boolean)) return null;
  return rows.filter((r) => r.status === 'active').reduce((s, r) => s + (price[r.plan] ?? 0), 0);
}

export async function homeData(db, { range = 'today', now = new Date(), env = process.env } = {}) {
  const p = periods(RANGES[range] ? range : 'today', now);
  const [cur, prev, rows] = await Promise.all([money(db, p.from, p.to), money(db, p.prevFrom, p.prevTo), shopRows(db, now)]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const at = { $gte: p.from, $lt: p.to };
  const demo = await notDemo(db);

  const [newShops, stageEvents, captured, pendingTopups, failedPays, brokenChannels, stuck, spamConvs, savedAnswers, connEvents, daily] = await Promise.all([
    db.workspaces.countDocuments({ ...REAL_SHOP, brand_group: null, created_at: at }),
    db.leadStageEvents.aggregate([{ $match: { at } }, { $group: { _id: '$to_stage', n: { $sum: 1 } } }]),
    db.leads.countDocuments({ created_at: at }),
    db.credit.find({ type: 'top_up', status: 'pending' }, { workspace_id: 1, amount: 1, method: 1, created_at: 1 }).sort({ created_at: 1 }).lean(),
    db.platformPayments.find({ status: 'failed', created_at: { $gte: new Date(now - DAY) } }, { shop_id: 1, amount_bdt: 1, gateway: 1, failure_reason: 1, created_at: 1 }).sort({ created_at: 1 }).lean(),
    db.channels.find({ ...demo, needs_reconnect: true }, { workspace_id: 1, platform: 1, name: 1 }).lean(),
    db.leads.countDocuments({ stage: 'page_connected', stage_changed_at: { $lt: new Date(now - 2 * DAY) } }),
    db.conversations.countDocuments({ ...demo, spam: true, created_at: at }),
    db.aiReplies.countDocuments({ ...demo, kind: 'saved', created_at: at }),
    db.connectionEvents.aggregate([{ $sort: { created_at: -1, _id: -1 } }, { $group: { _id: { kind: '$kind', ext: '$external_id' }, status: { $first: '$status' }, shop: { $first: '$shop_id' }, at: { $first: '$created_at' }, error: { $first: '$error_message' } } }]),
    cashAndCost(db, now),
  ]);

  // HOME-06: connection summary by kind.
  const channelCounts = await db.channels.aggregate([{ $match: demo }, { $group: { _id: '$platform', n: { $sum: 1 }, broken: { $sum: { $cond: ['$needs_reconnect', 1, 0] } } } }]);
  const kindOf = (k) => connEvents.filter((e) => e._id.kind === k);
  const connections = [
    ...channelCounts.filter((c) => c._id !== 'web').map((c) => ({ key: c._id, label: PLATFORM[c._id] ?? c._id, total: c.n, broken: c.broken })),
    { key: 'courier', label: 'Couriers', total: kindOf('courier').length, broken: kindOf('courier').filter((e) => e.status === 'broken').length },
    { key: 'payment', label: 'bKash / Nagad top-ups', total: null, broken: failedPays.length, note: failedPays.length ? `${failedPays.length} failed in 24h` : 'No failures in 24h' },
  ];

  const brokenByPlatform = {};
  for (const c of brokenChannels) brokenByPlatform[c.platform] = (brokenByPlatform[c.platform] ?? 0) + 1;
  const brokenShops = new Set(rows.filter((r) => r.channels.some((c) => c.broken)).map((r) => r.id));
  const atRisk = rows.filter((r) => r.health < AT_RISK_BELOW && r.status !== 'churned').sort((a, b) => a.health - b.health);
  const pendingAmount = pendingTopups.reduce((s, t) => s + t.amount, 0) + failedPays.reduce((s, t) => s + t.amount_bdt, 0);
  const oldest = [pendingTopups[0]?.created_at, failedPays[0]?.created_at].filter(Boolean).sort((a, b) => a - b)[0] ?? null;

  // HOME-08: the short list of things a person should do now, worst first.
  const attention = [];
  for (const r of rows.filter((x) => brokenShops.has(x.id)).slice(0, 5)) {
    const names = r.channels.filter((c) => c.broken).map((c) => `${PLATFORM[c.platform] ?? c.platform} ${c.name}`);
    attention.push({ tone: 'red', tag: 'Broken', shopId: r.id, title: `${r.name} · ${names.join(', ')} needs reconnecting`, detail: r.weakest, action: 'open' });
  }
  for (const r of rows.filter((x) => x.margin30 != null && x.margin30 < 0).sort((a, b) => a.margin30 - b.margin30).slice(0, 3)) {
    attention.push({ tone: 'orange', tag: 'Losing money', shopId: r.id, title: `${r.name} · AI cost ৳${Math.round(r.cost30).toLocaleString('en-IN')}, paid ৳${Math.round(r.charged30).toLocaleString('en-IN')} in 30 days`, detail: `Margin ${r.margin30}%`, action: 'review' });
  }
  if (pendingTopups.length + failedPays.length) {
    attention.push({ tone: 'yellow', tag: 'Payment', title: `${pendingTopups.length + failedPays.length} top-up${pendingTopups.length + failedPays.length === 1 ? '' : 's'} to check`, detail: `৳${Math.round(pendingAmount).toLocaleString('en-IN')} · oldest ${oldest ? Math.round((now - oldest) / 60_000) : 0} min`, action: 'billing' });
  }
  if (stuck) attention.push({ tone: 'blue', tag: 'Stuck leads', title: `${stuck} lead${stuck === 1 ? '' : 's'} connected a page but didn't go live`, detail: 'Over 48 hours', action: 'leads' });
  for (const r of rows.filter((x) => x.credit <= 0 && x.lastInbound && now - x.lastInbound < DAY && x.status !== 'churned').slice(0, 3)) {
    attention.push({ tone: '', tag: 'Credit out', shopId: r.id, title: `${r.name} hit ৳0 credit`, detail: 'Chats still coming in · AI off until they top up', action: 'open' });
  }

  // HOME-09: leads by stage this period, each with its share of the stage above.
  const reached = Object.fromEntries(stageEvents.map((s) => [s._id, s.n]));
  reached.captured = Math.max(captured, reached.captured ?? 0);
  const funnel = STAGES.filter((s) => s !== 'repeat_paid').map((stage, i, all) => {
    const n = reached[stage] ?? 0;
    const above = i ? (reached[all[i - 1]] ?? 0) : null;
    return { stage, n, share: above ? Math.round((n / above) * 100) : null };
  });

  const loss = rows.filter((r) => r.margin30 != null && r.margin30 < 0).length;
  const signups = reached.signed_up ?? 0;
  const firstOrders = reached.first_ai_order ?? 0;
  return {
    range: RANGES[range] ? range : 'today', from: p.from, now,
    kpis: {
      cash: { value: cur.cash, change: change(cur.cash, prev.cash), byGateway: cur.byGateway },
      mrr: { value: mrrOf(rows, env), arr: null },
      cost: { value: cur.cost, margin: cur.margin, cacheHit: cur.cacheHit },
      shops: { active: rows.filter((r) => r.status === 'active').length, trial: rows.filter((r) => r.status === 'trial').length, paused: rows.filter((r) => r.status === 'paused').length, newShops },
      activation: { firstOrders, signups, rate: signups ? Math.round((firstOrders / signups) * 100) : null },
      gmv: { value: cur.gmv, byAi: cur.gmv ? Math.round((cur.gmvByAi / cur.gmv) * 100) : null, change: change(cur.gmv, prev.gmv) },
    },
    banners: {
      broken: { shops: brokenShops.size, byPlatform: brokenByPlatform },
      atRisk: { shops: atRisk.length },
      payments: { count: pendingTopups.length + failedPays.length, amount: pendingAmount, oldest },
    },
    attention: attention.slice(0, 8),
    connections,
    atRisk: atRisk.slice(0, 5).map((r) => ({ id: r.id, name: r.name, health: r.health, why: r.weakest })),
    economics: {
      replies: cur.replies, aiCost: cur.aiCost, metaFees: cur.metaFees, savedAnswers, spam: spamConvs, lossShops: loss,
      gmvPerTaka: cur.aiCost > 0 ? Math.round(cur.gmv / cur.aiCost) : null,
    },
    funnel,
    daily,
    activity: await activity(db, byId),
  };
}

// Cash in and AI + Meta cost per Dhaka day, the last 14 days.
async function cashAndCost(db, now) {
  const from = dhakaDayStart(now, -13);
  // Finished days from the rollups when they cover the 14 days; today (or every day, without rollups) live.
  const covered = await rollupsFrom(db, { now });
  const rolled = covered && covered <= dayKey(from) ? await perDay(db, { fromDay: dayKey(from), fields: ['cash', 'ai_cost', 'meta_fees'], now }) : null;
  const liveFrom = rolled ? dhakaDayStart(now) : from;
  const key = { $dateToString: { format: '%Y-%m-%d', date: '$created_at', timezone: 'Asia/Dhaka' } };
  const [cash, ai, meta] = await Promise.all([
    db.platformPayments.aggregate([{ $match: { status: 'paid', created_at: { $gte: liveFrom } } }, { $group: { _id: key, n: { $sum: '$amount_bdt' } } }]),
    db.aiReplies.aggregate([{ $match: { created_at: { $gte: liveFrom } } }, { $group: { _id: key, n: { $sum: { $ifNull: ['$cost_bdt', 0] } } } }]),
    db.messages.aggregate([{ $match: { created_at: { $gte: liveFrom }, meta_fee_bdt: { $gt: 0 } } }, { $group: { _id: key, n: { $sum: '$meta_fee_bdt' } } }]),
  ]);
  const m = (rows, field) => new Map([...(rolled ? [...rolled.values()].map((r) => [r._id, r[field]]) : []), ...rows.map((r) => [r._id, r.n])]);
  const [c, a, f] = [m(cash, 'cash'), m(ai, 'ai_cost'), m(meta, 'meta_fees')];
  return Array.from({ length: 14 }, (_, i) => {
    const d = new Date(from.getTime() + i * DAY + 6 * 3_600_000).toISOString().slice(0, 10);
    return { day: d, cash: round(c.get(d) ?? 0), cost: round((a.get(d) ?? 0) + (f.get(d) ?? 0)) };
  });
}

// HOME live activity: the latest money, lead, connection and staff events, newest first.
async function activity(db, byId) {
  const name = (id) => byId.get(id)?.name ?? `Shop ${id}`;
  const [pays, stages, conns, staff] = await Promise.all([
    db.platformPayments.find({ status: 'paid' }).sort({ created_at: -1 }).limit(5).lean(),
    db.leadStageEvents.find({}).sort({ at: -1 }).limit(5).lean(),
    db.connectionEvents.find({ status: 'broken' }).sort({ created_at: -1 }).limit(5).lean(),
    db.adminActions.find({ shop_id: { $ne: null } }).sort({ created_at: -1 }).limit(5).lean(),
  ]);
  const leads = new Map((await db.leads.find({ _id: { $in: stages.map((s) => s.lead_id) } }, { name: 1, business_name: 1 }).lean()).map((l) => [String(l._id), l]));
  const STAGE = { captured: 'New lead', signed_up: 'Signed up', page_connected: 'Page connected', onboarding_complete: 'Finished setup', first_ai_order: 'First AI order', paid: 'Paid', repeat_paid: 'Paid again', churned: 'Churned', lost: 'Lost' };
  return [
    ...pays.map((x) => ({ tone: 'green', text: `${name(x.shop_id)} paid ৳${Math.round(x.amount_bdt).toLocaleString('en-IN')} ${x.purpose === 'plan' ? 'for a plan' : 'top-up'} · ${x.gateway}`, at: x.created_at })),
    ...stages.map((x) => { const l = leads.get(String(x.lead_id)); return { tone: 'blue', text: `${STAGE[x.to_stage] ?? x.to_stage}: ${[l?.name, l?.business_name].filter(Boolean).join(', ') || 'a lead'}`, at: x.at }; }),
    ...conns.map((x) => ({ tone: 'red', text: `${x.shop_id ? name(x.shop_id) : 'A shop'} ${x.kind.replace(/_/g, ' ')} stopped working${x.error_message ? `: ${x.error_message}` : ''}`, at: x.created_at })),
    ...staff.map((x) => ({ tone: '', text: `${x.staff_name}: ${x.summary || x.action.replace(/_/g, ' ')} · ${x.shop_name}`, at: x.created_at })),
  ].sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 8);
}
