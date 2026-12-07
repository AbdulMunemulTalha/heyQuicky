// Shops for the admin console (SHP-01, SHP-03, SHP-12, SHP-13): one row per main shop (brands roll up
// into it), with orders, margin, channel state and a health score out of 100. Everything is computed
// from the seller collections in a few grouped queries, so the list is one pass over all shops.

import { aiModeOf, practiceOn } from '../../src/dashboard/aiMode.js';
import { modulesFor } from '../../src/dashboard/settings.js';
import { dhakaDayStart } from '../../src/dashboard/util.js';
import { dayKey, rollupsFrom, sumDays } from './rollups.js';
import { REAL_SHOP } from './sandbox.js';

const DAY = 86_400_000;
export const TABS = ['all', 'active', 'trial', 'at-risk', 'losing-money', 'ai-off', 'churned'];
export const AT_RISK_BELOW = 50;
export const HEALTH_PARTS = [
  ['connections', 'Connections', 25],
  ['orders', 'Orders trend', 20],
  ['credit', 'Credit runway', 15],
  ['team', 'Team activity', 15],
  ['ai', 'AI quality', 15],
  ['gaps', 'Gaps fixed', 10],
];

const ago = (now, ms) => new Date(now.getTime() - ms);
const sumBy = (rows, key = 'n') => new Map(rows.map((r) => [r._id, r[key]]));
const add = (map, k, v) => map.set(k, (map.get(k) ?? 0) + (v ?? 0));

function span(ms) {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)} days`;
}
function agoText(ms) {
  if (ms < 3_600_000) return `${Math.max(1, Math.round(ms / 60_000))} min ago`;
  if (ms < 2 * DAY) return `${Math.round(ms / 3_600_000)}h ago`;
  return `${Math.round(ms / DAY)} days ago`;
}

// City from a session location like "Dhaka, Bangladesh".
const cityOf = (location) => String(location ?? '').split(',')[0].trim();

// Every main shop with its brands. `ids` limits it to some shops.
async function groups(db, ids = null) {
  const filter = ids ? { $or: [{ _id: { $in: ids } }, { brand_group: { $in: ids } }] } : {};
  const all = await db.workspaces.find({ ...filter, ...REAL_SHOP }).lean();
  const roots = all.filter((w) => !w.brand_group);
  const rootOf = new Map(all.map((w) => [w._id, w.brand_group ?? w._id]));
  const brands = new Map(roots.map((r) => [r._id, []]));
  for (const w of all) brands.get(rootOf.get(w._id))?.push(w);
  return { roots, rootOf, brands, wsIds: all.map((w) => w._id) };
}

// Grouped numbers per main shop for the list and the health score.
async function facts(db, g, now) {
  const ws = { $in: g.wsIds };
  const d7 = ago(now, 7 * DAY);
  const d14 = ago(now, 14 * DAY);
  const d30 = ago(now, 30 * DAY);
  const roll = (rows, key = 'n') => { const m = new Map(); for (const r of rows) add(m, g.rootOf.get(r._id), r[key]); return m; };
  const rolled = await fromRollups(db, g, now);
  const [orders30, orders7, ordersPrev7, charged30, cost30, charged7, replies7, handoffs7, escalations7, channels, openGaps, taught7, users, lastIn, paid] = await Promise.all([
    rolled ? rolled.orders30 : db.orders.aggregate([{ $match: { workspace_id: ws, created_at: { $gte: d30 }, status: { $ne: 'cancelled' } } }, { $group: { _id: '$workspace_id', n: { $sum: 1 } } }]),
    rolled ? rolled.orders7 : db.orders.aggregate([{ $match: { workspace_id: ws, created_at: { $gte: d7 } } }, { $group: { _id: '$workspace_id', n: { $sum: 1 } } }]),
    rolled ? rolled.ordersPrev7 : db.orders.aggregate([{ $match: { workspace_id: ws, created_at: { $gte: d14, $lt: d7 } } }, { $group: { _id: '$workspace_id', n: { $sum: 1 } } }]),
    rolled ? rolled.charged30 : db.credit.aggregate([{ $match: { workspace_id: ws, type: 'ai_reply', created_at: { $gte: d30 } } }, { $group: { _id: '$workspace_id', n: { $sum: { $abs: '$amount' } } } }]),
    rolled ? rolled.cost30 : db.aiReplies.aggregate([{ $match: { workspace_id: ws, created_at: { $gte: d30 } } }, { $group: { _id: '$workspace_id', n: { $sum: { $ifNull: ['$cost_bdt', 0] } } } }]),
    rolled ? rolled.charged7 : db.credit.aggregate([{ $match: { workspace_id: ws, type: 'ai_reply', created_at: { $gte: d7 } } }, { $group: { _id: '$workspace_id', n: { $sum: { $abs: '$amount' } } } }]),
    db.aiReplies.aggregate([{ $match: { workspace_id: ws, created_at: { $gte: d7 }, outcome: { $in: ['sent', 'handed_off'] } } }, { $group: { _id: '$workspace_id', n: { $sum: 1 } } }]),
    db.handoffEvents.aggregate([{ $match: { shop_id: { $in: g.roots.map((r) => r._id) }, created_at: { $gte: d7 }, from_actor: 'ai' } }, { $group: { _id: '$shop_id', n: { $sum: 1 } } }]),
    db.handoffEvents.aggregate([{ $match: { shop_id: { $in: g.roots.map((r) => r._id) }, created_at: { $gte: d7 }, escalation: true } }, { $group: { _id: '$shop_id', n: { $sum: 1 } } }]),
    db.channels.find({ workspace_id: ws }, { workspace_id: 1, platform: 1, name: 1, needs_reconnect: 1, external_id: 1, ai_enabled: 1, ai_changed_at: 1 }).lean(),
    db.unanswered.aggregate([{ $match: { workspace_id: ws, status: 'open' } }, { $group: { _id: '$workspace_id', n: { $sum: 1 } } }]),
    db.teachEvents.aggregate([{ $match: { shop_id: { $in: g.roots.map((r) => r._id) }, created_at: { $gte: d7 }, kind: 'teach' } }, { $group: { _id: '$shop_id', n: { $sum: 1 } } }]),
    db.users.find({ workspace_id: { $in: g.roots.map((r) => r._id) }, is_active: { $ne: false } }, { workspace_id: 1, name: 1, email: 1, phone: 1, role: 1 }).lean(),
    db.messages.aggregate([{ $match: { workspace_id: ws, direction: 'in' } }, { $group: { _id: '$workspace_id', at: { $max: '$created_at' } } }]),
    db.platformPayments.aggregate([{ $match: { shop_id: { $in: g.roots.map((r) => r._id) }, status: 'paid' } }, { $group: { _id: '$shop_id', n: { $sum: 1 } } }]),
  ]);
  const sessions = await db.sessions.aggregate([{ $match: { user_id: { $in: users.map((u) => u._id) } } }, { $sort: { last_seen: -1 } },
    { $group: { _id: '$user_id', last_seen: { $first: '$last_seen' }, location: { $first: '$location' }, device: { $first: '$device' } } }]);
  const seen = new Map(sessions.map((s) => [s._id, s]));
  const lastInbound = new Map();
  for (const r of lastIn) { const k = g.rootOf.get(r._id); if (!lastInbound.get(k) || r.at > lastInbound.get(k)) lastInbound.set(k, r.at); }
  const chans = new Map();
  for (const c of channels) { const k = g.rootOf.get(c.workspace_id); if (!chans.has(k)) chans.set(k, []); chans.get(k).push(c); }
  const team = new Map();
  for (const u of users) { if (!team.has(u.workspace_id)) team.set(u.workspace_id, []); team.get(u.workspace_id).push({ ...u, session: seen.get(u._id) ?? null }); }
  return {
    ordersByWs: sumBy(orders30), lastInByWs: new Map(lastIn.map((r) => [r._id, r.at])),
    orders30: roll(orders30), orders7: roll(orders7), ordersPrev7: roll(ordersPrev7), charged30: roll(charged30), cost30: roll(cost30), charged7: roll(charged7),
    replies7: roll(replies7), handoffs7: sumBy(handoffs7), escalations7: sumBy(escalations7), openGaps: roll(openGaps), taught7: sumBy(taught7),
    paid: sumBy(paid), chans, team, lastInbound,
  };
}

// With rollups built: the 30-day and week numbers as finished Dhaka days from shop_daily_stats plus today live, in
// the same [{ _id: workspace, n }] shape as the live queries. "30 days" is then today and the 29 days before it, and
// the week comparison is by whole days. Null while the rollups don't reach back 30 days (live queries are used).
async function fromRollups(db, g, now) {
  const from = await rollupsFrom(db, { now });
  const d30 = dayKey(new Date(now - 29 * DAY));
  if (!from || from > d30) return null;
  const d7 = dayKey(new Date(now - 6 * DAY));
  const d14 = dayKey(new Date(now - 13 * DAY));
  const ids = g.wsIds;
  const today = { $gte: dhakaDayStart(now) };
  const ws = { $in: ids };
  const [m30, m7, mPrev, oToday, aiToday, chToday] = await Promise.all([
    sumDays(db, { fromDay: d30, fields: ['orders_kept', 'ai_cost', 'ai_charged'], ids, now }),
    sumDays(db, { fromDay: d7, fields: ['orders', 'ai_charged'], ids, now }),
    sumDays(db, { fromDay: d14, toDay: d7, fields: ['orders'], ids, now }),
    db.orders.aggregate([{ $match: { workspace_id: ws, created_at: today } }, { $group: { _id: '$workspace_id', n: { $sum: 1 }, kept: { $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 0, 1] } } } }]),
    db.aiReplies.aggregate([{ $match: { workspace_id: ws, created_at: today } }, { $group: { _id: '$workspace_id', n: { $sum: { $ifNull: ['$cost_bdt', 0] } } } }]),
    db.credit.aggregate([{ $match: { workspace_id: ws, type: 'ai_reply', created_at: today } }, { $group: { _id: '$workspace_id', n: { $sum: { $abs: '$amount' } } } }]),
  ]);
  const live = (rows, key = 'n') => new Map(rows.map((r) => [r._id, r[key]]));
  const [oN, oKept, ai, ch] = [live(oToday), live(oToday, 'kept'), live(aiToday), live(chToday)];
  const list = (days, field, todayMap) => {
    const out = new Map();
    for (const [w, r] of days) out.set(w, r[field] ?? 0);
    if (todayMap) for (const [w, n] of todayMap) out.set(w, (out.get(w) ?? 0) + (n ?? 0));
    return [...out].map(([w, n]) => ({ _id: w, n }));
  };
  return {
    orders30: list(m30, 'orders_kept', oKept), cost30: list(m30, 'ai_cost', ai), charged30: list(m30, 'ai_charged', ch),
    orders7: list(m7, 'orders', oN), charged7: list(m7, 'ai_charged', ch), ordersPrev7: list(mPrev, 'orders', null),
  };
}

// Connections whose token broke: how long ago, from the latest connection event.
async function brokenSince(db, shopIds) {
  const rows = await db.connectionEvents.aggregate([{ $match: { shop_id: { $in: shopIds } } }, { $sort: { created_at: -1, _id: -1 } },
    { $group: { _id: { shop: '$shop_id', kind: '$kind', ext: '$external_id' }, status: { $first: '$status' }, at: { $first: '$created_at' } } }]);
  const out = new Map();
  for (const r of rows) if (r.status === 'broken' && (!out.get(r._id.shop) || r.at < out.get(r._id.shop).at)) out.set(r._id.shop, { kind: r._id.kind, at: r.at });
  return out;
}

const PLATFORM = { messenger: 'Facebook', instagram: 'Instagram', whatsapp: 'WhatsApp', web: 'Website' };

// SHP-16: why the AI isn't answering for this shop, and since when. Empty when it's live everywhere.
// The first reason is the main one (shown as the row's second line).
export function aiOffOf(root, f, broken, now) {
  const out = [];
  const a = root.admin_state ?? {};
  const mode = aiModeOf(root);
  if (a.suspended_at) out.push({ key: 'suspended', reason: 'Suspended by HeyQuicky', since: a.suspended_at });
  else if (a.ai_paused_until && new Date(a.ai_paused_until) > now) out.push({ key: 'staff', reason: 'Paused by HeyQuicky', since: null, until: a.ai_paused_until });
  if (mode !== 'auto') {
    const practice = (root.ai_mode ?? 'suggest') === 'suggest' && practiceOn();
    out.push({ key: practice ? 'practice' : 'owner', reason: practice ? 'Practice mode: the AI only drafts' : root.went_live_at ? 'Turned off by the owner' : 'Never switched on',
      since: root.ai_mode_at ?? (root.went_live_at ? null : root.created_at) });
  } else if ((root.credit_balance ?? 0) <= 0) out.push({ key: 'credit', reason: 'Out of credit', since: null });
  const chans = f.chans.get(root._id) ?? [];
  const bad = chans.filter((c) => c.needs_reconnect);
  if (bad.length) out.push({ key: 'broken', reason: `${PLATFORM[bad[0].platform] ?? bad[0].platform} disconnected${bad.length > 1 ? ` (+${bad.length - 1} more)` : ''}`, since: broken.get(root._id)?.at ?? null });
  for (const c of chans.filter((x) => x.ai_enabled === false && !x.needs_reconnect)) {
    out.push({ key: 'channel', reason: `AI off on ${PLATFORM[c.platform] ?? c.platform} (${c.name})`, since: c.ai_changed_at ?? null, channelId: c._id });
  }
  return out;
}

// SHP-12: the score and why, out of 100.
export function healthOf(root, f, broken, now) {
  const id = root._id;
  const parts = {};
  const chans = f.chans.get(id) ?? [];
  const bad = chans.find((c) => c.needs_reconnect);
  if (!chans.length) parts.connections = [0, 'No page or number connected'];
  else if (bad) {
    const since = broken.get(id);
    parts.connections = [0, `${PLATFORM[bad.platform] ?? bad.platform} token invalid${since ? ` for ${span(now - since.at)}` : ''}`];
  } else parts.connections = [25, `${chans.length} connected, all working`];

  const o7 = f.orders7.get(id) ?? 0;
  const p7 = f.ordersPrev7.get(id) ?? 0;
  if (!o7 && !p7) parts.orders = [10, 'No orders in the last 2 weeks'];
  else if (o7 >= p7 * 1.1) parts.orders = [20, `Up week over week (${o7} vs ${p7})`];
  else if (o7 >= p7 * 0.9) parts.orders = [20, 'Flat week over week'];
  else if (o7 >= p7 * 0.7) parts.orders = [10, `Down week over week (${o7} vs ${p7})`];
  else parts.orders = [0, `Down sharply (${o7} vs ${p7})`];

  const perDay = (f.charged7.get(id) ?? 0) / 7;
  const balance = root.credit_balance ?? 0;
  const days = perDay > 0 ? balance / perDay : null;
  if (days == null) parts.credit = [15, 'No AI use this week'];
  else if (days >= 5) parts.credit = [15, `About ${Math.floor(days)} days left`];
  else if (days >= 2) parts.credit = [8, `About ${Math.floor(days)} days left`];
  else parts.credit = [0, balance <= 0 ? 'Out of credit' : 'Under 2 days left'];

  const team = f.team.get(id) ?? [];
  const owner = team.find((u) => u.role === 'owner') ?? team[0];
  const last = team.map((u) => u.session?.last_seen).filter(Boolean).sort((a, b) => b - a)[0];
  const who = last && team.find((u) => u.session?.last_seen === last)?.role === 'owner' ? 'Owner' : 'Team';
  if (!last) parts.team = [0, 'Nobody has logged in'];
  else if (now - last < DAY) parts.team = [15, `${who} logged in ${agoText(now - last)}`];
  else if (now - last < 3 * DAY) parts.team = [8, `${who} logged in ${agoText(now - last)}`];
  else parts.team = [0, `Last login ${agoText(now - last)}`];

  const replies = f.replies7.get(id) ?? 0;
  const handoffs = f.handoffs7.get(id) ?? 0;
  const esc = f.escalations7.get(id) ?? 0;
  const rate = replies ? handoffs / replies : 0;
  const pct = Math.round(rate * 100);
  // SHP-16: the AI switched off for over a day on a paying shop costs the whole AI part.
  const off = aiOffOf(root, f, broken, now).find((o) => ['owner', 'practice', 'channel', 'credit'].includes(o.key) && o.since && now - new Date(o.since) > DAY);
  if (off && f.paid.get(id)) parts.ai = [0, `${off.reason} for ${span(now - new Date(off.since))}`];
  else if (!replies) parts.ai = [15, 'No AI replies this week'];
  else parts.ai = [rate <= 0.1 && esc === 0 ? 15 : rate <= 0.25 ? 8 : 0, `Handoff ${pct}%, ${esc} escalation${esc === 1 ? '' : 's'}`];

  const open = f.openGaps.get(id) ?? 0;
  const taught = f.taught7.get(id) ?? 0;
  if (!open) parts.gaps = [10, 'No unanswered questions'];
  else if (taught >= open) parts.gaps = [10, `${taught} taught this week`];
  else if (taught) parts.gaps = [5, `${open} unanswered, ${taught} taught this week`];
  else parts.gaps = [0, `${open} unanswered, none taught this week`];

  const score = HEALTH_PARTS.reduce((s, [k]) => s + parts[k][0], 0);
  return { score, parts: HEALTH_PARTS.map(([key, label, max]) => ({ key, label, max, points: parts[key][0], detail: parts[key][1] })), owner };
}

// What the shop is now: suspended, paused (AI or broadcasts), trial, churned or active.
export function statusOf(root, f, now) {
  const a = root.admin_state ?? {};
  if (a.suspended_at) return 'suspended';
  if (a.churned_at) return 'churned';
  if ((a.ai_paused_until && new Date(a.ai_paused_until) > now) || (a.broadcasts_paused_until && new Date(a.broadcasts_paused_until) > now)) return 'paused';
  const last = f.lastInbound.get(root._id);
  if (now - new Date(root.created_at) > 30 * DAY && (!last || now - last > 30 * DAY)) return 'churned';
  if (!f.paid.get(root._id)) return 'trial';
  return 'active';
}

function shopRow(root, f, broken, now, brandsCount, staffNames = new Map()) {
  const health = healthOf(root, f, broken, now);
  const aiOff = aiOffOf(root, f, broken, now);
  const ownerId = root.admin_state?.owner_id ?? null;
  const charged = f.charged30.get(root._id) ?? 0;
  const cost = f.cost30.get(root._id) ?? 0;
  const owner = health.owner;
  return {
    id: root._id, name: root.name, category: root.category || '', city: cityOf(owner?.session?.location) || 'unknown',
    owner: owner ? { name: owner.name, email: owner.email, phone: owner.phone ?? '' } : null,
    plan: root.plan ?? 'starter', credit: Math.round((root.credit_balance ?? 0) * 100) / 100, aiMode: root.ai_mode,
    channels: (f.chans.get(root._id) ?? []).map((c) => ({ platform: c.platform, name: c.name, broken: Boolean(c.needs_reconnect) })),
    orders30: f.orders30.get(root._id) ?? 0,
    margin30: charged > 0 ? Math.round(((charged - cost) / charged) * 100) : null,
    health: health.score, status: statusOf(root, f, now), brands: brandsCount, createdAt: root.created_at,
    weakest: [...health.parts].filter((x) => x.points < x.max).sort((x, y) => x.points / x.max - y.points / y.max)[0]?.detail ?? '',
    aiOff: aiOff.length ? aiOff : null, staffOwner: ownerId ? { id: ownerId, name: staffNames.get(ownerId) ?? '' } : null,
  };
}

const IN_TAB = {
  all: () => true,
  active: (r) => r.status === 'active',
  trial: (r) => r.status === 'trial',
  'at-risk': (r) => r.health < AT_RISK_BELOW && r.status !== 'churned',
  'losing-money': (r) => r.margin30 != null && r.margin30 < 0,
  'ai-off': (r) => Boolean(r.aiOff) && r.status !== 'churned',
  churned: (r) => r.status === 'churned',
};

// Every main shop as a directory row, plus its weakest health part (for Home and AI cost).
export async function shopRows(db, now = new Date(), { parts: withParts = false } = {}) {
  const g = await groups(db);
  const f = await facts(db, g, now);
  const broken = await brokenSince(db, g.roots.map((r) => r._id));
  return g.roots.map((r) => {
    const row = shopRow(r, f, broken, now, g.brands.get(r._id).length);
    const parts = healthOf(r, f, broken, now).parts;
    const weak = [...parts].sort((a, b) => a.points / a.max - b.points / b.max)[0];
    return { ...row, weakest: weak && weak.points < weak.max ? weak.detail : '', charged30: f.charged30.get(r._id) ?? 0, cost30: f.cost30.get(r._id) ?? 0, lastInbound: f.lastInbound.get(r._id) ?? null,
      ...(withParts ? { healthParts: parts } : {}) };
  });
}

const staffNamesOf = async (db, roots) => {
  const ids = [...new Set(roots.map((r) => r.admin_state?.owner_id).filter(Boolean))];
  return new Map(ids.length ? (await db.adminUsers.find({ _id: { $in: ids } }, { name: 1 }).lean()).map((s) => [s._id, s.name]) : []);
};
export const HEALTH_BANDS = { low: [0, 49], mid: [50, 74], high: [75, 100] };

// SHP-01, SHP-02: the directory with tab counts, filters and paging.
export async function listShops(db, { tab = 'all', q = '', plan = '', type = '', city = '', channel = '', health = '', broken: brokenOnly = '', owner = '', page = 1, perPage = 25, now = new Date() } = {}) {
  const g = await groups(db);
  const f = await facts(db, g, now);
  const broken = await brokenSince(db, g.roots.map((r) => r._id));
  const names = await staffNamesOf(db, g.roots);
  let rows = g.roots.map((r) => shopRow(r, f, broken, now, g.brands.get(r._id).length, names));
  const needle = String(q).trim().toLowerCase();
  if (needle) {
    rows = rows.filter((r) => [r.name, r.owner?.name, r.owner?.email, r.owner?.phone, String(r.id), ...(f.chans.get(r.id) ?? []).map((c) => c.name)]
      .some((v) => String(v ?? '').toLowerCase().includes(needle)));
  }
  if (plan) rows = rows.filter((r) => r.plan === plan);
  if (type) rows = rows.filter((r) => r.category === type);
  if (city) rows = rows.filter((r) => r.city === city);
  if (channel) rows = rows.filter((r) => r.channels.some((c) => c.platform === channel));
  if (HEALTH_BANDS[health]) rows = rows.filter((r) => r.health >= HEALTH_BANDS[health][0] && r.health <= HEALTH_BANDS[health][1]);
  if (brokenOnly === '1') rows = rows.filter((r) => r.channels.some((c) => c.broken));
  if (owner === 'none') rows = rows.filter((r) => !r.staffOwner);
  else if (Number(owner)) rows = rows.filter((r) => r.staffOwner?.id === Number(owner));
  const counts = Object.fromEntries(TABS.map((t) => [t, rows.filter(IN_TAB[t]).length]));
  const inTab = rows.filter(IN_TAB[TABS.includes(tab) ? tab : 'all']).sort((a, b) => (tab === 'at-risk' ? a.health - b.health : b.orders30 - a.orders30 || a.id - b.id));
  const size = Math.min(100, Math.max(1, Number(perPage) || 25));
  const p = Math.max(1, Number(page) || 1);
  return {
    total: g.roots.length, active: counts.active, counts, page: p, perPage: size, matching: inTab.length,
    shops: inTab.slice((p - 1) * size, p * size),
    filters: { plans: [...new Set(rows.map((r) => r.plan))].sort(), types: [...new Set(rows.map((r) => r.category).filter(Boolean))].sort(), cities: [...new Set(rows.map((r) => r.city))].sort() },
  };
}

// SHP-03: one shop's overview: KPIs over 30 days (with the 30 days before), health with reasons, brands, owner.
export async function shopOverview(db, id, { now = new Date() } = {}) {
  const root = await db.workspaces.findById(id).lean();
  if (!root || root.brand_group) return null;
  const g = await groups(db, [id]);
  const f = await facts(db, g, now);
  const broken = await brokenSince(db, [id]);
  const row = shopRow(root, f, broken, now, g.brands.get(id).length, await staffNamesOf(db, [root]));
  const health = healthOf(root, f, broken, now);
  const ws = { $in: g.wsIds };
  const periods = [[ago(now, 30 * DAY), now], [ago(now, 60 * DAY), ago(now, 30 * DAY)]];
  const kpis = await Promise.all(periods.map(async ([from, to]) => {
    const at = { $gte: from, $lt: to };
    const [convIds, humanConvs, aiConvs, orders, charged, cost] = await Promise.all([
      db.messages.distinct('conversation_id', { workspace_id: ws, direction: 'in', created_at: at }),
      db.messages.distinct('conversation_id', { workspace_id: ws, direction: 'out', sender: 'human', created_at: at }),
      db.messages.distinct('conversation_id', { workspace_id: ws, direction: 'out', sender: 'ai', created_at: at }),
      db.orders.find({ workspace_id: ws, created_at: at, status: { $ne: 'cancelled' } }, { subtotal: 1, delivery_charge: 1, discount: 1, source: 1 }).lean(),
      db.credit.aggregate([{ $match: { workspace_id: ws, type: 'ai_reply', created_at: at } }, { $group: { _id: null, n: { $sum: { $abs: '$amount' } } } }]),
      db.aiReplies.aggregate([{ $match: { workspace_id: ws, created_at: at } }, { $group: { _id: null, n: { $sum: { $ifNull: ['$cost_bdt', 0] } } } }]),
    ]);
    const meta = await db.messages.aggregate([{ $match: { workspace_id: ws, created_at: at, meta_fee_bdt: { $gt: 0 } } }, { $group: { _id: null, n: { $sum: '$meta_fee_bdt' } } }]);
    const human = new Set(humanConvs);
    const conversations = convIds.length;
    const aiAlone = aiConvs.filter((c) => !human.has(c)).length;
    const costAll = (cost[0]?.n ?? 0) + (meta[0]?.n ?? 0);
    const revenue = charged[0]?.n ?? 0;
    return {
      conversations, closedByAi: conversations ? Math.round((aiAlone / conversations) * 100) : 0,
      orders: orders.length, ordersByAi: orders.filter((o) => o.source === 'ai').length,
      gmv: orders.reduce((s, o) => s + (o.subtotal ?? 0) + (o.delivery_charge ?? 0) - (o.discount ?? 0), 0),
      cost: Math.round(costAll * 100) / 100, costPerOrder: orders.length ? Math.round((costAll / orders.length) * 100) / 100 : null,
      revenue, margin: revenue > 0 ? Math.round(((revenue - costAll) / revenue) * 100) : null,
    };
  }));
  const [cur, prev] = kpis;
  const change = (a, b) => (b ? Math.round(((a - b) / b) * 100) : null);
  const ownerSession = health.owner?.session;
  return {
    shop: { ...row, slug: root.shop_slug, adminState: root.admin_state ?? null, planRenewsAt: root.plan_renews_at, wentLiveAt: root.went_live_at },
    kpis: { ...cur, conversationsChange: change(cur.conversations, prev.conversations), closedByAiChange: cur.closedByAi - prev.closedByAi, gmvChange: change(cur.gmv, prev.gmv) },
    health: { score: health.score, parts: health.parts, updatedAt: now },
    // SHP-04: every brand with its channels, 30-day orders, and whether a channel is broken or quiet for 24 hours.
    brands: g.brands.get(id).sort((a, b) => (a._id === id ? -1 : b._id === id ? 1 : a._id - b._id)).map((b) => {
      const chans = (f.chans.get(id) ?? []).filter((c) => c.workspace_id === b._id);
      const last = f.lastInByWs.get(b._id);
      return {
        id: b._id, name: b.name, createdAt: b.created_at, channels: chans.length, orders30: f.ordersByWs.get(b._id) ?? 0,
        broken: chans.some((c) => c.needs_reconnect),
        quiet: chans.length > 0 && !chans.some((c) => c.needs_reconnect) && Boolean(last) && now - last > DAY,
      };
    }),
    // SHP-10: modules, couriers and payment methods the shop has on.
    setup: await setupOf(db, root, g.wsIds),
    owner: health.owner ? { name: health.owner.name, email: health.owner.email, phone: health.owner.phone ?? '', lastLogin: ownerSession?.last_seen ?? null,
      device: ownerSession?.device ?? '', city: cityOf(ownerSession?.location) } : null,
  };
}

// SHP-10: which seller modules are on, and the couriers and payment methods connected.
export async function setupOf(db, root, wsIds) {
  const couriers = await db.courierAccounts.find({ workspace_id: { $in: wsIds } }, { courier: 1, connected: 1, auto_book: 1, webhook_last_at: 1 }).lean();
  return {
    modules: Object.entries(modulesFor(root)).map(([key, on]) => ({ key, on })),
    couriers: couriers.map((c) => ({ courier: c.courier, connected: Boolean(c.connected), autoBook: Boolean(c.auto_book), lastWebhook: c.webhook_last_at })),
    payments: [
      { key: 'cod', label: 'Cash on delivery', on: root.cash_on_delivery !== false },
      { key: 'bkash', label: 'bKash', on: Boolean(root.bkash_number) },
      { key: 'nagad', label: 'Nagad', on: Boolean(root.nagad_number) },
    ],
    advance: { highRisk: root.settings?.advance?.high_risk !== false, amount: root.settings?.advance?.amount ?? 300 },
  };
}
