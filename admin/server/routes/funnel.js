import { Router } from 'express';
import { record } from '../audit.js';
import { need } from '../permissions.js';
import { funnelData, stuckShops } from '../funnel.js';
import { findLead, activity } from '../../../src/leads.js';

export const CALL_OUTCOMES = { no_answer: 'No answer', interested: 'Interested', call_back: 'Call back', not_interested: 'Not interested' };
export const waLink = (phone, text) => {
  const tel = String(phone ?? '').replace(/[^\d]/g, '');
  if (!tel) return null;
  return `https://wa.me/${tel.startsWith('0') ? `88${tel}` : tel}?text=${encodeURIComponent(text)}`;
};
export const SETUP_OFFER = 'Assalamu alaikum! HeyQuicky team here. We saw you started setting up your shop. Want us to finish the setup with you on a short call? Reply with a good time.';

// Activation funnel (FN-01 to FN-03).
export function funnelRoutes(db, { notify = null } = {}) {
  const router = Router();

  router.get('/funnel', need('view', 'see'), async (req, res) => {
    const weeks = [4, 8, 12, 26].includes(Number(req.query.weeks)) ? Number(req.query.weeks) : 8;
    const source = ['meta_ad', 'social', 'referral', 'search', 'other', 'direct'].includes(req.query.source) ? req.query.source : '';
    const [data, stuck] = await Promise.all([funnelData(db, { weeks, source }), stuckShops(db)]);
    res.json({ ...data, stuck });
  });

  const shopOf = async (req, res) => {
    const shop = await db.workspaces.findById(Number(req.params.id), { name: 1, brand_group: 1, admin_state: 1 }).lean();
    if (!shop || shop.brand_group) { res.status(404).json({ error: 'No such shop' }); return null; }
    return shop;
  };

  // Call: logs the outcome on the shop's lead (or as a staff note when it has none).
  router.post('/funnel/shops/:id/call', need('view'), async (req, res) => {
    const shop = await shopOf(req, res);
    if (!shop) return;
    const outcome = String(req.body?.outcome ?? '');
    if (!CALL_OUTCOMES[outcome]) return res.status(400).json({ error: 'Pick a call outcome' });
    const note = String(req.body?.note ?? '').slice(0, 500);
    const now = new Date();
    const l = await findLead(db, { workspaceId: shop._id });
    if (l) {
      await activity(db, l._id, 'call', { outcome, note, from: 'funnel' }, req.staff.id);
      await db.leads.updateOne({ _id: l._id }, { $set: { last_call: { outcome, at: now, staff_id: req.staff.id }, last_activity_at: now } });
    } else {
      await db.insert(db.adminNotes, { shop_id: shop._id, staff_id: req.staff.id, text: `Call: ${CALL_OUTCOMES[outcome]}${note ? `. ${note}` : ''}` });
    }
    await record(db, req, { action: 'call_logged', shopId: shop._id, shopName: shop.name, targetType: 'workspace', targetId: shop._id, summary: `Call: ${CALL_OUTCOMES[outcome]}` });
    res.json({ ok: true });
  });

  // Offer setup help: a setup request for Support (SUP-04), an in-app offer to the owner and a WhatsApp link with the
  // offer for staff to send (no WhatsApp provider for staff messages yet).
  router.post('/funnel/shops/:id/offer-help', need('view'), async (req, res) => {
    const shop = await shopOf(req, res);
    if (!shop) return;
    const owner = await db.users.findOne({ workspace_id: shop._id, role: 'owner' }, { phone: 1 }).lean();
    const l = await findLead(db, { workspaceId: shop._id });
    let reqRow = await db.setupRequests.findOne({ shop_id: shop._id, status: { $ne: 'done' } }).lean();
    if (!reqRow) {
      reqRow = (await db.insert(db.setupRequests, { shop_id: shop._id, lead_id: l?._id ?? null, phone: owner?.phone ?? '', need: 'setup', step: String(req.body?.step ?? '').slice(0, 60),
        owner_staff_id: req.staff.id, source: 'funnel', notes: [{ at: new Date(), by: req.staff.name, text: 'Setup help offered from the activation funnel' }] }));
    }
    await notify?.({ workspaceId: shop._id, event: 'access', title: 'Want help finishing setup?', body: 'The HeyQuicky team can set up your shop with you on a short call. Reply in chat or wait for our call.', link: '/', ref: `setup-offer:${shop._id}` });
    if (l) await activity(db, l._id, 'setup_offered', { request_id: reqRow.id ?? reqRow._id }, req.staff.id);
    await record(db, req, { action: 'setup_help_offered', shopId: shop._id, shopName: shop.name, targetType: 'workspace', targetId: shop._id, summary: 'Offered setup help' });
    res.json({ requestId: reqRow.id ?? reqRow._id, whatsapp: waLink(owner?.phone, SETUP_OFFER) });
  });

  // Assign all to me: the staff member becomes the owner of every listed shop that has none.
  router.post('/funnel/assign-all', need('view'), async (req, res) => {
    const ids = (Array.isArray(req.body?.shopIds) ? req.body.shopIds : []).map(Number).filter(Number.isInteger).slice(0, 500);
    const shops = await db.workspaces.find({ _id: { $in: ids }, brand_group: null, 'admin_state.owner_id': null }, { name: 1, admin_state: 1 }).lean();
    for (const s of shops) await db.workspaces.updateOne({ _id: s._id }, { $set: { admin_state: { ...(s.admin_state ?? {}), owner_id: req.staff.id } } });
    if (shops.length) await record(db, req, { action: 'staff_owner_set', targetType: 'workspace', summary: `Took ${shops.length} stuck shop${shops.length === 1 ? '' : 's'}: ${shops.slice(0, 10).map((s) => s.name).join(', ')}` });
    res.json({ assigned: shops.length });
  });

  return router;
}
