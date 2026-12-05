import { Router } from 'express';
import { InboxError } from '../../inbox.js';
import { ARTICLES, articleView, matchStrength, searchArticles } from '../../dashboard/helpArticles.js';
import { openTicket } from '../../dashboard/support.js';
import { teamId } from '../../dashboard/brands.js';
import { normalize } from '../../dashboard/autoAnswer.js';

// The page a path belongs to, for "Popular on this page".
export function pageOf(path) {
  const p = String(path ?? '/');
  if (p.startsWith('/agent/training')) return 'training';
  if (p.startsWith('/saved-replies')) return 'saved';
  if (p.startsWith('/orders')) return 'orders';
  const first = p.split('/')[1] || 'overview';
  return { comments: 'inbox', bookings: 'customers' }[first] ?? first;
}

// Phase 2 · Help (UX-03) and "Stuck? We'll call you" (ONB-11), frame "Help videos & help bot".
export function helpRoutes(db, config, { auth, agent, adapters }) {
  const router = Router();
  const lastCall = new Map();

  router.get('/help', auth, async (req, res) => {
    const lang = req.query.lang === 'bn' ? 'bn' : 'en';
    const page = pageOf(req.query.path);
    const popular = ARTICLES.filter((a) => a.pages.includes(page));
    res.json({
      page, popular: (popular.length ? popular : ARTICLES.slice(0, 4)).slice(0, 4).map((a) => articleView(a, lang)),
      all: ARTICLES.map((a) => articleView(a, lang)),
      aiReady: Boolean(agent?.status().available),
      support: { phone: process.env.SUPPORT_PHONE || '', whatsapp: config.topup?.supportWhatsapp || process.env.SUPPORT_WHATSAPP || '', email: config.legal?.supportEmail || '' },
    });
  });

  // "Ask Quicky Help": answered from the help articles, with a link to the right page.
  router.post('/help/ask', auth, async (req, res) => {
    const question = String(req.body?.question ?? '').trim().slice(0, 300);
    const lang = req.body?.lang === 'bn' ? 'bn' : 'en';
    if (!question) throw new InboxError(400, 'Ask a question');
    const found = searchArticles(question, lang, 3);
    // SUP-02: no help article covers it (staff look at these to plan help videos). Staff viewing a shop don't count.
    const gap = () => {
      const key = normalize(question).slice(0, 120);
      if (!key || req.user.impersonation) return;
      teamId(db, req.user.workspace_id).then((root) => db.insert(db.helpGaps, { workspace_id: root, user_id: req.user.id, question, key, lang })).catch(() => {});
    };
    if (agent?.status().available) {
      try {
        const out = await agent.helpAnswer(question, (found.length ? found : ARTICLES).map((a) => articleView(a, lang)), lang);
        if (out?.answer) {
          if (!out.link) gap(); // the AI says the articles don't cover it
          return res.json({ answer: out.answer, link: out.link || found[0]?.link || '', ai: true });
        }
      } catch { /* fall back to the articles */ }
    }
    const best = found[0];
    if (!best || matchStrength(question, best) < 2) gap();
    res.json(best ? { answer: articleView(best, lang).body, link: best.link, title: articleView(best, lang).title, ai: false }
      : { answer: '', link: '', ai: false, none: true });
  });

  // "Stuck? We'll call you": the HeyQuicky team gets the shop's name and number by email.
  router.post('/help/callback', auth, async (req, res) => {
    const key = req.user.workspace_id;
    if (Date.now() - (lastCall.get(key) ?? 0) < 60 * 60_000) throw new InboxError(429, 'We already have your request, we\'ll call you soon');
    const phone = String(req.body?.phone ?? '').replace(/[^\d+]/g, '').slice(0, 16);
    if (phone.replace(/\D/g, '').length < 10) throw new InboxError(400, 'Enter the number we should call');
    const note = String(req.body?.note ?? '').trim().slice(0, 500);
    const ws = await db.workspaces.findById(req.user.workspace_id, { name: 1 }).lean();
    const to = config.legal?.supportEmail;
    if (to && adapters?.email) {
      await adapters.email.send({ to, subject: `Call request: ${ws?.name ?? 'a shop'}`, text: `${req.user.name} (${req.user.email}) at ${ws?.name ?? ''} asked for a call.\nPhone: ${phone}\nPage: ${req.body?.path ?? ''}\n\n${note}` });
    }
    // SUP-04: before the shop is live this is a setup call; after, a support ticket (SUP-01).
    const root = await teamId(db, req.user.workspace_id);
    const shop = await db.workspaces.findById(root, { went_live_at: 1, onboarding_step: 1 }).lean();
    if (!shop?.went_live_at) {
      await db.insert(db.setupRequests, { shop_id: root, phone, need: 'setup', step: String(shop?.onboarding_step ?? ''), source: 'seller',
        notes: note ? [{ text: note, by: req.user.name, at: new Date() }] : [] });
    } else {
      await openTicket(db, { workspaceId: root, userId: req.user._id, channel: 'callback', subject: 'Call me back', text: note || 'Please call me.', phone, path: req.body?.path ?? '', by: req.user.name });
    }
    lastCall.set(key, Date.now());
    res.json({ ok: true });
  });

  // SUP-01: "Contact support" from the help bot. Adds to the shop's open ticket if there is one.
  router.post('/help/ticket', auth, async (req, res) => {
    const text = String(req.body?.text ?? '').trim().slice(0, 2000);
    if (!text) throw new InboxError(400, 'Tell us what you need help with');
    const root = await teamId(db, req.user.workspace_id);
    const open = await db.supportTickets.findOne({ shop_id: root, status: 'open' }).sort({ created_at: -1 }).lean();
    if (open) {
      await db.supportTickets.updateOne({ _id: open._id }, { $push: { messages: { from: 'seller', by: req.user.name, text, at: new Date(), via: 'help_bot' } }, $set: { last_activity_at: new Date() } });
      return res.json({ number: open.number, added: true });
    }
    const t = await openTicket(db, { workspaceId: root, userId: req.user._id, channel: 'help_bot', subject: String(req.body?.question || text).slice(0, 120), text,
      phone: req.user.phone ?? '', path: req.body?.path ?? '', by: req.user.name });
    res.json({ number: t.number, added: false });
  });

  // The shop's own help requests and HeyQuicky's replies.
  router.get('/help/tickets', auth, async (req, res) => {
    const root = await teamId(db, req.user.workspace_id);
    const rows = await db.supportTickets.find({ shop_id: root }).sort({ last_activity_at: -1 }).limit(20).lean();
    res.json({ tickets: rows.map((t) => ({ number: t.number, subject: t.subject, status: t.status, at: t.last_activity_at,
      messages: (t.messages ?? []).filter((m) => m.from !== 'note').map((m) => ({ from: m.from, text: m.text, at: m.at })) })) });
  });

  return router;
}
