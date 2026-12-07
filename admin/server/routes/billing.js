import { Router } from 'express';
import { addCredit } from '../../../src/dashboard/credit.js';
import { record } from '../audit.js';
import { need } from '../permissions.js';
import { csv, dhakaTime, shopNames } from '../util.js';
import { REAL_SHOP } from '../sandbox.js';

const DAY = 86_400_000;
const taka = (n) => `৳${Number(n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const round = (n) => Math.round((n ?? 0) * 100) / 100;

// "2026-11" → the Dhaka month [from, to). Default: this month.
export function monthRange(month, now = new Date()) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(month ?? ''));
  const local = new Date(now.getTime() + 6 * 3_600_000);
  const y = m ? Number(m[1]) : local.getUTCFullYear();
  const mo = m ? Number(m[2]) - 1 : local.getUTCMonth();
  const from = new Date(Date.UTC(y, mo, 1) - 6 * 3_600_000);
  const to = new Date(Date.UTC(y, mo + 1, 1) - 6 * 3_600_000);
  return { from, to, key: `${y}-${String(mo + 1).padStart(2, '0')}` };
}

// Credit liability buckets (BC-04): how long since the shop last used its credit.
export const LIABILITY = [
  { key: 'u30', label: 'Under 30 days', detail: 'Normal use', risk: 'Normal', max: 30 },
  { key: 'd60', label: '30-60 days', detail: 'Slowing down', risk: 'Watch', max: 60 },
  { key: 'd90', label: '60-90 days', detail: 'Mostly paused shops', risk: 'Watch', max: 90 },
  { key: 'o90', label: 'Over 90 days', detail: 'Churned with balance', risk: 'Policy needed', max: Infinity },
];

// Billing & credits P0 tabs (BC-01, BC-03, BC-04, BC-05, BC-06 history, BC-10 tiles).
export function billingRoutes(db) {
  const router = Router();
  const names = (ids) => shopNames(db, ids);

  // BC-10: the KPI tiles for one month.
  router.get('/billing/summary', need('view', 'see'), async (req, res) => {
    const { from, to, key } = monthRange(req.query.month);
    const at = { $gte: from, $lt: to };
    const [paid, liability, pendingTopups, failed, starter, refunds, grants] = await Promise.all([
      db.platformPayments.aggregate([{ $match: { status: 'paid', created_at: at } }, { $group: { _id: '$purpose', n: { $sum: '$amount_bdt' } } }]),
      db.workspaces.aggregate([{ $match: { ...REAL_SHOP, brand_group: null, credit_balance: { $gt: 0 } } }, { $group: { _id: null, n: { $sum: '$credit_balance' } } }]),
      db.credit.find({ type: 'top_up', status: 'pending' }, { amount: 1, created_at: 1 }).lean(),
      db.platformPayments.find({ status: { $in: ['failed', 'pending'] }, created_at: { $gte: new Date(Date.now() - 7 * DAY) } }, { amount_bdt: 1, created_at: 1 }).lean(),
      db.credit.aggregate([{ $match: { type: 'trial', created_at: at } }, { $group: { _id: '$workspace_id', n: { $sum: '$amount' } } }]),
      db.credit.aggregate([{ $match: { type: 'refund', created_at: at } }, { $group: { _id: null, n: { $sum: { $abs: '$amount' } }, c: { $sum: 1 } } }]),
      db.credit.aggregate([{ $match: { type: 'grant', created_at: at } }, { $group: { _id: null, n: { $sum: '$amount' }, c: { $sum: 1 } } }]),
    ]);
    // Starter credit cost: what HeyQuicky actually spent on AI for trial credit is unknowable per taka, so
    // this is the credit given; "went on to pay" is the share of those shops with a paid payment.
    const starterShops = starter.map((s) => s._id);
    const payers = starterShops.length ? (await db.platformPayments.distinct('shop_id', { shop_id: { $in: starterShops }, status: 'paid' })).length : 0;
    const waiting = [...pendingTopups.map((t) => ({ amount: t.amount, at: t.created_at })), ...failed.map((f) => ({ amount: f.amount_bdt, at: f.created_at }))];
    const by = Object.fromEntries(paid.map((p) => [p._id, p.n]));
    res.json({
      month: key,
      cash: { total: (by.plan ?? 0) + (by.topup ?? 0), plans: by.plan ?? 0, topups: by.topup ?? 0 },
      liability: round(liability[0]?.n),
      waiting: { count: waiting.length, amount: round(waiting.reduce((s, w) => s + w.amount, 0)), oldest: waiting.map((w) => w.at).sort((a, b) => a - b)[0] ?? null },
      starter: { amount: round(starter.reduce((s, x) => s + x.n, 0)), shops: starterShops.length, paidShare: starterShops.length ? Math.round((payers / starterShops.length) * 100) : null },
      refundsGrants: { amount: round((refunds[0]?.n ?? 0) + (grants[0]?.n ?? 0)), refunds: refunds[0]?.c ?? 0, grants: grants[0]?.c ?? 0 },
    });
  });

  const paymentsIn = async (month) => {
    const { from, to } = monthRange(month);
    const list = await db.platformPayments.find({ created_at: { $gte: from, $lt: to } }).sort({ created_at: -1 }).limit(1000).lean();
    const n = await names(list.map((p) => p.shop_id));
    return list.map((p) => ({ id: p._id, shopId: p.shop_id, shop: n.get(p.shop_id) ?? '', gateway: p.gateway, purpose: p.purpose, amount: p.amount_bdt,
      status: p.status, trxId: p.trx_id, reason: p.failure_reason, at: p.created_at }));
  };

  // BC-01: every payment in the month.
  router.get('/billing/payments', need('view', 'see'), async (req, res) => {
    res.json({ payments: await paymentsIn(req.query.month) });
  });

  // For accounting: the month's payments as CSV.
  router.get('/billing/payments.csv', need('view', 'see'), async (req, res) => {
    const { key } = monthRange(req.query.month);
    const rows = await paymentsIn(req.query.month);
    await record(db, req, { action: 'export', targetType: 'payments', summary: `Payments ${key} · ${rows.length} rows` });
    res.type('text/csv').attachment(`heyquicky-payments-${key}.csv`).send(csv([
      ['When (Dhaka)', 'Shop ID', 'Shop', 'What', 'Gateway', 'TrxID', 'Amount (BDT)', 'Status', 'Problem'],
      ...rows.map((p) => [dhakaTime(p.at), p.shopId, p.shop, p.purpose, p.gateway, p.trxId ?? '', p.amount, p.status, p.reason ?? '']),
    ]));
  });

  // BC-05: record a refund the team sent through bKash, Nagad or the card gateway. For a top-up, the
  // credit it bought comes back off the balance (only what's left of it).
  router.post('/billing/payments/:id/refund', need('refund'), async (req, res) => {
    const reason = String(req.body?.reason ?? '').trim();
    if (!reason) return res.status(400).json({ error: 'Write why' });
    const pay = await db.platformPayments.findOneAndUpdate({ _id: Number(req.params.id), status: 'paid' }, { $set: { status: 'refunded', staff_id: req.staff.id, updated_at: new Date() } }, { new: false, lean: true });
    if (!pay) return res.status(404).json({ error: 'No paid payment with that id' });
    const shop = await db.workspaces.findById(pay.shop_id, { name: 1, credit_balance: 1 }).lean();
    let removed = 0;
    if (pay.purpose === 'topup') {
      removed = Math.min(pay.amount_bdt, Math.max(0, shop?.credit_balance ?? 0));
      if (removed > 0) await addCredit(db, pay.shop_id, -removed, { type: 'refund', staffId: req.staff.id, note: reason, referenceType: 'platform_payment', referenceId: pay._id });
    }
    await record(db, req, { action: 'refunded', shopId: pay.shop_id, shopName: shop?.name ?? '', targetType: 'platform_payment', targetId: pay._id,
      summary: `${taka(pay.amount_bdt)} ${pay.gateway} ${pay.purpose} refunded${removed ? ` · ${taka(removed)} credit removed` : ''}`, before: { status: 'paid' }, after: { status: 'refunded', creditRemoved: removed }, reason });
    res.json({ status: 'refunded', creditRemoved: removed });
  });

  // BC-03: every credit change for every shop.
  router.get('/billing/ledger', need('view', 'see'), async (req, res) => {
    const { from, to } = monthRange(req.query.month);
    const filter = { created_at: { $gte: from, $lt: to }, status: { $ne: 'pending' } };
    if (req.query.shop) filter.workspace_id = Number(req.query.shop);
    if (req.query.hideReplies === '1') filter.type = { $ne: 'ai_reply' };
    const page = Math.max(1, Number(req.query.page) || 1);
    const [list, total] = await Promise.all([db.credit.find(filter).sort({ created_at: -1, _id: -1 }).skip((page - 1) * 50).limit(50).lean(), db.credit.countDocuments(filter)]);
    const n = await names(list.map((e) => e.workspace_id));
    res.json({ page, total, perPage: 50, entries: list.map((e) => ({ id: e._id, shopId: e.workspace_id, shop: n.get(e.workspace_id) ?? '', type: e.type, amount: e.amount, balance: e.balance_after, method: e.method, ref: e.ref, note: e.note, status: e.status, at: e.created_at })) });
  });

  // BC-04: unused credit by how long since the shop last spent any.
  router.get('/billing/liability', need('view', 'see'), async (_req, res) => {
    const shops = await db.workspaces.find({ ...REAL_SHOP, brand_group: null, credit_balance: { $gt: 0 } }, { name: 1, credit_balance: 1, created_at: 1 }).lean();
    const ids = shops.map((s) => s._id);
    const brands = await db.workspaces.find({ brand_group: { $in: ids } }, { brand_group: 1 }).lean();
    const rootOf = new Map([...ids.map((i) => [i, i]), ...brands.map((b) => [b._id, b.brand_group])]);
    const used = await db.credit.aggregate([{ $match: { workspace_id: { $in: [...rootOf.keys()] }, type: 'ai_reply' } }, { $group: { _id: '$workspace_id', at: { $max: '$created_at' } } }]);
    const last = new Map();
    for (const u of used) { const r = rootOf.get(u._id); if (!last.get(r) || u.at > last.get(r)) last.set(r, u.at); }
    const now = Date.now();
    const buckets = LIABILITY.map((b) => ({ ...b, max: undefined, shops: [], amount: 0 }));
    for (const s of shops) {
      const since = last.get(s._id) ?? s.created_at;
      const days = (now - new Date(since)) / DAY;
      const i = LIABILITY.findIndex((b) => days < b.max);
      buckets[i].shops.push({ id: s._id, name: s.name, balance: round(s.credit_balance), lastUsed: last.get(s._id) ?? null });
      buckets[i].amount += s.credit_balance;
    }
    res.json({ total: round(shops.reduce((s, x) => s + x.credit_balance, 0)), buckets: buckets.map((b) => ({ ...b, amount: round(b.amount), shops: b.shops.sort((x, y) => y.balance - x.balance).slice(0, 100), count: b.shops.length })) });
  });

  // BC-05 / BC-06: refunds and grants this month, with who asked and who approved.
  router.get('/billing/refunds-grants', need('view', 'see'), async (req, res) => {
    const { from, to } = monthRange(req.query.month);
    const at = { $gte: from, $lt: to };
    const [entries, approvals] = await Promise.all([
      db.credit.find({ type: { $in: ['grant', 'refund', 'adjust'] }, created_at: at }).sort({ created_at: -1 }).limit(300).lean(),
      db.grantApprovals.find({ $or: [{ created_at: at }, { status: 'pending' }] }).sort({ created_at: -1 }).limit(300).lean(),
    ]);
    const staffIds = [...entries.map((e) => e.staff_id), ...approvals.flatMap((a) => [a.requested_by, a.decided_by])].filter(Boolean);
    const staff = new Map((await db.adminUsers.find({ _id: { $in: staffIds } }, { name: 1 }).lean()).map((s) => [s._id, s.name]));
    const n = await names([...entries.map((e) => e.workspace_id), ...approvals.map((a) => a.shop_id)]);
    const viaApproval = new Map(approvals.filter((a) => a.credit_entry_id).map((a) => [a.credit_entry_id, a]));
    const rows = [
      ...entries.map((e) => {
        const a = viaApproval.get(e._id);
        return { id: `c${e._id}`, shopId: e.workspace_id, shop: n.get(e.workspace_id) ?? '', kind: e.type, amount: e.amount, reason: e.note, by: staff.get(a?.requested_by ?? e.staff_id) ?? '',
          approval: a ? 'done' : 'not_needed', approvedBy: a ? staff.get(a.decided_by) ?? '' : '', at: e.created_at };
      }),
      ...approvals.filter((a) => a.status !== 'approved').map((a) => ({ id: `a${a._id}`, approvalId: a._id, shopId: a.shop_id, shop: n.get(a.shop_id) ?? '', kind: 'grant', amount: a.amount,
        reason: [a.reason, a.note].filter(Boolean).join(': '), by: staff.get(a.requested_by) ?? '', requestedById: a.requested_by, approval: a.status === 'pending' ? 'waiting' : 'rejected', approvedBy: staff.get(a.decided_by) ?? '', at: a.created_at })),
    ].sort((x, y) => (y.approval === 'waiting') - (x.approval === 'waiting') || new Date(y.at) - new Date(x.at));
    res.json({ rows });
  });

  return router;
}
