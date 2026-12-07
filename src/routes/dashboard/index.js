import { Router } from 'express';
import { requireAuth } from '../../auth.js';
import { InboxError } from '../../inbox.js';
import { allowedActions } from '../../dashboard/permissions.js';
import { modulesFor } from '../../dashboard/settings.js';
import { dashboardAuthRoutes } from './auth.js';
import { averageReplyCost } from '../../dashboard/credit.js';
import { announcementsFor } from '../../dashboard/announcements.js';
import { aiModeOf, practiceOn } from '../../dashboard/aiMode.js';
import { holdBanner } from '../../dashboard/adminHold.js';
import { recordClientError, recordError } from '../../dashboard/support.js';
import { featureTracker } from '../../dashboard/featureUse.js';
import { gateFeatures, flagsFor } from '../../dashboard/featureFlags.js';
import { sandboxGuard, isSandbox } from '../../dashboard/sandbox.js';

// Everything the dashboard needs, under /api/dash. Onboarding's routes in routes/api.js are untouched.
export function dashboardRoutes(db, config, ctx) {
  const router = Router();
  // AC-03: features flagged off for the shop are refused; ONB-09: so are real-world actions in a demo shop.
  const auth = sandboxGuard(db, gateFeatures(db, requireAuth(db)));
  const { adapters } = ctx;

  router.use(featureTracker(db)); // FA-01
  router.use(dashboardAuthRoutes(db, adapters));

  // What the shell needs on load: who you are, the shop, your brands, what you may do, and badge counts.
  router.get('/me', auth, async (req, res) => {
    const [user, workspace] = await Promise.all([
      db.users.findById(req.user.id).lean(),
      db.workspaces.findById(req.user.workspace_id).lean(),
    ]);
    const group = workspace.brand_group ?? workspace._id;
    // AI credit is shared by every brand, kept on the main shop.
    const credit = group === workspace._id ? workspace.credit_balance ?? 0 : (await db.workspaces.findById(group, { credit_balance: 1 }).lean())?.credit_balance ?? 0;
    const [brands, channels] = await Promise.all([
      db.workspaces.find({ $or: [{ _id: group }, { brand_group: group }] }, { name: 1, onboarding_step: 1 }).lean(),
      db.channels.find({ workspace_id: workspace._id }, { platform: 1, name: 1, needs_reconnect: 1 }).lean(),
    ]);
    res.json({
      user: {
        id: user._id, name: user.name, displayName: user.display_name || '', email: user.email, phone: user.phone ?? '',
        role: user.role, avatar: user.avatar || '', language: user.language ?? 'en', theme: user.theme ?? 'light',
        onDuty: user.on_duty !== false && user.is_online !== false,
      },
      workspace: {
        id: workspace._id, name: workspace.name, category: workspace.category, aiMode: aiModeOf(workspace), practice: practiceOn(),
        onboardingStep: workspace.onboarding_step, credit, sandbox: isSandbox(workspace),
        repliesLeft: Math.floor(credit / await averageReplyCost(db, workspace._id)), plan: workspace.plan ?? 'starter',
        wentLiveAt: workspace.went_live_at, modules: modulesFor(workspace),
        channels: channels.map((c) => ({ id: c._id, platform: c.platform, name: c.name, needsReconnect: Boolean(c.needs_reconnect) })),
        // AI replies pause at zero credit only when AI_CREDIT_ENFORCED is on (src/ai/metering.js).
        creditEnforced: Boolean(config.ai?.creditEnforced),
        // AC-02 / SHP-14: paused or suspended by HeyQuicky (shown as a banner).
        adminHold: holdBanner(group === workspace._id ? workspace.admin_state : (await db.workspaces.findById(group, { admin_state: 1 }).lean())?.admin_state),
        // Couriers marked connected but without keys can't book for real (outside test mode).
        couriersNeedKeys: config.dryRun ? [] : (await db.courierAccounts.find({ workspace_id: workspace._id, connected: true, credentials: { $in: ['', null] } }, { courier: 1 }).lean()).map((c) => c.courier),
      },
      brands: brands.map((b) => ({ id: b._id, name: b.name, current: b._id === workspace._id })),
      // AC-03: flagged seller features and whether each is on for this shop (features without a flag are on).
      features: await flagsFor(db, { _id: group, category: group === workspace._id ? workspace.category : (await db.workspaces.findById(group, { category: 1 }).lean())?.category }),
      can: allowedActions(req.user, workspace),
      badges: await badges(db, req.user, workspace),
      // AC-01: shown as a banner while HeyQuicky staff view the shop.
      impersonation: req.user.impersonation ? { staff: req.user.impersonation.staff_name, write: Boolean(req.user.impersonation.write), expiresAt: req.user.impersonation.expires_at } : null,
      support: { email: config.legal?.supportEmail || 'info@heyquicky.com', whatsapp: process.env.SUPPORT_WHATSAPP || '' },
    });
  });

  // "Ask for access" (frame 17, no permission): the owner gets a notification; repeats within an hour are dropped.
  router.post('/access-requests', auth, async (req, res) => {
    const what = String(req.body?.what ?? '').trim().slice(0, 60) || 'a page';
    const path = String(req.body?.path ?? '').trim();
    const link = /^\/[a-z0-9/_-]*$/i.test(path) ? path : '';
    await ctx.notify?.({ workspaceId: req.user.workspace_id, event: 'access', title: `${req.user.name} asked for access`, body: `to ${what}. Change their role in Settings → Team.`,
      link: '/settings/team', ref: `access:${req.user.id}:${link || what}` });
    res.json({ ok: true });
  });

  // UX-12 / SUP-05: errors from the seller's browser, shown in the admin console with the server ones.
  router.post('/client-errors', auth, async (req, res) => {
    const r = await recordClientError(db, { user: req.user, body: req.body, ua: req.get('user-agent') });
    if (!r.ok) return res.status(r.status).json({ error: r.error });
    res.status(204).end();
  });

  router.get('/badges', auth, async (req, res) => {
    const workspace = await db.workspaces.findById(req.user.workspace_id, { settings: 1 }).lean();
    res.json(await badges(db, req.user, workspace));
  });

  for (const mount of ctx.mounts ?? []) router.use(mount(db, config, { ...ctx, auth }));

  router.use((err, req, res, _next) => {
    if (err instanceof InboxError) {
      // SUP-05: server faults and coded errors (a Meta or courier failure) are kept for the support team.
      if (err.status >= 500 || err.code) recordError(db, { err, req, status: err.status });
      return res.status(err.status).json({ error: err.message, code: err.code });
    }
    if (err?.name === 'ValidationError') return res.status(400).json({ error: Object.values(err.errors)[0]?.message ?? 'Invalid input' });
    console.error(err);
    recordError(db, { err: { message: err?.message, code: 'SERVER_ERROR' }, req, status: 500 });
    res.status(500).json({ error: 'Something went wrong on our side. Your data is safe, try again.' });
  });

  return router;
}

// Sidebar badge counts: chats waiting for a person, orders to confirm, questions the AI couldn't answer, unread alerts.
export async function badges(db, user, workspace) {
  const ws = user.workspace_id;
  const seeAll = allowedActions(user, workspace).includes('see_all_chats');
  const mine = seeAll ? {} : { $or: [{ assigned_user_id: user.id }, { assigned_user_id: null }] };
  const [inbox, orders, agent, alerts, tickets, payments, news] = await Promise.all([
    db.conversations.countDocuments({ workspace_id: ws, status: 'open', spam: { $ne: true }, ai_handoff: true, ...mine }),
    db.orders.countDocuments({ workspace_id: ws, status: { $in: ['pending', 'confirmed', 'on_hold'] }, draft: { $ne: true } }),
    db.unanswered.countDocuments({ workspace_id: ws, status: 'open' }),
    db.notifications.countDocuments({ user_id: user.id, read_at: null, dismissed: false }),
    db.tickets.countDocuments({ workspace_id: ws, status: { $ne: 'solved' } }),
    db.payments.countDocuments({ workspace_id: ws, status: 'waiting' }),
    announcementsFor(db, user, { modules: modulesFor(workspace) }), // UX-04: the dot on Help
  ]);
  return { inbox, orders, agent, alerts, tickets, payments, whatsNew: news.unread };
}
