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
      where: wherePattern(req.originalUrl), method: req.method, status, shop_id: shopId, user_id: req.user?.id ?? req.user?._id ?? null,
    });
  } catch { /* reporting must never break the response */ }
}

// UX-12: an error from the seller's browser (a crashed screen, a script error, a promise nobody caught).
// Stored with the server ones, method BROWSER and status 0, so the admin console groups them the same way.
export const CLIENT_KINDS = { crash: 'BROWSER_CRASH', error: 'BROWSER_ERROR', rejection: 'BROWSER_REJECTION', chunk: 'BROWSER_OLD_VERSION' };
const clientBudget = new Map(); // user id → { from, n }
const CLIENT_LIMIT = 30;
const CLIENT_WINDOW_MS = 10 * MIN;

export async function recordClientError(db, { user, body, ua = '', now = Date.now() }) {
  const code = CLIENT_KINDS[body?.kind];
  if (!code) return { ok: false, status: 400, error: 'Unknown kind' };
  const message = String(body?.message ?? '').trim().slice(0, 300);
  if (!message) return { ok: false, status: 400, error: 'No message' };
  const uid = user.id ?? user._id;
  const b = clientBudget.get(uid);
  if (!b || now - b.from > CLIENT_WINDOW_MS) clientBudget.set(uid, { from: now, n: 1 });
  else if (b.n >= CLIENT_LIMIT) return { ok: true, dropped: true };
  else b.n += 1;
  if (clientBudget.size > 5000) clientBudget.clear();
  const path = String(body?.path ?? '');
  const shopId = user.team_id ?? await teamId(db, user.workspace_id);
  await db.insert(db.errorReports, {
    code, message, where: wherePattern(/^\/[\w\-/.:]*$/.test(path) ? path : ''), method: 'BROWSER', status: 0, shop_id: shopId, user_id: uid ?? null,
    detail: { stack: String(body?.stack ?? '').slice(0, 2000), component: String(body?.component ?? '').slice(0, 1000), release: String(body?.release ?? '').slice(0, 120),
      ua: String(ua).slice(0, 200), viewing: Boolean(user.impersonation) },
  });
  return { ok: true };
}
