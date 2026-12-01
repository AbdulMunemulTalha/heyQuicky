import { Router, json, urlencoded } from 'express';
import { applyCourierStatus } from './dashboard/orderDetail.js';

// CRR-02: couriers post tracking updates here, to the secret address shown in Settings -> Delivery & courier
// (/hooks/courier/<token>). The token is the only way in. Field names differ between couriers, so the consignment
// and the status are read from the names they use; an update for a parcel we don't know is ignored.
const ID_FIELDS = ['consignment_id', 'consignmentId', 'tracking_code', 'trackingCode', 'tracking_id', 'trackingId', 'invoice', 'merchant_order_id'];
const STATUS_FIELDS = ['status', 'delivery_status', 'order_status', 'orderStatus', 'event'];

// "Delivered", "order.delivered", "Partial Delivered" -> "delivered", "partial_delivered".
export function courierStatusFrom(body) {
  const raw = STATUS_FIELDS.map((f) => body?.[f]).find((v) => typeof v === 'string' && v.trim());
  if (!raw) return null;
  return raw.trim().toLowerCase().replace(/^order[._-]/, '').replace(/[\s.-]+/g, '_').slice(0, 60);
}
export function consignmentFrom(body) {
  const v = ID_FIELDS.map((f) => body?.[f]).find((x) => (typeof x === 'string' || typeof x === 'number') && String(x).trim());
  return v === undefined ? null : String(v).trim().slice(0, 100);
}

export function courierHookRoutes(db, { emit = () => {}, notify = null } = {}) {
  const router = Router();
  router.post('/hooks/courier/:token', json({ limit: '64kb' }), urlencoded({ extended: false, limit: '64kb' }), async (req, res) => {
    const token = String(req.params.token);
    if (!/^[a-f0-9]{32}$/.test(token)) return res.status(404).json({ error: 'Unknown webhook' });
    const account = await db.courierAccounts.findOne({ webhook_token: token }).lean();
    if (!account) return res.status(404).json({ error: 'Unknown webhook' });
    try {
      const id = consignmentFrom(req.body);
      const status = courierStatusFrom(req.body);
      if (!id || !status) return res.json({ ok: true, ignored: 'no consignment or status' });
      const c = await db.consignments.findOne({ workspace_id: account.workspace_id, courier: account.courier, $or: [{ consignment_id: id }, { tracking_code: id }] }).sort({ created_at: -1 }).lean();
      if (!c) return res.json({ ok: true, ignored: 'unknown parcel' });
      const order = await db.orders.findById(c.order_id).lean();
      if (!order) return res.json({ ok: true, ignored: 'no order' });
      const message = typeof req.body?.tracking_message === 'string' ? req.body.tracking_message.slice(0, 200) : '';
      const changed = await applyCourierStatus(db, order, c, status, { emit, notify, text: message });
      await db.courierAccounts.updateOne({ _id: account._id }, { $set: { webhook_last_at: new Date() } });
      res.json({ ok: true, changed });
    } catch (err) {
      console.warn(`courier webhook (${account.courier}): ${err.message}`);
      res.json({ ok: true, ignored: 'error' }); // couriers retry on errors; one bad update shouldn't flood us
    }
  });
  return router;
}
