import { Router } from 'express';
import { approveTopup, rejectTopup } from '../../../src/dashboard/credit.js';
import { cleanAnnouncement, inAudience, RELEASES } from '../../../src/dashboard/announcements.js';
import { PLAN_KEYS } from '../../../src/dashboard/plans.js';
import { BUSINESS_TYPES } from '../../../src/dashboard/settings.js';
import { shopType } from '../../../src/dashboard/featureFlags.js';
import { mergeRequests, updateRequest } from '../../../src/dashboard/requests.js';
import { FEATURE_IDS } from '../../../src/dashboard/featureCatalog.js';
import { record } from '../audit.js';
import { need } from '../permissions.js';
import { csv, dhakaTime, shopNames } from '../util.js';
import { REAL_SHOP } from '../sandbox.js';

const taka = (n) => `৳${Number(n ?? 0).toLocaleString('en-IN')}`;
export const PLANS = ['starter', 'growth', 'pro'];
const planLabel = (p) => `${p[0].toUpperCase()}${p.slice(1)}`;

// What used to sit behind ADMIN_TOKEN on heyquicky.com, now on the admin host with staff accounts.
export function portedRoutes(db, { notify = null } = {}) {
  const router = Router();

  // BC-02 (manual part): bKash / Nagad top-ups waiting for a TrxID check.
  router.get('/billing/failed', need('view', 'see'), async (_req, res) => {
    const pending = await db.credit.find({ type: 'top_up', status: 'pending' }).sort({ created_at: 1 }).limit(500).lean();
    // Gateway payments that failed in the last 7 days: nothing to approve, but the shop may need a call.
    const failed = await db.platformPayments.find({ status: 'failed', created_at: { $gte: new Date(Date.now() - 7 * 86_400_000) } }).sort({ created_at: 1 }).limit(200).lean();
    const names = await shopNames(db, [...pending.map((p) => p.workspace_id), ...failed.map((f) => f.shop_id)]);
    res.json({
      topups: pending.map((p) => ({ id: p._id, shopId: p.workspace_id, shop: names.get(p.workspace_id) ?? '', amount: p.amount, gateway: p.method, trxId: p.ref, at: p.created_at, problem: 'Waiting for TrxID check' })),
      failed: failed.map((f) => ({ id: f._id, shopId: f.shop_id, shop: names.get(f.shop_id) ?? '', amount: f.amount_bdt, gateway: f.gateway, purpose: f.purpose, trxId: f.trx_id, at: f.created_at, problem: f.failure_reason || 'Payment failed' })),
    });
  });

  // Marking a top-up paid credits the shop: Billing and Founder (the "Refund payments" row also covers payments).
  router.post('/billing/topups/:id/approve', need('refund'), async (req, res) => {
    const before = await db.credit.findOne({ _id: Number(req.params.id), type: 'top_up', status: 'pending' }).lean();
    const entry = before && await approveTopup(db, before._id, { staffId: req.staff.id });
    if (!entry) return res.status(404).json({ error: 'No pending top-up with that id' });
    const shop = (await shopNames(db, [entry.workspace_id])).get(entry.workspace_id) ?? '';
    await notify?.({ workspaceId: entry.workspace_id, event: 'credit', title: `AI credit added: ${taka(entry.amount)}`, body: `Your ${entry.method} top-up (TrxID ${entry.ref}) was approved.`, link: '/settings', ref: `topup:${entry._id}` });
    await record(db, req, { action: 'topup_approved', shopId: entry.workspace_id, shopName: shop, targetType: 'credit_entry', targetId: entry._id,
      summary: `+${taka(entry.amount)} ${entry.method} · TrxID ${entry.ref}`, before: { status: 'pending' }, after: { status: 'done', balance: entry.balance_after }, reason: req.body?.reason ?? 'TrxID checked' });
    res.json({ id: entry._id, balance: entry.balance_after });
  });

  router.post('/billing/topups/:id/reject', need('refund'), async (req, res) => {
    const entry = await rejectTopup(db, Number(req.params.id), { staffId: req.staff.id, reason: req.body?.reason ?? 'Payment not found' });
    if (!entry) return res.status(404).json({ error: 'No pending top-up with that id' });
    const shop = (await shopNames(db, [entry.workspace_id])).get(entry.workspace_id) ?? '';
    await notify?.({ workspaceId: entry.workspace_id, event: 'credit', title: 'Top-up not approved', body: `We couldn't find the ${entry.method} payment with TrxID ${entry.ref}. Check it and send it again.`, link: '/settings', ref: `topup:${entry._id}` });
    await record(db, req, { action: 'topup_rejected', shopId: entry.workspace_id, shopName: shop, targetType: 'credit_entry', targetId: entry._id,
      summary: `${taka(entry.amount)} ${entry.method} · TrxID ${entry.ref} not found`, before: { status: 'pending' }, after: { status: 'rejected' }, reason: req.body?.reason ?? 'Payment not found' });
    res.json({ id: entry._id, status: 'rejected' });
  });

  // Plan requests from the seller Plan page, and setting a shop's plan (BC-07, plan part).
  router.get('/billing/plan-requests', need('view', 'see'), async (_req, res) => {
    const list = await db.workspaces.find({ 'settings.plan_request': { $ne: null } }, { name: 1, plan: 1, 'settings.plan_request': 1 }).lean();
    res.json({ requests: list.filter((w) => w.settings?.plan_request).map((w) => ({ shopId: w._id, shop: w.name, plan: w.plan ?? 'starter', request: w.settings.plan_request })) });
  });

  // SHP-17: a pause or cancel asked for in the seller's cancel flow, once staff have handled it.
  router.post('/billing/plan-requests/:id/done', need('plan'), async (req, res) => {
    const id = Number(req.params.id);
    const shop = await db.workspaces.findById(id, { name: 1, 'settings.plan_request': 1 }).lean();
    if (!shop?.settings?.plan_request) return res.status(404).json({ error: 'No request for this shop' });
    const r = shop.settings.plan_request;
    await db.workspaces.updateOne({ _id: id }, { $unset: { 'settings.plan_request': '' } });
    await record(db, req, { action: 'plan_request_handled', shopId: id, shopName: shop.name, targetType: 'workspace', targetId: id,
      summary: `Handled: ${r.kind === 'paused' ? 'pause 1 month' : r.kind === 'cancelled' ? 'cancel plan' : `move to ${planLabel(r.plan)}`}`, before: r, after: null, reason: String(req.body?.note ?? '').slice(0, 300) });
    res.json({ ok: true });
  });

  router.post('/shops/:id/plan', need('plan'), async (req, res) => {
    const plan = String(req.body?.plan ?? '');
    if (!PLANS.includes(plan)) return res.status(400).json({ error: 'plan must be starter, growth or pro' });
    const period = req.body?.period === 'yearly' ? 'yearly' : 'monthly';
    const renews = req.body?.renewsAt ? new Date(req.body.renewsAt) : new Date(Date.now() + (period === 'yearly' ? 365 : 30) * 86_400_000);
    if (Number.isNaN(renews.getTime())) return res.status(400).json({ error: 'renewsAt must be a date' });
    const id = Number(req.params.id);
    const before = await db.workspaces.findById(id, { name: 1, plan: 1, plan_renews_at: 1, 'settings.plan_period': 1 }).lean();
    if (!before) return res.status(404).json({ error: 'No such workspace' });
    // DATA-05b: the plan and its history row change together.
    await db.transaction(async () => {
      await db.workspaces.updateOne({ _id: id }, { $set: { plan, plan_renews_at: renews, 'settings.plan_period': period }, $unset: { 'settings.plan_request': '' } });
      await db.insert(db.subscriptions, { shop_id: id, old_plan: before.plan ?? 'starter', new_plan: plan, old_period: before.settings?.plan_period ?? null, new_period: period,
        reason: String(req.body?.reason ?? '').slice(0, 300), staff_id: req.staff.id, renews_at: renews });
    });
    await notify?.({ workspaceId: id, event: 'credit', title: `You're on ${planLabel(plan)} now`, body: `Billed ${period}. Renews ${renews.toISOString().slice(0, 10)}.`, link: '/settings/plan', ref: `plan:${id}:${plan}:${renews.getTime()}` });
    await record(db, req, { action: 'plan_changed', shopId: id, shopName: before.name, targetType: 'workspace', targetId: id,
      summary: `${planLabel(before.plan ?? 'starter')} → ${planLabel(plan)} · ${period}`, before: { plan: before.plan ?? 'starter', period: before.settings?.plan_period ?? null, renewsAt: before.plan_renews_at ?? null },
      after: { plan, period, renewsAt: renews }, reason: req.body?.reason ?? '' });
    res.json({ plan, period, renewsAt: renews });
  });

  // UX-04 / AC-06: announcements shown in the seller's What's new.
  // AC-06: each added one with its audience size (live shops it reaches) and the shops that saw and clicked it.
  router.get('/announcements', need('view', 'see'), async (_req, res) => {
    const added = await db.announcements.find().sort({ date: -1 }).limit(100).lean();
    const [views, roots, couriers] = await Promise.all([
      db.announcementViews.aggregate([{ $match: { announcement_id: { $in: added.map((a) => a._id) } } },
        { $group: { _id: '$announcement_id', seen: { $addToSet: '$shop_id' }, clicked: { $addToSet: { $cond: [{ $ne: ['$clicked_at', null] }, '$shop_id', null] } } } }]),
      db.workspaces.find({ ...REAL_SHOP, $or: [{ brand_group: null }, { $expr: { $eq: ['$brand_group', '$_id'] } }], 'admin_state.suspended_at': null }, { plan: 1, category: 1 }).lean(),
      db.courierAccounts.distinct('workspace_id', { connected: true }),
    ]);
    const withCourier = new Set(couriers);
    const shops = roots.map((r) => ({ plan: r.plan ?? 'starter', type: shopType(r.category), courier: withCourier.has(r._id) }));
    const byId = new Map(views.map((v) => [v._id, v]));
    const now = new Date();
    res.json({
      added: added.map((a) => { const v = byId.get(a._id); return { ...a, scheduled: a.date > now, reach: shops.filter((s) => inAudience(a, s)).length,
        seen: v?.seen.length ?? 0, clicked: v ? v.clicked.filter((x) => x != null).length : 0 }; }),
      releases: RELEASES.map((r) => ({ id: r.id, date: r.date, title: r.title.en })),
      plans: PLAN_KEYS, types: BUSINESS_TYPES,
    });
  });
  router.post('/announcements', need('flags'), async (req, res) => {
    let a;
    try { a = cleanAnnouncement(req.body); } catch (err) { return res.status(400).json({ error: err.message }); }
    const added = await db.insert(db.announcements, { ...a, created_by: req.staff?.id ?? null });
    const later = a.date > new Date();
    await record(db, req, { action: later ? 'announcement_scheduled' : 'announcement_published', targetType: 'announcement', targetId: added.id, summary: `${later ? `Scheduled for ${a.date.toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'Published'} "${a.title?.en || a.title?.bn}"`, after: a });
    res.status(201).json(await db.announcements.findById(added.id).lean());
  });
  router.delete('/announcements/:id', need('flags'), async (req, res) => {
    const id = Number(req.params.id);
    const before = await db.announcements.findById(id).lean();
    if (!before) return res.status(404).json({ error: 'No such announcement' });
    await db.announcements.deleteOne({ _id: id });
    await db.announcementViews.deleteMany({ announcement_id: id });
    await record(db, req, { action: 'announcement_removed', targetType: 'announcement', targetId: id, summary: `Removed "${before.title?.en || before.title?.bn}"`, before });
    res.json({ ok: true });
  });

  // UX-05 / FA-04: feature requests, the most wanted first.
  router.get('/requests', need('view', 'see'), async (req, res) => {
    const where = { merged_into: null, ...(req.query.status ? { status: String(req.query.status) } : {}) };
    const rows = await db.featureRequests.find(where).lean();
    const shops = await shopNames(db, rows.flatMap((r) => r.voters ?? []));
    res.json({ requests: rows.sort((a, b) => (b.voters?.length ?? 0) - (a.voters?.length ?? 0)).map((r) => ({ ...r, votes: r.voters?.length ?? 0, shops: (r.voters ?? []).map((v) => shops.get(v) ?? v) })) });
  });
  router.patch('/requests/:id', need('flags'), async (req, res) => {
    const before = await db.featureRequests.findById(Number(req.params.id), { title: 1, status: 1 }).lean();
    try {
      const out = await updateRequest(db, req.params.id, req.body ?? {}, { notify });
      await record(db, req, { action: 'request_status', targetType: 'feature_request', targetId: req.params.id, summary: `"${before?.title ?? req.params.id}": ${before?.status ?? '?'} → ${out?.status ?? req.body?.status ?? ''}`, before: { status: before?.status }, after: { status: out?.status ?? req.body?.status } });
      res.json(out);
    } catch (err) { res.status(err.status ?? 500).json({ error: err.message }); }
  });
  // FA-04: link a request to the seller feature it is about (or none).
  router.post('/requests/:id/feature', need('flags'), async (req, res) => {
    const featureId = req.body?.featureId ? String(req.body.featureId) : null;
    if (featureId && !FEATURE_IDS.has(featureId)) return res.status(400).json({ error: 'No such seller feature' });
    const before = await db.featureRequests.findById(Number(req.params.id), { title: 1, feature_id: 1 }).lean();
    if (!before) return res.status(404).json({ error: 'No such request' });
    await db.featureRequests.updateOne({ _id: before._id }, { $set: { feature_id: featureId } });
    await record(db, req, { action: 'request_feature_linked', targetType: 'feature_request', targetId: before._id, summary: `"${before.title}" → ${featureId ?? 'no feature'}`, before: { feature: before.feature_id ?? null }, after: { feature: featureId } });
    res.json({ ok: true });
  });

  router.post('/requests/:id/merge', need('flags'), async (req, res) => {
    try {
      const out = await mergeRequests(db, req.params.id, req.body?.into);
      await record(db, req, { action: 'request_merged', targetType: 'feature_request', targetId: req.params.id, summary: `Merged request ${req.params.id} into ${req.body?.into}` });
      res.json(out);
    } catch (err) { res.status(err.status ?? 500).json({ error: err.message }); }
  });

  // Sign-up leads as a spreadsheet (until the Leads screen in Phase 1c). Founder only; logged.
  router.get('/leads.csv', need('export_leads'), async (req, res) => {
    // Do-not-contact leads never leave in an export (LD-10).
    const leads = await db.leads.find({ do_not_contact: { $ne: true } }).sort({ updated_at: -1 }).limit(20_000).lean();
    await record(db, req, { action: 'export', targetType: 'leads', summary: `Exported ${leads.length} leads` });
    const head = ['signed_up', 'name', 'shop', 'email', 'mobile', 'messages_per_day', 'team_size', 'ad_spend', 'workspace_id', 'first_seen (Asia/Dhaka)', 'last_updated (Asia/Dhaka)'];
    const rows = leads.map((l) => [l.converted_at ? 'yes' : 'no', l.name, l.business_name, l.email, l.phone,
      l.survey?.messages_per_day, l.survey?.team_size, l.survey?.ad_spend, l.workspace_id, dhakaTime(l.created_at), dhakaTime(l.updated_at)]);
    res.type('text/csv').set('Content-Disposition', 'attachment; filename="heyquicky-leads.csv"').send(csv([head, ...rows]));
  });

  return router;
}
