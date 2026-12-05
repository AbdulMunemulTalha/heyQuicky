import { Router } from 'express';
import { InboxError } from '../../inbox.js';
import { modulesFor } from '../../dashboard/settings.js';
import { announcementsFor, markSeen, markClicked } from '../../dashboard/announcements.js';

// UX-04 · Help → What's new and the announcement bar.
export function whatsNewRoutes(db, _config, { auth }) {
  const router = Router();
  const load = async (req) => {
    const ws = await db.workspaces.findById(req.user.workspace_id).lean();
    const u = await db.users.findById(req.user.id, { language: 1 }).lean();
    const lang = req.query.lang === 'bn' || req.query.lang === 'en' ? req.query.lang : u?.language ?? 'en';
    return announcementsFor(db, req.user, { lang, modules: modulesFor(ws) });
  };

  router.get('/whats-new', auth, async (req, res) => res.json(await load(req)));

  // Opening the tab reads everything (and counts as seen for AC-06's stats).
  router.post('/whats-new/seen', auth, async (req, res) => {
    const before = await load(req);
    await db.users.updateOne({ _id: req.user.id }, { $set: { whats_new_seen_at: new Date() } });
    if (!req.user.impersonation) await markSeen(db, req.user, before.items.map((i) => i.id)).catch(() => {});
    res.json(await load(req));
  });

  // AC-06: the seller opened an announcement's link or video.
  router.post('/whats-new/:id/click', auth, async (req, res) => {
    if (!req.user.impersonation) await markClicked(db, req.user, req.params.id).catch(() => {});
    res.json({ ok: true });
  });

  router.post('/whats-new/:id/dismiss', auth, async (req, res) => {
    const id = String(req.params.id).slice(0, 80);
    if (!/^[a-z0-9-]+$/i.test(id)) throw new InboxError(400, 'Unknown announcement');
    await db.users.updateOne({ _id: req.user.id }, { $addToSet: { dismissed_bars: id } });
    if (!req.user.impersonation) await markSeen(db, req.user, [id]).catch(() => {});
    res.json(await load(req));
  });

  return router;
}
