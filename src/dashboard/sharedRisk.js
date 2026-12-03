import { riskFor } from './risk.js';
import { bdPhone } from './util.js';

// AB-09 / CRM-03: the shared fraud list. A phone's delivery history across every shop on HeyQuicky, with the
// staff decisions in fraud_entries applied. Shops only ever see a risk level, never which shop reported it.
export const MIN_BAD = 2; // returned + cancelled parcels before a phone is on the list
const ORDER = ['low', 'medium', 'high'];

// The history after a reset and the level after staff decisions. null when the phone isn't flagged.
export function effective(row, entry) {
  const delivered = Math.max(0, (row?.delivered ?? 0) - (entry?.base_delivered ?? 0));
  const returned = Math.max(0, (row?.returned ?? 0) - (entry?.base_returned ?? 0));
  const cancelled = Math.max(0, (row?.cancelled ?? 0) - (entry?.base_cancelled ?? 0));
  const computed = returned + cancelled >= MIN_BAD ? riskFor({ delivered, returned, cancelled }).level : null;
  let level = computed;
  if (entry?.level === 'removed') level = null;
  else if (entry?.level === 'suspicious') level = 'high';
  else if (entry?.level === 'medium' && level) level = ORDER[Math.min(ORDER.indexOf(level), 1)];
  return { delivered, returned, cancelled, computed, level };
}

// Every shop's customers with this phone, optionally leaving one shop out (the one asking).
async function history(db, phones, { excludeWs = null } = {}) {
  const match = { phones: { $in: phones } };
  if (excludeWs != null) match.workspace_id = { $ne: excludeWs };
  return db.customers.aggregate([{ $match: match }, { $unwind: '$phones' }, { $match: { phones: { $in: phones } } },
    { $group: { _id: '$phones', shops: { $addToSet: '$workspace_id' }, delivered: { $sum: { $ifNull: ['$stats.delivered', 0] } },
      returned: { $sum: { $ifNull: ['$stats.returned', 0] } }, cancelled: { $sum: { $ifNull: ['$stats.cancelled', 0] } } } }]);
}

// What a shop sees for one customer: the level from other shops' history, or null.
export async function sharedRiskFor(db, phone, ownWs) {
  const p = bdPhone(phone);
  if (!p) return null;
  const [rows, entry] = await Promise.all([history(db, [p], { excludeWs: ownWs }), db.fraudEntries.findOne({ phone: p }).lean()]);
  const e = effective(rows[0], entry);
  return e.level ? { level: e.level, shops: rows[0]?.shops.length ?? 0 } : null;
}

// The admin list: phones with bad history at two or more shops, plus any marked suspicious.
export async function sharedList(db, { q = '', limit = 200 } = {}) {
  const p = q ? bdPhone(q) : null;
  const match = p ? { phones: p } : {};
  const rows = await db.customers.aggregate([{ $match: match }, { $unwind: '$phones' }, ...(p ? [{ $match: { phones: p } }] : []),
    { $group: { _id: '$phones', shops: { $addToSet: '$workspace_id' }, delivered: { $sum: { $ifNull: ['$stats.delivered', 0] } },
      returned: { $sum: { $ifNull: ['$stats.returned', 0] } }, cancelled: { $sum: { $ifNull: ['$stats.cancelled', 0] } } } },
    { $match: p ? {} : { 'shops.1': { $exists: true }, $expr: { $gte: [{ $add: ['$returned', '$cancelled'] }, MIN_BAD] } } },
    { $sort: { returned: -1 } }, { $limit: limit }]);
  const entries = await db.fraudEntries.find(p ? { phone: p } : { $or: [{ phone: { $in: rows.map((r) => r._id) } }, { level: 'suspicious' }] }).lean();
  const entryOf = new Map(entries.map((e) => [e.phone, e]));
  const byPhone = new Map(rows.map((r) => [r._id, r]));
  for (const e of entries) if (!byPhone.has(e.phone)) byPhone.set(e.phone, { _id: e.phone, shops: [], delivered: 0, returned: 0, cancelled: 0 });
  return [...byPhone.values()].map((r) => {
    const entry = entryOf.get(r._id);
    return { phone: r._id, shops: r.shops, raw: { delivered: r.delivered, returned: r.returned, cancelled: r.cancelled }, ...effective(r, entry),
      decision: entry?.level ?? null, resetAt: entry?.reset_at ?? null, note: entry?.note ?? '', by: entry?.staff_name ?? '' };
  });
}

export { history as sharedHistory };
