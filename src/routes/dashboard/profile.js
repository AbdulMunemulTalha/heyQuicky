import { Router } from 'express';
import { createHash } from 'node:crypto';
import { InboxError } from '../../inbox.js';
import { bearerToken, hashPassword, verifyPassword } from '../../auth.js';
import { isDuplicateKey, normalizeEmail } from '../../db.js';
import { bdPhone } from '../../dashboard/util.js';
import { prefsFor } from '../../dashboard/notify.js';
import { lead } from '../../leads.js';
import { audit } from '../../dashboard/util.js';
import { teamId } from '../../dashboard/brands.js';

// A session's public id: never the token itself, so the list can't leak a way in.
const sid = (token) => createHash('sha256').update(String(token)).digest('hex').slice(0, 16);

const DAY = 86_400_000;
// AB-05 / AB-06: we promise both within 30 days of the request.
const DUE_DAYS = 30;
const OPEN_DELETION = ['received', 'verified', 'scheduled'];
const OPEN_EXPORT = ['received', 'ready'];

// The main shop (every brand in the group) and its name.
async function mainShop(db, user) {
  const root = user.team_id ?? await teamId(db, user.workspace_id);
  const ws = await db.workspaces.findById(root, { name: 1 }).lean();
  return { id: root, name: ws?.name ?? '' };
}

// The shop's open "Your data" requests, for the Profile page.
async function dataRequests(db, user) {
  const shop = await mainShop(db, user);
  const [del, exp] = await Promise.all([
    db.deletionRequests.findOne({ kind: 'shop', shop_id: shop.id, status: { $in: OPEN_DELETION } }).sort({ created_at: -1 }).lean(),
    db.dataExports.findOne({ shop_id: shop.id, status: { $ne: 'cancelled' } }).sort({ created_at: -1 }).lean(),
  ]);
  const now = new Date();
  return {
    shopName: shop.name,
    deletion: del ? { id: del._id, status: del.status, at: del.created_at, dueAt: del.due_at, runAfter: del.run_after } : null,
    // A finished export shows until its link expires; after that the owner can ask again.
    export: exp && (exp.status === 'received' || (exp.expires_at && exp.expires_at > now))
      ? { id: exp._id, status: exp.status, at: exp.created_at, dueAt: exp.due_at, expiresAt: exp.expires_at } : null,
  };
}

const ownerOnly = (req) => {
  if (req.user.role !== 'owner') throw new InboxError(403, 'Only the shop owner can do this');
};

// Phase 2 · Profile & account (UX-11), frame "Profile & account": only for the person signed in.
export function profileRoutes(db, _config, { auth }) {
  const router = Router();

  router.get('/profile', auth, async (req, res) => {
    const [user, sessions] = await Promise.all([
      db.users.findById(req.user.id).lean(),
      db.sessions.find({ user_id: req.user.id, expires_at: { $gt: new Date() }, impersonation: null }).sort({ last_seen: -1 }).limit(20).lean(),
    ]);
    const current = bearerToken(req);
    const prefs = prefsFor(user);
    res.json({
      name: user.name, displayName: user.display_name || '', phone: user.phone || '', email: user.email, avatar: user.avatar || '',
      language: user.language ?? 'en', theme: user.theme ?? 'light', passwordChangedAt: user.password_changed_at ?? user.created_at ?? null,
      google: Boolean(user.google_sub),
      sessions: sessions.map((s) => ({ id: sid(s._id), device: s.device || 'Browser', location: s.location || '', lastSeen: s.last_seen ?? s.created_at, current: s._id === current })),
      notifications: { order: prefs.events.order, handoff: prefs.events.handoff, mention: prefs.events.mention, quiet: prefs.quiet },
      owner: req.user.role === 'owner',
      data: req.user.role === 'owner' ? await dataRequests(db, req.user) : null,
    });
  });

  router.patch('/profile', auth, async (req, res) => {
    const b = req.body ?? {};
    const user = await db.users.findById(req.user.id).lean();
    const set = {};
    if (b.name !== undefined) { set.name = String(b.name).trim().slice(0, 60); if (!set.name) throw new InboxError(400, 'Write your name'); }
    if (b.displayName !== undefined) set.display_name = String(b.displayName).trim().slice(0, 60);
    if (b.phone !== undefined) {
      const raw = String(b.phone).trim();
      if (raw) {
        set.phone = bdPhone(raw);
        if (!set.phone) throw new InboxError(400, 'Enter an 11-digit Bangladeshi mobile number (01…)');
        if (await db.users.exists({ phone: set.phone, _id: { $ne: user._id }, is_active: true })) throw new InboxError(409, 'Another account already uses this phone number');
      } else set.phone = '';
    }
    if (b.email !== undefined && normalizeEmail(b.email) !== user.email) {
      const email = normalizeEmail(b.email);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new InboxError(400, 'Enter a valid email');
      // Changing the email you log in with needs your password.
      if (!verifyPassword(String(b.password ?? ''), user.password_hash)) throw Object.assign(new InboxError(403, 'Enter your current password to change your email'), { code: 'password_needed' });
      set.email = email;
    }
    if (b.avatar !== undefined) {
      const url = String(b.avatar ?? '');
      if (url && !/^(\/files\/|https:\/\/)/.test(url)) throw new InboxError(400, 'Upload a photo');
      set.avatar = url;
    }
    if (!Object.keys(set).length) throw new InboxError(400, 'Nothing to change');
    try {
      await db.users.updateOne({ _id: user._id }, { $set: set });
    } catch (err) {
      if (isDuplicateKey(err)) throw new InboxError(409, 'Another account already uses this email');
      throw err;
    }
    lead.syncContact(db, user._id, { name: set.name, phone: set.phone, email: set.email }, { source: 'profile' });
    res.json({ ok: true });
  });

  // Change password; every other device is logged out.
  router.post('/profile/password', auth, async (req, res) => {
    const user = await db.users.findById(req.user.id).lean();
    const next = String(req.body?.next ?? '');
    if (!verifyPassword(String(req.body?.current ?? ''), user.password_hash)) throw new InboxError(403, "Your current password doesn't match");
    if (next.length < 8) throw new InboxError(400, 'Use at least 8 characters for the new password');
    if (verifyPassword(next, user.password_hash)) throw new InboxError(400, 'Pick a password different from the current one');
    await db.users.updateOne({ _id: user._id }, { $set: { password_hash: hashPassword(next), password_changed_at: new Date() } });
    const r = await db.sessions.deleteMany({ user_id: user._id, _id: { $ne: bearerToken(req) } });
    res.json({ ok: true, loggedOut: r.deletedCount });
  });

  router.delete('/profile/google', auth, async (req, res) => {
    await db.users.updateOne({ _id: req.user.id }, { $set: { google_sub: null } });
    res.json({ ok: true });
  });

  router.delete('/profile/sessions/:id', auth, async (req, res) => {
    const sessions = await db.sessions.find({ user_id: req.user.id }, { _id: 1 }).lean();
    const s = sessions.find((x) => sid(x._id) === req.params.id);
    if (!s) throw new InboxError(404, 'That device is already logged out');
    if (s._id === bearerToken(req)) throw new InboxError(400, 'Use Log out in the menu to log out of this device');
    await db.sessions.deleteOne({ _id: s._id });
    res.json({ ok: true });
  });

  router.post('/profile/sessions/logout-others', auth, async (req, res) => {
    const r = await db.sessions.deleteMany({ user_id: req.user.id, _id: { $ne: bearerToken(req) } });
    res.json({ loggedOut: r.deletedCount });
  });

  // AB-06: "Export my data". Lands in the admin console's Data requests queue; staff send a download link.
  router.post('/profile/export-request', auth, async (req, res) => {
    ownerOnly(req);
    const shop = await mainShop(db, req.user);
    if (await db.dataExports.exists({ shop_id: shop.id, status: { $in: OPEN_EXPORT }, $or: [{ expires_at: null }, { expires_at: { $gt: new Date() } }] })) {
      throw new InboxError(409, "You already asked for a copy of your data. We'll send the link soon.");
    }
    const now = new Date();
    await db.insert(db.dataExports, { shop_id: shop.id, shop_name: shop.name, source: 'in_app', note: String(req.body?.note ?? '').trim().slice(0, 500),
      due_at: new Date(now.getTime() + DUE_DAYS * DAY), timeline: [{ at: now, what: `Asked in the app by ${req.user.name} (${req.user.email})`, by: req.user.name }] });
    await audit(db, req.user, "Asked for a copy of the shop's data", { where: 'Profile' });
    res.status(201).json(await dataRequests(db, req.user));
  });

  // AB-05: "Delete my account". The owner types the shop name; staff check it and a HeyQuicky founder approves the
  // nightly run, so nothing is deleted straight away. The owner can withdraw it until the run.
  router.post('/profile/delete-request', auth, async (req, res) => {
    ownerOnly(req);
    const shop = await mainShop(db, req.user);
    if (String(req.body?.confirm ?? '').trim().toLowerCase() !== shop.name.trim().toLowerCase()) throw new InboxError(400, 'Type your shop name to confirm');
    if (await db.deletionRequests.exists({ kind: 'shop', shop_id: shop.id, status: { $in: OPEN_DELETION } })) throw new InboxError(409, 'You already asked to delete this shop');
    const now = new Date();
    const reason = String(req.body?.reason ?? '').trim().slice(0, 500);
    await db.insert(db.deletionRequests, { kind: 'shop', shop_id: shop.id, shop_name: shop.name, requester: [req.user.email, req.user.phone].filter(Boolean).join(' · '),
      source: 'in_app', note: reason ? `Owner's reason: ${reason}` : '', due_at: new Date(now.getTime() + DUE_DAYS * DAY), logged_by: 'Seller app',
      timeline: [{ at: now, text: `Asked in the app by the owner, ${req.user.name}, signed in`, by: req.user.name }] });
    await audit(db, req.user, "Asked to delete the shop's account", { where: 'Profile' });
    res.status(201).json(await dataRequests(db, req.user));
  });

  router.post('/profile/delete-request/withdraw', auth, async (req, res) => {
    ownerOnly(req);
    const shop = await mainShop(db, req.user);
    const r = await db.deletionRequests.findOneAndUpdate({ kind: 'shop', shop_id: shop.id, status: { $in: OPEN_DELETION } },
      { $set: { status: 'rejected', reject_reason: 'Withdrawn by the owner', run_after: null }, $push: { timeline: { at: new Date(), text: 'Withdrawn by the owner in the app', by: req.user.name } } }, { lean: true });
    if (!r) throw new InboxError(404, 'There is no deletion request to withdraw');
    await audit(db, req.user, 'Withdrew the request to delete the shop', { where: 'Profile' });
    res.json(await dataRequests(db, req.user));
  });

  return router;
}
