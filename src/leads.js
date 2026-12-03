import { createHmac, timingSafeEqual } from 'node:crypto';
import { normalizeBdPhone } from './orders.js';
import { teamId } from './dashboard/brands.js';
import { fire } from './telemetry.js';

// Lead capture and stages (DATA-10, LD-01/02). A lead is one person who started signing up.
// Every browser key they used points at the same lead; fixes to a field update that lead,
// and a fix that matches another lead merges the two.

export const STAGES = ['captured', 'signed_up', 'page_connected', 'onboarding_complete', 'first_ai_order', 'paid', 'repeat_paid'];
export const SIDE_STAGES = ['churned', 'lost'];
export const LEAD_FIELDS = ['name', 'phone', 'email', 'shop_name'];
export const LEAD_KEY = /^[A-Za-z0-9_-]{16,64}$/;
export const CONSENT_VERSION = 'lead-note-2026-12';
const COLUMN = { name: 'name', phone: 'phone', email: 'email', shop_name: 'business_name' };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ATTRIBUTION = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'fbclid', 'fbc', 'fbp', 'referrer', 'lang', 'device'];

const rank = (stage) => STAGES.indexOf(stage);
const BN_DIGITS = /[০-৯]/g;

// The value as stored, or null when it isn't valid (an invalid value is never stored).
export function cleanField(field, value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  if (field === 'phone') return normalizeBdPhone(raw.replace(BN_DIGITS, (d) => String(d.charCodeAt(0) - 0x09E6)));
  if (field === 'email') { const e = raw.toLowerCase().slice(0, 120); return EMAIL.test(e) ? e : null; }
  if (field === 'name') return raw.slice(0, 80);
  if (field === 'shop_name') return raw.slice(0, 100);
  return null;
}

export function cleanAttribution(a) {
  if (!a || typeof a !== 'object') return null;
  const out = {};
  for (const k of ATTRIBUTION) if (a[k] != null && a[k] !== '') out[k] = String(a[k]).slice(0, 300);
  return Object.keys(out).length ? out : null;
}

export const activity = (db, leadId, type, meta = null, staffId = null) => db.insert(db.leadActivities, { lead_id: leadId, type, meta, staff_id: staffId });

export async function moveStage(db, lead, to, meta = null) {
  const from = lead.stage ?? null;
  if (from === to) return lead;
  const at = new Date();
  await db.leads.updateOne({ _id: lead._id }, { $set: { stage: to, stage_changed_at: at, updated_at: at } });
  await db.insert(db.leadStageEvents, { lead_id: lead._id, from_stage: from, to_stage: to, meta, at });
  return { ...lead, stage: to, stage_changed_at: at };
}

// Folds `drop` into `keep` (the older lead): keys, history and the furthest stage carry over.
export async function merge(db, keep, drop, { staffId = null } = {}) {
  await db.leads.deleteOne({ _id: drop._id });
  const set = { updated_at: new Date(), last_activity_at: new Date() };
  for (const col of ['name', 'business_name', 'phone', 'email']) if (!keep[col] && drop[col]) set[col] = drop[col];
  for (const col of ['user_id', 'shop_id', 'workspace_id', 'converted_at', 'first_attribution', 'owner_staff_id', 'last_attribution']) if (keep[col] == null && drop[col] != null) set[col] = drop[col];
  if ((drop.last_onboarding_step ?? 0) > (keep.last_onboarding_step ?? 0)) set.last_onboarding_step = drop.last_onboarding_step;
  if (drop.do_not_contact) Object.assign(set, { do_not_contact: true, opted_out_at: drop.opted_out_at ?? new Date() });
  await db.leads.updateOne({ _id: keep._id }, { $set: set,
    $addToSet: { lead_keys: { $each: [...(drop.lead_keys ?? []), drop._id] }, tags: { $each: drop.tags ?? [] }, paid_months: { $each: drop.paid_months ?? [] } } });
  for (const m of [db.leadStageEvents, db.leadActivities, db.leadFieldHistory, db.onboardingEvents]) await m.updateMany({ lead_id: drop._id }, { $set: { lead_id: keep._id } });
  await activity(db, keep._id, 'merged', { merged_lead_id: drop._id }, staffId);
  let merged = await db.leads.findById(keep._id).lean();
  const furthest = [keep.stage, drop.stage].filter((s) => rank(s) >= 0).sort((a, b) => rank(b) - rank(a))[0];
  if (furthest && rank(furthest) > rank(merged.stage)) merged = await moveStage(db, merged, furthest, { reason: 'merged' });
  return merged;
}

// Sets one field, merging with another lead that already has this phone or email.
async function setField(db, lead, field, value, { source, staffId = null, extra = {} } = {}) {
  const col = COLUMN[field];
  if (lead[col] === value) {
    if (Object.keys(extra).length) await db.leads.updateOne({ _id: lead._id }, { $set: extra });
    return { ...lead, ...extra };
  }
  if (field === 'phone' || field === 'email') {
    const other = await db.leads.findOne({ [col]: value, _id: { $ne: lead._id } }).lean();
    if (other) {
      const older = new Date(other.created_at) <= new Date(lead.created_at);
      lead = older ? await merge(db, other, lead, { staffId }) : await merge(db, lead, other, { staffId });
      if (lead[col] === value) return lead;
    }
  }
  const now = new Date();
  await db.leads.updateOne({ _id: lead._id }, { $set: { [col]: value, updated_at: now, last_activity_at: now, ...extra } });
  await db.insert(db.leadFieldHistory, { lead_id: lead._id, field, old_value: lead[col] || null, new_value: value, source });
  return { ...lead, [col]: value, ...extra };
}

async function byKey(db, key) {
  return db.leads.findOne({ $or: [{ lead_keys: key }, { _id: key }] }).lean();
}

// POST /api/leads/capture: one field left on step 1. Returns the lead, or null when ignored.
export async function capture(db, { leadKey, field, value, seq = 0, ts = Date.now(), attribution = null }) {
  if (!LEAD_KEY.test(String(leadKey ?? '')) || !LEAD_FIELDS.includes(field)) return null;
  const clean = cleanField(field, value);
  if (!clean) return null; // empty or invalid: keep what was saved
  const attr = cleanAttribution(attribution);
  return db.transaction(async () => {
    let lead = await byKey(db, leadKey);
    if (!lead && (field === 'phone' || field === 'email')) {
      lead = await db.leads.findOne({ [COLUMN[field]]: clean }).lean();
      if (lead) await db.leads.updateOne({ _id: lead._id }, { $addToSet: { lead_keys: leadKey } });
    }
    if (!lead) {
      lead = (await db.leads.create({ _id: leadKey, lead_keys: [leadKey], stage: 'captured', stage_changed_at: new Date(),
        first_attribution: attr, last_attribution: attr, marketing_consent: true, consent_text_version: CONSENT_VERSION, consent_at: new Date(), last_activity_at: new Date() })).toObject();
      await db.insert(db.leadStageEvents, { lead_id: lead._id, from_stage: null, to_stage: 'captured', meta: { source: 'capture' } });
    }
    // A slower, older request never overwrites a newer value for the same field.
    const last = lead.field_seq?.[field];
    const n = Number(seq) || 0;
    const t = Number(ts) || 0;
    if (last && (last.key === leadKey ? n <= last.seq : t < last.ts)) return null;
    const extra = { [`field_seq.${field}`]: { key: leadKey, seq: n, ts: t }, last_activity_at: new Date() };
    if (attr) extra.last_attribution = attr;
    if (attr && !lead.first_attribution) extra.first_attribution = attr;
    lead = await setField(db, lead, field, clean, { source: 'capture', extra });
    await activity(db, lead._id, 'field_captured', { field });
    return lead;
  });
}

// Finds the lead for a key, a user, a shop, or a phone / email.
export async function findLead(db, { leadKey, userId, workspaceId, phone, email } = {}) {
  if (leadKey && LEAD_KEY.test(String(leadKey))) { const l = await byKey(db, leadKey); if (l) return l; }
  if (userId) { const l = await db.leads.findOne({ user_id: userId }).lean(); if (l) return l; }
  if (workspaceId) {
    const shop = await teamId(db, workspaceId);
    const l = await db.leads.findOne({ $or: [{ shop_id: shop }, { workspace_id: shop }] }).sort({ created_at: 1 }).lean();
    if (l) return l;
  }
  const p = cleanField('phone', phone);
  if (p) { const l = await db.leads.findOne({ phone: p }).lean(); if (l) return l; }
  const e = cleanField('email', email);
  if (e) { const l = await db.leads.findOne({ email: e }).lean(); if (l) return l; }
  return null;
}

// Moves a lead forward. Never back; churned / lost can be set any time, and a later forward
// event brings the lead back into the pipeline.
export async function advance(db, who, stage, meta = null) {
  if (!STAGES.includes(stage) && !SIDE_STAGES.includes(stage)) throw new Error(`Unknown lead stage ${stage}`);
  return db.transaction(async () => {
    const lead = await findLead(db, who);
    if (!lead) return null;
    const current = lead.stage ?? 'captured';
    if (SIDE_STAGES.includes(stage) || SIDE_STAGES.includes(current) || rank(stage) > rank(current)) {
      if (SIDE_STAGES.includes(current) && !SIDE_STAGES.includes(stage) && rank(stage) < 0) return lead;
      return moveStage(db, lead, stage, meta);
    }
    return lead;
  });
}

// Account created: links the lead (by key, else phone / email, else a new one) and moves it to signed_up.
export async function signedUp(db, { leadKey, userId, workspaceId, name, phone, email, shopName, survey = null }) {
  return db.transaction(async () => {
    let lead = await findLead(db, { leadKey, phone, email });
    if (!lead) {
      const id = LEAD_KEY.test(String(leadKey ?? '')) ? String(leadKey) : `signup-${workspaceId}-${userId}`;
      lead = (await db.leads.create({ _id: id, lead_keys: [id], stage: 'captured', marketing_consent: true, consent_text_version: CONSENT_VERSION, consent_at: new Date() })).toObject();
    } else if (leadKey && LEAD_KEY.test(String(leadKey))) {
      await db.leads.updateOne({ _id: lead._id }, { $addToSet: { lead_keys: String(leadKey) } });
    }
    for (const [field, value] of [['name', name], ['shop_name', shopName], ['phone', phone], ['email', email]]) {
      const clean = cleanField(field, value);
      if (clean) lead = await setField(db, lead, field, clean, { source: 'signup' });
    }
    const now = new Date();
    const set = { user_id: userId, shop_id: workspaceId, workspace_id: workspaceId, converted_at: now, updated_at: now, last_activity_at: now };
    if (survey && Object.keys(survey).length) set.survey = survey;
    await db.leads.updateOne({ _id: lead._id }, { $set: set });
    lead = { ...lead, ...set };
    if (rank(lead.stage ?? 'captured') < rank('signed_up') || SIDE_STAGES.includes(lead.stage)) lead = await moveStage(db, lead, 'signed_up', { user_id: userId, shop_id: workspaceId });
    return lead;
  });
}

// Name, phone, email or shop name changed after sign-up (profile, settings, a later step, or staff).
export async function syncContact(db, userId, changes, { source = 'profile', staffId = null } = {}) {
  return db.transaction(async () => {
    let lead = await findLead(db, { userId });
    if (!lead) return null;
    for (const field of LEAD_FIELDS) {
      if (changes?.[field] === undefined) continue;
      const clean = cleanField(field, changes[field]);
      if (clean) lead = await setField(db, lead, field, clean, { source, staffId });
    }
    return lead;
  });
}

// The furthest onboarding step reached (1 to 11), only ever raised.
export async function onboardingStep(db, workspaceId, step) {
  const n = Number(step);
  if (!Number.isInteger(n) || n < 1) return null;
  const lead = await findLead(db, { workspaceId });
  if (!lead) return null;
  await db.leads.updateOne({ _id: lead._id, $or: [{ last_onboarding_step: null }, { last_onboarding_step: { $lt: n } }] }, { $set: { last_onboarding_step: n, last_activity_at: new Date() } });
  return lead._id;
}

// A successful payment: the first is `paid`, one in a later month is `repeat_paid`.
export async function paymentSucceeded(db, workspaceId, meta = null, now = new Date()) {
  return db.transaction(async () => {
    const lead = await findLead(db, { workspaceId });
    if (!lead) return null;
    const month = now.toISOString().slice(0, 7);
    const months = new Set(lead.paid_months ?? []);
    const stage = months.size === 0 ? 'paid' : months.has(month) ? null : 'repeat_paid';
    months.add(month);
    await db.leads.updateOne({ _id: lead._id }, { $set: { paid_months: [...months], last_activity_at: now } });
    if (!stage) return lead;
    return advance(db, { userId: lead.user_id, leadKey: lead._id }, stage, meta);
  });
}

// A lead activity that doesn't move the stage (connect_failed, payment_abandoned, note, ...).
export async function leadActivity(db, who, type, meta = null, staffId = null) {
  const lead = await findLead(db, who);
  if (!lead) return null;
  await db.leads.updateOne({ _id: lead._id }, { $set: { last_activity_at: new Date() } });
  return activity(db, lead._id, type, meta, staffId);
}

// The only way exports, audience syncs and nudges may pick leads: opted-out leads never come back.
export function contactable(db, filter = {}) {
  return db.leads.find({ ...filter, do_not_contact: { $ne: true } });
}

// Signed opt-out links in emails: the token proves the link came from us.
export function optOutToken(key, leadId) {
  return key ? createHmac('sha256', key).update(`opt-out:${leadId}`).digest('base64url') : null;
}

export async function optOut(db, { phone, email, lead, token } = {}, { key = null } = {}) {
  const ids = new Set();
  if (lead && token && key) {
    const want = Buffer.from(optOutToken(key, String(lead)));
    const got = Buffer.from(String(token));
    if (want.length === got.length && timingSafeEqual(want, got)) ids.add(String(lead));
  }
  const p = cleanField('phone', phone);
  const e = cleanField('email', email);
  for (const l of await db.leads.find({ $or: [...(p ? [{ phone: p }] : []), ...(e ? [{ email: e }] : []), { _id: '\u0000never' }] }, { _id: 1 }).lean()) ids.add(l._id);
  for (const id of ids) {
    const r = await db.leads.updateOne({ _id: id, do_not_contact: { $ne: true } }, { $set: { do_not_contact: true, opted_out_at: new Date(), marketing_consent: false } });
    if (r.modifiedCount) await activity(db, id, 'opted_out', { via: lead ? 'link' : p ? 'phone' : 'email' });
  }
  return ids.size;
}

// Fire-and-forget versions for the seller-side hooks: a lead problem never breaks the seller action.
export const lead = {
  signedUp: (db, args) => fire(() => signedUp(db, args), 'lead signup'),
  advance: (db, who, stage, meta) => fire(() => advance(db, who, stage, meta), 'lead stage'),
  syncContact: (db, userId, changes, opts) => fire(() => syncContact(db, userId, changes, opts), 'lead contact'),
  onboardingStep: (db, workspaceId, step) => fire(() => onboardingStep(db, workspaceId, step), 'lead step'),
  paymentSucceeded: (db, workspaceId, meta) => fire(() => paymentSucceeded(db, workspaceId, meta), 'lead payment'),
  activity: (db, who, type, meta) => fire(() => leadActivity(db, who, type, meta), 'lead activity'),
};
