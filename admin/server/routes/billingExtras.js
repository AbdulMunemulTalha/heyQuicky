import { Router } from 'express';
import { dhakaMonthStart, bdPhone } from '../../../src/dashboard/util.js';
import { setting, DEFAULT_CAPS } from '../../../src/dashboard/settings.js';
import { emailInvoice, invoiceUrl, renderInvoice } from '../../../src/dashboard/invoices.js';
import { record } from '../audit.js';
import { need } from '../permissions.js';
import { shopNames } from '../util.js';
import { monthRange } from './billing.js';

const round = (n) => Math.round((n ?? 0) * 100) / 100;
const waNumber = (phone) => { const p = bdPhone(phone ?? ''); return p ? `88${p}` : null; };

// This month's AI spend across a shop's brands, and its cap.
async function capState(db, shopId, now = new Date()) {
  const ws = await db.workspaces.findById(shopId, { settings: 1 }).lean();
  if (!ws) return null;
  const caps = { ...DEFAULT_CAPS, ...setting(ws, 'caps', {}) };
  const ids = (await db.workspaces.find({ $or: [{ _id: shopId }, { brand_group: shopId }] }, { _id: 1 }).lean()).map((w) => w._id);
  const [m] = await db.aiReplies.aggregate([{ $match: { workspace_id: { $in: ids }, created_at: { $gte: dhakaMonthStart(now) } } }, { $group: { _id: null, cost: { $sum: '$cost' } } }]);
  return { cap: caps.monthly || null, spent: round(m?.cost) };
}

// BC-09: closes cap events that ended. Runs every minute from the admin job.
export async function closeCapEvents(db, now = new Date()) {
  const open = await db.capEvents.find({ open_key: { $type: 'string' } }).lean();
  let closed = 0;
  for (const e of open) {
    let how = null;
    if (new Date(e.created_at) < dhakaMonthStart(now)) how = 'month_reset';
    else {
      const s = await capState(db, e.shop_id, now);
      if (!s || !s.cap) how = 'cap_removed';
      else if (s.spent < s.cap) how = 'cap_raised';
    }
    if (!how) continue;
    const r = await db.capEvents.updateOne({ _id: e._id, open_key: e.open_key }, { $set: { open_key: null, ended_at: now, ended_how: how } });
    closed += r.modifiedCount;
  }
  return closed;
}

const invoiceRow = (i, names) => ({
  id: i._id, number: i.number, shopId: i.shop_id, shop: names?.get(i.shop_id) ?? i.shop_name, item: i.item, amount: i.amount_bdt,
  gateway: i.gateway, trxId: i.trx_id, paidAt: i.paid_at, email: i.owner_email, phone: i.owner_phone, status: i.email_status,
  error: i.email_error, sends: (i.sends ?? []).length, lastSent: (i.sends ?? []).at(-1)?.at ?? null, whatsapp: Boolean(waNumber(i.owner_phone)),
});

const capRow = (e, names, owners) => ({
  id: e._id, shopId: e.shop_id, shop: names.get(e.shop_id) ?? '', cap: e.cap, spent: e.spent, startedAt: e.created_at, endedAt: e.ended_at,
  how: e.ended_how ?? 'still_off', open: Boolean(e.open_key), contactedAt: e.contacted_at, contactedBy: e.contacted_by,
  phone: owners?.get(e.shop_id)?.phone ?? '', ownerName: owners?.get(e.shop_id)?.name ?? '',
});

async function ownersOf(db, ids) {
  const users = await db.users.find({ workspace_id: { $in: ids }, role: 'owner' }, { workspace_id: 1, name: 1, phone: 1 }).lean();
  return new Map(users.map((u) => [u.workspace_id, u]));
}

// BC-08 invoices and BC-09 spend cap hits.
export function billingExtraRoutes(db, { adapters = null, config = {} } = {}) {
  const router = Router();

  router.get('/billing/invoices', need('view', 'see'), async (req, res) => {
    const { from, to } = monthRange(req.query.month);
    const filter = { paid_at: { $gte: from, $lt: to } };
    if (['emailed', 'no_email', 'failed', 'pending'].includes(req.query.status)) filter.email_status = req.query.status;
    const list = await db.invoices.find(filter).sort({ paid_at: -1 }).limit(1000).lean();
    const counts = Object.fromEntries((await db.invoices.aggregate([{ $match: { paid_at: { $gte: from, $lt: to } } }, { $group: { _id: '$email_status', n: { $sum: 1 } } }])).map((c) => [c._id, c.n]));
    res.json({ invoices: list.map((i) => invoiceRow(i)), counts });
  });

  // The invoice as the owner sees it (staff open it to print or save as PDF).
  router.get('/billing/invoices/:id/view', need('view', 'see'), async (req, res) => {
    const inv = await db.invoices.findById(Number(req.params.id)).lean();
    if (!inv) return res.status(404).json({ error: 'No invoice with that id' });
    res.set('Cache-Control', 'no-store').type('html').send(await renderInvoice(db, config, inv));
  });

  router.post('/billing/invoices/:id/resend', need('view'), async (req, res) => {
    const inv = await db.invoices.findById(Number(req.params.id)).lean();
    if (!inv) return res.status(404).json({ error: 'No invoice with that id' });
    if (!adapters?.email) return res.status(503).json({ error: 'Email is not set up on this server' });
    const status = await emailInvoice(db, inv, { email: adapters.email, config, by: req.staff.name });
    await record(db, req, { action: 'invoice_resent', shopId: inv.shop_id, shopName: inv.shop_name, targetType: 'invoice', targetId: inv._id,
      summary: `Invoice ${inv.number} ${status === 'emailed' ? `emailed to ${inv.owner_email}` : status === 'no_email' ? 'not sent: owner has no email' : 'email failed'}` });
    if (status === 'no_email') return res.status(400).json({ error: 'The owner has no email address' });
    if (status === 'failed') return res.status(502).json({ error: 'The email did not go out. Try again later.' });
    res.json({ status });
  });

  // Logs it and gives back a wa.me link with the invoice link already written.
  router.post('/billing/invoices/:id/whatsapp', need('view'), async (req, res) => {
    const inv = await db.invoices.findById(Number(req.params.id)).lean();
    if (!inv) return res.status(404).json({ error: 'No invoice with that id' });
    const to = waNumber(inv.owner_phone);
    if (!to) return res.status(400).json({ error: 'The owner has no Bangladeshi mobile number' });
    const text = `HeyQuicky invoice ${inv.number} (BDT ${inv.amount_bdt}): ${invoiceUrl(config, inv.token)}`;
    await db.invoices.updateOne({ _id: inv._id }, { $push: { sends: { at: new Date(), via: 'whatsapp', by: req.staff.name, ok: true } } });
    await record(db, req, { action: 'invoice_whatsapp', shopId: inv.shop_id, shopName: inv.shop_name, targetType: 'invoice', targetId: inv._id, summary: `Invoice ${inv.number} sent on WhatsApp` });
    res.json({ url: `https://wa.me/${to}?text=${encodeURIComponent(text)}` });
  });

  // BC-09: every time a shop's AI stopped at its monthly cap. Still off first.
  router.get('/billing/caps', need('view', 'see'), async (req, res) => {
    const { from, to } = monthRange(req.query.month);
    const list = await db.capEvents.find({ $or: [{ open_key: { $type: 'string' } }, { created_at: { $gte: from, $lt: to } }] }).sort({ created_at: -1 }).limit(500).lean();
    const ids = list.map((e) => e.shop_id);
    const [names, owners] = await Promise.all([shopNames(db, ids), ownersOf(db, ids)]);
    const rows = list.map((e) => capRow(e, names, owners)).sort((a, b) => b.open - a.open || new Date(b.startedAt) - new Date(a.startedAt));
    res.json({ events: rows, stillOff: rows.filter((r) => r.open).length });
  });

  // "Contact shop": the staff member says they reached the owner. Logged.
  router.post('/billing/caps/:id/contacted', need('view'), async (req, res) => {
    const e = await db.capEvents.findOneAndUpdate({ _id: Number(req.params.id) }, { $set: { contacted_at: new Date(), contacted_by: req.staff.name } }, { new: true, lean: true });
    if (!e) return res.status(404).json({ error: 'No cap event with that id' });
    const names = await shopNames(db, [e.shop_id]);
    await record(db, req, { action: 'cap_contacted', shopId: e.shop_id, shopName: names.get(e.shop_id) ?? '', targetType: 'cap_event', targetId: e._id,
      summary: `Contacted about the AI spend cap (৳${e.cap})`, reason: String(req.body?.note ?? '').slice(0, 300) });
    res.json({ contactedAt: e.contacted_at, contactedBy: e.contacted_by });
  });

  // Shop detail › Billing: its invoices, cap hits and where it stands against the cap now.
  router.get('/shops/:id/invoices-caps', need('view', 'see'), async (req, res) => {
    const id = Number(req.params.id);
    const [invoices, events, now] = await Promise.all([
      db.invoices.find({ shop_id: id }).sort({ paid_at: -1 }).limit(50).lean(),
      db.capEvents.find({ shop_id: id }).sort({ created_at: -1 }).limit(20).lean(),
      capState(db, id),
    ]);
    const [names, owners] = await Promise.all([shopNames(db, [id]), ownersOf(db, [id])]);
    res.json({ invoices: invoices.map((i) => invoiceRow(i)), caps: events.map((e) => capRow(e, names, owners)), cap: now });
  });

  return router;
}
