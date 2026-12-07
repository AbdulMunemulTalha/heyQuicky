import { addCredit } from '../../src/dashboard/credit.js';
import { readSetting, writeSetting } from '../../src/dashboard/platformConfig.js';
import { advance, activity, findLead } from '../../src/leads.js';
import { record } from './audit.js';
import { REAL_SHOP } from './sandbox.js';

// LD-19: win-back. A shop that paid us before and hasn't paid for 45 days (or staff marked churned) is churned:
// its lead moves to the Churned stage (hourly), it shows in the win-back list with its last payment, and it can
// get a win-back offer: AI credit added to the shop (৳300 unless the founder changes it), from the list or from
// an automation on the Churned stage whose message has {offer}. One offer per shop in 90 days.
export const WINBACK_KEY = 'winback_offer';
export const LAPSE_DAYS = 45;
export const OFFER_GAP_DAYS = 90;
export const DEFAULT_OFFER = 300;
const DAY = 86_400_000;
const AUTOMATION = { id: null, name: 'Win back automation' };
const taka = (n) => `৳${Math.round(n).toLocaleString('en-IN')}`;

export async function offerAmount(db) {
  const v = await readSetting(db, WINBACK_KEY, { fresh: true });
  return Number(v?.credit) > 0 ? Number(v.credit) : DEFAULT_OFFER;
}
export const saveOfferAmount = (db, credit, by) => writeSetting(db, WINBACK_KEY, { credit }, by);

// Root shops that paid before and stopped.
export async function lapsedShops(db, now = new Date()) {
  const pays = await db.platformPayments.aggregate([{ $match: { status: 'paid' } },
    { $group: { _id: '$shop_id', last: { $max: '$created_at' }, total: { $sum: '$amount_bdt' }, n: { $sum: 1 } } }]);
  if (!pays.length) return [];
  const shops = await db.workspaces.find({ _id: { $in: pays.map((p) => p._id) }, ...REAL_SHOP, $or: [{ brand_group: null }, { $expr: { $eq: ['$brand_group', '$_id'] } }] },
    { name: 1, plan: 1, admin_state: 1, credit_balance: 1 }).lean();
  const byId = new Map(pays.map((p) => [p._id, p]));
  return shops.map((s) => ({ shop: s, pay: byId.get(s._id) }))
    .filter(({ shop, pay }) => shop.admin_state?.churned_at || now - pay.last >= LAPSE_DAYS * DAY)
    .map(({ shop, pay }) => ({ shop, lastPaid: pay.last, totalPaid: pay.total, payments: pay.n }));
}

export async function winbackList(db, now = new Date()) {
  const rows = await lapsedShops(db, now);
  const ids = rows.map((r) => r.shop._id);
  const [leads, after] = await Promise.all([
    db.leads.find({ $or: [{ shop_id: { $in: ids } }, { workspace_id: { $in: ids } }] }, { name: 1, phone: 1, stage: 1, do_not_contact: 1, shop_id: 1, workspace_id: 1, created_at: 1 }).sort({ created_at: 1 }).lean(),
    db.platformPayments.aggregate([{ $match: { shop_id: { $in: ids }, status: 'paid' } }, { $group: { _id: '$shop_id', last: { $max: '$created_at' } } }]),
  ]);
  const leadOf = new Map();
  for (const l of leads) { const k = l.shop_id ?? l.workspace_id; if (!leadOf.has(k)) leadOf.set(k, l); }
  const lastPay = new Map(after.map((a) => [a._id, a.last]));
  return rows.map(({ shop, lastPaid, totalPaid, payments }) => {
    const l = leadOf.get(shop._id);
    const o = shop.admin_state?.winback ?? null;
    return {
      shopId: shop._id, shop: shop.name, plan: shop.plan ?? 'starter', lastPaid, daysSince: Math.floor((now - lastPaid) / DAY), totalPaid, payments,
      markedChurned: Boolean(shop.admin_state?.churned_at), reason: shop.admin_state?.churn?.reason ?? shop.admin_state?.churn?.seller_reason ?? null,
      lead: l ? { id: l._id, name: l.name, phone: l.phone, stage: l.stage ?? 'captured', dnc: Boolean(l.do_not_contact) } : null,
      offer: o ? { at: o.at, amount: o.amount, by: o.by, via: o.via, cameBack: Boolean(lastPay.get(shop._id) && lastPay.get(shop._id) > new Date(o.at)) } : null,
      canOffer: !o || now - new Date(o.at) >= OFFER_GAP_DAYS * DAY,
    };
  }).sort((a, b) => b.totalPaid - a.totalPaid);
}

// Hourly: churned shops' leads move to the Churned stage (paying again brings them back to Paid again).
export async function markChurnedLeads(db, now = new Date()) {
  let moved = 0;
  for (const { shop } of await lapsedShops(db, now)) {
    const l = await findLead(db, { workspaceId: shop._id });
    if (!l || ['churned', 'lost'].includes(l.stage)) continue;
    await advance(db, { leadKey: l._id }, 'churned', { reason: shop.admin_state?.churned_at ? 'marked_churned' : 'stopped_paying' });
    moved += 1;
  }
  return moved;
}

// Gives the offer: credit on the shop, a note on its lead, the seller told, logged. Returns null when the shop
// already had an offer in the last 90 days.
export async function giveOffer(db, shopId, { staff, req = null, via = 'staff', notify = null, now = new Date() }) {
  const shop = await db.workspaces.findById(shopId, { name: 1, admin_state: 1 }).lean();
  if (!shop) return null;
  const prev = shop.admin_state?.winback;
  if (prev && now - new Date(prev.at) < OFFER_GAP_DAYS * DAY) return null;
  const amount = await offerAmount(db);
  // Claim it first so the list and an automation can't both give it.
  const claimed = await db.workspaces.updateOne({ _id: shop._id, 'admin_state.winback.at': prev?.at ?? null },
    { $set: { admin_state: { ...(shop.admin_state ?? {}), winback: { at: now, amount, by: staff.name, via } } } });
  if (!claimed.modifiedCount) return null;
  const entry = await addCredit(db, shop._id, amount, { type: 'grant', staffId: staff.id, note: 'Win-back offer', referenceType: 'winback' });
  const l = await findLead(db, { workspaceId: shop._id });
  if (l) await activity(db, l._id, 'winback_offer', { amount, via }, staff.id);
  await record(db, req, { action: 'credit_granted', staff, shopId: shop._id, shopName: shop.name, targetType: 'credit_entry', targetId: entry.id,
    summary: `+${taka(amount)} · win-back offer${via === 'automation' ? ' (automation)' : ''}`, before: { balance: entry.balance_after - amount }, after: { balance: entry.balance_after }, reason: 'Win-back offer' });
  await notify?.({ workspaceId: shop._id, event: 'credit', title: `We added ${taka(amount)} AI credit for you`, body: 'Come back and let the AI answer your customers again. The credit is already in your account.', link: '/settings/plan', ref: `winback:${shop._id}:${now.toISOString().slice(0, 10)}` });
  return { amount, balance: entry.balance_after };
}

// For the nudges runner: a Churned-stage automation step whose message has {offer} gives the offer once it's sent.
export function automationOffer(db, notify = null) {
  return {
    amount: () => offerAmount(db),
    give: async (lead) => {
      const shopId = lead.shop_id ?? lead.workspace_id;
      return shopId ? giveOffer(db, shopId, { staff: AUTOMATION, via: 'automation', notify }) : null;
    },
  };
}
