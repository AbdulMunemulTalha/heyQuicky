import { teamId } from './brands.js';
import { lead } from '../leads.js';
import { pricingNow } from './platformConfig.js';
// AI credit ledger. Every change goes through here so workspace.credit_balance and the ledger agree.

// The balance change and its ledger row happen together (DATA-04: the balance always equals the sum of rows).
export async function addCredit(db, brandId, amount, { type = 'top_up', method = '', ref = '', status = 'done', reason, referenceType = null, referenceId = null, staffId = null, note = '' } = {}) {
  const workspaceId = await teamId(db, brandId);
  return db.transaction(async () => {
    const ws = await db.workspaces.findOneAndUpdate({ _id: workspaceId }, { $inc: { credit_balance: amount } }, { new: true, lean: true });
    return db.insert(db.credit, { workspace_id: workspaceId, type, amount, balance_after: ws.credit_balance, method, ref, status,
      ...(reason ? { reason } : {}), reference_type: referenceType, reference_id: referenceId, staff_id: staffId, note });
  });
}

// Charges one AI reply. Returns false (and charges nothing) when there's no credit left,
// so the caller can stop the AI and fall back to saved replies (SR-10).
export async function chargeReply(db, brandId, cost, ref = '') {
  if (cost <= 0) return true;
  const workspaceId = await teamId(db, brandId);
  return db.transaction(async () => {
    const ws = await db.workspaces.findOneAndUpdate(
      { _id: workspaceId, credit_balance: { $gte: cost } }, { $inc: { credit_balance: -cost } }, { new: true, lean: true });
    if (!ws) return false;
    await db.insert(db.credit, { workspace_id: workspaceId, type: 'ai_reply', amount: -cost, balance_after: ws.credit_balance, ref });
    return true;
  });
}

// Average cost of an AI reply over the last 7 days, for "≈ 3,100 AI replies left".
export async function averageReplyCost(db, workspaceId) {
  const since = new Date(Date.now() - 7 * 86_400_000);
  const [agg] = await db.aiReplies.aggregate([
    { $match: { workspace_id: workspaceId, created_at: { $gte: since }, cost: { $gt: 0 } } },
    { $group: { _id: null, avg: { $avg: '$cost' }, n: { $sum: 1 } } },
  ]);
  return agg?.n ? agg.avg : Number(process.env.AI_REPLY_ESTIMATE || 0.133);
}

// Manual top-ups (BIL-05) until a payment gateway is connected: the owner sends bKash / Nagad to
// HeyQuicky's number and enters the TrxID; the entry stays pending (no credit yet) until an admin
// approves it in the admin console (Billing › Failed & pending). Nothing is ever credited without that approval.
export const TOPUP_MIN = 100;
export const TOPUP_MAX = 100_000;

// DATA-05a: each top-up is also a platform payment (HeyQuicky's own money), pending until checked.
export async function requestTopup(db, brandId, { amount, method, trxId }) {
  const workspaceId = await teamId(db, brandId);
  const ws = await db.workspaces.findById(workspaceId, { credit_balance: 1 }).lean();
  return db.transaction(async () => {
    const entry = await db.insert(db.credit, { workspace_id: workspaceId, type: 'top_up', amount, balance_after: ws?.credit_balance ?? 0, method, ref: trxId, status: 'pending' });
    const payment = await db.insert(db.platformPayments, { shop_id: workspaceId, gateway: method || 'manual', purpose: 'topup', amount_bdt: amount, trx_id: trxId, credit_entry_id: entry.id });
    await db.credit.updateOne({ _id: entry.id }, { $set: { reference_type: 'platform_payment', reference_id: payment.id } });
    return entry;
  });
}

const paymentFor = (db, entryId, set) => db.platformPayments.updateOne({ credit_entry_id: entryId }, { $set: { ...set, updated_at: new Date() } });

export async function approveTopup(db, entryId, { staffId = null } = {}) {
  const done = await db.transaction(async () => {
    const entry = await db.credit.findOneAndUpdate({ _id: entryId, type: 'top_up', status: 'pending' }, { $set: { status: 'approving' } }, { new: true, lean: true });
    if (!entry) return null;
    const ws = await db.workspaces.findOneAndUpdate({ _id: entry.workspace_id }, { $inc: { credit_balance: entry.amount } }, { new: true, lean: true });
    await db.credit.updateOne({ _id: entry._id }, { $set: { status: 'done', balance_after: ws.credit_balance, staff_id: staffId } });
    await paymentFor(db, entry._id, { status: 'paid', staff_id: staffId });
    return { ...entry, status: 'done', balance_after: ws.credit_balance, staff_id: staffId };
  });
  if (done) {
    lead.paymentSucceeded(db, done.workspace_id, { purpose: 'topup', amount_bdt: done.amount, gateway: done.method });
    // ST-01: a top-up of a pack size gets that pack's bonus credit.
    const { packs } = await pricingNow(db, new Date(done.created_at ?? Date.now()));
    const pack = packs.find((p) => Number(p.amount) === Number(done.amount) && Number(p.bonus_pct) > 0);
    if (pack) await addCredit(db, done.workspace_id, Math.round(done.amount * pack.bonus_pct) / 100, { type: 'grant', ref: `Top-up bonus ${pack.bonus_pct}%`, reason: 'grant', note: `Bonus on the ৳${done.amount} pack` });
  }
  return done;
}

export async function rejectTopup(db, entryId, { staffId = null, reason = 'Payment not found' } = {}) {
  return db.transaction(async () => {
    const entry = await db.credit.findOneAndUpdate({ _id: entryId, type: 'top_up', status: 'pending' }, { $set: { status: 'rejected', staff_id: staffId } }, { new: true, lean: true });
    if (entry) await paymentFor(db, entry._id, { status: 'rejected', failure_reason: reason, staff_id: staffId });
    return entry;
  });
}
