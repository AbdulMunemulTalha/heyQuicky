import { Router } from 'express';
import { addCredit } from '../../../src/dashboard/credit.js';
import { record, maskIp } from '../audit.js';
import { level, need } from '../permissions.js';
import { listShops, shopOverview } from '../shops.js';
import { dayKey, healthTrend, perDay, rollupsFrom } from '../rollups.js';
import { dhakaDayStart } from '../../../src/dashboard/util.js';

const taka = (n) => `৳${Number(n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const DAY = 86_400_000;
const DAY_KEY = { $dateToString: { format: '%Y-%m-%d', date: '$created_at', timezone: 'Asia/Dhaka' } };

// Shop detail › AI: replies and AI cost per Dhaka day since `since`, as [{ _id: day, n, cost }]. Finished days come
// from the rollups when they reach back that far; today (or everything, without rollups) is read live.
async function aiByDay(db, ids, since) {
  const now = new Date();
  const fromDay = dayKey(since);
  const covered = await rollupsFrom(db, { now });
  if (!covered || covered > fromDay) {
    return db.aiReplies.aggregate([{ $match: { workspace_id: { $in: ids }, created_at: { $gte: since } } },
      { $group: { _id: DAY_KEY, n: { $sum: 1 }, cost: { $sum: { $ifNull: ['$cost_bdt', 0] } } } }, { $sort: { _id: 1 } }]);
  }
  const [days, today] = await Promise.all([
    perDay(db, { fromDay, fields: ['ai_replies', 'ai_cost'], ids, now }),
    db.aiReplies.aggregate([{ $match: { workspace_id: { $in: ids }, created_at: { $gte: dhakaDayStart(now) } } },
      { $group: { _id: DAY_KEY, n: { $sum: 1 }, cost: { $sum: { $ifNull: ['$cost_bdt', 0] } } } }]),
  ]);
  return [...[...days.values()].filter((d) => d.ai_replies > 0).map((d) => ({ _id: d._id, n: d.ai_replies, cost: d.ai_cost })), ...today].sort((a, b) => a._id.localeCompare(b._id));
}
// "Limit" in the Staff & roles frame: up to ৳1,000 without a second approval.
export const CREDIT_LIMIT = 1000;
export const GRANT_REASONS = ['Compensation for downtime', 'Goodwill', 'Trial extension', 'Promotion', 'Correction'];
const PAUSE_WHAT = ['ai', 'broadcasts', 'both'];

const idOf = (req) => {
  const n = Number(req.params.id);
  return Number.isSafeInteger(n) ? n : null;
};

// Shops, Shop detail and the actions on a shop (SHP-01 to SHP-14, BC-06, AC-02).
export function shopRoutes(db, { notify = null } = {}) {
  const router = Router();

  async function mainShop(req, res) {
    const id = idOf(req);
    const shop = id == null ? null : await db.workspaces.findById(id).lean();
    if (!shop || shop.brand_group) { res.status(404).json({ error: 'No such shop' }); return null; }
    return shop;
  }
  // The shop and its brands; SHP-04's ?brand= narrows it to one of them.
  const brandIds = async (id, brand) => {
    const all = (await db.workspaces.find({ $or: [{ _id: id }, { brand_group: id }] }, { _id: 1 }).lean()).map((w) => w._id);
    const one = Number(brand);
    return brand != null && brand !== '' && all.includes(one) ? [one] : all;
  };

  router.get('/shops', need('view', 'see'), async (req, res) => {
    res.json(await listShops(db, req.query));
  });

  router.get('/shops/:id', need('view', 'see'), async (req, res) => {
    const data = await shopOverview(db, idOf(req));
    if (!data) return res.status(404).json({ error: 'No such shop' });
    const notes = await db.adminNotes.find({ shop_id: data.shop.id }).sort({ pinned: -1, created_at: -1 }).limit(50).lean();
    const staff = new Map((await db.adminUsers.find({ _id: { $in: notes.map((n) => n.staff_id) } }, { name: 1 }).lean()).map((s) => [s._id, s.name]));
    res.json({ ...data, healthTrend: await healthTrend(db, data.shop.id), notes: notes.map((n) => ({ id: n._id, text: n.text, pinned: n.pinned, by: staff.get(n.staff_id) ?? '', at: n.created_at })) });
  });

  // SHP-05: the team and where they're logged in.
  router.get('/shops/:id/team', need('view', 'see'), async (req, res) => {
    const shop = await mainShop(req, res);
    if (!shop) return;
    const users = await db.users.find({ workspace_id: shop._id }, { name: 1, email: 1, phone: 1, role: 1, is_active: 1, is_online: 1, created_at: 1 }).sort({ _id: 1 }).lean();
    const sessions = await db.sessions.find({ user_id: { $in: users.map((u) => u._id) }, expires_at: { $gt: new Date() } }, { user_id: 1, device: 1, location: 1, last_seen: 1 }).sort({ last_seen: -1 }).lean();
    res.json({ team: users.map((u) => {
      const mine = sessions.filter((s) => s.user_id === u._id);
      return { id: u._id, name: u.name, email: u.email, phone: u.phone ?? '', role: u.role, active: u.is_active !== false, online: Boolean(u.is_online),
        lastSeen: mine[0]?.last_seen ?? null, sessions: mine.slice(0, 5).map((s) => ({ device: s.device || 'Browser', location: s.location || '', lastSeen: s.last_seen })) };
    }) });
  });

  // SHP-06: pages and numbers, with their latest connection events.
  router.get('/shops/:id/channels', need('view', 'see'), async (req, res) => {
    const shop = await mainShop(req, res);
    if (!shop) return;
    const ids = await brandIds(shop._id, req.query.brand);
    const [channels, events] = await Promise.all([
      db.channels.find({ workspace_id: { $in: ids } }, { workspace_id: 1, platform: 1, name: 1, external_id: 1, needs_reconnect: 1, ai_enabled: 1, created_at: 1 }).sort({ _id: 1 }).lean(),
      db.connectionEvents.find({ shop_id: shop._id, ...(req.query.brand ? { brand_id: { $in: ids } } : {}) }).sort({ created_at: -1, _id: -1 }).limit(50).lean(),
    ]);
    res.json({
      channels: channels.map((c) => ({ id: c._id, brandId: c.workspace_id, platform: c.platform, name: c.name, externalId: c.external_id, broken: Boolean(c.needs_reconnect), aiOn: c.ai_enabled !== false, connectedAt: c.created_at })),
      events: events.map((e) => ({ id: e._id, kind: e.kind, externalId: e.external_id, status: e.status, event: e.event, errorCode: e.error_code, error: e.error_message, at: e.created_at })),
    });
  });

  // SHP-07: credit, plan, ledger and payments.
  router.get('/shops/:id/billing', need('view', 'see'), async (req, res) => {
    const shop = await mainShop(req, res);
    if (!shop) return;
    const [ledger, payments, usage7, grants] = await Promise.all([
      db.credit.find({ workspace_id: shop._id }).sort({ created_at: -1, _id: -1 }).limit(100).lean(),
      db.platformPayments.find({ shop_id: shop._id }).sort({ created_at: -1 }).limit(50).lean(),
      db.credit.aggregate([{ $match: { workspace_id: shop._id, type: 'ai_reply', created_at: { $gte: new Date(Date.now() - 7 * DAY) } } }, { $group: { _id: null, n: { $sum: { $abs: '$amount' } } } }]),
      db.grantApprovals.find({ shop_id: shop._id, status: 'pending' }).sort({ created_at: -1 }).lean(),
    ]);
    const perDay = (usage7[0]?.n ?? 0) / 7;
    res.json({
      credit: { balance: shop.credit_balance ?? 0, perDay: Math.round(perDay * 100) / 100, daysLeft: perDay > 0 ? Math.floor((shop.credit_balance ?? 0) / perDay) : null, perMonth: Math.round(perDay * 30) },
      plan: { plan: shop.plan ?? 'starter', period: shop.settings?.plan_period ?? 'monthly', renewsAt: shop.plan_renews_at, request: shop.settings?.plan_request ?? null },
      ledger: ledger.map((e) => ({ id: e._id, type: e.type, reason: e.reason, amount: e.amount, balance: e.balance_after, status: e.status, method: e.method, ref: e.ref, note: e.note, staffId: e.staff_id, at: e.created_at })),
      payments: payments.map((p) => ({ id: p._id, gateway: p.gateway, purpose: p.purpose, amount: p.amount_bdt, status: p.status, trxId: p.trx_id, reason: p.failure_reason, at: p.created_at })),
      pendingGrants: grants.map((g) => ({ id: g._id, amount: g.amount, reason: g.reason, at: g.created_at })),
      churn: { at: shop.admin_state?.churned_at ?? null, reason: shop.admin_state?.churn?.reason ?? null, note: shop.admin_state?.churn?.note ?? '', by: shop.admin_state?.churn?.by ?? '', sellerReason: shop.admin_state?.churn?.seller_reason ?? null },
    });
  });

  // SHP-08: AI use, cost and quality for the last 30 days.
  router.get('/shops/:id/ai', need('view', 'see'), async (req, res) => {
    const shop = await mainShop(req, res);
    if (!shop) return;
    const ids = await brandIds(shop._id, req.query.brand);
    const since = new Date(Date.now() - 30 * DAY);
    const [byOutcome, byDay, versions, unanswered, recent] = await Promise.all([
      db.aiReplies.aggregate([{ $match: { workspace_id: { $in: ids }, created_at: { $gte: since } } }, { $group: { _id: '$outcome', n: { $sum: 1 }, cost: { $sum: { $ifNull: ['$cost_bdt', 0] } }, charged: { $sum: { $ifNull: ['$credit_charged', 0] } } } }]),
      aiByDay(db, ids, since),
      db.aiVersions.find({ workspace_id: { $in: ids } }, { workspace_id: 1, number: 1, summary: 1, by_name: 1, source: 1, created_at: 1 }).sort({ created_at: -1 }).limit(10).lean(),
      db.unanswered.find({ workspace_id: { $in: ids }, status: 'open' }, { question: 1, count: 1, last_asked_at: 1 }).sort({ count: -1 }).limit(20).lean(),
      db.aiReplies.find({ workspace_id: { $in: ids }, outcome: { $in: ['failed', 'blocked'] } }, { outcome: 1, error: 1, guardrail_type: 1, provider: 1, created_at: 1 }).sort({ created_at: -1 }).limit(10).lean(),
    ]);
    const total = byOutcome.reduce((s, o) => s + o.n, 0);
    res.json({
      mode: shop.ai_mode, version: shop.ai_version ?? 0, total,
      outcomes: Object.fromEntries(byOutcome.map((o) => [o._id ?? 'unknown', o.n])),
      cost: Math.round(byOutcome.reduce((s, o) => s + o.cost, 0) * 100) / 100, charged: Math.round(byOutcome.reduce((s, o) => s + o.charged, 0) * 100) / 100,
      byDay: byDay.map((d) => ({ day: d._id, replies: d.n, cost: Math.round(d.cost * 100) / 100 })),
      versions: versions.map((v) => ({ number: v.number, brandId: v.workspace_id, summary: v.summary, by: v.by_name, source: v.source, at: v.created_at })),
      unanswered: unanswered.map((u) => ({ id: u._id, question: u.question, count: u.count, at: u.last_asked_at })),
      problems: recent.map((r) => ({ id: r._id, outcome: r.outcome, error: r.error || r.guardrail_type || '', provider: r.provider, at: r.created_at })),
    });
  });

  // Admin log tab: every staff action on this shop.
  router.get('/shops/:id/log', need('view', 'see'), async (req, res) => {
    const shop = await mainShop(req, res);
    if (!shop) return;
    const rows = await db.adminActions.find({ shop_id: shop._id }).sort({ created_at: -1, _id: -1 }).limit(100).lean();
    res.json({ actions: rows.map((a) => ({ id: a._id, staff: a.staff_name, action: a.action, summary: a.summary, reason: a.reason, ip: maskIp(a.ip), at: a.created_at })) });
  });

  // SHP-11: staff-only notes.
  router.post('/shops/:id/notes', need('view'), async (req, res) => {
    const shop = await mainShop(req, res);
    if (!shop) return;
    const text = String(req.body?.text ?? '').trim();
    if (!text) return res.status(400).json({ error: 'Write a note first' });
    if (text.length > 2000) return res.status(400).json({ error: 'Notes can be 2,000 characters at most' });
    const note = await db.insert(db.adminNotes, { shop_id: shop._id, staff_id: req.staff.id, text, pinned: Boolean(req.body?.pinned) });
    await record(db, req, { action: 'note_added', shopId: shop._id, shopName: shop.name, targetType: 'admin_note', targetId: note.id, summary: text.slice(0, 120) });
    res.status(201).json({ id: note.id, text, pinned: note.pinned, by: req.staff.name, at: note.created_at });
  });

  // BC-06: add or remove credit. Over the staff member's limit, it waits for a second person.
  router.post('/shops/:id/credit', need('credit'), async (req, res) => {
    const shop = await mainShop(req, res);
    if (!shop) return;
    const mode = req.body?.mode === 'remove' ? 'remove' : 'add';
    const amount = Math.round(Number(req.body?.amount) * 100) / 100;
    const reason = String(req.body?.reason ?? '').trim();
    const note = String(req.body?.note ?? '').trim().slice(0, 300);
    if (!(amount > 0) || amount > 100_000) return res.status(400).json({ error: 'Amount must be between ৳1 and ৳1,00,000' });
    if (!GRANT_REASONS.includes(reason)) return res.status(400).json({ error: 'Choose a reason' });
    if (mode === 'remove' && amount > (shop.credit_balance ?? 0)) return res.status(400).json({ error: `The shop has only ${taka(shop.credit_balance)}` });
    if (mode === 'add' && level(req.staff.role, 'credit') === 'limit' && amount > CREDIT_LIMIT) {
      const pending = await db.insert(db.grantApprovals, { shop_id: shop._id, amount, reason, note, requested_by: req.staff.id });
      await record(db, req, { action: 'credit_requested', shopId: shop._id, shopName: shop.name, targetType: 'grant_approval', targetId: pending.id,
        summary: `+${taka(amount)} · waiting for approval`, after: { status: 'pending', amount }, reason: [reason, note].filter(Boolean).join(': ') });
      return res.status(202).json({ status: 'pending', approvalId: pending.id, message: `Grants over ${taka(CREDIT_LIMIT)} need a second staff member to approve.` });
    }
    const entry = await grant(req, shop, mode === 'add' ? amount : -amount, reason, note);
    res.status(201).json({ status: 'done', id: entry.id, balance: entry.balance_after });
  });

  async function grant(req, shop, signed, reason, note, { approvalId = null, requestedBy = null } = {}) {
    const entry = await addCredit(db, shop._id, signed, { type: signed > 0 ? 'grant' : 'adjust', staffId: req.staff.id, note: [reason, note].filter(Boolean).join(': '),
      referenceType: approvalId ? 'grant_approval' : 'admin_action', referenceId: approvalId });
    await record(db, req, { action: signed > 0 ? 'credit_granted' : 'credit_removed', shopId: shop._id, shopName: shop.name, targetType: 'credit_entry', targetId: entry.id,
      summary: `${signed > 0 ? '+' : '-'}${taka(Math.abs(signed))} · ${taka(entry.balance_after - signed)} → ${taka(entry.balance_after)}${requestedBy ? ` · asked by ${requestedBy}` : ''}`,
      before: { balance: entry.balance_after - signed }, after: { balance: entry.balance_after }, reason: [reason, note].filter(Boolean).join(': ') });
    if (signed > 0) await notify?.({ workspaceId: shop._id, event: 'credit', title: `HeyQuicky added ${taka(signed)} AI credit`, body: reason === 'Correction' ? 'A correction to your credit.' : `${reason}.`, link: '/settings/plan', ref: `grant:${entry.id}` });
    return entry;
  }

  // Grants waiting for a second person.
  router.get('/billing/grants', need('view', 'see'), async (_req, res) => {
    const list = await db.grantApprovals.find({ status: 'pending' }).sort({ created_at: 1 }).limit(200).lean();
    const [shops, staff] = await Promise.all([
      db.workspaces.find({ _id: { $in: list.map((g) => g.shop_id) } }, { name: 1, credit_balance: 1 }).lean(),
      db.adminUsers.find({ _id: { $in: list.map((g) => g.requested_by) } }, { name: 1 }).lean(),
    ]);
    const s = new Map(shops.map((x) => [x._id, x]));
    const p = new Map(staff.map((x) => [x._id, x.name]));
    res.json({ grants: list.map((g) => ({ id: g._id, shopId: g.shop_id, shop: s.get(g.shop_id)?.name ?? '', balance: s.get(g.shop_id)?.credit_balance ?? 0, amount: g.amount, reason: g.reason, note: g.note, requestedBy: p.get(g.requested_by) ?? '', requestedById: g.requested_by, at: g.created_at })) });
  });

  router.post('/billing/grants/:id/:decision', need('credit'), async (req, res) => {
    const decision = req.params.decision;
    if (!['approve', 'reject'].includes(decision)) return res.status(404).json({ error: 'Not found' });
    const pending = await db.grantApprovals.findOne({ _id: Number(req.params.id), status: 'pending' }).lean();
    if (!pending) return res.status(404).json({ error: 'No pending grant with that id' });
    if (pending.requested_by === req.staff.id) return res.status(403).json({ error: 'A second staff member has to approve this' });
    // Claim it first, so two people approving at once can't both grant.
    const claimed = await db.grantApprovals.findOneAndUpdate({ _id: pending._id, status: 'pending' },
      { $set: { status: decision === 'approve' ? 'approved' : 'rejected', decided_by: req.staff.id, decided_at: new Date() } }, { new: true, lean: true });
    if (!claimed) return res.status(409).json({ error: 'Someone else already decided this' });
    const shop = await db.workspaces.findById(pending.shop_id).lean();
    const asker = (await db.adminUsers.findById(pending.requested_by, { name: 1 }).lean())?.name ?? '';
    if (decision === 'reject') {
      await record(db, req, { action: 'credit_rejected', shopId: shop?._id, shopName: shop?.name ?? '', targetType: 'grant_approval', targetId: pending._id,
        summary: `+${taka(pending.amount)} not approved · asked by ${asker}`, before: { status: 'pending' }, after: { status: 'rejected' }, reason: String(req.body?.reason ?? '') });
      return res.json({ status: 'rejected' });
    }
    const entry = await grant(req, shop, pending.amount, pending.reason, pending.note, { approvalId: pending._id, requestedBy: asker });
    await db.grantApprovals.updateOne({ _id: pending._id }, { $set: { credit_entry_id: entry.id } });
    res.json({ status: 'approved', balance: entry.balance_after });
  });

  // AC-02: pause the AI and/or broadcasts, for some hours or until resumed.
  router.post('/shops/:id/pause', need('pause'), async (req, res) => {
    const shop = await mainShop(req, res);
    if (!shop) return;
    const what = PAUSE_WHAT.includes(req.body?.what) ? req.body.what : 'ai';
    const hours = req.body?.hours == null || req.body.hours === '' ? null : Number(req.body.hours);
    if (hours !== null && !(hours > 0 && hours <= 24 * 30)) return res.status(400).json({ error: 'Pause for 1 hour to 30 days, or until resumed' });
    const reason = String(req.body?.reason ?? '').trim();
    if (!reason) return res.status(400).json({ error: 'Write why, the shop sees it' });
    const until = hours ? new Date(Date.now() + hours * 3_600_000) : new Date('9999-12-31T00:00:00Z');
    const before = shop.admin_state ?? {};
    const set = { ...before, pause_reason: reason.slice(0, 300), by_staff_id: req.staff.id };
    if (what !== 'broadcasts') set.ai_paused_until = until;
    if (what !== 'ai') set.broadcasts_paused_until = until;
    await db.workspaces.updateOne({ _id: shop._id }, { $set: { admin_state: set } });
    const label = what === 'both' ? 'AI and broadcasts' : what === 'ai' ? 'AI' : 'Broadcasts';
    await notify?.({ workspaceId: shop._id, event: 'handoff', title: `HeyQuicky paused ${label === 'AI' ? 'the AI' : label.toLowerCase()}`, body: reason, link: '/', ref: `pause:${shop._id}:${Date.now()}` });
    await record(db, req, { action: 'paused', shopId: shop._id, shopName: shop.name, targetType: 'workspace', targetId: shop._id,
      summary: `${label} on → paused${hours ? ` for ${hours}h` : ' until resumed'}`, before, after: set, reason });
    res.json({ adminState: set });
  });

  router.post('/shops/:id/resume', need('pause'), async (req, res) => {
    const shop = await mainShop(req, res);
    if (!shop) return;
    const before = shop.admin_state ?? {};
    const set = { ...before, ai_paused_until: null, broadcasts_paused_until: null, pause_reason: null };
    await db.workspaces.updateOne({ _id: shop._id }, { $set: { admin_state: set } });
    await notify?.({ workspaceId: shop._id, event: 'handoff', title: 'HeyQuicky turned your AI back on', body: 'Replies and broadcasts work as before.', link: '/', ref: `resume:${shop._id}:${Date.now()}` });
    await record(db, req, { action: 'resumed', shopId: shop._id, shopName: shop.name, targetType: 'workspace', targetId: shop._id, summary: 'Paused → resumed', before, after: set, reason: String(req.body?.reason ?? '') });
    res.json({ adminState: set });
  });

  // SHP-14 / AC-02: suspend a shop (AI and broadcasts stop, the shop sees why) or make it active again. Founder only.
  router.post('/shops/:id/status', need('suspend'), async (req, res) => {
    const shop = await mainShop(req, res);
    if (!shop) return;
    const status = req.body?.status;
    if (!['suspended', 'active'].includes(status)) return res.status(400).json({ error: 'status must be suspended or active' });
    const reason = String(req.body?.reason ?? '').trim();
    if (!reason) return res.status(400).json({ error: 'Write why' });
    const before = shop.admin_state ?? {};
    const set = status === 'suspended'
      ? { ...before, suspended_at: new Date(), suspend_reason: reason.slice(0, 300), by_staff_id: req.staff.id }
      : { ...before, suspended_at: null, suspend_reason: null };
    await db.workspaces.updateOne({ _id: shop._id }, { $set: { admin_state: set } });
    await notify?.({ workspaceId: shop._id, event: 'handoff', title: status === 'suspended' ? 'Your shop is suspended' : 'Your shop is active again', body: status === 'suspended' ? reason : 'The AI and broadcasts work again.', link: '/', ref: `status:${shop._id}:${Date.now()}` });
    await record(db, req, { action: status === 'suspended' ? 'suspended' : 'unsuspended', shopId: shop._id, shopName: shop.name, targetType: 'workspace', targetId: shop._id,
      summary: status === 'suspended' ? 'Active → suspended' : 'Suspended → active', before, after: set, reason });
    res.json({ adminState: set });
  });

  return router;
}

