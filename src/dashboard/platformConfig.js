import { bdPhone } from './util.js';

// Platform settings the seller app reads (ST-01, ST-02, ST-03). Edited by a Founder in the admin console and saved in
// platform_settings. Pricing and starter credit are versioned: each save is a new version with a start date, and the
// version in effect is the newest one that has started. Read through a short cache so a hot path costs nothing.
export const PRICING_KEY = 'credit_pricing';
export const STARTER_KEY = 'starter_credit';
export const MODELS_KEY = 'ai_models';
export const REPLY_TYPES = ['text', 'voice', 'photo'];
export const DEFAULT_PACKS = [500, 1000, 2500, 5000].map((amount) => ({ amount, bonus_pct: 0 }));
const TTL = 30_000;
const cache = new Map(); // key -> { at, value }

export async function readSetting(db, key, { fresh = false } = {}) {
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < TTL) return hit.value;
  const value = (await db.platformSettings.findById(key).lean())?.value ?? null;
  cache.set(key, { at: Date.now(), value });
  return value;
}
export const clearSettingCache = () => cache.clear();

export async function writeSetting(db, key, value, by) {
  await db.platformSettings.updateOne({ _id: key }, { $set: { value, updated_by: by, updated_at: new Date() } }, { upsert: true });
  cache.delete(key);
}

// The newest version whose start date has passed.
export function inEffect(versions, now = new Date()) {
  return (versions ?? []).filter((v) => new Date(v.from) <= now).sort((a, b) => new Date(b.from) - new Date(a.from))[0] ?? null;
}

// ST-01: { prices: { text, voice, photo } | null, packs: [{ amount, bonus_pct }] }. Without prices, replies are charged at cost plus the markup.
export async function pricingNow(db, now = new Date()) {
  const v = inEffect((await readSetting(db, PRICING_KEY))?.versions, now);
  const prices = v?.prices && REPLY_TYPES.every((t) => Number(v.prices[t]) > 0) ? v.prices : null;
  return { prices, packs: v?.packs?.length ? v.packs : DEFAULT_PACKS, version: v };
}

// The flat price for one AI call, or null to charge at cost. Replies to a voice note or a photo cost that type's
// price (the transcription is then free); drafts cost the text price.
export function flatPrice(prices, kind, messageType) {
  if (!prices) return null;
  if (kind === 'voice') return 0;
  if (!['reply', 'comment', 'followup', 'draft'].includes(kind)) return null;
  return Number(prices[REPLY_TYPES.includes(messageType) ? messageType : 'text']);
}

// ST-03: { amount, trial_days, max_per_phone }. amount falls back to TRIAL_CREDIT.
export async function starterNow(db, now = new Date(), env = process.env) {
  const v = inEffect((await readSetting(db, STARTER_KEY))?.versions, now);
  return { amount: v ? Number(v.amount) || 0 : Number(env.TRIAL_CREDIT || 0), trial_days: v?.trial_days ?? null, max_per_phone: v?.max_per_phone ?? null, version: v };
}

// ST-02: { main, small, fallback, cache }. Empty values use the server's AI_MODEL / AI_FALLBACK_MODEL.
export async function modelsNow(db) {
  const v = (await readSetting(db, MODELS_KEY)) ?? {};
  return { main: v.main || '', small: v.small || '', fallback: v.fallback || '', cache: v.cache !== false };
}

// ST-03 anti-farming: has this owner's phone already had free starter credit on max other shops?
export async function starterLimitReached(db, shopId, max) {
  if (!(max > 0)) return false;
  const owner = await db.users.findOne({ workspace_id: shopId, role: 'owner' }, { phone: 1 }).lean();
  const phone = bdPhone(owner?.phone);
  if (!phone) return false;
  // Narrow by the last 4 digits, then compare the normalised number (01..., +8801..., 8801..., with spaces).
  const others = (await db.users.find({ role: 'owner', workspace_id: { $ne: shopId }, phone: new RegExp(`${phone.slice(-4)}$`) }, { workspace_id: 1, phone: 1 }).lean())
    .filter((u) => bdPhone(u.phone) === phone).map((u) => u.workspace_id);
  if (!others.length) return false;
  return (await db.credit.distinct('workspace_id', { workspace_id: { $in: others }, type: 'trial' })).length >= max;
}
