// ACC-04 / DATA-09: the admin audit log. This module only records and reads; admin_actions has no
// update or delete path anywhere (the model also refuses them).
export function clientIp(req) {
  // Caddy is the only proxy in front of the app; it sets X-Forwarded-For to the real client.
  const fwd = String(req.get?.('x-forwarded-for') ?? '').split(',')[0].trim();
  return fwd || req.socket?.remoteAddress || '';
}

export async function record(db, req, { action, staff = req?.staff, shopId = null, shopName = '', targetType = '', targetId = '',
  summary = '', before = null, after = null, reason = '', ticketRef = '' }) {
  return db.insert(db.adminActions, {
    staff_id: staff?.id ?? null,
    staff_name: staff?.name ?? '',
    action,
    shop_id: shopId,
    shop_name: shopName,
    target_type: targetType,
    target_id: targetId == null ? '' : String(targetId),
    summary,
    before,
    after,
    reason: String(reason ?? '').slice(0, 500),
    ticket_ref: String(ticketRef ?? '').slice(0, 100),
    ip: req ? clientIp(req) : '',
    user_agent: req ? String(req.get?.('user-agent') ?? '').slice(0, 300) : '',
  });
}

// Shown as 103.4.x.x in the console.
export function maskIp(ip) {
  const v4 = String(ip).replace(/^::ffff:/, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) return v4.split('.').slice(0, 2).join('.') + '.x.x';
  if (v4.includes(':')) return v4.split(':').slice(0, 2).join(':') + ':x';
  return v4 ? 'x' : '';
}
