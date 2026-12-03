import { Router } from 'express';
import { InboxError } from '../../inbox.js';
import { audit } from '../../dashboard/util.js';
import { addCredit } from '../../dashboard/credit.js';
import { starterNow, starterLimitReached } from '../../dashboard/platformConfig.js';
import { aiModes, practiceOn, stampAiMode } from '../../dashboard/aiMode.js';

// Top bar and sidebar actions: AI live / practice, on duty, language and theme.
export function shellRoutes(db, config, { auth, emit }) {
  const router = Router();

  // "AI live" = the AI replies to customers by itself; "Off" = it sends nothing. ("Practice", it only drafts
  // is switched off for now; see src/dashboard/aiMode.js.)
  router.post('/ai-mode', auth, async (req, res) => {
    if (req.user.role !== 'owner' && req.user.role !== 'admin') throw new InboxError(403, 'Only the owner or an admin can switch the AI live');
    const mode = req.body?.mode;
    if (mode === 'suggest' && !practiceOn()) throw new InboxError(400, 'Practice mode is not available');
    if (!aiModes().includes(mode)) throw new InboxError(400, 'Unknown AI mode');
    const ws = await db.workspaces.findById(req.user.workspace_id).lean();
    const set = { ai_mode: mode };
    // The free trial starts when the shop first goes live, not at sign-up (ONB-08, BIL-04).
    if (mode === 'auto' && !ws.went_live_at) {
      Object.assign(set, { went_live_at: new Date(), trial_started_at: new Date() });
      const starter = await starterNow(db);
      if (starter.trial_days) set.trial_ends_at = new Date(Date.now() + starter.trial_days * 86_400_000);
      if (starter.amount > 0 && !(await starterLimitReached(db, ws._id, starter.max_per_phone))) {
        await addCredit(db, ws._id, starter.amount, { type: 'trial', ref: 'Free starter credit' });
      }
    }
    await stampAiMode(db, ws._id, mode);
    await db.workspaces.updateOne({ _id: ws._id }, { $set: set });
    await audit(db, req.user, mode === 'auto' ? 'Switched the AI live' : mode === 'suggest' ? 'Switched the AI to practice' : 'Turned the AI off', { where: 'AI agent' });
    emit(ws._id, 'workspace', { aiMode: mode });
    res.json({ aiMode: mode });
  });

  router.post('/duty', auth, async (req, res) => {
    const onDuty = Boolean(req.body?.onDuty);
    await db.users.updateOne({ _id: req.user.id }, { $set: { on_duty: onDuty, is_online: onDuty } });
    emit(req.user.workspace_id, 'team', { userId: req.user.id, onDuty });
    res.json({ onDuty });
  });

  router.patch('/prefs', auth, async (req, res) => {
    const set = {};
    if (req.body?.language !== undefined) {
      if (!['en', 'bn'].includes(req.body.language)) throw new InboxError(400, 'Unknown language');
      set.language = req.body.language;
    }
    if (req.body?.theme !== undefined) {
      if (!['light', 'dark', 'system'].includes(req.body.theme)) throw new InboxError(400, 'Unknown theme');
      set.theme = req.body.theme;
    }
    await db.users.updateOne({ _id: req.user.id }, { $set: set });
    res.json(set);
  });

  return router;
}
