import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { need } from '../permissions.js';
import { record } from '../audit.js';
import { scanAbuse } from '../abuse.js';
import { sharedList } from '../../../src/dashboard/sharedRisk.js';
import { courierSignals } from '../courierSignals.js';
import { bdPhone } from '../../../src/dashboard/util.js';
import { EXPORT_LINK_DAYS } from '../../../src/dashboard/dataExport.js';

// Abuse & compliance, beyond the deletion queue: flags (AB-01, AB-03, AB-04), Meta-restricted shops (AB-02),
// data exports (AB-06), the conversation access log (AB-07) and the shared fraud list (AB-09).
const DAY = 86_400_000;
const clean = (s, n = 300) => String(s ?? '').trim().slice(0, n);
export const FRAUD_ACTIONS = { keep: 'Keep flag', medium: 'Lower to medium', remove: 'Remove flag', reset: 'Reset history', suspicious: 'Mark suspicious' };
const mask = (p) => `${p.slice(0, 3)}••••${p.slice(-3)}`;

export function abuseRoutes(db, { notify = null, config = {} } = {}) {
  const router = Router();
  const names = async (ids) => new Map((await db.workspaces.find({ _id: { $in: ids } }, { name: 1, admin_state: 1 }).lean()).map((w) => [w._id, w]));
  const shopState = (w, now) => {
    const a = w?.admin_state ?? {};
    if (a.suspended_at) return 'suspended';
    if (a.ai_paused_until && new Date(a.ai_paused_until) > now) return 'AI paused';
    if (a.broadcasts_paused_until && new Date(a.broadcasts_paused_until) > now) return 'broadcasts paused';
    return 'active';
  };

  // AB-01 / AB-03
  router.get('/abuse/flags', need('view', 'see'), async (req, res) => {
    await scanAbuse(db, { force: req.query.rescan === '1' });
    const open = req.query.status !== 'handled';
    const list = await db.abuseFlags.find({ status: open ? 'open' : { $ne: 'open' } }).sort(open ? { since: -1 } : { handled_at: -1 }).limit(200).lean();
    const shops = await names([...new Set(list.flatMap((f) => f.shop_ids))]);
    const now = new Date();
    const counts = Object.fromEntries((await db.abuseFlags.aggregate([{ $group: { _id: { k: '$kind', open: { $eq: ['$status', 'open'] } }, n: { $sum: 1 } } }])).map((c) => [`${c._id.k}${c._id.open ? '' : '_handled'}`, c.n]));
    res.json({
      counts: { spam: counts.spam ?? 0, duplicate: counts.duplicate ?? 0, restricted: counts.restricted ?? 0,
        handled: (counts.spam_handled ?? 0) + (counts.duplicate_handled ?? 0) + (counts.restricted_handled ?? 0) },
      flags: list.map((f) => ({ id: f._id, kind: f.kind, signal: f.signal, since: f.since, status: f.status, handledBy: f.handled_by, handledAt: f.handled_at, note: f.note,
        item: f.kind === 'restricted' ? { type: f.detail?.itemType, id: f.detail?.itemId, category: f.detail?.category, match: f.detail?.match, excerpt: f.detail?.excerpt } : null,
        shops: f.shop_ids.map((id) => ({ id, name: shops.get(id)?.name ?? `Shop ${id}`, state: shopState(shops.get(id), now) })) })),
    });
  });

  const flagged = async (req, res) => {
    const f = await db.abuseFlags.findById(Number(req.params.id)).lean();
    if (!f) { res.status(404).json({ error: 'No such flag' }); return null; }
    if (f.status !== 'open') { res.status(409).json({ error: 'Someone already handled this flag' }); return null; }
    return f;
  };
  const close = (f, req, status, note) => db.abuseFlags.updateOne({ _id: f._id, status: 'open' }, { $set: { status, note, handled_by: req.staff.name, handled_at: new Date() } });

  router.post('/abuse/flags/:id/dismiss', need('pause'), async (req, res) => {
    const f = await flagged(req, res);
    if (!f) return;
    const note = clean(req.body?.note);
    await close(f, req, 'dismissed', note);
    await record(db, req, { action: 'abuse_flag_dismissed', shopId: f.shop_ids[0], targetType: 'abuse_flag', targetId: f._id, summary: `Dismissed: ${f.signal}`, reason: note });
    res.json({ status: 'dismissed' });
  });

  router.post('/abuse/flags/:id/warn', need('pause'), async (req, res) => {
    const f = await flagged(req, res);
    if (!f) return;
    const message = clean(req.body?.message, 500);
    if (!message) return res.status(400).json({ error: 'Write the warning, the shop sees it' });
    const shops = await names(f.shop_ids);
    for (const id of f.shop_ids) {
      await notify?.({ workspaceId: id, event: 'system', title: 'A warning from HeyQuicky', body: message, link: '/', ref: `abuse-warn:${f._id}:${id}` });
      await record(db, req, { action: 'abuse_warned', shopId: id, shopName: shops.get(id)?.name ?? '', targetType: 'abuse_flag', targetId: f._id, summary: `Warned: ${f.signal}`, reason: message });
    }
    await close(f, req, 'warned', message);
    res.json({ status: 'warned' });
  });

  router.post('/abuse/flags/:id/pause-broadcasts', need('pause'), async (req, res) => {
    const f = await flagged(req, res);
    if (!f) return;
    const reason = clean(req.body?.reason);
    if (!reason) return res.status(400).json({ error: 'Write why, the shop sees it' });
    const hours = req.body?.hours ? Number(req.body.hours) : null;
    if (hours !== null && !(hours > 0 && hours <= 24 * 30)) return res.status(400).json({ error: 'Pause for 1 hour to 30 days, or until resumed' });
    const until = hours ? new Date(Date.now() + hours * 3_600_000) : new Date('9999-12-31T00:00:00Z');
    const shops = await names(f.shop_ids);
    for (const id of f.shop_ids) {
      const before = shops.get(id)?.admin_state ?? {};
      const set = { ...before, broadcasts_paused_until: until, pause_reason: reason, by_staff_id: req.staff.id };
      await db.workspaces.updateOne({ _id: id }, { $set: { admin_state: set } });
      await notify?.({ workspaceId: id, event: 'handoff', title: 'HeyQuicky paused broadcasts', body: reason, link: '/', ref: `pause:${id}:${Date.now()}` });
      await record(db, req, { action: 'paused', shopId: id, shopName: shops.get(id)?.name ?? '', targetType: 'workspace', targetId: id,
        summary: `Broadcasts on → paused${hours ? ` for ${hours}h` : ' until resumed'} (abuse flag)`, before, after: set, reason });
    }
    await close(f, req, 'paused', reason);
    res.json({ status: 'paused' });
  });

  // AB-04: pause the shop's AI so it stops selling the flagged item, for some hours or until resumed from the shop page.
  router.post('/abuse/flags/:id/pause-ai', need('pause'), async (req, res) => {
    const f = await flagged(req, res);
    if (!f) return;
    const reason = clean(req.body?.reason);
    if (!reason) return res.status(400).json({ error: 'Write why, the shop sees it' });
    const hours = req.body?.hours ? Number(req.body.hours) : null;
    if (hours !== null && !(hours > 0 && hours <= 24 * 30)) return res.status(400).json({ error: 'Pause for 1 hour to 30 days, or until resumed' });
    const until = hours ? new Date(Date.now() + hours * 3_600_000) : new Date('9999-12-31T00:00:00Z');
    const shops = await names(f.shop_ids);
    for (const id of f.shop_ids) {
      const before = shops.get(id)?.admin_state ?? {};
      const set = { ...before, ai_paused_until: until, pause_reason: reason, by_staff_id: req.staff.id };
      await db.workspaces.updateOne({ _id: id }, { $set: { admin_state: set } });
      await notify?.({ workspaceId: id, event: 'handoff', title: 'HeyQuicky paused the AI', body: reason, link: '/', ref: `pause:${id}:${Date.now()}` });
      await record(db, req, { action: 'paused', shopId: id, shopName: shops.get(id)?.name ?? '', targetType: 'workspace', targetId: id,
        summary: `AI on → paused${hours ? ` for ${hours}h` : ' until resumed'} (restricted product flag)`, before, after: set, reason });
    }
    await close(f, req, 'ai_paused', reason);
    res.json({ status: 'ai_paused' });
  });

  // Suspend every shop in the flag (Founder).
  router.post('/abuse/flags/:id/suspend', need('suspend'), async (req, res) => {
    const f = await flagged(req, res);
    if (!f) return;
    const reason = clean(req.body?.reason);
    if (!reason) return res.status(400).json({ error: 'Write why' });
    const shops = await names(f.shop_ids);
    for (const id of f.shop_ids) {
      const before = shops.get(id)?.admin_state ?? {};
      if (before.suspended_at) continue;
      const set = { ...before, suspended_at: new Date(), suspend_reason: reason, by_staff_id: req.staff.id };
      await db.workspaces.updateOne({ _id: id }, { $set: { admin_state: set } });
      await notify?.({ workspaceId: id, event: 'handoff', title: 'Your shop is suspended', body: reason, link: '/', ref: `status:${id}:${Date.now()}` });
      await record(db, req, { action: 'suspended', shopId: id, shopName: shops.get(id)?.name ?? '', targetType: 'workspace', targetId: id, summary: 'Active → suspended (abuse flag)', before, after: set, reason });
    }
    await close(f, req, 'suspended', reason);
    res.json({ status: 'suspended' });
  });

  // AB-02: pages Meta has restricted, and WhatsApp numbers Meta rates YELLOW or RED (the seller side keeps
  // `wa_quality` from the quality webhook and a check every 6 hours).
  router.get('/abuse/restricted', need('view', 'see'), async (_req, res) => {
    const [list, wa] = await Promise.all([
      db.channels.find({ meta_restricted: { $ne: null } }, { workspace_id: 1, platform: 1, name: 1, meta_restricted: 1 }).lean(),
      db.channels.find({ platform: 'whatsapp', 'wa_quality.rating': { $in: ['YELLOW', 'RED'] } }, { workspace_id: 1, name: 1, external_id: 1, wa_quality: 1 }).lean(),
    ]);
    const shops = await names([...new Set([...list, ...wa].map((c) => c.workspace_id))]);
    res.json({
      channels: list.map((c) => ({ id: c._id, shopId: c.workspace_id, shop: shops.get(c.workspace_id)?.name ?? '', platform: c.platform, name: c.name,
        action: c.meta_restricted?.action ?? '', reason: c.meta_restricted?.reason ?? '', at: c.meta_restricted?.at ?? null })).sort((a, b) => new Date(b.at ?? 0) - new Date(a.at ?? 0)),
      whatsapp: wa.map((c) => ({ id: c._id, shopId: c.workspace_id, shop: shops.get(c.workspace_id)?.name ?? '', name: c.name, rating: c.wa_quality.rating, tier: c.wa_quality.tier ?? null,
        event: c.wa_quality.event ?? null, since: c.wa_quality.changed_at ?? null, checkedAt: c.wa_quality.checked_at ?? null }))
        .sort((a, b) => (a.rating === b.rating ? new Date(b.since ?? 0) - new Date(a.since ?? 0) : a.rating === 'RED' ? -1 : 1)),
    });
  });

  // AB-06
  const exportRow = (e, now) => ({ id: e._id, shopId: e.shop_id, shop: e.shop_name, source: e.source, note: e.note, status: e.status, createdAt: e.created_at, dueAt: e.due_at,
    overdue: e.status === 'received' && e.due_at < now, expiresAt: e.expires_at, expired: Boolean(e.expires_at && e.expires_at < now), downloads: e.downloads, timeline: e.timeline });
  router.get('/abuse/exports', need('view', 'see'), async (_req, res) => {
    const list = await db.dataExports.find({ status: { $ne: 'cancelled' } }).sort({ created_at: -1 }).limit(100).lean();
    const now = new Date();
    res.json({ exports: list.map((e) => exportRow(e, now)) });
  });
  router.post('/abuse/exports', need('open_chats'), async (req, res) => {
    const shopId = Number(req.body?.shopId);
    const shop = shopId ? await db.workspaces.findById(shopId, { name: 1, brand_group: 1 }).lean() : null;
    if (!shop) return res.status(400).json({ error: 'Pick the shop' });
    const root = shop.brand_group ?? shop._id;
    const name = root === shop._id ? shop.name : (await db.workspaces.findById(root, { name: 1 }).lean())?.name ?? shop.name;
    const source = ['email', 'in_app', 'whatsapp', 'other'].includes(req.body?.source) ? req.body.source : 'email';
    const row = await db.insert(db.dataExports, { shop_id: root, shop_name: name, source, note: clean(req.body?.note, 500), due_at: new Date(Date.now() + 30 * DAY), staff_id: req.staff.id,
      timeline: [{ at: new Date(), what: 'Request logged', by: req.staff.name }] });
    await record(db, req, { action: 'export_requested', shopId: root, shopName: name, targetType: 'data_export', targetId: row.id, summary: `Data export requested (${source})` });
    res.json({ id: row.id });
  });
  router.post('/abuse/exports/:id/link', need('open_chats'), async (req, res) => {
    const e = await db.dataExports.findById(Number(req.params.id)).lean();
    if (!e || e.status === 'cancelled') return res.status(404).json({ error: 'No such request' });
    const token = randomBytes(24).toString('hex');
    const expires = new Date(Date.now() + EXPORT_LINK_DAYS * DAY);
    await db.dataExports.updateOne({ _id: e._id }, { $set: { token, expires_at: expires, status: e.status === 'downloaded' ? 'downloaded' : 'ready' },
      $push: { timeline: { at: new Date(), what: e.token ? 'New link made (the old one stopped working)' : 'Link made', by: req.staff.name } } });
    await record(db, req, { action: 'export_link_created', shopId: e.shop_id, shopName: e.shop_name, targetType: 'data_export', targetId: e._id, summary: `Data export link, expires in ${EXPORT_LINK_DAYS} days` });
    res.json({ url: `${(config.publicUrl || '').replace(/\/$/, '')}/x/${token}`, expiresAt: expires });
  });
  router.post('/abuse/exports/:id/cancel', need('open_chats'), async (req, res) => {
    const e = await db.dataExports.findOneAndUpdate({ _id: Number(req.params.id), status: { $ne: 'cancelled' } }, { $set: { status: 'cancelled', token: null }, $push: { timeline: { at: new Date(), what: 'Cancelled', by: req.staff.name } } }, { lean: true });
    if (!e) return res.status(404).json({ error: 'No such request' });
    await record(db, req, { action: 'export_cancelled', shopId: e.shop_id, shopName: e.shop_name, targetType: 'data_export', targetId: e._id, summary: 'Data export request cancelled', reason: clean(req.body?.note) });
    res.json({ status: 'cancelled' });
  });

  // AB-07: who opened which chat and why, plus View as shop sessions.
  router.get('/abuse/access', need('view', 'see'), async (req, res) => {
    const staff = req.query.staff ? Number(req.query.staff) : null;
    const shop = req.query.shop ? Number(req.query.shop) : null;
    const where = { ...(staff ? { staff_id: staff } : {}), ...(shop ? { shop_id: shop } : {}) };
    const [opens, views] = await Promise.all([
      db.chatAccess.find(where).sort({ created_at: -1 }).limit(200).lean(),
      db.adminActions.find({ action: 'impersonated', ...where }).sort({ created_at: -1 }).limit(200).lean(),
    ]);
    const shops = await names([...new Set([...opens, ...views].map((x) => x.shop_id).filter(Boolean))]);
    const staffList = await db.adminUsers.find({}, { name: 1 }).lean();
    const staffName = new Map(staffList.map((s) => [s._id, s.name]));
    const rows = [
      ...opens.map((o) => ({ id: `c${o._id}`, at: o.created_at, staff: o.staff_name || staffName.get(o.staff_id) || '', shopId: o.shop_id, shop: shops.get(o.shop_id)?.name ?? '', what: 'Opened a chat',
        conversationId: o.conversation_id, reason: o.reason, note: o.note, source: o.source })),
      ...views.map((v) => ({ id: `v${v._id}`, at: v.created_at, staff: staffName.get(v.staff_id) ?? '', shopId: v.shop_id, shop: v.shop_name || shops.get(v.shop_id)?.name || '', what: 'Viewed as the shop',
        conversationId: null, reason: v.reason, note: v.summary, source: 'impersonation' })),
    ].sort((a, b) => b.at - a.at).slice(0, 200);
    res.json({ rows, staff: staffList.map((s) => ({ id: s._id, name: s.name })) });
  });

  // AB-09
  router.get('/abuse/fraud', need('view', 'see'), async (req, res) => {
    const [list, disputes] = await Promise.all([sharedList(db, { q: clean(req.query.q, 40) }), db.fraudDisputes.find({ status: 'open' }).sort({ created_at: 1 }).lean()]);
    const shopIds = [...new Set([...list.flatMap((r) => r.shops), ...disputes.map((d) => d.shop_id).filter(Boolean)])];
    const shops = await names(shopIds);
    const histOf = new Map((await sharedList(db, { limit: 500 })).map((r) => [r.phone, r]));
    // What the couriers say: on the list's own rows, and phones only the couriers flag (not on the list yet).
    const q = bdPhone(req.query.q);
    const [onList, flaggedAll] = await Promise.all([courierSignals(db, { phones: list.map((r) => r.phone) }), courierSignals(db, q ? { phones: [q] } : {})]);
    const listed = new Set(list.map((r) => r.phone));
    const entries = new Map((await db.fraudEntries.find({ phone: { $in: [...flaggedAll.keys()] } }, { phone: 1, level: 1 }).lean()).map((e) => [e.phone, e.level]));
    res.json({
      actions: FRAUD_ACTIONS,
      list: list.map((r) => ({ phone: r.phone, shown: mask(r.phone), shops: r.shops.length, delivered: r.delivered, returned: r.returned, cancelled: r.cancelled, level: r.level, computed: r.computed,
        decision: r.decision, resetAt: r.resetAt, note: r.note, by: r.by, courier: onList.get(r.phone) ?? null })),
      courierOnly: [...flaggedAll.values()].filter((c) => !listed.has(c.phone)).map((c) => ({ ...c, shown: mask(c.phone), decision: entries.get(c.phone) ?? null })),
      disputes: await Promise.all(disputes.map(async (d) => {
        const h = histOf.get(d.phone) ?? (await sharedList(db, { q: d.phone }))[0];
        return { id: d._id, phone: d.phone, shown: mask(d.phone), from: d.from, shopId: d.shop_id, shop: d.shop_id ? shops.get(d.shop_id)?.name ?? '' : '', explanation: d.explanation, otherSide: d.other_side,
          at: d.created_at, history: h ? { shops: h.shops.length, delivered: h.delivered, returned: h.returned, cancelled: h.cancelled, level: h.level } : null };
      })),
    });
  });

  router.post('/abuse/fraud-disputes', need('open_chats'), async (req, res) => {
    const phone = bdPhone(req.body?.phone);
    if (!phone) return res.status(400).json({ error: 'Type a Bangladeshi mobile number' });
    const from = req.body?.from === 'shop' ? 'shop' : 'customer';
    const explanation = clean(req.body?.explanation, 1000);
    if (!explanation) return res.status(400).json({ error: 'Write what they said' });
    const shopId = req.body?.shopId ? Number(req.body.shopId) : null;
    const row = await db.insert(db.fraudDisputes, { phone, from, shop_id: shopId, explanation, other_side: clean(req.body?.otherSide, 1000) });
    await record(db, req, { action: 'fraud_dispute_logged', shopId, targetType: 'fraud_dispute', targetId: row.id, summary: `Dispute from the ${from} about ${mask(phone)}` });
    res.json({ id: row.id });
  });

  router.post('/abuse/fraud/:phone', need('open_chats'), async (req, res) => {
    const phone = bdPhone(req.params.phone);
    const action = req.body?.action;
    if (!phone) return res.status(400).json({ error: 'Not a phone number' });
    if (!FRAUD_ACTIONS[action]) return res.status(400).json({ error: 'Pick what to do' });
    const note = clean(req.body?.note, 500);
    if (!note) return res.status(400).json({ error: 'Write why, it goes in the log' });
    const before = await db.fraudEntries.findOne({ phone }).lean();
    const [row] = await sharedList(db, { q: phone });
    const set = { note, staff_name: req.staff.name, updated_at: new Date() };
    if (action === 'medium') set.level = 'medium';
    if (action === 'remove') set.level = 'removed';
    if (action === 'suspicious') set.level = 'suspicious';
    if (action === 'reset') Object.assign(set, { level: null, base_delivered: row?.raw.delivered ?? 0, base_returned: row?.raw.returned ?? 0, base_cancelled: row?.raw.cancelled ?? 0, reset_at: new Date() });
    await db.fraudEntries.updateOne({ phone }, { $set: set, $setOnInsert: { phone, created_at: new Date() } }, { upsert: true });
    const disputeId = req.body?.disputeId ? Number(req.body.disputeId) : null;
    if (disputeId) await db.fraudDisputes.updateOne({ _id: disputeId, status: 'open' }, { $set: { status: 'resolved', decision: action, staff_name: req.staff.name, resolved_at: new Date() } });
    await record(db, req, { action: 'fraud_list_changed', targetType: 'phone', targetId: mask(phone), summary: `${FRAUD_ACTIONS[action]}: ${mask(phone)}${disputeId ? ` (dispute ${disputeId})` : ''}`,
      before: before ? { level: before.level, resetAt: before.reset_at } : { level: null }, after: { level: set.level ?? before?.level ?? null }, reason: note });
    const [after] = await sharedList(db, { q: phone });
    res.json({ level: after?.level ?? null });
  });

  return router;
}
