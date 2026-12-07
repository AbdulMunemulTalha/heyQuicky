import { dhakaDayStart } from '../../src/dashboard/util.js';
import { sourceOf } from './routes/leads.js';
import { REAL_SHOP } from './sandbox.js';

// Activation funnel (FN-01 to FN-03). Every step is read from what the shop actually did, so shops that
// signed up before onboarding events existed still show: products, test chats, orders and payments.
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const STUCK_AFTER_H = 48;

// [key, label, target hours to reach the next step (FN-02 shows slower steps in orange)]
export const FUNNEL_STEPS = [
  ['signed_up', 'Signed up', 0.5],
  ['questions', 'Answered signup questions', 1],
  ['meta', 'Connected Meta', 24],
  ['products', 'Added products', 24],
  ['practice', 'Practised in the simulator', 24],
  ['live', 'Went live', 72],
  ['first_ai_order', 'First AI order', 168],
  ['first_payment', 'First payment', null],
];
const KEYS = FUNNEL_STEPS.map(([k]) => k);

const minBy = async (model, match, field, keyField = 'workspace_id') => {
  const rows = await model.aggregate([{ $match: match }, { $group: { _id: `$${keyField}`, at: { $min: `$${field}` } } }]);
  return new Map(rows.map((r) => [r._id, r.at]));
};
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
// Monday of the Dhaka week a date falls in, as YYYY-MM-DD.
export function weekOf(d) {
  const day = dhakaDayStart(d);
  const dow = (new Date(day.getTime() + 6 * HOUR).getUTCDay() + 6) % 7;
  return new Date(day.getTime() - dow * DAY + 6 * HOUR).toISOString().slice(0, 10);
}

// Each root shop with the time it reached each step (null when it hasn't).
export async function shopSteps(db, { since }) {
  const roots = await db.workspaces.find({ ...REAL_SHOP, brand_group: null, created_at: { $gte: since } }, { name: 1, category: 1, created_at: 1, went_live_at: 1, admin_state: 1, signup_survey: 1 }).lean();
  if (!roots.length) return [];
  const rootIds = roots.map((r) => r._id);
  const brands = await db.workspaces.find({ brand_group: { $in: rootIds } }, { brand_group: 1 }).lean();
  const rootOf = new Map([...rootIds.map((id) => [id, id]), ...brands.map((b) => [b._id, b.brand_group])]);
  const ws = { $in: [...rootOf.keys()] };
  const [events, channels, products, tests, orders, pays, leads] = await Promise.all([
    db.onboardingEvents.aggregate([{ $match: { shop_id: { $in: rootIds } } }, { $group: { _id: { s: '$shop_id', step: '$step' }, at: { $min: '$created_at' } } }]),
    minBy(db.channels, { workspace_id: ws }, 'created_at'),
    minBy(db.products, { workspace_id: ws }, 'created_at'),
    minBy(db.aiReplies, { workspace_id: ws, kind: 'test' }, 'created_at'),
    minBy(db.orders, { workspace_id: ws, source: 'ai' }, 'created_at'),
    minBy(db.platformPayments, { shop_id: { $in: rootIds }, status: 'paid' }, 'created_at', 'shop_id'),
    db.leads.find({ shop_id: { $in: rootIds } }, { shop_id: 1, survey: 1, first_attribution: 1, phone: 1 }).lean(),
  ]);
  const ev = new Map();
  for (const e of events) ev.set(`${e._id.s}|${e._id.step}`, e.at);
  const byRoot = (m) => {
    const out = new Map();
    for (const [id, at] of m) { const r = rootOf.get(id); if (r != null && at && (!out.get(r) || at < out.get(r))) out.set(r, at); }
    return out;
  };
  const [ch, pr, te, or] = [byRoot(channels), byRoot(products), byRoot(tests), byRoot(orders)];
  const leadOf = new Map(leads.map((l) => [l.shop_id, l]));
  const earliest = (...xs) => xs.filter(Boolean).map((x) => new Date(x)).sort((a, b) => a - b)[0] ?? null;
  return roots.map((r) => {
    const l = leadOf.get(r._id);
    const at = {
      signed_up: r.created_at,
      questions: earliest(ev.get(`${r._id}|business`), ev.get(`${r._id}|shop`), l?.survey && Object.keys(l.survey).length ? r.created_at : null),
      meta: earliest(ev.get(`${r._id}|page_connected`), ch.get(r._id)),
      products: earliest(pr.get(r._id)),
      practice: earliest(te.get(r._id), ev.get(`${r._id}|test`)),
      live: earliest(r.went_live_at, ev.get(`${r._id}|went_live`)),
      first_ai_order: earliest(or.get(r._id)),
      first_payment: earliest(pays.get(r._id)),
    };
    // Reaching a later step means the earlier ones were passed, even when one wasn't recorded.
    let furthest = 0;
    KEYS.forEach((k, i) => { if (at[k]) furthest = i; });
    return { id: r._id, name: r.name, category: r.category ?? '', createdAt: r.created_at, at, furthest, admin: r.admin_state ?? {}, source: sourceOf(l?.first_attribution), leadId: l?._id ?? null,
      campaign: l?.first_attribution?.utm_campaign ?? '', survey: { ...(r.signup_survey ?? {}), ...(l?.survey ?? {}) } };
  });
}

// FN-01 and FN-02.
export async function funnelData(db, { weeks = 8, source = '', now = new Date() } = {}) {
  const since = new Date(dhakaDayStart(now).getTime() - weeks * 7 * DAY);
  let shops = await shopSteps(db, { since });
  if (source) shops = shops.filter((s) => s.source === source);
  const reached = (s, i) => s.furthest >= i;
  const steps = FUNNEL_STEPS.map(([key, label], i) => {
    const n = shops.filter((s) => reached(s, i)).length;
    const prev = i ? shops.filter((s) => reached(s, i - 1)).length : n;
    return { key, label, count: n, ofSignups: shops.length ? Math.round((n / shops.length) * 100) : 0, dropFromPrev: i && prev ? Math.round(((prev - n) / prev) * 100) : 0 };
  });
  // FN-02: median time from one step to the next, for shops with both times recorded.
  const timing = FUNNEL_STEPS.slice(0, -1).map(([key, label, target], i) => {
    const next = FUNNEL_STEPS[i + 1];
    const gaps = shops.map((s) => (s.at[key] && s.at[next[0]] ? (new Date(s.at[next[0]]) - new Date(s.at[key])) / HOUR : null)).filter((h) => h != null && h >= 0);
    const med = median(gaps);
    return { from: label, to: next[1], key: `${key}>${next[0]}`, medianH: med == null ? null : Math.round(med * 10) / 10, targetH: target, shops: gaps.length, slow: med != null && target != null && med > target };
  });
  // Cohort heatmap: rows are signup weeks, columns are steps, cells are % of that week's signups.
  const byWeek = new Map();
  for (const s of shops) { const w = weekOf(s.createdAt); if (!byWeek.has(w)) byWeek.set(w, []); byWeek.get(w).push(s); }
  const cohorts = [...byWeek].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([week, list]) => ({
    week, signups: list.length, cells: FUNNEL_STEPS.map((_, i) => Math.round((list.filter((s) => reached(s, i)).length / list.length) * 100)),
  }));
  return { weeks, source, signups: shops.length, steps, timing, cohorts };
}

// FN-03: shops sitting at one step for more than 48 hours (signed up in the last 90 days, not paused for good).
export async function stuckShops(db, { now = new Date() } = {}) {
  const shops = await shopSteps(db, { since: new Date(now - 90 * DAY) });
  const stuck = shops.filter((s) => s.furthest < KEYS.length - 1 && !s.admin.suspended_at && !s.admin.churned_at).map((s) => {
    const last = Object.values(s.at).filter(Boolean).map((x) => new Date(x)).sort((a, b) => b - a)[0];
    return { ...s, since: last, hours: Math.floor((now - last) / HOUR) };
  }).filter((s) => s.hours >= STUCK_AFTER_H);
  if (!stuck.length) return [];
  const ids = stuck.map((s) => s.id);
  const [owners, staff, requests] = await Promise.all([
    db.users.find({ workspace_id: { $in: ids }, role: 'owner' }, { workspace_id: 1, name: 1, phone: 1 }).lean(),
    db.adminUsers.find({ _id: { $in: [...new Set(stuck.map((s) => s.admin.owner_id).filter(Boolean))] } }, { name: 1 }).lean(),
    db.setupRequests.find({ shop_id: { $in: ids }, status: { $ne: 'done' } }, { shop_id: 1, status: 1 }).lean(),
  ]);
  const ownerOf = new Map(owners.map((o) => [o.workspace_id, o]));
  const staffOf = new Map(staff.map((x) => [x._id, x.name]));
  const reqOf = new Map(requests.map((r) => [r.shop_id, r.status]));
  return stuck.sort((a, b) => b.hours - a.hours).map((s) => ({
    shopId: s.id, shop: s.name, category: s.category, reached: FUNNEL_STEPS[s.furthest][1], next: FUNNEL_STEPS[s.furthest + 1][1], stepKey: FUNNEL_STEPS[s.furthest + 1][0],
    hours: s.hours, since: s.since, phone: ownerOf.get(s.id)?.phone ?? '', ownerName: ownerOf.get(s.id)?.name ?? '',
    staffOwner: s.admin.owner_id ? { id: s.admin.owner_id, name: staffOf.get(s.admin.owner_id) ?? '' } : null, setupRequest: reqOf.get(s.id) ?? null, leadId: s.leadId,
  }));
}
