import { Router } from 'express';
import { BUSINESS_TYPES } from '../../../src/dashboard/settings.js';
import { TYPE_LABEL } from './settingsExtras.js';
import { dhakaDayStart } from '../../../src/dashboard/util.js';
import { setting } from '../../../src/dashboard/settings.js';
import { fallbackState, setFallback } from '../../../src/ai/fallback.js';
import { record } from '../audit.js';
import { need } from '../permissions.js';
import { shopNames } from '../util.js';
import { teamSettings } from '../../../src/dashboard/team.js';

const DAY = 86_400_000;
const MIN = 60_000;
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
// AIQ-03: no per-shop reply-time promise exists yet, so an escalation waiting longer than this is late.
export const ESCALATION_SLA_MIN = 15;
// AIQ-10: a voice note or photo with no AI answer after this long is stuck.
export const STUCK_MIN = 5;
export const REVIEW_REASONS = ['Support ticket', 'Weekly review', 'Shop asked', 'Investigating a handoff', 'Investigating an escalation', 'Checking a made-up figure'];

// AIQ-02: handoff reasons are free text (the AI writes its own); these rules put them in buckets.
export const HANDOFF_BUCKETS = [
  ['angry', 'Angry customer', /angry|upset|complain|rude|abus|furious|রাগ|অভিযোগ/i],
  ['window', "Meta's 24-hour window closed", /reply window/i],
  ['limit', 'AI limit or credit', /many replies today|credit|spend cap|monthly cap|paused/i],
  ['order', "Order the AI couldn't finish", /couldn't (place|change) the order|couldn't change order/i],
  ['taken', 'Team took over', /^taken over$/i],
  ['payment', 'Payment proof', /payment proof|screenshot|trx ?id|transaction|paid|bkash|nagad|পেমেন্ট/i],
  ['person', 'Customer asked for a person', /person|human|someone|talk to|speak to|call me|real agent|মানুষ|কথা বল/i],
  ['bargain', 'Custom order or bargaining', /custom|bargain|negotiat|lower price|less price|wholesale|bulk|discount|দাম কম/i],
  ['unknown', "AI didn't know", /don't know|do not know|not sure|couldn't find|no information|not in the (shop )?info|doesn't have|unknown|জানি না/i],
  ['rule', 'Shop rule', /rule|policy|always hand|shop asked/i],
];
export function handoffBucket(reason = '', escalation = false) {
  if (escalation) return 'angry';
  return HANDOFF_BUCKETS.find(([, , re]) => re.test(reason))?.[0] ?? 'other';
}
const BUCKET_LABEL = Object.fromEntries([...HANDOFF_BUCKETS.map(([k, l]) => [k, l]), ['other', 'Other']]);

// AIQ-06: guardrail types for a reply that stated a figure the AI wasn't given (seller AI-10).
const INVENTED = ['invented_price', 'invented_discount', 'invented_stock'];

// AIQ-05: a shop's category as a business type key for Add to template (old names mapped, unknown → other).
const OLD_TYPE = { fashion: 'clothing', beauty: 'cosmetics', home: 'other', kids: 'other' };
const typeKeyOf = (c) => { const k = OLD_TYPE[String(c ?? '').toLowerCase()] ?? String(c ?? '').toLowerCase(); return BUSINESS_TYPES.includes(k) ? k : 'other'; };

// Names and phone numbers out of a question before it is shown across shops (AIQ-05).
export const scrub = (t = '') => String(t)
  .replace(/(\+?88)?[0০][1১][3-9৩-৯](?:[\s-]?[\d০-৯]){8}/g, '[phone]')
  .replace(/\S+@\S+\.\S+/g, '[email]')
  .replace(/\b(my name is|i am|ami|amar nam)\s+\S+/gi, '$1 [name]');

const human = { $or: [{ sender: 'human' }, { sender_user_id: { $ne: null } }] };

// AIQ-01: AI conversations in a window, and the ones a person never had to touch.
async function resolution(db, window) {
  const ai = await db.aiReplies.aggregate([
    { $match: { created_at: window, kind: 'reply', outcome: 'sent', conversation_id: { $ne: null } } },
    { $group: { _id: '$conversation_id', shop: { $first: { $ifNull: ['$shop_id', '$workspace_id'] } } } },
  ]);
  const ids = ai.map((a) => a._id);
  if (!ids.length) return { total: 0, resolved: 0, rate: null, shops: [] };
  const [byPerson, handed] = await Promise.all([
    db.messages.distinct('conversation_id', { conversation_id: { $in: ids }, direction: 'out', created_at: window, ...human }),
    db.handoffEvents.distinct('conversation_id', { conversation_id: { $in: ids }, created_at: window }),
  ]);
  const touched = new Set([...byPerson, ...handed]);
  const per = new Map();
  for (const a of ai) {
    const s = per.get(a.shop) ?? { id: a.shop, chats: 0, resolved: 0 };
    s.chats += 1;
    if (!touched.has(a._id)) s.resolved += 1;
    per.set(a.shop, s);
  }
  const resolved = ids.filter((id) => !touched.has(id)).length;
  return { total: ids.length, resolved, rate: pct(resolved, ids.length), shops: [...per.values()].map((s) => ({ ...s, rate: pct(s.resolved, s.chats) })) };
}

async function escalationStatus(db, e) {
  if (e.back_to_ai_at) return 'calmed';
  const took = await db.messages.exists({ conversation_id: e.conversation_id, direction: 'out', created_at: { $gte: e.created_at }, ...human });
  return took ? 'taken' : 'waiting';
}

// AIQ-10: voice notes and photos the AI hasn't answered yet, in shops where it should.
export async function mediaQueue(db, now = new Date()) {
  const since = new Date(now - 6 * 3_600_000);
  const msgs = await db.messages.find({ direction: 'in', created_at: { $gte: since }, 'attachments.type': { $in: ['audio', 'image'] } },
    { conversation_id: 1, workspace_id: 1, attachments: 1, created_at: 1 }).sort({ _id: -1 }).limit(500).lean();
  if (!msgs.length) return [];
  const convIds = [...new Set(msgs.map((m) => m.conversation_id))];
  const [convs, lastOut] = await Promise.all([
    db.conversations.find({ _id: { $in: convIds } }, { workspace_id: 1, channel_id: 1, ai_handoff: 1, spam: 1 }).lean(),
    db.messages.aggregate([{ $match: { conversation_id: { $in: convIds }, direction: 'out' } }, { $group: { _id: '$conversation_id', last: { $max: '$_id' } } }]),
  ]);
  const conv = new Map(convs.map((c) => [c._id, c]));
  const out = new Map(lastOut.map((o) => [o._id, o.last]));
  const wsIds = [...new Set(convs.map((c) => c.workspace_id))];
  const chIds = [...new Set(convs.map((c) => c.channel_id))];
  const [wss, chs] = await Promise.all([
    db.workspaces.find({ _id: { $in: wsIds } }, { name: 1, ai_mode: 1 }).lean(),
    db.channels.find({ _id: { $in: chIds } }, { ai_enabled: 1 }).lean(),
  ]);
  const ws = new Map(wss.map((w) => [w._id, w]));
  const ch = new Map(chs.map((c) => [c._id, c]));
  const seen = new Set();
  const jobs = [];
  for (const m of msgs) {
    const c = conv.get(m.conversation_id);
    if (!c || c.ai_handoff || c.spam || seen.has(c._id)) continue;
    seen.add(c._id); // the newest one per chat; answering it answers the rest
    if ((out.get(c._id) ?? 0) > m._id) continue;
    const w = ws.get(c.workspace_id);
    if (w?.ai_mode !== 'auto' || ch.get(c.channel_id)?.ai_enabled === false) continue;
    const audio = m.attachments.find((a) => a.type === 'audio');
    const failed = m.attachments.some((a) => a.transcript_failed || a.seen_failed);
    const age = now - new Date(m.created_at);
    jobs.push({ messageId: m._id, conversationId: c._id, shopId: c.workspace_id, shop: w?.name ?? '', type: audio ? 'voice' : 'photo',
      at: m.created_at, ageMin: Math.floor(age / MIN), state: failed ? 'failed' : age > STUCK_MIN * MIN ? 'stuck' : 'waiting' });
  }
  return jobs;
}

// AIQ-11: turns the fallback on when errors pass the threshold, and off after a healthy spell.
export async function autoFallback(db, now = new Date()) {
  const s = await fallbackState(db);
  const rate = async (minutes) => {
    const rows = await db.aiReplies.aggregate([{ $match: { created_at: { $gte: new Date(now - minutes * MIN) }, kind: { $ne: 'saved' }, outcome: { $ne: null } } },
      { $group: { _id: null, n: { $sum: 1 }, failed: { $sum: { $cond: [{ $eq: ['$outcome', 'failed'] }, 1, 0] } } } }]);
    const r = rows[0];
    return r && r.n >= 10 ? (r.failed / r.n) * 100 : null;
  };
  if (!s.on) {
    const r = await rate(s.windowMin);
    if (r != null && r >= s.threshold) return (await setFallback(db, { on: true, auto: true, since: now, by: 'automatic' }, 'automatic')) && 'on';
    return null;
  }
  if (s.auto && now - new Date(s.since) >= s.healthyMin * MIN) {
    const r = await rate(s.healthyMin);
    if (r == null || r < s.threshold) return (await setFallback(db, { on: false, auto: false, since: now, by: 'automatic' }, 'automatic')) && 'off';
  }
  return null;
}

// AI quality P1 (AIQ-01 to AIQ-06, AIQ-10 to AIQ-12). AIQ-09 (provider health) lives in health.js.
export function aiQualityRoutes(db, { config = {}, agent = null } = {}) {
  const router = Router();

  router.get('/ai-quality', need('view', 'see'), async (req, res) => {
    const days = [7, 30].includes(Number(req.query.days)) ? Number(req.query.days) : 7;
    const now = new Date();
    const from = new Date(now - days * DAY);
    const at = { $gte: from, $lt: now };
    const prevAt = { $gte: new Date(now - 2 * days * DAY), $lt: from };
    const today = dhakaDayStart(now);
    const [cur, prev, handoffs, escalations, weekEsc, teach, unanswered, guard, guardShops] = await Promise.all([
      resolution(db, at),
      resolution(db, prevAt),
      db.handoffEvents.find({ created_at: at }, { reason: 1, escalation: 1 }).lean(),
      db.handoffEvents.find({ escalation: true, created_at: { $gte: today } }).sort({ created_at: -1 }).limit(100).lean(),
      db.handoffEvents.countDocuments({ escalation: true, created_at: { $gte: new Date(now - 7 * DAY) } }),
      db.teachEvents.find({ created_at: at, kind: { $ne: 'self_test' } }).sort({ created_at: -1 }).limit(60).lean(),
      db.unanswered.aggregate([{ $match: { status: 'open' } }, { $group: { _id: '$key', question: { $first: '$question' }, count: { $sum: '$count' }, shops: { $addToSet: '$workspace_id' }, last: { $max: '$last_asked_at' } } },
        { $sort: { count: -1 } }, { $limit: 40 }]),
      db.aiReplies.aggregate([{ $match: { created_at: at, guardrail_hit: true } }, { $group: { _id: { $ifNull: ['$guardrail_type', 'other'] }, n: { $sum: 1 } } }, { $sort: { n: -1 } }]),
      db.aiReplies.aggregate([{ $match: { created_at: at, guardrail_hit: true } }, { $group: { _id: { $ifNull: ['$shop_id', '$workspace_id'] }, n: { $sum: 1 }, types: { $addToSet: '$guardrail_type' } } }, { $sort: { n: -1 } }, { $limit: 8 }]),
    ]);
    // AIQ-06: the latest replies held back for a made-up price, discount or stock count, with the figure.
    const invented = await db.aiReplies.find({ created_at: at, guardrail_type: { $in: INVENTED } }, { shop_id: 1, workspace_id: 1, conversation_id: 1, guardrail_type: 1, guardrail_detail: 1, created_at: 1 })
      .sort({ created_at: -1 }).limit(10).lean();

    // Escalations: the customer's message and where it stands now.
    const escConvs = new Map((await db.conversations.find({ _id: { $in: escalations.map((e) => e.conversation_id) } }, { workspace_id: 1 }).lean()).map((c) => [c._id, c]));
    // Each shop's own reply target (Settings > Team > SLA in the seller app), 15 minutes when not set.
    const targets = new Map((await db.workspaces.find({ _id: { $in: [...new Set(escalations.map((e) => e.shop_id))] } }, { 'settings.team': 1 }).lean()).map((w) => [w._id, teamSettings(w).replyMin]));
    const escRows = await Promise.all(escalations.map(async (e) => {
      const pick = { text: 1, transcript: 1, attachments: 1 };
      const msg = await db.messages.findOne({ conversation_id: e.conversation_id, direction: 'in', created_at: { $lte: e.created_at } }, pick).sort({ _id: -1 }).lean()
        ?? await db.messages.findOne({ conversation_id: e.conversation_id, direction: 'in' }, pick).sort({ _id: -1 }).lean();
      const status = await escalationStatus(db, e);
      return { id: e._id, shopId: e.shop_id, conversationId: e.conversation_id, brandId: escConvs.get(e.conversation_id)?.workspace_id ?? null,
        message: (msg?.text || msg?.transcript || msg?.attachments?.find((a) => a.transcript)?.transcript || '').slice(0, 200), status, at: e.created_at,
        targetMin: targets.get(e.shop_id) ?? ESCALATION_SLA_MIN, late: status === 'waiting' && now - new Date(e.created_at) > (targets.get(e.shop_id) ?? ESCALATION_SLA_MIN) * MIN };
    }));

    const bucketCount = new Map();
    for (const h of handoffs) { const k = handoffBucket(h.reason, h.escalation); bucketCount.set(k, (bucketCount.get(k) ?? 0) + 1); }

    const shopIds = [...invented.map((x) => x.shop_id ?? x.workspace_id), ...cur.shops.map((s) => s.id), ...escRows.map((e) => e.shopId), ...teach.map((t) => t.shop_id), ...unanswered.flatMap((u) => u.shops), ...guardShops.map((g) => g._id)];
    const names = await shopNames(db, shopIds);
    const cats = new Map((await db.workspaces.find({ _id: { $in: [...new Set(unanswered.flatMap((u) => u.shops))] } }, { category: 1 }).lean()).map((w) => [w._id, w.category || 'Other']));
    const ranked = cur.shops.filter((s) => s.chats >= 5).sort((a, b) => a.rate - b.rate);

    res.json({
      days,
      resolution: { rate: cur.rate, chats: cur.total, resolved: cur.resolved, prev: prev.rate, change: cur.rate != null && prev.rate != null ? Math.round((cur.rate - prev.rate) * 10) / 10 : null,
        worst: ranked.slice(0, 5).map((s) => ({ ...s, name: names.get(s.id) ?? '' })), best: ranked.slice(-3).reverse().map((s) => ({ ...s, name: names.get(s.id) ?? '' })) },
      handoffs: { total: handoffs.length, buckets: [...bucketCount.entries()].map(([key, n]) => ({ key, label: BUCKET_LABEL[key], count: n, share: pct(n, handoffs.length) })).sort((a, b) => b.count - a.count) },
      escalations: { today: escRows.map((e) => ({ ...e, shop: names.get(e.shopId) ?? '' })), week: weekEsc, slaMin: ESCALATION_SLA_MIN },
      teach: teach.map((t) => ({ id: t._id, kind: t.kind, shopId: t.shop_id, shop: names.get(t.shop_id) ?? '', version: t.ai_version, summary: t.detail?.summary ?? '', byStaff: Boolean(t.staff_id), at: t.created_at })),
      unanswered: unanswered.map((u) => ({ key: u._id, question: scrub(u.question), count: u.count, shops: u.shops.length, types: [...new Set(u.shops.map((s) => cats.get(s) ?? 'Other'))].slice(0, 3),
        typeKeys: [...new Set(u.shops.map((s) => typeKeyOf(cats.get(s))))], last: u.last })),
      templateTypes: BUSINESS_TYPES.map((k) => ({ key: k, label: TYPE_LABEL[k] ?? k })),
      guardrails: { total: guard.reduce((s, g) => s + g.n, 0), byType: guard.map((g) => ({ type: g._id, count: g.n })), shops: guardShops.map((g) => ({ id: g._id, name: names.get(g._id) ?? '', count: g.n, types: g.types.filter(Boolean) })),
        invented: invented.map((x) => ({ shopId: x.shop_id ?? x.workspace_id, name: names.get(x.shop_id ?? x.workspace_id) ?? '', type: x.guardrail_type, claim: x.guardrail_detail ?? '', conversationId: x.conversation_id, at: x.created_at })) },
    });
  });

  // AIQ-02: example handoffs for one reason.
  router.get('/ai-quality/handoffs', need('view', 'see'), async (req, res) => {
    const days = [7, 30].includes(Number(req.query.days)) ? Number(req.query.days) : 7;
    const list = await db.handoffEvents.find({ created_at: { $gte: new Date(Date.now() - days * DAY) } }).sort({ created_at: -1 }).limit(2000).lean();
    const rows = list.filter((h) => handoffBucket(h.reason, h.escalation) === req.query.reason).slice(0, 30);
    const names = await shopNames(db, rows.map((r) => r.shop_id));
    res.json({ label: BUCKET_LABEL[req.query.reason] ?? 'Other', handoffs: rows.map((h) => ({ id: h._id, shopId: h.shop_id, shop: names.get(h.shop_id) ?? '', conversationId: h.conversation_id, reason: h.reason, at: h.created_at, backToAi: Boolean(h.back_to_ai_at) })) });
  });

  // AIQ-10: the voice-note and photo queue.
  router.get('/ai-quality/queue', need('view', 'see'), async (_req, res) => {
    const jobs = await mediaQueue(db);
    const of = (type) => { const j = jobs.filter((x) => x.type === type); return { waiting: j.filter((x) => x.state === 'waiting').length, stuck: j.filter((x) => x.state !== 'waiting').length, oldestMin: j.length ? Math.max(...j.map((x) => x.ageMin)) : null }; };
    res.json({ voice: of('voice'), photo: of('photo'), jobs: jobs.sort((a, b) => b.ageMin - a.ageMin).slice(0, 50), stuckMin: STUCK_MIN });
  });

  router.post('/ai-quality/queue/:messageId/retry', need('pause'), async (req, res) => {
    if (!agent) return res.status(503).json({ error: 'The AI is not running on this server' });
    const id = Number(req.params.messageId);
    const job = (await mediaQueue(db)).find((j) => j.messageId === id);
    if (!job) return res.status(404).json({ error: 'That job is not waiting any more' });
    if (job.state === 'waiting') return res.status(409).json({ error: `Retry is for jobs stuck over ${STUCK_MIN} minutes` });
    // A failed transcription or photo is tried again from scratch.
    const m = await db.messages.findById(id, { attachments: 1 }).lean();
    await db.messages.updateOne({ _id: id }, { $set: { attachments: m.attachments.map(({ transcript_failed: _t, seen_failed: _s, ...a }) => a) } });
    await record(db, req, { action: 'ai_job_retried', shopId: job.shopId, shopName: job.shop, targetType: 'message', targetId: id, summary: `Retried a ${job.type === 'voice' ? 'voice note' : 'photo'} stuck ${job.ageMin} min` });
    agent.respond(job.conversationId, id).catch(() => {});
    res.json({ retried: true });
  });

  // AIQ-11: the fallback switch.
  router.get('/ai-quality/fallback', need('view', 'see'), async (_req, res) => {
    const s = await fallbackState(db);
    const since = new Date(Date.now() - 24 * 3_600_000);
    const models = await db.aiReplies.aggregate([{ $match: { created_at: { $gte: since }, kind: { $ne: 'saved' }, model: { $nin: ['', null, config.ai?.transcribeModel] } } }, { $group: { _id: '$model', n: { $sum: 1 } } }, { $sort: { n: -1 } }]);
    const total = models.reduce((x, m) => x + m.n, 0);
    const backup = config.ai?.fallbackModel && config.ai.fallbackModel !== 'off' && config.ai.fallbackModel !== config.ai?.model ? config.ai.fallbackModel : null;
    res.json({ ...s, main: config.ai?.model ?? '', backup, live: s.on && backup ? backup : config.ai?.model ?? '', share: models.map((m) => ({ model: m._id, replies: m.n, share: pct(m.n, total) })) });
  });

  router.post('/ai-quality/fallback', need('settings'), async (req, res) => {
    const on = req.body?.on === true;
    const reason = String(req.body?.reason ?? '').trim().slice(0, 300);
    if (!reason) return res.status(400).json({ error: 'Write why' });
    const backup = config.ai?.fallbackModel && config.ai.fallbackModel !== 'off' && config.ai.fallbackModel !== config.ai?.model;
    if (on && !backup) return res.status(400).json({ error: 'No backup model is set on this server (AI_FALLBACK_MODEL)' });
    const before = await fallbackState(db);
    const s = await setFallback(db, { on, auto: false, since: new Date(), by: req.staff.name }, req.staff.name);
    await record(db, req, { action: on ? 'ai_fallback_on' : 'ai_fallback_off', targetType: 'platform_setting', targetId: 'ai_fallback',
      summary: on ? `All AI replies moved to ${config.ai.fallbackModel}` : `AI replies back on ${config.ai?.model}`, before: { on: before.on }, after: { on }, reason });
    res.json(s);
  });

  // AIQ-12: one AI conversation with the trace of every AI reply. Needs a reason; written to the access log.
  router.post('/ai-quality/conversations/:id/open', need('open_chats'), async (req, res) => {
    const reason = String(req.body?.reason ?? '').trim();
    if (!REVIEW_REASONS.includes(reason)) return res.status(400).json({ error: 'Pick why you are opening this chat' });
    const note = String(req.body?.note ?? '').trim().slice(0, 300);
    const conv = await db.conversations.findById(Number(req.params.id)).lean();
    if (!conv) return res.status(404).json({ error: 'No such conversation' });
    const brand = await db.workspaces.findById(conv.workspace_id, { name: 1, brand_group: 1, settings: 1 }).lean();
    const shopId = brand?.brand_group ?? conv.workspace_id;
    const root = shopId === conv.workspace_id ? brand : await db.workspaces.findById(shopId, { name: 1, settings: 1 }).lean();
    // AB-08: a shop can say no to HeyQuicky reading its chats.
    if (setting(root ?? {}, 'privacy', {}).staff_review === false) return res.status(403).json({ error: 'This shop has turned off chat review by HeyQuicky' });
    const [messages, replies, contact] = await Promise.all([
      db.messages.find({ conversation_id: conv._id }, { direction: 1, text: 1, transcript: 1, attachments: 1, sender: 1, sent_by_ai: 1, sender_user_id: 1, ai_reply_id: 1, created_at: 1 }).sort({ _id: -1 }).limit(200).lean(),
      db.aiReplies.find({ conversation_id: conv._id }).sort({ _id: 1 }).limit(200).lean(),
      db.contacts.findById(conv.contact_id, { name: 1 }).lean(),
    ]);
    await db.insert(db.chatAccess, { staff_id: req.staff.id, staff_name: req.staff.name, shop_id: shopId, conversation_id: conv._id, reason, note, source: 'ai_review' });
    await record(db, req, { action: 'chat_opened', shopId, shopName: root?.name ?? '', targetType: 'conversation', targetId: conv._id, summary: `Opened an AI conversation for review (${reason})`, reason: note || reason });
    res.json({
      id: conv._id, shopId, shop: root?.name ?? '', brand: brand?.name ?? '', customer: contact?.name ?? '', handoff: conv.ai_handoff ? conv.ai_handoff_reason : null,
      messages: messages.reverse().map((m) => ({ id: m._id, dir: m.direction, who: m.direction === 'in' ? 'customer' : m.sent_by_ai || m.sender === 'ai' ? 'ai' : m.sender === 'saved_reply' ? 'saved' : m.sender === 'automation' ? 'automation' : 'team',
        text: m.text || m.transcript || '', media: (m.attachments ?? []).map((a) => ({ type: a.type, transcript: a.transcript ?? null })), aiReplyId: m.ai_reply_id, at: m.created_at })),
      trace: replies.map((r) => ({ id: r._id, kind: r.kind, outcome: r.outcome, model: r.model, provider: r.provider, version: r.version, language: r.language, type: r.message_type,
        steps: r.steps ?? [], sources: r.sources ?? [], summary: r.summary, guardrail: r.guardrail_hit ? r.guardrail_type || 'blocked' : null, error: r.error,
        tokens: { input: r.input_tokens, output: r.output_tokens, cached: r.cache_read_tokens }, cost: r.cost_bdt, tookMs: r.took_ms, rating: r.rating, at: r.created_at })),
    });
  });

  return router;
}
