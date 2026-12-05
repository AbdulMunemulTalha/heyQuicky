import { Router } from 'express';
import { dhakaDayStart } from '../../../src/dashboard/util.js';
import { dhakaDay } from '../../../src/dashboard/featureUse.js';
import { setting } from '../../../src/dashboard/settings.js';
import { record } from '../audit.js';
import { need } from '../permissions.js';
import { shopNames } from '../util.js';
import { scrub } from './aiQuality.js';

// AI quality P2: AIQ-07 self-test pass rate, AIQ-08 language mix, AIQ-13 weekly review sample.
const DAY = 86_400_000;
const REPLY_KINDS = ['reply', 'comment', 'followup'];
export const LANGS = { bn: 'Bangla', banglish: 'Banglish', en: 'English', other: 'Other / unknown' };
export const SCORES = ['good', 'okay', 'wrong'];
export const SAMPLE_SIZE = 20;
const SELFTEST_BAR = 80;
const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : null);

// The Monday (Dhaka) of the week `now` is in.
export function weekOf(now = new Date()) {
  const day = dhakaDayStart(now);
  const dow = new Date(+day + 6 * 3_600_000).getUTCDay();
  return dhakaDayStart(now, -((dow + 6) % 7));
}

// AIQ-07: each shop's latest finished self-test against the one before, worst first.
export async function selfTestData(db, { now = new Date() } = {}) {
  const runs = await db.selfTestRuns.aggregate([
    { $match: { status: 'done', tested: { $gt: 0 }, finished_at: { $gte: new Date(now - 60 * DAY) } } },
    { $sort: { finished_at: -1 } },
    { $group: { _id: '$workspace_id', runs: { $push: { at: '$finished_at', tested: '$tested', passed: '$passed', broke: '$broke', trigger: '$trigger', results: '$results' } } } },
  ]);
  const names = await shopNames(db, runs.map((r) => r._id));
  const shops = runs.map((r) => {
    const [last, before] = r.runs;
    const score = pct(last.passed, last.tested);
    const prev = before ? pct(before.passed, before.tested) : null;
    return { id: r._id, name: names.get(r._id) ?? '', score, prev, change: prev == null ? null : Math.round((score - prev) * 10) / 10, tested: last.tested, passed: last.passed,
      at: last.at, trigger: last.trigger,
      failed: (last.results ?? []).filter((x) => !x.pass).slice(0, 5).map((x) => ({ question: scrub(x.question).slice(0, 160), expected: scrub(x.expected).slice(0, 200), note: String(x.note ?? '').slice(0, 160), newlyBroken: Boolean(x.newly_broken) })) };
  });
  const recent = shops.filter((s) => now - new Date(s.at) <= 7 * DAY);
  return {
    bar: SELFTEST_BAR,
    average: recent.length ? Math.round((recent.reduce((t, s) => t + s.score, 0) / recent.length) * 10) / 10 : null,
    testedThisWeek: recent.length,
    dropped: shops.filter((s) => s.change != null && s.change < 0).length,
    below: shops.filter((s) => s.score < SELFTEST_BAR).sort((a, b) => a.score - b.score || (a.change ?? 0) - (b.change ?? 0)),
  };
}

// AIQ-08: customer messages the AI answered by language, and how often each language's chats were handed to a person.
export async function languageData(db, { from, to }) {
  const convs = await db.aiReplies.aggregate([
    { $match: { created_at: { $gte: from, $lt: to }, kind: { $in: REPLY_KINDS }, outcome: { $nin: ['failed', 'blocked'] } } },
    { $sort: { created_at: 1 } },
    { $group: { _id: '$conversation_id', language: { $last: '$language' }, replies: { $sum: 1 } } },
  ]);
  const handed = new Set(await db.handoffEvents.distinct('conversation_id', { created_at: { $gte: from, $lt: to }, conversation_id: { $in: convs.map((c) => c._id) } }));
  const by = new Map(Object.keys(LANGS).map((k) => [k, { replies: 0, chats: 0, handoffs: 0 }]));
  for (const c of convs) {
    const k = LANGS[c.language] ? c.language : 'other';
    const b = by.get(k);
    b.replies += c.replies; b.chats += 1; if (handed.has(c._id)) b.handoffs += 1;
  }
  const total = [...by.values()].reduce((t, b) => t + b.replies, 0);
  return { total, chats: convs.length, languages: [...by].map(([key, b]) => ({ key, label: LANGS[key], ...b, share: pct(b.replies, total), handoffRate: pct(b.handoffs, b.chats) })).filter((l) => l.replies || l.key !== 'other') };
}

// AIQ-13: 20 random AI conversations from the week before `monday`, from shops that allow HeyQuicky to review chats.
export async function pickSample(db, monday) {
  const week = dhakaDay(monday);
  if (await db.aiReviews.exists({ week })) return 0;
  const pool = await db.aiReplies.aggregate([
    { $match: { created_at: { $gte: new Date(+monday - 7 * DAY), $lt: monday }, kind: { $in: REPLY_KINDS }, outcome: 'sent', conversation_id: { $ne: null } } },
    { $group: { _id: '$conversation_id', brand: { $first: '$workspace_id' }, replies: { $sum: 1 } } },
    { $sample: { size: SAMPLE_SIZE * 10 } },
  ]);
  const brands = await db.workspaces.find({ _id: { $in: [...new Set(pool.map((p) => p.brand))] } }, { brand_group: 1, settings: 1 }).lean();
  const brandOf = new Map(brands.map((b) => [b._id, b]));
  const roots = new Map((await db.workspaces.find({ _id: { $in: [...new Set(brands.map((b) => b.brand_group ?? b._id))] } }, { settings: 1, admin_state: 1 }).lean()).map((w) => [w._id, w]));
  const picked = [];
  for (const p of pool) {
    const shopId = brandOf.get(p.brand)?.brand_group ?? p.brand;
    const root = roots.get(shopId);
    if (!root || setting(root, 'privacy', {}).staff_review === false) continue; // AB-08: the shop said no to chat review
    picked.push({ week, conversation_id: p._id, shop_id: shopId, brand_id: p.brand, ai_replies: p.replies });
    if (picked.length === SAMPLE_SIZE) break;
  }
  if (picked.length) await db.aiReviews.insertMany(picked, { ordered: false }).catch((err) => { if (err.code !== 11000) throw err; });
  return picked.length;
}

export async function reviewData(db, { now = new Date() } = {}) {
  const monday = weekOf(now);
  await pickSample(db, monday);
  const week = dhakaDay(monday);
  const [rows, history] = await Promise.all([
    db.aiReviews.find({ week }).sort({ _id: 1 }).lean(),
    db.aiReviews.aggregate([
      { $match: { week: { $gte: dhakaDay(new Date(+monday - 11 * 7 * DAY)) } } },
      { $group: { _id: '$week', sampled: { $sum: 1 }, scored: { $sum: { $cond: [{ $ne: ['$score', null] }, 1, 0] } }, good: { $sum: { $cond: [{ $eq: ['$score', 'good'] }, 1, 0] } },
        okay: { $sum: { $cond: [{ $eq: ['$score', 'okay'] }, 1, 0] } }, wrong: { $sum: { $cond: [{ $eq: ['$score', 'wrong'] }, 1, 0] } } } },
      { $sort: { _id: 1 } },
    ]),
  ]);
  const names = await shopNames(db, rows.map((r) => r.shop_id));
  return {
    week, size: SAMPLE_SIZE,
    sample: rows.map((r) => ({ id: String(r._id), conversationId: r.conversation_id, shopId: r.shop_id, shop: names.get(r.shop_id) ?? '', aiReplies: r.ai_replies,
      score: r.score, note: r.note, scoredBy: r.scored_by_name, scoredAt: r.scored_at })),
    history: history.map((h) => ({ week: h._id, ...h, _id: undefined, goodPct: pct(h.good, h.scored) })),
  };
}

export function aiQualityExtraRoutes(db) {
  const router = Router();

  router.get('/ai-quality/extras', need('view', 'see'), async (req, res) => {
    const days = [7, 30].includes(Number(req.query.days)) ? Number(req.query.days) : 7;
    const now = new Date();
    const [selftest, languages] = await Promise.all([selfTestData(db, { now }), languageData(db, { from: new Date(now - days * DAY), to: now })]);
    res.json({ days, selftest, languages });
  });

  router.get('/ai-quality/reviews', need('view', 'see'), async (_req, res) => res.json(await reviewData(db)));

  // Score one sampled conversation. Reading it goes through the logged "open conversation" route first.
  router.post('/ai-quality/reviews/:id', need('open_chats'), async (req, res) => {
    const score = String(req.body?.score ?? '');
    if (!SCORES.includes(score)) return res.status(400).json({ error: 'Score it Good, Okay or Wrong' });
    const note = String(req.body?.note ?? '').trim().slice(0, 500);
    if (score === 'wrong' && !note) return res.status(400).json({ error: 'Say what was wrong' });
    let before;
    try { before = await db.aiReviews.findById(req.params.id).lean(); } catch { before = null; }
    if (!before) return res.status(404).json({ error: 'Not in the sample' });
    const opened = await db.chatAccess.exists({ staff_id: req.staff.id, conversation_id: before.conversation_id, created_at: { $gte: new Date(Date.now() - DAY) } });
    if (!opened) return res.status(400).json({ error: 'Open the conversation before scoring it' });
    const after = await db.aiReviews.findOneAndUpdate({ _id: before._id }, { $set: { score, note, scored_by: req.staff.id, scored_by_name: req.staff.name, scored_at: new Date() } }, { new: true }).lean();
    const name = (await shopNames(db, [before.shop_id])).get(before.shop_id) ?? '';
    await record(db, req, { action: 'ai_review_scored', shopId: before.shop_id, shopName: name, targetType: 'conversation', targetId: before.conversation_id,
      summary: `Weekly review: scored an AI conversation ${score}`, before: { score: before.score }, after: { score }, reason: note });
    res.json(after);
  });

  return router;
}
