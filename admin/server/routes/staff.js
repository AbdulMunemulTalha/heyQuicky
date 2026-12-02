import { Router } from 'express';
import { normalizeEmail, isDuplicateKey } from '../../../src/db.js';
import { inviteLink, inviteToken, INVITE_DAYS } from '../auth.js';
import { record } from '../audit.js';
import { need, PERMISSIONS, ROLE_LABELS, ROLES } from '../permissions.js';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ACC-03: staff list, invites, role changes and removal. Founder only for changes.
export function staffRoutes(db, cfg, { adapters } = {}) {
  const router = Router();

  async function sendInvite(user, token, by) {
    const link = inviteLink(cfg, token);
    try {
      await adapters?.email?.send({
        to: user.email,
        subject: 'Your HeyQuicky admin invite',
        text: `${by} invited you to the HeyQuicky admin console as ${ROLE_LABELS[user.role]}.\n\nSet your password and 2-step sign-in here (valid ${INVITE_DAYS} days):\n${link}\n\nIf you weren't expecting this, ignore this email.`,
      });
    } catch (err) {
      console.warn('admin invite email:', err.message);
    }
    return link;
  }

  const activeFounders = (exceptId) => db.adminUsers.countDocuments({ role: 'founder', status: 'active', _id: { $ne: exceptId } });

  router.get('/staff', need('view', 'see'), async (_req, res) => {
    const users = await db.adminUsers.find({ status: { $ne: 'removed' } }).sort({ created_at: 1 }).lean();
    const since = new Date(Date.now() - 30 * 86_400_000);
    const counts = new Map((await db.adminActions.aggregate([
      { $match: { created_at: { $gte: since }, staff_id: { $ne: null }, action: { $nin: ['login', 'logout', 'login_failed'] } } },
      { $group: { _id: '$staff_id', n: { $sum: 1 } } },
    ])).map((c) => [c._id, c.n]));
    res.json({
      staff: users.map((u) => ({
        id: u._id, name: u.name, email: u.email, role: u.role, roleLabel: ROLE_LABELS[u.role],
        totp: u.totp_enabled, status: u.status, lastLoginAt: u.last_login_at, invitedAt: u.status === 'invited' ? u.created_at : null,
        actions30d: counts.get(u._id) ?? 0,
      })),
      roles: ROLES.map((r) => ({ key: r, label: ROLE_LABELS[r] })),
      matrix: PERMISSIONS,
    });
  });

  router.post('/staff', need('staff'), async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const role = String(req.body?.role ?? '');
    const name = String(req.body?.name ?? '').trim().slice(0, 80);
    if (!EMAIL.test(email)) return res.status(400).json({ error: 'Enter a work email' });
    if (!ROLES.includes(role)) return res.status(400).json({ error: 'Pick a role' });
    const { token, hash, expires } = inviteToken();
    const existing = await db.adminUsers.findOne({ email }).lean();
    let user;
    if (existing && existing.status !== 'removed') return res.status(409).json({ error: 'This person is already on the team' });
    const fields = { name: name || email.split('@')[0], role, status: 'invited', password_hash: '', totp_secret_enc: '', totp_enabled: false, invite_hash: hash, invite_expires_at: expires, invited_by: req.staff.id };
    if (existing) {
      await db.adminUsers.updateOne({ _id: existing._id }, { $set: fields });
      user = { ...existing, ...fields };
    } else {
      try { user = { _id: (await db.insert(db.adminUsers, { email, ...fields })).id, email, ...fields }; } catch (err) {
        if (isDuplicateKey(err)) return res.status(409).json({ error: 'This person is already on the team' });
        throw err;
      }
    }
    const link = await sendInvite(user, token, req.staff.name);
    await record(db, req, { action: 'staff_invited', targetType: 'staff', targetId: user._id, summary: `Invite sent · role ${ROLE_LABELS[role]}`, after: { email, role } });
    res.status(201).json({ id: user._id, link });
  });

  router.patch('/staff/:id', need('staff'), async (req, res) => {
    const id = Number(req.params.id);
    const user = await db.adminUsers.findOne({ _id: id, status: { $ne: 'removed' } }).lean();
    if (!user) return res.status(404).json({ error: 'No such staff member' });
    const set = {};
    if (req.body?.role !== undefined) {
      if (!ROLES.includes(req.body.role)) return res.status(400).json({ error: 'Pick a role' });
      if (user.role === 'founder' && req.body.role !== 'founder' && !(await activeFounders(id))) return res.status(400).json({ error: 'Keep at least one Founder' });
      set.role = req.body.role;
    }
    if (req.body?.name !== undefined) set.name = String(req.body.name).trim().slice(0, 80) || user.name;
    if (!Object.keys(set).length) return res.status(400).json({ error: 'Nothing to change' });
    await db.adminUsers.updateOne({ _id: id }, { $set: set });
    await record(db, req, { action: 'staff_changed', targetType: 'staff', targetId: id, summary: set.role ? `${user.name}: ${ROLE_LABELS[user.role]} → ${ROLE_LABELS[set.role]}` : `${user.name}: name changed`,
      before: { role: user.role, name: user.name }, after: { role: set.role ?? user.role, name: set.name ?? user.name } });
    res.json({ ok: true });
  });

  // "Lost access? Ask a Founder to reset it.": a new invite link; password and 2-step sign-in are set again.
  router.post('/staff/:id/reset', need('staff'), async (req, res) => {
    const id = Number(req.params.id);
    const user = await db.adminUsers.findOne({ _id: id, status: { $ne: 'removed' } }).lean();
    if (!user) return res.status(404).json({ error: 'No such staff member' });
    const { token, hash, expires } = inviteToken();
    await db.adminUsers.updateOne({ _id: id }, { $set: { status: 'invited', password_hash: '', totp_secret_enc: '', totp_enabled: false, invite_hash: hash, invite_expires_at: expires } });
    await db.adminSessions.deleteMany({ staff_id: id });
    const link = await sendInvite({ ...user }, token, req.staff.name);
    await record(db, req, { action: 'staff_reset', targetType: 'staff', targetId: id, summary: `${user.name}: password and 2-step sign-in reset`, reason: req.body?.reason ?? '' });
    res.json({ link });
  });

  router.delete('/staff/:id', need('staff'), async (req, res) => {
    const id = Number(req.params.id);
    const user = await db.adminUsers.findOne({ _id: id, status: { $ne: 'removed' } }).lean();
    if (!user) return res.status(404).json({ error: 'No such staff member' });
    if (user.role === 'founder' && !(await activeFounders(id))) return res.status(400).json({ error: 'Keep at least one Founder' });
    await db.adminUsers.updateOne({ _id: id }, { $set: { status: 'removed', password_hash: '', totp_secret_enc: '', totp_enabled: false, invite_hash: '' } });
    await db.adminSessions.deleteMany({ staff_id: id });
    await record(db, req, { action: 'staff_removed', targetType: 'staff', targetId: id, summary: `${user.name} removed`, before: { role: user.role, status: user.status } });
    res.json({ ok: true });
  });

  return router;
}
