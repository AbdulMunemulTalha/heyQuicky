import { Router } from 'express';
import { maskIp, record } from '../audit.js';
import { need } from '../permissions.js';
import { csv, dhakaTime } from '../util.js';

const PAGE = 12;

// ACC-04: the admin audit log, read-only. Filters: staff, action, shop, date range.
export function auditRoutes(db) {
  const router = Router();

  function filter(q) {
    const where = {};
    if (q.staff) where.staff_id = Number(q.staff);
    if (q.action) where.action = String(q.action);
    if (q.shop) {
      const s = String(q.shop).trim();
      if (/^\d+$/.test(s)) where.shop_id = Number(s);
      else where.shop_name = { $regex: s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    }
    const days = Number(q.days ?? 7);
    if (days > 0) where.created_at = { $gte: new Date(Date.now() - days * 86_400_000) };
    return where;
  }

  const view = (a) => ({
    id: a._id, at: a.created_at, staffId: a.staff_id, staff: a.staff_name, action: a.action, shopId: a.shop_id, shop: a.shop_name,
    change: a.summary, reason: a.reason, ticket: a.ticket_ref, ip: maskIp(a.ip),
  });

  router.get('/audit', need('view', 'see'), async (req, res) => {
    const where = filter(req.query);
    const page = Math.max(1, Number(req.query.page) || 1);
    const [rows, total, actions, staff] = await Promise.all([
      db.adminActions.find(where).sort({ created_at: -1, _id: -1 }).skip((page - 1) * PAGE).limit(PAGE).maxTimeMS(5000).lean(),
      db.adminActions.countDocuments(where).maxTimeMS(5000),
      db.adminActions.distinct('action'),
      db.adminUsers.find({}, { name: 1 }).sort({ name: 1 }).lean(),
    ]);
    res.json({ rows: rows.map(view), total, page, pageSize: PAGE, actions: actions.sort(), staff: staff.map((s) => ({ id: s._id, name: s.name })) });
  });

  router.get('/audit.csv', need('staff'), async (req, res) => {
    const rows = await db.adminActions.find(filter(req.query)).sort({ created_at: -1 }).limit(50_000).maxTimeMS(20_000).lean();
    await record(db, req, { action: 'export', targetType: 'audit_log', summary: `Exported ${rows.length} audit log rows` });
    const head = ['when (Asia/Dhaka)', 'staff', 'action', 'shop', 'change', 'reason', 'ticket', 'ip'];
    res.type('text/csv').set('Content-Disposition', 'attachment; filename="heyquicky-admin-audit.csv"')
      .send(csv([head, ...rows.map((a) => [dhakaTime(a.created_at), a.staff_name, a.action, a.shop_name, a.summary, a.reason, a.ticket_ref, maskIp(a.ip)])]));
  });

  return router;
}
