import { featureOf, FEATURE_IDS } from './featureCatalog.js';
import { teamId } from './brands.js';

// FA-01: counts seller feature use. Uses are added up in memory and written once every 30 seconds, one row per
// shop, feature and Dhaka day, so tracking never slows a request down. Losing a few seconds of counts on a crash is fine.
const FLUSH_MS = 30_000;
const pending = new Map(); // `${shop}|${feature}|${day}` -> { n, e } (uses, and server errors for AC-03's error rate)
const roots = new Map(); // brand id -> team id (brands count for their main shop)
const viewed = new Set(); // GETs count once a minute per shop and feature, so polling screens don't inflate use
let timer = null;
let dbRef = null;

export const dhakaDay = (d = new Date()) => new Date(+d + 6 * 3_600_000).toISOString().slice(0, 10);

export function trackFeature(db, shopId, feature, n = 1, now = new Date(), errors = 0) {
  if (!shopId || !FEATURE_IDS.has(feature)) return;
  dbRef = db;
  const key = `${shopId}|${feature}|${dhakaDay(now)}`;
  const c = pending.get(key) ?? { n: 0, e: 0 };
  pending.set(key, { n: c.n + n, e: c.e + errors });
  if (!timer) {
    timer = setTimeout(() => { timer = null; flushFeatureUse(dbRef).catch((err) => console.warn(`feature use not saved: ${err.message}`)); }, FLUSH_MS);
    timer.unref?.();
  }
}

export async function flushFeatureUse(db = dbRef) {
  if (!db || !pending.size) return 0;
  const batch = [...pending];
  pending.clear();
  if (viewed.size > 20_000) viewed.clear();
  await db.featureEvents.bulkWrite(batch.map(([key, { n, e }]) => {
    const [shop, feature, day] = key.split('|');
    return { updateOne: { filter: { shop_id: Number(shop), feature, day }, update: { $inc: e ? { n, e } : { n } }, upsert: true } };
  }), { ordered: false });
  return batch.length;
}

// Express middleware for the seller dashboard router: after a successful call, count the feature it belongs to.
export function featureTracker(db) {
  return (req, res, next) => {
    const path = req.path; // relative to the router now; Express may restore the full URL before 'finish'
    req.dashPath = path; // AC-03's feature gate reads it
    res.on('finish', () => {
      const failed = res.statusCode >= 500;
      if ((res.statusCode >= 400 && !failed) || !req.user?.workspace_id) return;
      const feature = featureOf(req.method, path);
      if (!feature) return;
      const brand = req.user.workspace_id;
      const count = (root) => {
        if (failed) return trackFeature(db, root, feature, 0, new Date(), 1);
        if (req.method === 'GET') {
          const key = `${root}|${feature}|${Math.floor(Date.now() / 60_000)}`;
          if (viewed.has(key)) return;
          viewed.add(key);
        }
        trackFeature(db, root, feature);
      };
      const known = req.user.team_id ?? roots.get(brand);
      if (known) return count(known);
      teamId(db, brand).then((root) => { roots.set(brand, root); count(root); }).catch(() => {});
    });
    next();
  };
}
