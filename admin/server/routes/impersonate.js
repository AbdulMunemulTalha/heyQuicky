import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { record } from '../audit.js';
import { canDo, need } from '../permissions.js';

export const VIEW_MINUTES = 30;

// AC-01: View as shop. Opens the seller dashboard as the shop's owner in a new tab for 30 minutes, read-only
// unless a Founder allows changes. The owner is told, and every view is in the admin log.
export function impersonateRoutes(db, { notify = null, config = {} } = {}) {
  const router = Router();

  router.post('/shops/:id/impersonate', need('impersonate'), async (req, res) => {
    const shop = await db.workspaces.findById(Number(req.params.id), { name: 1, brand_group: 1 }).lean();
    if (!shop || shop.brand_group) return res.status(404).json({ error: 'No such shop' });
    const reason = String(req.body?.reason ?? '').trim().slice(0, 300);
    if (!reason) return res.status(400).json({ error: 'Say why you need to see the shop' });
    const write = req.body?.write === true;
    if (write && !canDo(req.staff.role, 'impersonate_write')) return res.status(403).json({ error: 'Only a founder can make changes as the shop' });
    const owner = await db.users.findOne({ workspace_id: shop._id, role: 'owner', is_active: true }, { name: 1 }).sort({ _id: 1 }).lean();
    if (!owner) return res.status(400).json({ error: 'This shop has no active owner to view as' });

    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + VIEW_MINUTES * 60_000);
    await db.sessions.create({ _id: token, user_id: owner._id, expires_at: expiresAt, device: 'HeyQuicky support', last_seen: new Date(),
      impersonation: { staff_id: req.staff.id, staff_name: req.staff.name, write, reason, expires_at: expiresAt } });
    await record(db, req, { action: 'impersonated', shopId: shop._id, shopName: shop.name, targetType: 'workspace', targetId: shop._id,
      summary: `Viewed as the shop for ${VIEW_MINUTES} min${write ? ', with changes allowed' : ', read-only'}`, reason });
    await notify?.({ workspaceId: shop._id, event: 'access', title: `${req.staff.name} from HeyQuicky opened your dashboard`,
      body: `${write ? 'They can make changes' : 'Read-only'} for ${VIEW_MINUTES} minutes. Reason: ${reason}`, link: '/', ref: `impersonate:${token.slice(0, 12)}` });

    const port = req.get('host')?.match(/:(\d+)$/)?.[1];
    const base = config.publicUrl || `${req.protocol}://localhost${port ? `:${port}` : ''}`;
    res.json({ url: `${base}/app#imp=${token}`, expiresAt, write });
  });

  // Ends every open view of this shop by the signed-in staff member.
  router.post('/shops/:id/impersonate/end', need('impersonate'), async (req, res) => {
    const users = await db.users.distinct('_id', { workspace_id: Number(req.params.id) });
    const r = await db.sessions.deleteMany({ user_id: { $in: users }, 'impersonation.staff_id': req.staff.id });
    res.json({ ended: r.deletedCount });
  });

  return router;
}
