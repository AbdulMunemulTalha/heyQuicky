import { bdPhone } from '../../src/dashboard/util.js';
import { demoShopIds } from './sandbox.js';

// AB-09 extra: what the couriers themselves say about a phone (seller CRM-02, `customers.courier_check`). A shop's
// "Before you ship" lookup asks its own Steadfast (fraud reports) and Pathao (a customer rating). Two signals
// count: Steadfast fraud reports above 0, and Pathao's "fraud_customer" rating. Sample data never counts.
export const FRAUD_RATING = 'fraud_customer';
const SIGNAL = { 'courier_check.source': 'courier', $or: [{ 'courier_check.by.reports': { $gt: 0 } }, { 'courier_check.by.rating': FRAUD_RATING }] };

const flagged = (by) => by.some((b) => (b.reports ?? 0) > 0 || b.rating === FRAUD_RATING);

// Map<phone, { reports, fraudRating, couriers, shops, checkedAt }>, the latest answer per courier across shops.
// `phones` limits it to some numbers; without it, every flagged phone (up to `limit`).
export async function courierSignals(db, { phones = null, limit = 300 } = {}) {
  const demo = await demoShopIds(db);
  const match = { ...SIGNAL, ...(demo.length ? { workspace_id: { $nin: demo } } : {}) };
  if (phones) {
    if (!phones.length) return new Map();
    match['courier_check.phone'] = { $in: phones };
  }
  const rows = await db.customers.find(match, { workspace_id: 1, courier_check: 1 }).sort({ 'courier_check.checked_at': -1 }).limit(phones ? 2000 : limit * 4).lean();
  const out = new Map();
  for (const c of rows) {
    const check = c.courier_check;
    const phone = bdPhone(check?.phone);
    if (!phone || !Array.isArray(check.by)) continue;
    if (!out.has(phone)) out.set(phone, { phone, shops: new Set(), byCourier: new Map(), checkedAt: null });
    const s = out.get(phone);
    s.shops.add(c.workspace_id);
    const at = check.checked_at ? new Date(check.checked_at) : null;
    if (at && (!s.checkedAt || at > s.checkedAt)) s.checkedAt = at;
    // Rows come newest first, so the first answer seen from each courier is its latest.
    for (const b of check.by) if (b?.courier && !s.byCourier.has(b.courier)) s.byCourier.set(b.courier, b);
  }
  const result = new Map();
  for (const s of out.values()) {
    const by = [...s.byCourier.values()];
    if (!flagged(by)) continue;
    result.set(s.phone, {
      phone: s.phone,
      reports: Math.max(0, ...by.map((b) => b.reports ?? 0)),
      fraudRating: by.some((b) => b.rating === FRAUD_RATING),
      couriers: by.map((b) => ({ courier: b.courier, reports: b.reports ?? 0, rating: b.rating ?? null, rate: b.rate ?? null })),
      shops: s.shops.size, checkedAt: s.checkedAt,
    });
    if (!phones && result.size >= limit) break;
  }
  return result;
}
