import { Router } from 'express';
import { record } from '../audit.js';
import { need } from '../permissions.js';
import { DUE_DAYS, nextRunAt } from '../deletions.js';

const DAY = 86_400_000;
const OPEN = ['received', 'verified', 'scheduled'];
const FILTER = { open: { status: { $in: OPEN } }, done: { status: 'done' }, rejected: { status: 'rejected' }, all: {} };
const clean = (v, n = 300) => String(v ?? '').trim().slice(0, n);
const view = (r, now) => ({
  id: r._id, kind: r.kind, shopId: r.shop_id, shopName: r.shop_name, contactId: r.contact_id, contactName: r.contact_name,
  requester: r.requester, source: r.source, note: r.note, status: r.status, dueAt: r.due_at, overdue: OPEN.includes(r.status) && r.due_at < now,
  daysLeft: Math.ceil((r.due_at - now) / DAY), loggedBy: r.logged_by, verifiedBy: r.verified_by, approvedBy: r.approved_by, runAfter: r.run_after,
  doneAt: r.done_at, rejectReason: r.reject_reason, result: r.result, error: r.error, timeline: r.timeline, at: r.created_at,
});

// AB-05: the data deletion queue. Founder and Support log and verify requests (they handle the emails);
// only a Founder approves a run.
export function deletionRoutes(db) {
  const router = Router();
  const stamp = (req, text) => ({ at: new Date(), text, by: req.staff.name });

  router.get('/deletions', need('view', 'see'), async (req, res) => {
    const now = new Date();
    const [list, counts, overdue] = await Promise.all([
      db.deletionRequests.find(FILTER[req.query.status] ?? FILTER.open).sort({ due_at: 1, _id: 1 }).limit(300).lean(),
      db.deletionRequests.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
      db.deletionRequests.countDocuments({ status: { $in: OPEN }, due_at: { $lt: now } }),
    ]);
    const c = Object.fromEntries(counts.map((x) => [x._id, x.n]));
    res.json({ requests: list.map((r) => view(r, now)), counts: { open: OPEN.reduce((s, k) => s + (c[k] ?? 0), 0), done: c.done ?? 0, rejected: c.rejected ?? 0, overdue }, nextRun: nextRunAt(now) });
  });

  // Find the customer a request is about: by name or by their Messenger / Instagram / WhatsApp id.
  router.get('/deletions/contacts', need('open_chats'), async (req, res) => {
    const shopId = Number(req.query.shop);
    if (!Number.isSafeInteger(shopId)) return res.json({ contacts: [] });
    const shops = [shopId, ...(await db.workspaces.find({ brand_group: shopId }, { _id: 1 }).lean()).map((b) => b._id)];
    const q = clean(req.query.q, 60).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!q) return res.json({ contacts: [] });
    const contacts = await db.contacts.find({ workspace_id: { $in: shops }, $or: [{ name: new RegExp(q, 'i') }, { external_id: q }] }, { name: 1, external_id: 1, channel_id: 1 }).limit(20).lean();
    const channels = new Map((await db.channels.find({ _id: { $in: contacts.map((c) => c.channel_id) } }, { platform: 1, name: 1 }).lean()).map((c) => [c._id, c]));
    res.json({ contacts: contacts.map((c) => ({ id: c._id, name: c.name || 'No name', externalId: c.external_id, channel: channels.get(c.channel_id)?.name ?? '', platform: channels.get(c.channel_id)?.platform ?? '' })) });
  });

  router.post('/deletions', need('open_chats'), async (req, res) => {
    const kind = req.body?.kind === 'customer' ? 'customer' : 'shop';
    const shopId = Number(req.body?.shopId);
    const shop = Number.isSafeInteger(shopId) ? await db.workspaces.findById(shopId, { name: 1, brand_group: 1 }).lean() : null;
    if (!shop) return res.status(400).json({ error: 'Pick the shop' });
    const root = shop.brand_group ?? shop._id;
    const rootName = shop.brand_group ? (await db.workspaces.findById(root, { name: 1 }).lean())?.name ?? '' : shop.name;
    let contact = null;
    if (kind === 'customer') {
      const contactId = Number(req.body?.contactId);
      contact = Number.isSafeInteger(contactId) ? await db.contacts.findById(contactId, { name: 1, workspace_id: 1 }).lean() : null;
      const shops = [root, ...(await db.workspaces.find({ brand_group: root }, { _id: 1 }).lean()).map((b) => b._id)];
      if (!contact || !shops.includes(contact.workspace_id)) return res.status(400).json({ error: 'Pick the customer' });
    }
    const requester = clean(req.body?.requester, 120);
    if (!requester) return res.status(400).json({ error: 'Who asked? Add their email or phone' });
    const source = ['email', 'meta', 'in_app', 'other'].includes(req.body?.source) ? req.body.source : 'email';
    if (kind === 'shop' && await db.deletionRequests.exists({ kind: 'shop', shop_id: root, status: { $in: OPEN } })) return res.status(409).json({ error: 'This shop already has an open deletion request' });
    const now = new Date();
    const row = await db.insert(db.deletionRequests, { kind, shop_id: root, shop_name: rootName, contact_id: contact?._id ?? null, contact_name: contact?.name ?? '', requester, source,
      note: clean(req.body?.note, 500), due_at: new Date(now.getTime() + DUE_DAYS * DAY), logged_by: req.staff.name, timeline: [stamp(req, 'Request logged')] });
    await record(db, req, { action: 'deletion_logged', shopId: root, shopName: rootName, targetType: 'deletion', targetId: row.id, summary: kind === 'shop' ? `Deletion request for the shop (${requester})` : `Customer deletion request: ${contact.name || contact._id}` });
    res.status(201).json({ id: row.id });
  });

  async function load(req, res, statuses) {
    const r = await db.deletionRequests.findById(Number(req.params.id)).lean();
    if (!r) { res.status(404).json({ error: 'No such request' }); return null; }
    if (!statuses.includes(r.status)) { res.status(409).json({ error: `This request is ${r.status}` }); return null; }
    return r;
  }
  const done = async (res, id) => res.json(view(await db.deletionRequests.findById(id).lean(), new Date()));

  router.post('/deletions/:id/verify', need('open_chats'), async (req, res) => {
    const r = await load(req, res, ['received']);
    if (!r) return;
    const note = clean(req.body?.note);
    if (!note) return res.status(400).json({ error: 'How did you check it was really them?' });
    await db.deletionRequests.updateOne({ _id: r._id }, { $set: { status: 'verified', verified_by: req.staff.name }, $push: { timeline: stamp(req, `Verified: ${note}`) } });
    await record(db, req, { action: 'deletion_verified', shopId: r.shop_id, shopName: r.shop_name, targetType: 'deletion', targetId: r._id, summary: 'Deletion request verified', reason: note });
    done(res, r._id);
  });

  router.post('/deletions/:id/reject', need('open_chats'), async (req, res) => {
    const r = await load(req, res, ['received', 'verified', 'scheduled']);
    if (!r) return;
    const reason = clean(req.body?.reason);
    if (!reason) return res.status(400).json({ error: 'Add a reason' });
    await db.deletionRequests.updateOne({ _id: r._id }, { $set: { status: 'rejected', reject_reason: reason, run_after: null }, $push: { timeline: stamp(req, `Rejected: ${reason}`) } });
    await record(db, req, { action: 'deletion_rejected', shopId: r.shop_id, shopName: r.shop_name, targetType: 'deletion', targetId: r._id, summary: 'Deletion request rejected', reason });
    done(res, r._id);
  });

  // A Founder approves: typing the shop's (or customer's) name, so it can't happen by a slip.
  router.post('/deletions/:id/run', need('deletion'), async (req, res) => {
    const r = await load(req, res, ['verified']);
    if (!r) return;
    const want = (r.kind === 'shop' ? r.shop_name : r.contact_name || 'DELETE').trim().toLowerCase();
    if (clean(req.body?.confirm).toLowerCase() !== want) return res.status(400).json({ error: `Type ${r.kind === 'shop' ? 'the shop name' : r.contact_name ? 'the customer name' : 'DELETE'} to confirm` });
    const runAfter = nextRunAt(new Date());
    await db.deletionRequests.updateOne({ _id: r._id }, { $set: { status: 'scheduled', approved_by: req.staff.name, run_after: runAfter, error: '' }, $push: { timeline: stamp(req, 'Approved for the next nightly run') } });
    await record(db, req, { action: 'deletion_approved', shopId: r.shop_id, shopName: r.shop_name, targetType: 'deletion', targetId: r._id, summary: r.kind === 'shop' ? `Approved deleting shop ${r.shop_name}` : `Approved deleting customer data (${r.contact_name})` });
    done(res, r._id);
  });

  router.post('/deletions/:id/cancel', need('deletion'), async (req, res) => {
    const r = await load(req, res, ['scheduled']);
    if (!r) return;
    await db.deletionRequests.updateOne({ _id: r._id }, { $set: { status: 'verified', run_after: null, approved_by: '' }, $push: { timeline: stamp(req, 'Run cancelled') } });
    await record(db, req, { action: 'deletion_cancelled', shopId: r.shop_id, shopName: r.shop_name, targetType: 'deletion', targetId: r._id, summary: 'Deletion run cancelled' });
    done(res, r._id);
  });

  return router;
}
