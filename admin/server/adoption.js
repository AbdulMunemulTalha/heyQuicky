import { FEATURES, WATCHLIST, TRACKED, ROUTE_FEATURES } from '../../src/dashboard/featureCatalog.js';
import { dhakaDay } from '../../src/dashboard/featureUse.js';
import { MODULES, BUSINESS_TYPES, modulesFor } from '../../src/dashboard/settings.js';

// Feature adoption (FA-01, FA-02, FA-03). Use comes from dashboard calls (feature_events) and, for what the AI and
// customers do, straight from the data (AI replies, orders, broadcasts...). Shops are main shops; brands count for theirs.
const DAY = 86_400_000;
const REPLY_KINDS = ['reply', 'comment', 'followup'];
const OLD_TYPE = { fashion: 'clothing', beauty: 'cosmetics', home: 'other', kids: 'other' };
export const SWITCHABLE = Object.entries(MODULES).filter(([, m]) => !m.always).map(([k]) => k);
const ROUTED = new Set(ROUTE_FEATURES.map((r) => r[2]));

async function shopsAndRoots(db) {
  const all = await db.workspaces.find({}, { brand_group: 1, name: 1, category: 1, settings: 1, went_live_at: 1, created_at: 1, admin_state: 1 }).lean();
  // Demo shops (ONB-09) map to null so their use is never counted.
  const rootOf = new Map(all.map((w) => [w._id, w.settings?.sandbox ? null : w.brand_group ?? w._id]));
  const roots = all.filter((w) => !w.settings?.sandbox && (!w.brand_group || w.brand_group === w._id));
  return { roots, rootOf };
}

// Map<feature, Map<shop, uses>> for one window.
async function usage(db, rootOf, from, to, upToToday = false) {
  const out = new Map();
  const add = (feature, brand, n) => {
    const shop = rootOf.has(brand) ? rootOf.get(brand) : brand;
    if (shop == null || !n) return;
    if (!out.has(feature)) out.set(feature, new Map());
    const m = out.get(feature);
    m.set(shop, (m.get(shop) ?? 0) + n);
  };
  const time = { $gte: from, $lt: to };
  const [events, replies, orders, broadcasts, escalations, trials] = await Promise.all([
    db.featureEvents.aggregate([{ $match: { day: { $gte: dhakaDay(from), [upToToday ? '$lte' : '$lt']: dhakaDay(to) } } }, { $group: { _id: { f: '$feature', s: '$shop_id' }, n: { $sum: '$n' } } }]),
    db.aiReplies.aggregate([{ $match: { created_at: time, outcome: { $nin: ['failed', 'blocked'] } } },
      { $group: { _id: { w: '$workspace_id', k: '$kind', t: '$message_type', l: '$language' }, n: { $sum: 1 } } }]),
    db.orders.aggregate([{ $match: { created_at: time, draft: { $ne: true }, source: { $in: ['ai', 'product_page', 'website'] } } }, { $group: { _id: { w: '$workspace_id', s: '$source' }, n: { $sum: 1 } } }]),
    db.broadcasts.aggregate([{ $match: { status: 'sent', sent_at: time } }, { $group: { _id: '$workspace_id', n: { $sum: 1 } } }]),
    db.notifications.aggregate([{ $match: { type: 'escalation', created_at: time } }, { $group: { _id: '$workspace_id', n: { $sum: 1 } } }]),
    db.credit.aggregate([{ $match: { type: 'trial', created_at: time } }, { $group: { _id: '$workspace_id', n: { $sum: 1 } } }]),
  ]);
  for (const e of events) add(e._id.f, e._id.s, e.n);
  for (const r of replies) {
    const { w, k, t, l } = r._id;
    if (REPLY_KINDS.includes(k) && (l === 'bn' || l === 'banglish')) add('AI-01', w, r.n);
    if (k === 'voice') add('AI-04', w, r.n);
    if (REPLY_KINDS.includes(k) && t === 'photo') add('AI-05', w, r.n);
    if (k === 'comment') add('CMT-01', w, r.n);
    if (k === 'followup') add('FUP-01', w, r.n);
    if (k === 'saved') add('SR-02', w, r.n);
  }
  for (const o of orders) add({ ai: 'ORD-01', product_page: 'ORD-04', website: 'INT-02' }[o._id.s], o._id.w, o.n);
  for (const b of broadcasts) add('FUP-06', b._id, b.n);
  for (const e of escalations) { add('HND-06', e._id, e.n); add('TKT-02', e._id, e.n); }
  for (const t of trials) add('BIL-04', t._id, t.n);
  return out;
}

// Settings that are on rather than used: Bangla UI and the phone app.
async function standing(db, rootOf) {
  const [bn, push] = await Promise.all([
    db.users.aggregate([{ $match: { language: 'bn', is_active: { $ne: false } } }, { $group: { _id: '$workspace_id', n: { $sum: 1 } } }]),
    db.pushSubscriptions.aggregate([{ $lookup: { from: 'users', localField: 'user_id', foreignField: '_id', as: 'u' } }, { $unwind: '$u' }, { $group: { _id: '$u.workspace_id', n: { $sum: 1 } } }]),
  ]);
  const toMap = (rows) => { const m = new Map(); for (const r of rows) { if (rootOf.get(r._id) === null) continue; const s = rootOf.get(r._id) ?? r._id; m.set(s, (m.get(s) ?? 0) + r.n); } return m; };
  return { 'UX-01': toMap(bn), 'INB-12': toMap(push) };
}

// Shops with a customer message in the window.
async function activeIn(db, rootOf, from, to) {
  const ids = await db.messages.distinct('workspace_id', { direction: 'in', created_at: { $gte: from, $lt: to } });
  return new Set(ids.filter((w) => w != null && rootOf.get(w) !== null).map((w) => rootOf.get(w) ?? w));
}

const merge = (a, b) => { const m = new Map(a ?? []); for (const [k, v] of b ?? []) m.set(k, (m.get(k) ?? 0) + v); return m; };

export async function adoptionData(db, { now = new Date(), days = 30 } = {}) {
  const { roots, rootOf } = await shopsAndRoots(db);
  const live = roots.filter((r) => !r.admin_state?.suspended_at);
  const cur = [new Date(now - days * DAY), now];
  const prev = [new Date(now - 2 * days * DAY), cur[0]];
  const [useNow, usePrev, activeNow, activePrev, stand] = await Promise.all([
    usage(db, rootOf, ...cur, true), usage(db, rootOf, ...prev), activeIn(db, rootOf, ...cur), activeIn(db, rootOf, ...prev), standing(db, rootOf),
  ]);
  for (const [f, m] of Object.entries(stand)) { useNow.set(f, merge(useNow.get(f), m)); usePrev.set(f, merge(usePrev.get(f), m)); }
  const pct = (m, active) => (active.size ? Math.round(([...(m ?? new Map()).keys()].filter((s) => active.has(s)).length / active.size) * 1000) / 10 : 0);
  const features = FEATURES.map(([id, module, name, priority]) => {
    const m = useNow.get(id);
    const shops = m ? [...m.keys()].filter((s) => activeNow.has(s)) : [];
    const uses = shops.reduce((t, s) => t + m.get(s), 0);
    const p = pct(m, activeNow);
    const before = pct(usePrev.get(id), activePrev);
    return { id, module, name, priority, tracked: TRACKED.has(id), source: ROUTED.has(id) ? 'app' : 'data', shops: shops.length, pct: p,
      usesPerShop: shops.length ? Math.round((uses / shops.length) * 10) / 10 : 0, trend: activePrev.size ? Math.round((p - before) * 10) / 10 : null };
  });

  // FA-02: churn of users vs non-users. Shops older than 60 days that had customers 60 to 30 days ago; used or not
  // in that window; churned now (marked, or no customer message in the last 30 days).
  const w0 = [new Date(now - 60 * DAY), new Date(now - 30 * DAY)];
  const [cohortActive, useThen] = await Promise.all([activeIn(db, rootOf, ...w0), usage(db, rootOf, ...w0)]);
  for (const [f, m] of Object.entries(stand)) useThen.set(f, merge(useThen.get(f), m));
  const cohort = live.filter((r) => cohortActive.has(r._id) && new Date(r.created_at) < w0[0]);
  const churned = (r) => Boolean(r.admin_state?.churned_at) || !activeNow.has(r._id);
  const rate = (list) => (list.length ? Math.round((list.filter(churned).length / list.length) * 1000) / 10 : null);
  const watchlist = WATCHLIST.map((id) => {
    const f = features.find((x) => x.id === id);
    const used = useThen.get(id) ?? new Map();
    const users = cohort.filter((r) => used.has(r._id));
    const non = cohort.filter((r) => !used.has(r._id));
    return { ...f, churnUsers: rate(users), churnNonUsers: rate(non), cohortUsers: users.length, cohortNonUsers: non.length };
  });

  // FA-03: modules switched on, by business type, for shops that went live.
  const typed = new Map();
  for (const r of live.filter((x) => x.went_live_at)) {
    const t = OLD_TYPE[r.category] ?? (BUSINESS_TYPES.includes(r.category) ? r.category : 'other');
    if (!typed.has(t)) typed.set(t, []);
    typed.get(t).push(r);
  }
  const modules = [...typed].sort((a, b) => b[1].length - a[1].length).map(([type, list]) => {
    const on = list.map(modulesFor);
    return { type, shops: list.length, modules: Object.fromEntries(SWITCHABLE.map((k) => [k, Math.round((on.filter((m) => m[k]).length / list.length) * 100)])) };
  });

  return { days, active: activeNow.size, activeBefore: activePrev.size, features, watchlist, cohort: cohort.length, modules, moduleKeys: SWITCHABLE,
    tracked: features.filter((f) => f.tracked).length };
}
