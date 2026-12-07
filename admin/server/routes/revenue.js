import { Router } from 'express';
import { need } from '../permissions.js';
import { record } from '../audit.js';
import { csv, dhakaTime } from '../util.js';
import { shopRows } from '../shops.js';
import { plansFrom } from '../../../src/dashboard/plans.js';
import { REAL_SHOP } from '../sandbox.js';

// Revenue analytics (RV-01 to RV-06).
// A shop's MRR at a moment: the monthly price of the plan it was on then (PLAN_PRICES, or its last plan payment when
// prices aren't set; a yearly payment counts as a twelfth), while its last plan payment still covers that moment
// (45 days, or 380 for yearly) and it hasn't been marked churned.
const DAY = 86_400_000;
const TZ = 6 * 3_600_000; // Dhaka, no daylight saving
export const MONTHS = 6;
const LABEL = { starter: 'Starter', growth: 'Growth', pro: 'Pro' };
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };

// Months in Dhaka time: 'YYYY-MM' and its UTC start.
export const monthKey = (d) => new Date(+new Date(d) + TZ).toISOString().slice(0, 7);
export const monthStart = (key) => { const [y, m] = key.split('-').map(Number); return new Date(Date.UTC(y, m - 1, 1) - TZ); };
export const addMonths = (key, n) => { const [y, m] = key.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return d.toISOString().slice(0, 7); };
const lastMonths = (now, n) => Array.from({ length: n }, (_, i) => addMonths(monthKey(now), i - n + 1));

async function load(db) {
  const [shops, subs, pays] = await Promise.all([
    db.workspaces.find({ ...REAL_SHOP, $or: [{ brand_group: null }, { $expr: { $eq: ['$brand_group', '$_id'] } }] }, { name: 1, plan: 1, 'settings.plan_period': 1, admin_state: 1, category: 1, created_at: 1 }).lean(),
    db.subscriptions.find({ source: { $ne: 'seller' } }, { shop_id: 1, old_plan: 1, new_plan: 1, old_period: 1, new_period: 1, created_at: 1 }).sort({ created_at: 1 }).lean(),
    db.platformPayments.find({ status: { $in: ['paid', 'refunded'] } }, { shop_id: 1, purpose: 1, amount_bdt: 1, status: 1, gateway: 1, trx_id: 1, created_at: 1, updated_at: 1 }).sort({ created_at: 1 }).lean(),
  ]);
  const group = (rows, key) => { const m = new Map(); for (const r of rows) { if (!m.has(r[key])) m.set(r[key], []); m.get(r[key]).push(r); } return m; };
  return { shops, subsOf: group(subs, 'shop_id'), paysOf: group(pays, 'shop_id'), pays };
}

export function mrrModel(data, env = process.env) {
  const price = Object.fromEntries(plansFrom(env).map((p) => [p.key, p.monthly]));
  const planAt = (shop, t) => {
    const rows = data.subsOf.get(shop._id) ?? [];
    const before = rows.filter((r) => r.created_at <= t).at(-1);
    if (before) return { plan: before.new_plan, period: before.new_period ?? 'monthly' };
    if (rows.length) return { plan: rows[0].old_plan ?? 'starter', period: rows[0].old_period ?? 'monthly' };
    return { plan: shop.plan ?? 'starter', period: shop.settings?.plan_period ?? 'monthly' };
  };
  const mrrAt = (shop, t) => {
    const churned = shop.admin_state?.churned_at;
    if (churned && new Date(churned) <= t) return 0;
    // A payment refunded since still counted while it was paid.
    const pay = (data.paysOf.get(shop._id) ?? []).filter((p) => p.purpose === 'plan' && p.created_at <= t && (p.status === 'paid' || (p.updated_at && p.updated_at > t))).at(-1);
    if (!pay) return 0;
    const { plan, period } = planAt(shop, t);
    if (t - pay.created_at > (period === 'yearly' ? 380 : 45) * DAY) return 0;
    return Math.round(price[plan] ?? (period === 'yearly' ? pay.amount_bdt / 12 : pay.amount_bdt));
  };
  return { planAt, mrrAt, pricesSet: Object.values(price).some(Boolean) };
}

// Money in per shop per month: paid payments in the month they were paid, less refunds in the month they were refunded.
function revenueByMonth(pays) {
  const out = new Map();
  const add = (shop, key, n, kind) => {
    if (!out.has(shop)) out.set(shop, new Map());
    const m = out.get(shop);
    const row = m.get(key) ?? { total: 0, plan: 0, topup: 0 };
    row.total += n;
    row[kind] += n;
    m.set(key, row);
  };
  for (const p of pays) {
    const kind = p.purpose === 'plan' ? 'plan' : 'topup';
    add(p.shop_id, monthKey(p.created_at), p.amount_bdt, kind);
    if (p.status === 'refunded') add(p.shop_id, monthKey(p.updated_at ?? p.created_at), -p.amount_bdt, kind);
  }
  return out;
}

export async function revenueData(db, { month, now = new Date(), env = process.env } = {}) {
  const data = await load(db);
  const { mrrAt, planAt, pricesSet } = mrrModel(data, env);
  const months = lastMonths(now, MONTHS);
  const endOf = (key) => { const e = monthStart(addMonths(key, 1)); return e > now ? now : new Date(+e - 1); };

  // RV-01 / RV-02: movements between the end of one month and the end of the next.
  const movements = months.map((key) => {
    const startT = new Date(+monthStart(key) - 1);
    const endT = endOf(key);
    const row = { month: key, startMrr: 0, endMrr: 0, new: 0, expansion: 0, contraction: 0, churned: 0, payingStart: 0, payingEnd: 0, newShops: 0, churnedShops: 0 };
    for (const s of data.shops) {
      const a = mrrAt(s, startT);
      const b = mrrAt(s, endT);
      row.startMrr += a; row.endMrr += b;
      if (a > 0) row.payingStart += 1;
      if (b > 0) row.payingEnd += 1;
      if (!a && b) { row.new += b; row.newShops += 1; } else if (a && !b) { row.churned += a; row.churnedShops += 1; } else if (b > a) row.expansion += b - a; else if (b < a) row.contraction += a - b;
    }
    row.net = row.new + row.expansion - row.contraction - row.churned;
    row.logoChurn = pct(row.churnedShops, row.payingStart);
    row.revenueChurn = pct(row.churned + row.contraction, row.startMrr);
    return row;
  });

  // RV-02: why shops left (SHP-15 staff reason, SHP-17 the owner's own answer), shops marked churned in these months.
  const since = monthStart(months[0]);
  const left = data.shops.filter((s) => s.admin_state?.churned_at && new Date(s.admin_state.churned_at) >= since);
  const reasons = {};
  for (const s of left) {
    const r = s.admin_state.churn?.reason || s.admin_state.churn?.seller_reason || 'No reason given';
    reasons[r] = (reasons[r] ?? 0) + 1;
  }
  const markedByMonth = Object.fromEntries(months.map((k) => [k, left.filter((s) => monthKey(s.admin_state.churned_at) === k).length]));

  // RV-03: net revenue retention by signup month, against the cohort's first month with money in.
  const rev = revenueByMonth(data.pays);
  const cohorts = months.map((key) => {
    const members = data.shops.filter((s) => monthKey(s.created_at) === key);
    const sums = months.slice(months.indexOf(key)).map((m) => members.reduce((t, s) => t + (rev.get(s._id)?.get(m)?.total ?? 0), 0));
    const baseAt = sums.findIndex((x) => x > 0);
    const base = baseAt >= 0 ? sums[baseAt] : 0;
    return { month: key, shops: members.length, base: Math.round(base), baseAt, cells: sums.map((x, i) => (baseAt < 0 || i < baseAt ? null : Math.round((x / base) * 100))) };
  });

  // RV-04: revenue per active shop for one month, by plan, business type and city.
  const pick = month && /^\d{4}-\d{2}$/.test(month) && month <= monthKey(now) ? month : monthKey(now);
  const pickEnd = endOf(pick);
  const rows = await shopRows(db, now);
  const cityOf = new Map(rows.map((r) => [r.id, r.city]));
  const active = data.shops.map((s) => ({ s, mrr: mrrAt(s, pickEnd), money: rev.get(s._id)?.get(pick) ?? { total: 0, plan: 0, topup: 0 } }))
    .filter((x) => x.mrr > 0 || x.money.total > 0);
  const total = active.reduce((t, x) => t + x.money.total, 0);
  const by = (keyOf, label) => {
    const g = new Map();
    for (const x of active) { const k = keyOf(x) || 'Not set'; if (!g.has(k)) g.set(k, []); g.get(k).push(x); }
    return [...g].map(([k, xs]) => ({ key: k, label: label ? label(k) : k, shops: xs.length, arpa: Math.round(xs.reduce((t, x) => t + x.money.total, 0) / xs.length),
      mrr: xs.reduce((t, x) => t + x.mrr, 0), avgCredit: Math.round(xs.reduce((t, x) => t + x.money.topup, 0) / xs.length) })).sort((a, b) => b.shops - a.shops || b.arpa - a.arpa);
  };
  const arpa = {
    month: pick, shops: active.length, revenue: Math.round(total), value: active.length ? Math.round(total / active.length) : null,
    byPlan: by((x) => planAt(x.s, pickEnd).plan, (k) => LABEL[k] ?? k),
    byType: by((x) => x.s.category).slice(0, 10),
    byCity: by((x) => (cityOf.get(x.s._id) === 'unknown' ? '' : cityOf.get(x.s._id))).slice(0, 10),
  };

  // RV-05: free to paid by signup month.
  const starter = await db.credit.aggregate([{ $match: { type: { $in: ['trial', 'ai_reply'] } } }, { $group: { _id: '$workspace_id', t: { $addToSet: '$type' } } }]);
  const usedStarter = new Set(starter.filter((x) => x.t.includes('trial') && x.t.includes('ai_reply')).map((x) => x._id));
  const firstPaid = new Map();
  for (const p of data.pays) if (!firstPaid.has(p.shop_id)) firstPaid.set(p.shop_id, p.created_at);
  const conversion = months.map((key) => {
    const members = data.shops.filter((s) => monthKey(s.created_at) === key);
    const used = members.filter((s) => usedStarter.has(s._id));
    const paid = members.filter((s) => firstPaid.has(s._id));
    return { month: key, shops: members.length, usedStarter: used.length, paid: paid.length, paidPct: pct(paid.length, members.length),
      paidAfterStarterPct: pct(used.filter((s) => firstPaid.has(s._id)).length, used.length),
      medianDays: median(paid.map((s) => Math.max(0, (firstPaid.get(s._id) - s.created_at) / DAY))) };
  });
  const allPaid = conversion.reduce((t, c) => t + c.paid, 0);
  const allShops = conversion.reduce((t, c) => t + c.shops, 0);

  const cur = movements.at(-1);
  return {
    months, pricesSet,
    mrr: { value: cur.endMrr, start: cur.startMrr, paying: cur.payingEnd, net: cur.net },
    movements, churn: { reasons: Object.entries(reasons).map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n), markedByMonth, left: left.length },
    cohorts, arpa,
    conversion, conversionAll: { shops: allShops, paid: allPaid, pct: pct(allPaid, allShops), medianDays: median(conversion.map((c) => c.medianDays).filter((x) => x != null)) },
  };
}

// RV-06: payments and refunds in a month for accounting.
export async function revenueCsv(db, month) {
  const from = monthStart(month);
  const to = monthStart(addMonths(month, 1));
  const [paid, refunded] = await Promise.all([
    db.platformPayments.find({ status: { $in: ['paid', 'refunded'] }, created_at: { $gte: from, $lt: to } }).sort({ created_at: 1 }).lean(),
    db.platformPayments.find({ status: 'refunded', updated_at: { $gte: from, $lt: to } }).sort({ updated_at: 1 }).lean(),
  ]);
  const ids = [...new Set([...paid, ...refunded].map((p) => p._id))];
  const shopIds = [...new Set([...paid, ...refunded].map((p) => p.shop_id))];
  const [invoices, shops] = await Promise.all([
    db.invoices.find({ payment_id: { $in: ids } }, { payment_id: 1, number: 1, item: 1 }).lean(),
    db.workspaces.find({ _id: { $in: shopIds } }, { name: 1 }).lean(),
  ]);
  const inv = new Map(invoices.map((i) => [i.payment_id, i]));
  const name = new Map(shops.map((s) => [s._id, s.name]));
  const item = (p) => inv.get(p._id)?.item || (p.purpose === 'plan' ? 'Plan' : 'AI credit top-up');
  const line = (p, at, amount, refund) => [dhakaTime(at), inv.get(p._id)?.number ?? '', name.get(p.shop_id) ?? `Shop ${p.shop_id}`, item(p), p.gateway, p.trx_id ?? '', amount, refund];
  const rows = [...paid.map((p) => ({ at: p.created_at, r: line(p, p.created_at, p.amount_bdt, '') })), ...refunded.map((p) => ({ at: p.updated_at, r: line(p, p.updated_at, '', p.amount_bdt) }))]
    .sort((a, b) => a.at - b.at).map((x) => x.r);
  return { text: csv([['Date (Dhaka)', 'Invoice no', 'Shop', 'Item', 'Gateway', 'TrxID', 'Amount (BDT)', 'Refund (BDT)'], ...rows]), payments: paid.length, refunds: refunded.length };
}

export function revenueRoutes(db, { env = process.env } = {}) {
  const router = Router();
  router.get('/revenue', need('view', 'see'), async (req, res) => {
    res.json(await revenueData(db, { month: req.query.month, env }));
  });
  // Founder and Billing: the accounting export.
  router.get('/revenue/export.csv', need('refund', 'see'), async (req, res) => {
    const month = String(req.query.month ?? '');
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return res.status(400).json({ error: 'Pick a month' });
    const out = await revenueCsv(db, month);
    await record(db, req, { action: 'revenue_exported', targetType: 'export', targetId: month, summary: `Revenue CSV for ${month}: ${out.payments} payments, ${out.refunds} refunds` });
    res.type('text/csv').set('Content-Disposition', `attachment; filename="heyquicky-revenue-${month}.csv"`).send(out.text);
  });
  return router;
}
