import { Router } from 'express';
import { need } from '../permissions.js';
import { record } from '../audit.js';
import { PRICES } from '../../../src/ai/pricing.js';
import { fallbackState, setFallback } from '../../../src/ai/fallback.js';
import { TOPUP_MIN, TOPUP_MAX } from '../../../src/dashboard/credit.js';
import { PRICING_KEY, STARTER_KEY, MODELS_KEY, REPLY_TYPES, DEFAULT_PACKS, readSetting, writeSetting, inEffect, modelsNow } from '../../../src/dashboard/platformConfig.js';

// Platform settings (ST-01 credit pricing, ST-02 AI models, ST-03 starter credit). Founder only.
const DAY = 86_400_000;
const REPLY_KINDS = ['reply', 'comment', 'followup'];
const num = (v) => (v === '' || v == null ? NaN : Number(v));
const round2 = (n) => Math.round(n * 100) / 100;
export const MODEL_CHOICES = Object.keys(PRICES);

// When a new version starts: now, or a date in the future (no back-dating).
function startDate(v) {
  if (!v) return new Date();
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw Object.assign(new Error('Start date is not a date'), { status: 400 });
  return d < new Date() ? new Date() : d;
}

export function settingsRoutes(db, { config = {} } = {}) {
  const router = Router();
  const founder = need('settings');

  // Real AI cost per reply in the last 30 days, by the type of message answered. A voice reply also pays for
  // transcribing the voice note.
  async function costPerReply() {
    const since = new Date(Date.now() - 30 * DAY);
    const [byType, voice] = await Promise.all([
      db.aiReplies.aggregate([{ $match: { created_at: { $gte: since }, kind: { $in: REPLY_KINDS }, outcome: { $nin: ['failed', 'blocked'] } } },
        { $group: { _id: { $ifNull: ['$message_type', 'text'] }, n: { $sum: 1 }, cost: { $sum: '$cost_bdt' } } }]),
      db.aiReplies.aggregate([{ $match: { created_at: { $gte: since }, kind: 'voice' } }, { $group: { _id: null, n: { $sum: 1 }, cost: { $sum: '$cost_bdt' } } }]),
    ]);
    const out = {};
    for (const t of REPLY_TYPES) {
      const g = byType.find((x) => x._id === t);
      const per = g?.n ? g.cost / g.n : null;
      const transcribe = t === 'voice' && voice[0]?.n ? voice[0].cost / voice[0].n : 0;
      out[t] = { replies: g?.n ?? 0, cost: per == null ? null : round2(per + transcribe) };
    }
    return out;
  }
  const marginOf = (prices, cost) => Object.fromEntries(REPLY_TYPES.map((t) => {
    const p = Number(prices?.[t]);
    const c = cost[t].cost;
    return [t, p > 0 && c != null ? { per: round2(p - c), pct: Math.round(((p - c) / p) * 100) } : null];
  }));

  router.get('/settings/platform', founder, async (_req, res) => {
    const now = new Date();
    const [pricing, starter, models, fallback, cost] = await Promise.all([
      readSetting(db, PRICING_KEY, { fresh: true }), readSetting(db, STARTER_KEY, { fresh: true }), modelsNow(db), fallbackState(db), costPerReply(),
    ]);
    const pv = inEffect(pricing?.versions, now);
    const sv = inEffect(starter?.versions, now);
    const usd = config.ai?.usdToBdt ?? 122;
    res.json({
      pricing: { current: pv, versions: [...(pricing?.versions ?? [])].reverse(), cost, margin: marginOf(pv?.prices, cost), defaultPacks: DEFAULT_PACKS,
        markupPct: config.ai?.markupPct ?? 0, usdToBdt: usd, min: TOPUP_MIN, max: TOPUP_MAX },
      models: { ...models, defaults: { main: config.ai?.model ?? '', fallback: config.ai?.fallbackModel ?? '' }, choices: MODEL_CHOICES,
        threshold: fallback.threshold, windowMin: fallback.windowMin, fallbackOn: fallback.on },
      starter: { current: sv, versions: [...(starter?.versions ?? [])].reverse(), envAmount: Number(process.env.TRIAL_CREDIT || 0) },
    });
  });

  // ST-01: a new pricing version. Prices per reply type in taka, top-up packs with an optional bonus.
  router.post('/settings/pricing', founder, async (req, res) => {
    const prices = {};
    for (const t of REPLY_TYPES) {
      const p = num(req.body?.prices?.[t]);
      if (!(p > 0) || p > 100) return res.status(400).json({ error: `Price for a ${t} reply must be between ৳0.01 and ৳100` });
      prices[t] = round2(p);
    }
    const raw = Array.isArray(req.body?.packs) ? req.body.packs : [];
    if (!raw.length || raw.length > 6) return res.status(400).json({ error: 'Add 1 to 6 top-up packs' });
    const packs = [];
    for (const p of raw) {
      const amount = Math.round(num(p?.amount));
      const bonus = num(p?.bonus_pct ?? 0);
      if (!(amount >= TOPUP_MIN && amount <= TOPUP_MAX)) return res.status(400).json({ error: `Pack amounts must be ৳${TOPUP_MIN} to ৳${TOPUP_MAX.toLocaleString('en-IN')}` });
      if (!(bonus >= 0 && bonus <= 50)) return res.status(400).json({ error: 'Bonus must be 0% to 50%' });
      if (packs.some((x) => x.amount === amount)) return res.status(400).json({ error: `৳${amount} is listed twice` });
      packs.push({ amount, bonus_pct: Math.round(bonus) });
    }
    packs.sort((a, b) => a.amount - b.amount);
    let from;
    try { from = startDate(req.body?.from); } catch (err) { return res.status(err.status).json({ error: err.message }); }
    const before = (await readSetting(db, PRICING_KEY, { fresh: true })) ?? { versions: [] };
    const prev = inEffect(before.versions);
    const version = { n: (before.versions?.length ?? 0) + 1, prices, packs, from, note: String(req.body?.note ?? '').trim().slice(0, 200), by: req.staff.name, at: new Date() };
    await writeSetting(db, PRICING_KEY, { versions: [...(before.versions ?? []), version] }, req.staff.name);
    const cost = await costPerReply();
    await record(db, req, { action: 'pricing_changed', targetType: 'platform_setting', targetId: PRICING_KEY,
      summary: `Pricing v${version.n} from ${from.toISOString().slice(0, 10)}: text ৳${prices.text}, voice ৳${prices.voice}, photo ৳${prices.photo}; packs ${packs.map((p) => `৳${p.amount}${p.bonus_pct ? ` +${p.bonus_pct}%` : ''}`).join(', ')}`,
      before: prev ? { prices: prev.prices, packs: prev.packs } : null, after: { prices, packs, from }, reason: version.note });
    res.status(201).json({ version, margin: marginOf(prices, cost) });
  });

  // ST-02: which models answer, the fallback and its threshold, and prompt caching.
  router.post('/settings/models', founder, async (req, res) => {
    const pick = (v, { allowOff = false } = {}) => {
      const s = String(v ?? '').trim();
      if (!s) return '';
      if (allowOff && s === 'off') return 'off';
      if (!MODEL_CHOICES.includes(s)) throw Object.assign(new Error(`${s} is not a model we have prices for`), { status: 400 });
      return s;
    };
    let value;
    try {
      value = { main: pick(req.body?.main), small: pick(req.body?.small), fallback: pick(req.body?.fallback, { allowOff: true }), cache: req.body?.cache !== false };
    } catch (err) { return res.status(err.status).json({ error: err.message }); }
    const threshold = num(req.body?.threshold);
    const windowMin = num(req.body?.windowMin);
    if (!(threshold >= 1 && threshold <= 50)) return res.status(400).json({ error: 'Threshold must be 1% to 50%' });
    if (!(windowMin >= 1 && windowMin <= 60)) return res.status(400).json({ error: 'Window must be 1 to 60 minutes' });
    const main = value.main || config.ai?.model;
    const backup = value.fallback === 'off' ? null : value.fallback || config.ai?.fallbackModel;
    if (backup && backup === main) return res.status(400).json({ error: 'The fallback must be a different model from the main one' });
    const before = await modelsNow(db);
    const fbBefore = await fallbackState(db);
    await writeSetting(db, MODELS_KEY, value, req.staff.name);
    await setFallback(db, { threshold, windowMin }, req.staff.name);
    await record(db, req, { action: 'ai_models_changed', targetType: 'platform_setting', targetId: MODELS_KEY,
      summary: `Main ${main}, fallback ${backup ?? 'off'} at ${threshold}% over ${windowMin} min, caching ${value.cache ? 'on' : 'off'}`,
      before: { ...before, threshold: fbBefore.threshold, windowMin: fbBefore.windowMin }, after: { ...value, threshold, windowMin } });
    res.json({ ...value, threshold, windowMin });
  });

  // ST-03: starter credit for new shops, the trial length, and how many shops one phone can get it for.
  router.post('/settings/starter', founder, async (req, res) => {
    const amount = num(req.body?.amount);
    if (!(amount >= 0 && amount <= 5000)) return res.status(400).json({ error: 'Starter credit must be ৳0 to ৳5,000' });
    const days = req.body?.trialDays === '' || req.body?.trialDays == null ? null : num(req.body.trialDays);
    if (days != null && !(Number.isInteger(days) && days >= 1 && days <= 90)) return res.status(400).json({ error: 'Trial length must be 1 to 90 days, or empty for no end' });
    const max = req.body?.maxPerPhone === '' || req.body?.maxPerPhone == null ? null : num(req.body.maxPerPhone);
    if (max != null && !(Number.isInteger(max) && max >= 1 && max <= 20)) return res.status(400).json({ error: 'Shops per phone must be 1 to 20, or empty for no limit' });
    let from;
    try { from = startDate(req.body?.from); } catch (err) { return res.status(err.status).json({ error: err.message }); }
    const before = (await readSetting(db, STARTER_KEY, { fresh: true })) ?? { versions: [] };
    const prev = inEffect(before.versions);
    const version = { n: (before.versions?.length ?? 0) + 1, amount: round2(amount), trial_days: days, max_per_phone: max, from, note: String(req.body?.note ?? '').trim().slice(0, 200), by: req.staff.name, at: new Date() };
    await writeSetting(db, STARTER_KEY, { versions: [...(before.versions ?? []), version] }, req.staff.name);
    await record(db, req, { action: 'starter_credit_changed', targetType: 'platform_setting', targetId: STARTER_KEY,
      summary: `Starter credit v${version.n} from ${from.toISOString().slice(0, 10)}: ৳${version.amount}, ${days ? `${days}-day trial` : 'no trial end'}, ${max ? `${max} shop${max === 1 ? '' : 's'} per phone` : 'no phone limit'}`,
      before: prev ? { amount: prev.amount, trial_days: prev.trial_days, max_per_phone: prev.max_per_phone } : null, after: { amount: version.amount, trial_days: days, max_per_phone: max, from }, reason: version.note });
    res.status(201).json({ version });
  });

  return router;
}
