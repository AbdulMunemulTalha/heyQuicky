import { Router } from 'express';
import { need } from '../permissions.js';
import { record } from '../audit.js';
import { waLink } from './funnel.js';

// Support (SUP-01, SUP-03, SUP-04, SUP-05): help requests from shops, assisted setup calls and the errors sellers hit.
const MIN = 60_000;
const DAY = 86_400_000;

// ONB-12: one catalog import as the admin console shows it. brand is the page the products went into, when it isn't
// the main shop.
const importRow = (j, shops) => ({
  id: j._id, shopId: j.shop_id, shop: shops.get(j.shop_id)?.name ?? (j.shop_id != null ? `Shop ${j.shop_id}` : ''),
  brand: j.brand_id != null && j.brand_id !== j.shop_id ? shops.get(j.brand_id)?.name ?? `Brand ${j.brand_id}` : '',
  source: j.source, sourceName: j.source_name, status: j.status, total: j.rows_total, imported: j.rows_imported, skipped: j.rows_skipped,
  error: j.error, failedRows: (j.failed_rows ?? []).map((r) => ({ row: r.row, reason: r.reason })), at: j.created_at,
});
const clean = (s, n = 2000) => String(s ?? '').trim().slice(0, n);
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
export const SETUP_STATUSES = ['new', 'call_booked', 'done'];

export function supportRoutes(db, { notify = null, config = {} } = {}) {
  const router = Router();
  const appUrl = (config.publicUrl || '').replace(/\/$/, '');
  const shopsById = async (ids) => new Map((await db.workspaces.find({ _id: { $in: [...new Set(ids)] } }, { name: 1, plan: 1, credit_balance: 1 }).lean()).map((w) => [w._id, w]));
  // Minutes the seller has been waiting: since their last message when it is the newest one.
  const waiting = (t, now) => {
    const last = (t.messages ?? []).filter((m) => m.from !== 'note').at(-1);
    return t.status === 'open' && last?.from === 'seller' ? Math.round((now - new Date(last.at)) / MIN) : null;
  };
  const row = (t, shop, now) => {
    const last = (t.messages ?? []).filter((m) => m.from !== 'note').at(-1);
    return { id: t._id, number: t.number, shopId: t.shop_id, shop: shop?.name ?? `Shop ${t.shop_id}`, plan: shop?.plan ?? 'starter', subject: t.subject, channel: t.channel, status: t.status,
      assigneeId: t.assignee_id, assignee: t.assignee_name || '', waitingMin: waiting(t, now), lastActivity: t.last_activity_at ?? t.created_at, createdAt: t.created_at,
      preview: last?.text?.slice(0, 140) ?? '', errors: (t.error_ids ?? []).length };
  };

  // SUP-01: the queue. Open, mine or solved, with the open count, first response and time to resolve.
  router.get('/support/tickets', need('view', 'see'), async (req, res) => {
    const now = new Date();
    const view = ['mine', 'solved'].includes(req.query.view) ? req.query.view : 'open';
    const where = view === 'solved' ? { status: 'solved' } : { status: 'open', ...(view === 'mine' ? { assignee_id: req.staff.id } : {}) };
    const q = clean(req.query.q, 80);
    if (q) {
      const n = Number(q.replace(/^#/, ''));
      const shops = await db.workspaces.find({ name: new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') }, { _id: 1 }).limit(50).lean();
      where.$or = [{ shop_id: { $in: shops.map((s) => s._id) } }, { subject: new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') }, ...(Number.isInteger(n) ? [{ number: n }] : [])];
    }
    const list = await db.supportTickets.find(where).sort(view === 'solved' ? { solved_at: -1 } : { last_activity_at: 1 }).limit(200).lean();
    const since = new Date(now - 30 * DAY);
    const [openCount, mineCount, recent, solvedRecent] = await Promise.all([
      db.supportTickets.countDocuments({ status: 'open' }),
      db.supportTickets.countDocuments({ status: 'open', assignee_id: req.staff.id }),
      db.supportTickets.find({ created_at: { $gte: since }, first_response_at: { $ne: null } }, { created_at: 1, first_response_at: 1 }).lean(),
      db.supportTickets.find({ solved_at: { $gte: since } }, { created_at: 1, solved_at: 1 }).lean(),
    ]);
    const shops = await shopsById(list.map((t) => t.shop_id));
    const rows = list.map((t) => row(t, shops.get(t.shop_id), now));
    // Longest waiting first in the open views.
    if (view !== 'solved') rows.sort((a, b) => (b.waitingMin ?? -1) - (a.waitingMin ?? -1));
    const first = median(recent.map((t) => (t.first_response_at - t.created_at) / MIN));
    const resolve = median(solvedRecent.map((t) => (t.solved_at - t.created_at) / 3_600_000));
    res.json({ view, tickets: rows, kpis: { open: openCount, mine: mineCount, firstResponseMin: first == null ? null : Math.round(first), resolveHours: resolve == null ? null : Math.round(resolve * 10) / 10,
      waitingOver1h: rows.filter((r) => r.waitingMin != null && r.waitingMin >= 60).length } });
  });

  router.get('/support/tickets/:id', need('view', 'see'), async (req, res) => {
    const t = await db.supportTickets.findById(Number(req.params.id)).lean();
    if (!t) return res.status(404).json({ error: 'No such ticket' });
    const [shop, owner, channels, errors, others] = await Promise.all([
      db.workspaces.findById(t.shop_id, { name: 1, plan: 1, credit_balance: 1, went_live_at: 1, admin_state: 1 }).lean(),
      db.users.findOne({ workspace_id: t.shop_id, role: 'owner' }, { name: 1, phone: 1, email: 1 }).lean(),
      db.channels.find({ workspace_id: t.shop_id }, { platform: 1, name: 1, needs_reconnect: 1 }).lean(),
      db.errorReports.find({ _id: { $in: t.error_ids ?? [] } }).sort({ created_at: -1 }).lean(),
      db.supportTickets.find({ shop_id: t.shop_id, _id: { $ne: t._id } }, { number: 1, subject: 1, status: 1, created_at: 1 }).sort({ created_at: -1 }).limit(5).lean(),
    ]);
    res.json({
      ticket: { ...row(t, shop, new Date()), phone: t.phone, path: t.path, messages: t.messages ?? [], firstResponseAt: t.first_response_at, solvedAt: t.solved_at },
      shop: shop && { id: shop._id, name: shop.name, plan: shop.plan ?? 'starter', credit: shop.credit_balance ?? 0, live: Boolean(shop.went_live_at), suspended: Boolean(shop.admin_state?.suspended_at),
        owner: owner ? { name: owner.name, phone: owner.phone || t.phone, email: owner.email } : null,
        channels: channels.map((c) => ({ platform: c.platform, name: c.name, broken: Boolean(c.needs_reconnect) })) },
      errors: errors.map((e) => ({ id: e._id, code: e.code, message: e.message, where: e.where, status: e.status, at: e.created_at })),
      others: others.map((o) => ({ id: o._id, number: o.number, subject: o.subject, status: o.status, at: o.created_at })),
      links: { reconnect: `${appUrl}/settings/channels`, videos: `${appUrl}/`, plan: `${appUrl}/settings/plan` },
    });
  });

  // A reply goes to the seller's Help panel and bell; staff also get a WhatsApp link with the text. A note stays internal.
  router.post('/support/tickets/:id/reply', need('view'), async (req, res) => {
    const t = await db.supportTickets.findById(Number(req.params.id)).lean();
    if (!t) return res.status(404).json({ error: 'No such ticket' });
    const text = clean(req.body?.text);
    if (!text) return res.status(400).json({ error: 'Write a reply' });
    const note = req.body?.note === true;
    const now = new Date();
    const set = { last_activity_at: now };
    if (!note && !t.first_response_at) set.first_response_at = now;
    if (!note && !t.assignee_id) Object.assign(set, { assignee_id: req.staff.id, assignee_name: req.staff.name });
    if (!note && t.status === 'solved') Object.assign(set, { status: 'open', solved_at: null });
    await db.supportTickets.updateOne({ _id: t._id }, { $push: { messages: { from: note ? 'note' : 'staff', by: req.staff.name, text, at: now, via: note ? 'note' : 'app' } }, $set: set });
    let whatsapp = null;
    if (!note) {
      await notify?.({ workspaceId: t.shop_id, event: 'support', title: `HeyQuicky replied to #${t.number}`, body: text.slice(0, 200), link: '/', ref: `ticket:${t._id}:${now.getTime()}` });
      const owner = await db.users.findOne({ workspace_id: t.shop_id, role: 'owner' }, { phone: 1 }).lean();
      whatsapp = waLink(t.phone || owner?.phone, text);
    }
    const shop = await db.workspaces.findById(t.shop_id, { name: 1 }).lean();
    await record(db, req, { action: note ? 'ticket_note' : 'ticket_reply', shopId: t.shop_id, shopName: shop?.name, targetType: 'support_ticket', targetId: t._id, summary: `#${t.number}: ${text.slice(0, 120)}` });
    res.json({ ok: true, whatsapp });
  });

  router.post('/support/tickets/:id/assign', need('view'), async (req, res) => {
    const t = await db.supportTickets.findById(Number(req.params.id)).lean();
    if (!t) return res.status(404).json({ error: 'No such ticket' });
    let staff = null;
    if (req.body?.staffId != null) {
      staff = await db.adminUsers.findOne({ _id: Number(req.body.staffId), status: 'active' }, { name: 1, email: 1 }).lean();
      if (!staff) return res.status(400).json({ error: 'No such staff member' });
    }
    await db.supportTickets.updateOne({ _id: t._id }, { $set: { assignee_id: staff?._id ?? null, assignee_name: staff ? (staff.name || staff.email) : '' } });
    await record(db, req, { action: 'ticket_assigned', shopId: t.shop_id, targetType: 'support_ticket', targetId: t._id, summary: `#${t.number} → ${staff ? (staff.name || staff.email) : 'nobody'}`,
      before: { assignee: t.assignee_name || null }, after: { assignee: staff ? (staff.name || staff.email) : null } });
    res.json({ ok: true });
  });

  const setState = (solve) => async (req, res) => {
    const t = await db.supportTickets.findById(Number(req.params.id)).lean();
    if (!t) return res.status(404).json({ error: 'No such ticket' });
    const now = new Date();
    await db.supportTickets.updateOne({ _id: t._id }, { $set: solve ? { status: 'solved', solved_at: now, last_activity_at: now } : { status: 'open', solved_at: null, last_activity_at: now } });
    await record(db, req, { action: solve ? 'ticket_solved' : 'ticket_reopened', shopId: t.shop_id, targetType: 'support_ticket', targetId: t._id, summary: `#${t.number} ${solve ? 'solved' : 'reopened'}`,
      before: { status: t.status }, after: { status: solve ? 'solved' : 'open' } });
    res.json({ ok: true });
  };
  router.post('/support/tickets/:id/solve', need('view'), setState(true));
  router.post('/support/tickets/:id/reopen', need('view'), setState(false));

  // SUP-04: assisted setup calls. From the seller's "call me" before going live, and from the activation funnel.
  router.get('/support/setup', need('view', 'see'), async (req, res) => {
    const done = req.query.status === 'done';
    const list = await db.setupRequests.find(done ? { status: 'done' } : { status: { $ne: 'done' } }).sort(done ? { updated_at: -1 } : { created_at: 1 }).limit(200).lean();
    const [shops, owners, staff] = await Promise.all([
      db.workspaces.find({ _id: { $in: list.map((r) => r.shop_id) } }, { name: 1, onboarding_step: 1, went_live_at: 1 }).lean(),
      db.users.find({ workspace_id: { $in: list.map((r) => r.shop_id) }, role: 'owner' }, { workspace_id: 1, name: 1, phone: 1 }).lean(),
      db.adminUsers.find({ _id: { $in: list.map((r) => r.owner_staff_id).filter(Boolean) } }, { name: 1, email: 1 }).lean(),
    ]);
    const s = new Map(shops.map((w) => [w._id, w]));
    const o = new Map(owners.map((u) => [u.workspace_id, u]));
    const st = new Map(staff.map((u) => [u._id, u.name || u.email]));
    const now = Date.now();
    res.json({ requests: list.map((r) => {
      const phone = r.phone || o.get(r.shop_id)?.phone || '';
      return { id: r._id, shopId: r.shop_id, shop: s.get(r.shop_id)?.name ?? `Shop ${r.shop_id}`, owner: o.get(r.shop_id)?.name ?? '', phone, need: r.need, step: r.step || s.get(r.shop_id)?.onboarding_step || '',
        live: Boolean(s.get(r.shop_id)?.went_live_at), bestTime: r.best_time, status: r.status, source: r.source, staff: st.get(r.owner_staff_id) ?? '', staffId: r.owner_staff_id,
        notes: r.notes ?? [], ageHours: Math.round((now - new Date(r.created_at)) / 3_600_000), whatsapp: waLink(phone, 'Assalamu alaikum! HeyQuicky team here about setting up your shop. When is a good time for a short call?') };
    }), counts: { open: await db.setupRequests.countDocuments({ status: { $ne: 'done' } }), booked: await db.setupRequests.countDocuments({ status: 'call_booked' }) } });
  });

  router.post('/support/setup/:id', need('view'), async (req, res) => {
    const r = await db.setupRequests.findById(Number(req.params.id)).lean();
    if (!r) return res.status(404).json({ error: 'No such request' });
    const set = { updated_at: new Date() };
    const push = {};
    if (req.body?.status != null) {
      if (!SETUP_STATUSES.includes(req.body.status)) return res.status(400).json({ error: 'status must be new, call_booked or done' });
      set.status = req.body.status;
    }
    if (req.body?.bestTime != null) set.best_time = clean(req.body.bestTime, 80);
    if (req.body?.takeIt) set.owner_staff_id = req.staff.id;
    const note = clean(req.body?.note, 500);
    if (note) push.notes = { at: new Date(), by: req.staff.name, text: note };
    await db.setupRequests.updateOne({ _id: r._id }, { $set: set, ...(note ? { $push: push } : {}) });
    const shop = await db.workspaces.findById(r.shop_id, { name: 1 }).lean();
    const what = [set.status && `status ${set.status.replace('_', ' ')}`, set.best_time && `call at ${set.best_time}`, set.owner_staff_id && 'taken', note && 'note added'].filter(Boolean).join(', ');
    await record(db, req, { action: 'setup_request_updated', shopId: r.shop_id, shopName: shop?.name, targetType: 'setup_request', targetId: r._id, summary: `Setup call: ${what || 'updated'}`,
      before: { status: r.status, bestTime: r.best_time }, after: { status: set.status ?? r.status, bestTime: set.best_time ?? r.best_time } });
    res.json({ ok: true });
  });

  // SUP-05: errors sellers hit, grouped by code and place.
  router.get('/support/errors', need('view', 'see'), async (req, res) => {
    const days = [1, 7, 30].includes(Number(req.query.days)) ? Number(req.query.days) : 7;
    const since = new Date(Date.now() - days * DAY);
    // UX-12: browser errors (method BROWSER) can be shown on their own or left out.
    const source = ['server', 'browser'].includes(req.query.source) ? req.query.source : 'all';
    const bySource = source === 'browser' ? { method: 'BROWSER' } : source === 'server' ? { method: { $ne: 'BROWSER' } } : {};
    const [groups, browserCount] = await Promise.all([db.errorReports.aggregate([
      { $match: { created_at: { $gte: since }, ...bySource } },
      { $sort: { created_at: -1 } },
      { $group: { _id: { code: '$code', where: '$where' }, count: { $sum: 1 }, shops: { $addToSet: '$shop_id' }, last: { $first: '$created_at' }, message: { $first: '$message' }, method: { $first: '$method' }, status: { $first: '$status' },
        stack: { $first: '$detail.stack' }, release: { $first: '$detail.release' }, ua: { $first: '$detail.ua' } } },
      { $sort: { count: -1 } }, { $limit: 100 },
    ]), db.errorReports.countDocuments({ created_at: { $gte: since }, method: 'BROWSER' })]);
    const shopIds = [...new Set(groups.flatMap((g) => g.shops).filter((x) => x != null))];
    const shops = await shopsById(shopIds);
    res.json({ days, source, browserCount, total: groups.reduce((s, g) => s + g.count, 0), groups: groups.map((g) => {
      const ids = g.shops.filter((x) => x != null);
      return { code: g._id.code, where: g._id.where, method: g.method, status: g.status, count: g.count, shopsAffected: ids.length, last: g.last, message: g.message,
        browser: g.method === 'BROWSER', stack: g.method === 'BROWSER' ? g.stack ?? '' : '', release: g.release ?? '', ua: g.ua ?? '',
        shops: ids.slice(0, 5).map((id) => ({ id, name: shops.get(id)?.name ?? `Shop ${id}` })) };
    }) });
  });

  // ONB-12 / SUP-05: catalog imports (CSV, Google Sheet) across shops, problems first. One row per import, saved by the
  // seller app with the rows that failed and why.
  router.get('/support/imports', need('view', 'see'), async (req, res) => {
    const days = [1, 7, 30].includes(Number(req.query.days)) ? Number(req.query.days) : 7;
    const show = ['problems', 'all'].includes(req.query.show) ? req.query.show : 'problems';
    const since = new Date(Date.now() - days * DAY);
    const [list, counts] = await Promise.all([
      db.importJobs.find({ created_at: { $gte: since }, ...(show === 'problems' ? { status: { $in: ['failed', 'partly_done'] } } : {}) }).sort({ created_at: -1 }).limit(200).lean(),
      db.importJobs.aggregate([{ $match: { created_at: { $gte: since } } }, { $group: { _id: '$status', n: { $sum: 1 }, rows: { $sum: '$rows_imported' } } }]),
    ]);
    const c = Object.fromEntries(counts.map((x) => [x._id, x]));
    const shops = await shopsById(list.flatMap((j) => [j.shop_id, j.brand_id]).filter((x) => x != null));
    res.json({
      days, show,
      counts: { done: c.done?.n ?? 0, partly: c.partly_done?.n ?? 0, failed: c.failed?.n ?? 0, rowsImported: counts.reduce((n, x) => n + (x.rows ?? 0), 0) },
      imports: list.map((j) => importRow(j, shops)),
    });
  });

  // SUP-03: a shop's tickets, setup calls and seller cancel-flow choices, for shop detail.
  router.get('/shops/:id/support', need('view', 'see'), async (req, res) => {
    const id = Number(req.params.id);
    const now = new Date();
    const [tickets, setup, leave, errors, imports] = await Promise.all([
      db.supportTickets.find({ shop_id: id }).sort({ created_at: -1 }).limit(50).lean(),
      db.setupRequests.find({ shop_id: id }).sort({ created_at: -1 }).limit(10).lean(),
      db.subscriptions.find({ shop_id: id, source: 'seller' }).sort({ created_at: -1 }).limit(10).lean(),
      db.errorReports.countDocuments({ shop_id: id, created_at: { $gte: new Date(now - 7 * DAY) } }),
      db.importJobs.find({ shop_id: id }).sort({ created_at: -1 }).limit(10).lean(),
    ]);
    const shop = await db.workspaces.findById(id, { name: 1, plan: 1 }).lean();
    const brands = await shopsById([id, ...imports.map((j) => j.brand_id).filter((x) => x != null)]);
    res.json({
      tickets: tickets.map((t) => row(t, shop, now)),
      setup: setup.map((r) => ({ id: r._id, status: r.status, step: r.step, source: r.source, at: r.created_at })),
      leave: leave.map((l) => ({ at: l.created_at, outcome: l.outcome, reason: l.cancel_reason, note: l.note, from: l.old_plan, to: l.new_plan })),
      errors7d: errors,
      imports: imports.map((j) => importRow(j, brands)),
    });
  });

  return router;
}
