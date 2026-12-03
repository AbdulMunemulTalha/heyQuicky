import { Router } from 'express';
import { InboxError } from '../../inbox.js';
import { need } from '../../dashboard/permissions.js';
import { audit, dhakaMonthStart } from '../../dashboard/util.js';
import { averageReplyCost, TOPUP_MIN, TOPUP_MAX } from '../../dashboard/credit.js';
import { teamId } from '../../dashboard/brands.js';
import { PLAN_KEYS, plansFrom } from '../../dashboard/plans.js';
import { pricingNow } from '../../dashboard/platformConfig.js';
import { openTicket } from '../../dashboard/support.js';

// SHP-17: why a seller wants to leave, and what they chose instead.
export const LEAVE_REASONS = ['too_expensive', 'not_using', 'ai_mistakes', 'missing_feature', 'closing_shop', 'other'];
export const LEAVE_OUTCOMES = ['paused', 'downgraded', 'call', 'cancelled'];

// Phase 2 · Plan & upgrade, top up (BIL-01/04/05), frame "Plan & upgrade, top up".
export function planRoutes(db, config, { auth, adapters }) {
  const router = Router();
  const billing = need(db, 'billing');

  router.get('/settings/plan', auth, billing, async (req, res) => {
    // Plans, credit and usage belong to the main shop and cover every brand.
    const root = req.user.team_id ?? await teamId(db, req.user.workspace_id);
    const ws = await db.workspaces.findById(root).lean();
    const ids = (await db.workspaces.find({ $or: [{ _id: root }, { brand_group: root }] }, { _id: 1 }).lean()).map((w) => w._id);
    const month = dhakaMonthStart();
    const since = new Date(Date.now() - 30 * 86_400_000);
    const [used, spend, aiSales, avg, pricing] = await Promise.all([
      db.aiReplies.countDocuments({ workspace_id: { $in: ids }, kind: { $in: ['reply', 'comment', 'followup'] }, created_at: { $gte: month } }),
      db.aiReplies.aggregate([{ $match: { workspace_id: { $in: ids }, created_at: { $gte: since } } }, { $group: { _id: null, cost: { $sum: '$cost' }, saved: { $sum: '$saved' } } }]),
      db.orders.aggregate([{ $match: { workspace_id: { $in: ids }, source: 'ai', draft: { $ne: true }, status: { $nin: ['cancelled', 'returned'] }, created_at: { $gte: since } } },
        { $group: { _id: null, sales: { $sum: { $subtract: [{ $add: ['$subtotal', '$delivery_charge'] }, '$discount'] } } } }]),
      averageReplyCost(db, req.user.workspace_id),
      pricingNow(db),
    ]);
    const plans = plansFrom();
    const current = PLAN_KEYS.includes(ws.plan) ? ws.plan : 'starter';
    const cost = spend[0]?.cost ?? 0;
    const sales = aiSales[0]?.sales ?? 0;
    res.json({
      current, renewsAt: ws.plan_renews_at, period: ws.settings?.plan_period ?? 'monthly',
      usage: { used, included: plans.find((p) => p.key === current)?.replies ?? null },
      plans, request: ws.settings?.plan_request ?? null,
      credit: ws.credit_balance ?? 0,
      topup: { amounts: pricing.packs.map((p) => ({ amount: p.amount, bonus_pct: p.bonus_pct ?? 0, replies: (pricing.prices ? Number(pricing.prices.text) : avg) > 0 ? Math.floor((p.amount * (1 + (p.bonus_pct ?? 0) / 100)) / (pricing.prices ? Number(pricing.prices.text) : avg)) : null })),
        prices: pricing.prices, min: TOPUP_MIN, max: TOPUP_MAX,
        methods: { bkash: config.topup?.bkash || null, nagad: config.topup?.nagad || null, card: false } },
      pays: { sales, cost: Math.round(cost * 100) / 100, perTaka: cost > 0 ? Math.round(sales / cost) : null, cacheSaved: Math.round((spend[0]?.saved ?? 0) * 100) / 100 },
    });
  });

  // "Upgrade to …": until there's an online subscription payment, the HeyQuicky team is asked by email and sets the plan.
  router.post('/settings/plan/request', auth, billing, async (req, res) => {
    const plan = String(req.body?.plan ?? '');
    const period = req.body?.period === 'yearly' ? 'yearly' : 'monthly';
    if (!PLAN_KEYS.includes(plan)) throw new InboxError(400, 'Pick a plan');
    const root = req.user.team_id ?? await teamId(db, req.user.workspace_id);
    const ws = await db.workspaces.findById(root, { name: 1, plan: 1, settings: 1 }).lean();
    if ((ws.plan ?? 'starter') === plan) throw new InboxError(409, 'You are already on this plan');
    const prev = ws.settings?.plan_request;
    if (prev?.plan === plan && Date.now() - new Date(prev.at) < 24 * 3_600_000) throw new InboxError(429, 'We already have this request, we\'ll contact you soon');
    await db.workspaces.updateOne({ _id: root }, { $set: { 'settings.plan_request': { plan, period, at: new Date(), by: req.user.name } } });
    const to = config.legal?.supportEmail;
    if (to && adapters?.email) await adapters.email.send({ to, subject: `Plan request: ${ws.name} → ${plan} (${period})`, text: `${req.user.name} (${req.user.email}) asked to move ${ws.name} (workspace ${root}) from ${ws.plan ?? 'starter'} to ${plan}, billed ${period}.` });
    await audit(db, req.user, `Asked to upgrade to ${plan} (${period})`, { where: 'Plan' });
    res.json({ ok: true });
  });

  // SHP-17: "Change or cancel plan". Pause a month, move to a smaller plan, talk to us, or cancel. Each choice is
  // saved for the HeyQuicky team (plan request, or a ticket for "talk to us"); staff make the change.
  router.post('/settings/plan/leave', auth, billing, async (req, res) => {
    const reason = String(req.body?.reason ?? '');
    const outcome = String(req.body?.outcome ?? '');
    if (!LEAVE_REASONS.includes(reason)) throw new InboxError(400, 'Pick a reason');
    if (!LEAVE_OUTCOMES.includes(outcome)) throw new InboxError(400, 'Pick what you want to do');
    const note = String(req.body?.note ?? '').trim().slice(0, 500);
    const root = req.user.team_id ?? await teamId(db, req.user.workspace_id);
    const ws = await db.workspaces.findById(root, { name: 1, plan: 1, settings: 1, admin_state: 1 }).lean();
    const current = PLAN_KEYS.includes(ws.plan) ? ws.plan : 'starter';
    const period = ws.settings?.plan_period ?? 'monthly';
    let target = current;
    if (outcome === 'downgraded') {
      target = String(req.body?.plan ?? '');
      if (!PLAN_KEYS.includes(target) || PLAN_KEYS.indexOf(target) >= PLAN_KEYS.indexOf(current)) throw new InboxError(400, 'Pick a smaller plan');
    }
    if (outcome === 'cancelled') target = 'cancelled';
    const label = { paused: 'Pause for 1 month', downgraded: `Move to ${target}`, call: 'Talk to us first', cancelled: 'Cancel plan' }[outcome];
    if (outcome === 'call') {
      await openTicket(db, { workspaceId: root, userId: req.user._id, channel: 'cancel_flow', subject: `Thinking of cancelling (${reason.replace(/_/g, ' ')})`,
        text: note || 'Please talk to me before I cancel.', phone: req.user.phone ?? '', path: '/settings/plan', by: req.user.name });
    } else {
      await db.workspaces.updateOne({ _id: root }, { $set: { 'settings.plan_request': { plan: outcome === 'downgraded' ? target : current, period, kind: outcome, reason, note, at: new Date(), by: req.user.name } } });
    }
    if (outcome === 'cancelled') {
      const state = ws.admin_state ?? {};
      await db.workspaces.updateOne({ _id: root }, { $set: { admin_state: { ...state, churn: { ...(state.churn ?? {}), seller_reason: reason } } } });
    }
    await db.insert(db.subscriptions, { shop_id: root, old_plan: current, new_plan: target, old_period: period, new_period: period, source: 'seller', outcome,
      cancel_reason: reason, note, reason: label });
    const to = config.legal?.supportEmail;
    if (to && adapters?.email) await adapters.email.send({ to, subject: `${label}: ${ws.name}`, text: `${req.user.name} (${req.user.email}) at ${ws.name} (workspace ${root}) chose "${label}".
Reason: ${reason}

${note}` }).catch(() => {});
    await audit(db, req.user, label, { where: 'Plan' });
    res.json({ ok: true, outcome });
  });

  return router;
}
