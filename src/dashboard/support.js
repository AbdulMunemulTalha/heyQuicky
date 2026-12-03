import { teamId } from './brands.js';

// SUP-01 / SUP-05: support tickets from shops to HeyQuicky, and errors sellers hit.
const MIN = 60_000;

// A new ticket. Errors the shop hit in the last 30 minutes are attached so staff see what went wrong.
export async function openTicket(db, { workspaceId, userId = null, channel, subject, text = '', phone = '', path = '', by = '' }) {
  const shopId = await teamId(db, workspaceId);
  const errors = await db.errorReports.find({ shop_id: shopId, created_at: { $gte: new Date(Date.now() - 30 * MIN) } }, { _id: 1 }).sort({ created_at: -1 }).limit(5).lean();
  const number = await db.nextId('support_ticket_numbers');
  const now = new Date();
  const row = await db.insert(db.supportTickets, {
    number: 1000 + number, shop_id: shopId, user_id: userId, channel, subject: String(subject).slice(0, 200), phone, path: String(path).slice(0, 200),
    messages: text ? [{ from: 'seller', by, text: String(text).slice(0, 2000), at: now, via: channel }] : [], error_ids: errors.map((e) => e._id), last_activity_at: now,
  });
  return { id: row.id, number: 1000 + number };
}

// Paths grouped so /orders/123 and /orders/456 count as one place.
export const wherePattern = (path) => String(path ?? '').split('?')[0].replace(/\/[0-9a-f]{24}(?=\/|$)/g, '/:id').replace(/\/\d+(?=\/|$)/g, '/:id').slice(0, 160);

// Called from the seller API's error handler. Never throws.
export async function recordError(db, { err, req, status = 500 }) {
  try {
    const shopId = req.user?.workspace_id ? await teamId(db, req.user.workspace_id) : null;
    await db.insert(db.errorReports, {
      code: String(err?.code || (status >= 500 ? 'SERVER_ERROR' : `HTTP_${status}`)).slice(0, 60), message: String(err?.message ?? '').slice(0, 300),
      where: wherePattern(req.originalUrl), method: req.method, status, shop_id: shopId, user_id: req.user?._id ?? null,
    });
  } catch { /* reporting must never break the response */ }
}
