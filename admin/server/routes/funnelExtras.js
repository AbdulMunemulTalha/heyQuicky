import { Router } from 'express';
import { need } from '../permissions.js';
import { shopSteps, FUNNEL_STEPS } from '../funnel.js';
import { sandboxOn } from '../../../src/dashboard/aiMode.js';
import { REAL_SHOP } from '../sandbox.js';

// Activation funnel in Phase 3: signup sources and signup answers (FN-04), Sandbox demo shop use (FN-05).
const DAY = 86_400_000;
const LIVE = FUNNEL_STEPS.findIndex(([k]) => k === 'live');
const PAID = FUNNEL_STEPS.findIndex(([k]) => k === 'first_payment');
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
export const SOURCE_LABEL = { meta_ad: 'Meta ads', social: 'Facebook / Instagram (not ads)', referral: 'Referral', search: 'Search', other: 'Other sites', direct: 'Direct / organic' };
// The sign-up questions (ONB-10) and their answers, in the order the form shows them.
export const QUESTIONS = {
  messages_per_day: ['Customer messages a day', { under_50: 'Under 50', '50_200': '50 to 200', '200_1000': '200 to 1,000', '1000_plus': '1,000 or more' }],
  team_size: ['Who answers messages', { just_me: 'Just me', '1_2': '1 or 2 people', '3_plus': '3 or more' }],
  ad_spend: ['Monthly ad spend', { none: 'No ads', under_20k: 'Under ৳20k', '20k_1lakh': '৳20k to ৳1 lakh', '1lakh_plus': 'Over ৳1 lakh' }],
};

// FN-04
export async function signupSources(db, { days = 90, now = new Date() } = {}) {
  const shops = await shopSteps(db, { since: new Date(now - days * DAY) });
  const rate = (list) => ({ signups: list.length, live: list.filter((s) => s.furthest >= LIVE).length, livePct: pct(list.filter((s) => s.furthest >= LIVE).length, list.length),
    paidPct: pct(list.filter((s) => s.furthest >= PAID).length, list.length) });
  const group = (key) => { const m = new Map(); for (const s of shops) { const k = key(s); if (k == null) continue; if (!m.has(k)) m.set(k, []); m.get(k).push(s); } return m; };
  const bySource = group((s) => s.source);
  const sources = Object.keys(SOURCE_LABEL).map((k) => ({ key: k, label: SOURCE_LABEL[k], ...rate(bySource.get(k) ?? []) })).filter((r) => r.signups);
  const campaigns = [...group((s) => s.campaign || null)].map(([k, list]) => ({ key: k, ...rate(list) })).sort((a, b) => b.signups - a.signups).slice(0, 10);
  const questions = Object.entries(QUESTIONS).map(([q, [label, answers]]) => {
    const by = group((s) => s.survey?.[q] ?? null);
    const answered = [...by.values()].reduce((n, l) => n + l.length, 0);
    return { key: q, label, answered, skipped: shops.length - answered,
      answers: Object.entries(answers).map(([a, text]) => ({ key: a, label: text, ...rate(by.get(a) ?? []), share: pct((by.get(a) ?? []).length, answered) })) };
  });
  return { days, total: rate(shops), sources, campaigns, questions };
}

// FN-05
export async function demoUsage(db, { days = 30, now = new Date() } = {}) {
  const since = new Date(now - days * DAY);
  const starts = await db.demoEvents.distinct('session', { kind: 'start', at: { $gte: since } });
  const base = { days, on: sandboxOn(), tried: starts.length };
  if (!starts.length) return { ...base, signedUp: 0, signedUpPct: null, medianMin: null, finishedPct: null, liveDemo: null, liveOthers: null, dropStep: null, steps: [] };
  const events = await db.demoEvents.find({ session: { $in: starts } }, { session: 1, kind: 1, step: 1, at: 1 }).sort({ at: 1 }).lean();
  const by = new Map();
  for (const e of events) { if (!by.has(e.session)) by.set(e.session, []); by.get(e.session).push(e); }
  const sessions = [...by.values()].map((list) => ({ session: list[0].session, start: list.find((e) => e.kind === 'start')?.at ?? list[0].at, end: list.at(-1).at,
    finished: list.some((e) => e.kind === 'finish'), step: Math.max(0, ...list.map((e) => e.step ?? 0)) }));
  const leads = await db.leads.find({ $or: [{ _id: { $in: starts } }, { lead_keys: { $in: starts } }], shop_id: { $ne: null } }, { shop_id: 1 }).lean();
  const demoShops = [...new Set(leads.map((l) => l.shop_id))];
  const [demoLive, others, othersLive] = await Promise.all([
    db.workspaces.countDocuments({ _id: { $in: demoShops }, went_live_at: { $ne: null } }),
    db.workspaces.countDocuments({ ...REAL_SHOP, brand_group: null, created_at: { $gte: since }, _id: { $nin: demoShops } }),
    db.workspaces.countDocuments({ ...REAL_SHOP, brand_group: null, created_at: { $gte: since }, _id: { $nin: demoShops }, went_live_at: { $ne: null } }),
  ]);
  // Where people who didn't finish stopped: the last tour step they reached.
  const stops = new Map();
  for (const s of sessions.filter((x) => !x.finished)) stops.set(s.step, (stops.get(s.step) ?? 0) + 1);
  const steps = [...stops].map(([step, n]) => ({ step, left: n })).sort((a, b) => a.step - b.step);
  const drop = [...steps].sort((a, b) => b.left - a.left)[0] ?? null;
  return { ...base, signedUp: demoShops.length, signedUpPct: pct(demoShops.length, starts.length),
    medianMin: (() => { const m = median(sessions.map((s) => (s.end - s.start) / 60_000)); return m == null ? null : Math.round(m * 10) / 10; })(),
    finishedPct: pct(sessions.filter((s) => s.finished).length, sessions.length),
    liveDemo: pct(demoLive, demoShops.length), liveOthers: pct(othersLive, others), dropStep: drop ? drop.step : null, steps };
}

export function funnelExtraRoutes(db) {
  const router = Router();
  router.get('/funnel/sources', need('view', 'see'), async (req, res) => {
    const days = [30, 90, 180].includes(Number(req.query.days)) ? Number(req.query.days) : 90;
    res.json(await signupSources(db, { days }));
  });
  router.get('/funnel/demo', need('view', 'see'), async (req, res) => {
    const days = [30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    res.json(await demoUsage(db, { days }));
  });
  return router;
}
