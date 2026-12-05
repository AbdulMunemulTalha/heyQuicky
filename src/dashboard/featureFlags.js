import { featureOf } from './featureCatalog.js';
import { BUSINESS_TYPES } from './settings.js';

// AC-03 · Per-shop feature flags. A seller feature with a flag is only on for its rollout: nobody (off), chosen shops,
// a stable % of shops, some business types, or everyone. Features without a flag are on as usual. Flags are read
// from feature_flags and kept for 30 seconds, so checking one never costs a query on a busy route.
export const MODES = ['off', 'shops', 'percent', 'types', 'everyone'];
const OLD_TYPE = { fashion: 'clothing', beauty: 'cosmetics', home: 'other', kids: 'other' };
const TTL = 30_000;
let cache = null;
let loadedAt = 0;

// The shop's business type in today's names; unknown or empty is 'other'.
export const shopType = (category) => { const t = OLD_TYPE[category] ?? category; return BUSINESS_TYPES.includes(t) ? t : 'other'; };

export async function loadFlags(db, { fresh = false } = {}) {
  if (!fresh && cache && Date.now() - loadedAt < TTL) return cache;
  const rows = await db.featureFlags.find({}).lean();
  cache = new Map(rows.map((f) => [f.feature, f]));
  loadedAt = Date.now();
  return cache;
}
export const clearFlagCache = () => { cache = null; };

// The same shop always lands in the same bucket for a feature, so raising the % only adds shops.
export function bucket(shopId, feature) {
  let h = 2166136261;
  for (const ch of `${feature}:${shopId}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return (h >>> 0) % 100;
}

// shop: { _id (the main shop), category }
export function flagOn(flag, shop) {
  if (!flag) return true;
  switch (flag.mode) {
    case 'everyone': return true;
    case 'shops': return (flag.shops ?? []).includes(shop._id);
    case 'percent': return bucket(shop._id, flag.feature) < (flag.percent ?? 0);
    case 'types': return (flag.types ?? []).includes(shopType(shop.category));
    default: return false;
  }
}

export async function isFeatureEnabled(db, shop, featureId) {
  return flagOn((await loadFlags(db)).get(featureId), shop);
}

// For the seller app: every flagged feature and whether it's on for this shop.
export async function flagsFor(db, shop) {
  const out = {};
  for (const [id, f] of await loadFlags(db)) out[id] = flagOn(f, shop);
  return out;
}

// Wraps the dashboard's auth: a call to a feature that's flagged off for the shop is refused.
export function gateFeatures(db, auth) {
  return (req, res, next) => auth(req, res, async (err) => {
    if (err) return next(err);
    try {
      const flags = await loadFlags(db);
      if (!flags.size || !req.user?.team_id) return next();
      const feature = featureOf(req.method, req.dashPath ?? req.path);
      const flag = feature && flags.get(feature);
      if (!flag || flag.mode === 'everyone') return next();
      const shop = await db.workspaces.findById(req.user.team_id, { category: 1 }).lean();
      if (flagOn(flag, { _id: req.user.team_id, category: shop?.category })) return next();
      res.status(403).json({ error: 'This feature is not switched on for your shop yet.', code: 'feature_off', feature });
    } catch (e) { next(e); }
  });
}
