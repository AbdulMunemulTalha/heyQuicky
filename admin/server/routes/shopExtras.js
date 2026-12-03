import { Router } from 'express';
import { normalizeBdPhone } from '../../../src/orders.js';
import { rollback } from '../../../src/dashboard/training.js';
import { graphRequest, INVALID_TOKEN } from '../../../src/platforms/meta.js';
import { decryptSecret } from '../../../src/secrets.js';
import { connectionEvent } from '../../../src/telemetry.js';
import { record } from '../audit.js';
import { level, need } from '../permissions.js';
import { aiOffOf } from '../shops.js';

const DAY = 86_400_000;
const PER_GROUP = 5;
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ascii = (s) => String(s ?? '').replace(/[০-৯]/g, (d) => String(d.charCodeAt(0) - 0x09E6));
const clean = (v, n = 300) => String(v ?? '').trim().slice(0, n);
const idOf = (v) => { const n = Number(v); return Number.isSafeInteger(n) ? n : null; };
export const maskPhone = (p) => (p ? `${String(p).slice(0, 3)}*****${String(p).slice(-3)}` : '');
// SHP-15: why a shop left, from a fixed list.
export const CHURN_REASONS = ['Ran out of credit', 'Page broke', 'Business closed', 'Moved to a competitor', 'Too expensive', 'AI mistakes', 'Other'];
export const VIEW_PAGES = ['shops'];
const VIEW_KEYS = ['tab', 'q', 'plan', 'type', 'city', 'channel', 'health', 'broken', 'owner'];

// AC-04: ask Meta whether a channel's token still works, and record the answer as a connection event.
export async function recheckChannel(db, config, channel, { fetchImpl = globalThis.fetch } = {}) {
  if (!['messenger', 'instagram', 'whatsapp'].includes(channel.platform)) return { status: 'skipped', message: 'Only Facebook, Instagram and WhatsApp can be re-checked' };
  if (config.dryRun) return { status: 'skipped', message: 'Checks are off on this server (DRY_RUN)' };
  if (!channel.access_token) return { status: 'broken', code: null, message: 'No token stored' };
  const base = `https://graph.facebook.com/${config.meta?.graphVersion ?? 'v23.0'}`;
  const fields = channel.platform === 'whatsapp' ? 'id,display_phone_number' : channel.platform === 'instagram' ? 'id,username' : 'id,name';
  let result;
  try {
    await graphRequest(`${base}/${channel.external_id}?fields=${fields}`, { accessToken: decryptSecret(channel.access_token, config.tokenKey), fetchImpl });
    result = { status: 'ok', code: null, message: 'Token works' };
  } catch (err) {
    result = { status: err.code === INVALID_TOKEN ? 'broken' : 'warning', code: err.code ?? null, message: String(err.message ?? 'Check failed').slice(0, 300) };
  }
  // A working token clears the reconnect flag; an invalid one sets it, just as a failed send does.
  if (result.status !== 'warning') await db.channels.updateOne({ _id: channel._id }, { $set: { needs_reconnect: result.status === 'broken' } });
  await connectionEvent(db, { workspaceId: channel.workspace_id, channelId: channel._id, platform: channel.platform, externalId: channel.external_id,
    status: result.status, event: 'check', errorCode: result.code, errorMessage: result.status === 'ok' ? null : result.message });
  return result;
}

// Phase 2 shop extras: global search (HOME-08), saved views (SHP-02), staff owner (SHP-13), brand filter (SHP-04),
// Orders (SHP-09), churn reason (SHP-15), AI off (SHP-16), token re-check (AC-04), AI rollback (AC-05).
export function shopExtraRoutes(db, { notify = null, config = {}, fetchImpl = globalThis.fetch } = {}) {
  const router = Router();

  async function mainShop(req, res) {
    const id = idOf(req.params.id);
    const shop = id == null ? null : await db.workspaces.findById(id).lean();
    if (!shop || shop.brand_group) { res.status(404).json({ error: 'No such shop' }); return null; }
    return shop;
  }
  // The shop and its brands, or one brand when ?brand= names one of them (SHP-04).
  async function scope(shop, brand) {
    const all = await db.workspaces.find({ $or: [{ _id: shop._id }, { brand_group: shop._id }] }, { name: 1 }).lean();
    const b = idOf(brand);
    const one = b != null && all.find((w) => w._id === b);
    return { ids: one ? [one._id] : all.map((w) => w._id), brands: all };
  }

  // HOME-08: one box for shops, owners, pages, orders, payments and leads. Max 5 per group.
  router.get('/search', need('view', 'see'), async (req, res) => {
    const raw = clean(req.query.q, 80);
    if (raw.length < 2) return res.json({ q: raw, groups: [] });
    const q = ascii(raw);
    const rx = new RegExp(escape(q), 'i');
    const digits = q.replace(/\D/g, '');
    const phone = digits.length >= 6 ? (normalizeBdPhone(q) ?? digits.replace(/^(880|0)/, '')) : null;
    const phoneRx = phone ? new RegExp(escape(phone.replace(/^0/, ''))) : null;
    const asNumber = /^#?\d{1,12}$/.test(q) ? Number(q.replace('#', '')) : null;
    const mask = level(req.staff.role, 'view') === 'read';
    const [shops, owners, channels, orders, payments, leads] = await Promise.all([
      db.workspaces.find({ $or: [{ name: rx }, ...(asNumber ? [{ _id: asNumber }] : [])] }, { name: 1, brand_group: 1, plan: 1 }).limit(PER_GROUP).lean(),
      db.users.find({ $or: [{ name: rx }, { email: rx }, ...(phoneRx ? [{ phone: phoneRx }] : [])] }, { name: 1, email: 1, phone: 1, role: 1, workspace_id: 1 }).limit(PER_GROUP).lean(),
      db.channels.find({ $or: [{ name: rx }, { external_id: q }] }, { name: 1, platform: 1, external_id: 1, workspace_id: 1 }).limit(PER_GROUP).lean(),
      asNumber || phoneRx ? db.orders.find({ $or: [...(asNumber ? [{ _id: asNumber }, { number: asNumber }] : []), ...(phoneRx ? [{ phone: phoneRx }] : [])] },
        { number: 1, workspace_id: 1, customer_name: 1, phone: 1, status: 1, subtotal: 1, delivery_charge: 1, discount: 1, created_at: 1 }).sort({ _id: -1 }).limit(PER_GROUP).lean() : [],
      db.platformPayments.find({ $or: [{ trx_id: q }, { trx_id: rx }] }, { shop_id: 1, trx_id: 1, amount_bdt: 1, gateway: 1, status: 1, created_at: 1 }).sort({ _id: -1 }).limit(PER_GROUP).lean(),
      db.leads.find({ $or: [{ email: rx }, { name: rx }, { business_name: rx }, ...(phoneRx ? [{ phone: phoneRx }] : [])] }, { name: 1, business_name: 1, phone: 1, email: 1, stage: 1 }).limit(PER_GROUP).lean(),
    ]);
    const wsIds = [...new Set([...shops, ...owners.map((u) => ({ _id: u.workspace_id })), ...channels.map((c) => ({ _id: c.workspace_id })), ...orders.map((o) => ({ _id: o.workspace_id })), ...payments.map((p) => ({ _id: p.shop_id }))].map((w) => w._id))];
    const ws = new Map((await db.workspaces.find({ _id: { $in: wsIds } }, { name: 1, brand_group: 1 }).lean()).map((w) => [w._id, w]));
    const rootOf = (id) => ws.get(id)?.brand_group ?? id;
    const nameOf = (id) => ws.get(rootOf(id))?.name ?? ws.get(id)?.name ?? '';
    const ph = (p) => (mask ? maskPhone(p) : p ?? '');
    const groups = [
      ['shops', 'Shops', shops.map((w) => ({ title: w.name, sub: w.brand_group ? `Brand of ${nameOf(w.brand_group)}` : `Shop ID ${w._id}`, to: `/shops/${w.brand_group ?? w._id}` }))],
      ['owners', 'Owners and team', owners.map((u) => ({ title: u.name, sub: [ph(u.phone), u.email, u.role, nameOf(u.workspace_id)].filter(Boolean).join(' · '), to: `/shops/${rootOf(u.workspace_id)}` }))],
      ['pages', 'Pages and numbers', channels.map((c) => ({ title: c.name, sub: [c.platform, c.external_id, nameOf(c.workspace_id)].filter(Boolean).join(' · '), to: `/shops/${rootOf(c.workspace_id)}` }))],
      ['orders', 'Orders', orders.map((o) => ({ title: `Order #${o.number ?? o._id}`, sub: [o.customer_name, ph(o.phone), o.status, nameOf(o.workspace_id)].filter(Boolean).join(' · '), to: `/shops/${rootOf(o.workspace_id)}` }))],
      ['payments', 'Payments', payments.map((p) => ({ title: p.trx_id || `Payment ${p._id}`, sub: [`৳${p.amount_bdt}`, p.gateway, p.status, nameOf(p.shop_id)].join(' · '), to: `/shops/${rootOf(p.shop_id)}` }))],
      ['leads', 'Leads', leads.map((l) => ({ title: l.name || l.business_name || l.email || ph(l.phone), sub: [l.business_name, ph(l.phone), l.email, l.stage].filter(Boolean).join(' · '), to: `/leads?lead=${encodeURIComponent(l._id)}` }))],
    ].filter(([, , items]) => items.length).map(([key, label, items]) => ({ key, label, items }));
    res.json({ q: raw, groups });
  });

  // SHP-02: saved views, per staff member.
  router.get('/views', need('view', 'see'), async (req, res) => {
    const page = VIEW_PAGES.includes(req.query.page) ? req.query.page : 'shops';
    const list = await db.savedViews.find({ staff_id: req.staff.id, page }).sort({ _id: 1 }).lean();
    res.json({ views: list.map((v) => ({ id: v._id, name: v.name, filters: v.filters })) });
  });
  router.post('/views', need('view', 'see'), async (req, res) => {
    const page = VIEW_PAGES.includes(req.body?.page) ? req.body.page : 'shops';
    const name = clean(req.body?.name, 40);
    if (!name) return res.status(400).json({ error: 'Name the view' });
    if (await db.savedViews.countDocuments({ staff_id: req.staff.id, page }) >= 12) return res.status(400).json({ error: 'You can save 12 views. Delete one first.' });
    const filters = Object.fromEntries(VIEW_KEYS.filter((k) => req.body?.filters?.[k]).map((k) => [k, clean(req.body.filters[k], 80)]));
    const row = await db.insert(db.savedViews, { staff_id: req.staff.id, page, name, filters });
    res.status(201).json({ id: row.id, name, filters });
  });
  router.delete('/views/:id', need('view', 'see'), async (req, res) => {
    const r = await db.savedViews.deleteOne({ _id: idOf(req.params.id), staff_id: req.staff.id });
    if (!r.deletedCount) return res.status(404).json({ error: 'No such view' });
    res.json({ ok: true });
  });

  // SHP-13: the staff member who looks after a shop (shown on the at-risk tab, filterable).
  router.post('/shops/:id/owner', need('view'), async (req, res) => {
    const shop = await mainShop(req, res);
    if (!shop) return;
    const staffId = req.body?.staffId == null || req.body.staffId === '' ? null : idOf(req.body.staffId);
    const staff = staffId == null ? null : await db.adminUsers.findOne({ _id: staffId, status: 'active' }, { name: 1 }).lean();
    if (staffId != null && !staff) return res.status(400).json({ error: 'Pick an active staff member' });
    const before = shop.admin_state?.owner_id ?? null;
    if (before === (staff?._id ?? null)) return res.json({ staffOwner: staff ? { id: staff._id, name: staff.name } : null });
    await db.workspaces.updateOne({ _id: shop._id }, { $set: { admin_state: { ...(shop.admin_state ?? {}), owner_id: staff?._id ?? null } } });
    await record(db, req, { action: 'staff_owner_set', shopId: shop._id, shopName: shop.name, targetType: 'workspace', targetId: shop._id,
      summary: staff ? `Looked after by ${staff.name}` : 'No staff owner', before: { owner_id: before }, after: { owner_id: staff?._id ?? null } });
    res.json({ staffOwner: staff ? { id: staff._id, name: staff.name } : null });
  });
  router.get('/staff-list', need('view', 'see'), async (_req, res) => {
    const list = await db.adminUsers.find({ status: 'active' }, { name: 1, role: 1 }).sort({ name: 1 }).lean();
    res.json({ staff: list.map((s) => ({ id: s._id, name: s.name, role: s.role })) });
  });

  // SHP-09: orders over 30 days, returns, couriers and how customers paid.
  router.get('/shops/:id/orders', need('view', 'see'), async (req, res) => {
    const shop = await mainShop(req, res);
    if (!shop) return;
    const { ids } = await scope(shop, req.query.brand);
    const since = new Date(Date.now() - 30 * DAY);
    const ws = { $in: ids };
    const [list, couriers] = await Promise.all([
      db.orders.find({ workspace_id: ws, created_at: { $gte: since }, draft: { $ne: true } },
        { source: 1, status: 1, subtotal: 1, delivery_charge: 1, discount: 1, district: 1, area: 1, payment_method: 1, courier: 1, risk: 1, advance: 1, cancel_reason: 1 }).lean(),
      db.courierAccounts.find({ workspace_id: ws }, { courier: 1, connected: 1, auto_book: 1, webhook_last_at: 1 }).lean(),
    ]);
    const live = list.filter((o) => o.status !== 'cancelled');
    const value = (o) => (o.subtotal ?? 0) + (o.delivery_charge ?? 0) - (o.discount ?? 0);
    const gmv = live.reduce((s, o) => s + value(o), 0);
    const finished = list.filter((o) => ['delivered', 'returned'].includes(o.status));
    const returned = list.filter((o) => o.status === 'returned');
    const byDistrict = new Map();
    for (const o of finished) {
      const d = o.district || (o.area === 'inside_dhaka' ? 'Dhaka' : 'Unknown');
      const x = byDistrict.get(d) ?? { district: d, finished: 0, returned: 0 };
      x.finished += 1;
      if (o.status === 'returned') x.returned += 1;
      byDistrict.set(d, x);
    }
    const count = (key) => { const m = new Map(); for (const o of live) { const k = o[key] || 'none'; m.set(k, (m.get(k) ?? 0) + 1); } return [...m].map(([k, n]) => ({ key: k, n })).sort((a, b) => b.n - a.n); };
    const risky = live.filter((o) => o.risk && ['high', 'medium'].includes(o.risk.level ?? o.risk));
    const cancels = new Map();
    for (const o of list.filter((x) => x.status === 'cancelled')) cancels.set(o.cancel_reason || 'No reason', (cancels.get(o.cancel_reason || 'No reason') ?? 0) + 1);
    res.json({
      orders: live.length, byAi: live.filter((o) => o.source === 'ai').length, byTeam: live.filter((o) => o.source === 'team' || !o.source).length,
      other: live.filter((o) => o.source && !['ai', 'team'].includes(o.source)).length,
      gmv, average: live.length ? Math.round(gmv / live.length) : null, cancelled: list.length - live.length,
      cancelReasons: [...cancels].map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n).slice(0, 5),
      returnRate: finished.length ? Math.round((returned.length / finished.length) * 100) : null, finished: finished.length,
      worstDistricts: [...byDistrict.values()].filter((d) => d.returned).map((d) => ({ ...d, rate: Math.round((d.returned / d.finished) * 100) })).sort((a, b) => b.rate - a.rate || b.returned - a.returned).slice(0, 5),
      byStatus: count('status'), byPayment: count('payment_method'), byCourier: count('courier'),
      couriers: couriers.map((c) => ({ courier: c.courier, connected: Boolean(c.connected), autoBook: Boolean(c.auto_book), lastWebhook: c.webhook_last_at })),
      risky: risky.length, riskyAskedAdvance: risky.filter((o) => o.advance?.requested || o.advance?.amount).length,
    });
  });

  // SHP-16: the AI's state on each channel, and why it's off.
  router.get('/shops/:id/ai-state', need('view', 'see'), async (req, res) => {
    const shop = await mainShop(req, res);
    if (!shop) return;
    const { ids, brands } = await scope(shop, req.query.brand);
    const channels = await db.channels.find({ workspace_id: { $in: ids } }, { workspace_id: 1, platform: 1, name: 1, needs_reconnect: 1, ai_enabled: 1, ai_changed_at: 1 }).lean();
    const lastBroken = await db.connectionEvents.aggregate([{ $match: { channel_id: { $in: channels.map((c) => c._id) } } }, { $sort: { created_at: -1, _id: -1 } },
      { $group: { _id: '$channel_id', status: { $first: '$status' }, at: { $first: '$created_at' } } }]);
    const brokenAt = new Map(lastBroken.filter((r) => r.status === 'broken').map((r) => [r._id, r.at]));
    const paid = await db.platformPayments.exists({ shop_id: shop._id, status: 'paid' });
    const f = { chans: new Map([[shop._id, channels]]) };
    const reasons = aiOffOf(shop, f, new Map(), new Date());
    const history = await db.adminActions.find({ shop_id: shop._id, action: { $in: ['paused', 'resumed', 'suspended', 'unsuspended', 'ai_rolled_back'] } }).sort({ created_at: -1 }).limit(10).lean();
    const brandName = new Map(brands.map((b) => [b._id, b.name]));
    const shopWide = reasons.find((r) => ['suspended', 'staff', 'owner', 'practice', 'credit'].includes(r.key)) ?? null;
    res.json({
      paying: Boolean(paid), shopWide,
      channels: channels.map((c) => ({
        id: c._id, name: c.name, platform: c.platform, brand: brands.length > 1 ? brandName.get(c.workspace_id) ?? '' : '',
        state: c.needs_reconnect ? 'broken' : shopWide ? 'off' : c.ai_enabled === false ? 'off' : 'live',
        reason: c.needs_reconnect ? 'Page or number disconnected' : shopWide ? shopWide.reason : c.ai_enabled === false ? 'Turned off for this channel by the shop' : '',
        since: c.needs_reconnect ? brokenAt.get(c._id) ?? null : shopWide ? shopWide.since : c.ai_enabled === false ? c.ai_changed_at : null,
      })),
      history: history.map((a) => ({ action: a.action, summary: a.summary, staff: a.staff_name, reason: a.reason, at: a.created_at })),
    });
  });

  // SHP-15: mark a shop churned with the reason, or bring it back. Shown in Revenue's "why shops left" later.
  router.post('/shops/:id/churn', need('plan'), async (req, res) => {
    const shop = await mainShop(req, res);
    if (!shop) return;
    const before = shop.admin_state ?? {};
    if (req.body?.undo) {
      if (!before.churned_at) return res.status(409).json({ error: 'This shop is not marked as churned' });
      const set = { ...before, churned_at: null };
      await db.workspaces.updateOne({ _id: shop._id }, { $set: { admin_state: set } });
      await record(db, req, { action: 'churn_cleared', shopId: shop._id, shopName: shop.name, targetType: 'workspace', targetId: shop._id, summary: 'Churned → not churned', before, after: set, reason: clean(req.body?.note) });
      return res.json({ adminState: set });
    }
    const reason = req.body?.reason;
    if (!CHURN_REASONS.includes(reason)) return res.status(400).json({ error: 'Choose a reason' });
    const note = clean(req.body?.note, 500);
    if (reason === 'Other' && !note) return res.status(400).json({ error: 'Say what happened' });
    const set = { ...before, churned_at: before.churned_at ?? new Date(), churn: { reason, note, at: new Date(), by: req.staff.name, seller_reason: before.churn?.seller_reason ?? null } };
    await db.workspaces.updateOne({ _id: shop._id }, { $set: { admin_state: set } });
    await record(db, req, { action: 'churn_recorded', shopId: shop._id, shopName: shop.name, targetType: 'workspace', targetId: shop._id,
      summary: before.churned_at ? `Churn reason: ${reason}` : `Marked churned: ${reason}`, before, after: set, reason: note });
    res.json({ adminState: set });
  });

  // AC-04: re-check one channel's token now.
  router.post('/shops/:id/channels/:channelId/recheck', need('pause'), async (req, res) => {
    const shop = await mainShop(req, res);
    if (!shop) return;
    const { ids } = await scope(shop);
    const channel = await db.channels.findOne({ _id: idOf(req.params.channelId), workspace_id: { $in: ids } }).lean();
    if (!channel) return res.status(404).json({ error: 'No such channel' });
    const result = await recheckChannel(db, config, channel, { fetchImpl });
    await record(db, req, { action: 'token_rechecked', shopId: shop._id, shopName: shop.name, targetType: 'channel', targetId: channel._id,
      summary: `Re-checked ${channel.name}: ${result.status}${result.code ? ` (error ${result.code})` : ''}`, before: { broken: Boolean(channel.needs_reconnect) }, after: { status: result.status } });
    res.json(result);
  });

  // AC-05: roll a shop's AI back to an earlier version, only when the shop asks. The shop sees it in Training › Versions.
  router.post('/shops/:id/ai/rollback', need('impersonate_write'), async (req, res) => {
    const shop = await mainShop(req, res);
    if (!shop) return;
    const { ids } = await scope(shop);
    const brandId = idOf(req.body?.brandId) ?? shop._id;
    if (!ids.includes(brandId)) return res.status(400).json({ error: 'Pick a brand of this shop' });
    const number = idOf(req.body?.number);
    const reason = clean(req.body?.reason);
    const ticket = clean(req.body?.ticket, 120);
    if (!reason) return res.status(400).json({ error: 'Write what the shop asked for' });
    if (!ticket) return res.status(400).json({ error: 'Add the ticket, email or chat where the shop asked' });
    const latest = await db.aiVersions.findOne({ workspace_id: brandId }).sort({ number: -1 }).lean();
    if (latest?.number === number) return res.status(409).json({ error: 'That version is already live' });
    const target = await db.aiVersions.exists({ workspace_id: brandId, number });
    if (!target) return res.status(404).json({ error: 'No such version' });
    const v = await rollback(db, { workspace_id: brandId, id: null, name: 'HeyQuicky support' }, number);
    await notify?.({ workspaceId: brandId, event: 'access', title: `HeyQuicky rolled your AI back to version ${number}`, body: reason, link: '/training', ref: `rollback:${brandId}:${v.number}` });
    await record(db, req, { action: 'ai_rolled_back', shopId: shop._id, shopName: shop.name, targetType: 'ai_version', targetId: v.id,
      summary: `AI v${latest?.number ?? '?'} → v${number} (saved as v${v.number}) · ticket ${ticket}`, before: { version: latest?.number ?? null }, after: { version: v.number, restored: number }, reason });
    res.json({ version: v.number, restored: number });
  });

  return router;
}

