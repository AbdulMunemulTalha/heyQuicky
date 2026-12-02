import { removeChannel } from '../../src/dashboard/channels.js';
import { dhakaDayStart, dhakaHour } from '../../src/dashboard/util.js';
import { record } from './audit.js';

// AB-05: data deletion. Requests come by email (the /data-deletion page) and are logged by staff; the Meta
// callback stays on hold. A founder approves each run, and the nightly run between 2 and 6 AM Dhaka does it.

const HOUR = 3_600_000;
export const DUE_DAYS = 30;
const RUNNER = { id: null, name: 'Deletion run' };
// Payment records the law asks us to keep, and the append-only admin log.
const KEEP = new Set(['credit', 'platformPayments', 'adminActions', 'deletionRequests']);
const at = (when, text, by = '') => ({ at: when, text, by });

// The next 2:00 AM in Dhaka after `now`.
export function nextRunAt(now = new Date()) {
  const today2 = new Date(dhakaDayStart(now).getTime() + 2 * HOUR);
  return now < today2 ? today2 : new Date(today2.getTime() + 24 * HOUR);
}

// Deletes one customer's chats and comments in a shop. Orders stay for the shop's books, without the
// customer's name, phone or address.
async function deleteCustomer(db, req) {
  const shops = [req.shop_id, ...(await db.workspaces.find({ brand_group: req.shop_id }, { _id: 1 }).lean()).map((b) => b._id)];
  const contact = await db.contacts.findOne({ _id: req.contact_id, workspace_id: { $in: shops } }).lean();
  if (!contact) return { contact: 0, note: 'The customer was already gone' };
  const convIds = await db.conversations.distinct('_id', { contact_id: contact._id });
  const byConv = { conversation_id: { $in: convIds } };
  const anon = { customer_name: 'Deleted customer', phone: '-', address: '-', conversation_id: null };
  const [messages, , , orders] = await Promise.all([
    db.messages.deleteMany(byConv),
    db.followups?.deleteMany(byConv),
    db.aiReplies.deleteMany(byConv),
    db.orders.updateMany(byConv, { $set: anon }),
    ...['bookings', 'quotes', 'tickets', 'prospects', 'offers'].map((m) => db[m]?.updateMany(byConv, { $set: { conversation_id: null } })),
  ]);
  const comments = await db.comments.deleteMany({ channel_id: contact.channel_id, author_external_id: contact.external_id });
  const conversations = await db.conversations.deleteMany({ _id: { $in: convIds } });
  await db.contacts.deleteOne({ _id: contact._id });
  return { contact: 1, conversations: conversations.deletedCount, messages: messages.deletedCount, comments: comments.deletedCount, ordersAnonymised: orders.modifiedCount };
}

// Deletes a whole shop: every brand, channel (unsubscribed from Meta), chat, product, order, member and
// session. Payment records and the admin log stay.
async function deleteShop(db, req, { config, fetchImpl }) {
  const shops = [req.shop_id, ...(await db.workspaces.find({ brand_group: req.shop_id }, { _id: 1 }).lean()).map((b) => b._id)];
  const out = { channels: 0, meta: [], records: 0 };
  for (const ch of await db.channels.find({ workspace_id: { $in: shops } }).lean()) {
    const r = await removeChannel(db, config, ch, { fetchImpl });
    out.channels += 1;
    out.meta.push(r.meta);
  }
  const convIds = await db.conversations.distinct('_id', { workspace_id: { $in: shops } });
  out.records += (await db.messages.deleteMany({ conversation_id: { $in: convIds } })).deletedCount;
  const users = await db.users.distinct('_id', { workspace_id: { $in: shops } });
  out.records += (await db.sessions.deleteMany({ user_id: { $in: users } })).deletedCount;
  for (const [key, model] of Object.entries(db)) {
    if (KEEP.has(key) || key === 'workspaces' || !model?.schema?.path || !model.collection) continue;
    if (model.schema.path('workspace_id')) out.records += (await model.deleteMany({ workspace_id: { $in: shops } })).deletedCount;
  }
  out.records += (await db.leads.deleteMany({ shop_id: { $in: shops } })).deletedCount;
  out.records += (await db.workspaces.deleteMany({ _id: { $in: shops } })).deletedCount;
  return out;
}

export async function performDeletion(db, req, opts) {
  return req.kind === 'shop' ? deleteShop(db, req, opts) : deleteCustomer(db, req);
}

// Runs approved deletions that are due, only between 2 and 6 AM Dhaka (quiet hours).
export async function runDeletions(db, { now = new Date(), config, fetchImpl = globalThis.fetch, force = false } = {}) {
  if (!force && (dhakaHour(now) < 2 || dhakaHour(now) >= 6)) return [];
  const due = await db.deletionRequests.find({ status: 'scheduled', run_after: { $lte: now } }).sort({ run_after: 1 }).limit(20).lean();
  const done = [];
  for (const req of due) {
    // Claim it so two servers never run the same one.
    const claimed = await db.deletionRequests.findOneAndUpdate({ _id: req._id, status: 'scheduled' }, { $set: { status: 'done', done_at: now } });
    if (!claimed) continue;
    try {
      const result = await performDeletion(db, req, { config, fetchImpl });
      await db.deletionRequests.updateOne({ _id: req._id }, { $set: { result }, $push: { timeline: at(now, 'Deleted by the nightly run', RUNNER.name) } });
      await record(db, null, { action: 'data_deleted', staff: RUNNER, shopId: req.shop_id, shopName: req.shop_name, targetType: req.kind === 'shop' ? 'workspace' : 'contact',
        targetId: req.kind === 'shop' ? req.shop_id : req.contact_id, summary: req.kind === 'shop' ? `Deleted shop ${req.shop_name}` : `Deleted customer data (${req.contact_name || `contact ${req.contact_id}`})`, after: result });
      done.push({ id: req._id, result });
    } catch (err) {
      console.error(`deletion ${req._id}:`, err);
      await db.deletionRequests.updateOne({ _id: req._id }, { $set: { status: 'scheduled', done_at: null, error: err.message.slice(0, 300), run_after: new Date(now.getTime() + 24 * HOUR) },
        $push: { timeline: at(now, `Failed, tries again tomorrow: ${err.message.slice(0, 120)}`, RUNNER.name) } });
    }
  }
  return done;
}
