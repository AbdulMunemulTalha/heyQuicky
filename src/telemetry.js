import { teamId } from './dashboard/brands.js';
import { lead } from './leads.js';

// Data the admin console reads (DATA-01 to DATA-08). Every hook here is one call from code that
// already does the thing. A hook never blocks or breaks the seller action: writes are fire-and-forget
// and errors are only logged. TELEMETRY_ENABLED=false switches all of them off.

export const telemetryOn = (env = process.env) => env.TELEMETRY_ENABLED !== 'false';

let warned = 0;
// Runs a write without waiting for it. Returns the promise (resolved to null on error) for tests.
export function fire(work, label = 'telemetry') {
  if (!telemetryOn()) return Promise.resolve(null);
  return Promise.resolve().then(work).catch((err) => {
    if (warned++ < 20) console.warn(`${label} write failed: ${err.message}`);
    return null;
  });
}

// bn = Bangla script, banglish = Bangla written in English letters, en = English.
const BANGLISH = /\b(ami|apni|apnar|amar|tumi|ache|achhe|nai|nei|koto|dam|taka|kemon|ki|kivabe|keno|hobe|korbo|koren|chai|lagbe|dhonnobad|vai|bhai|apu|bhaiya|ji|jii|order|delivery|size|kalar|colour|pathan|pathabo|den|dibo|nibo|niben|ase|asen|bolen|bolun)\b/gi;
export function languageOf(text = '') {
  const t = String(text);
  if (/[ঀ-৿]/.test(t)) return 'bn';
  const words = t.split(/\s+/).filter(Boolean).length;
  if (!words) return null;
  const hits = (t.match(BANGLISH) ?? []).filter((w) => !['order', 'delivery', 'size', 'colour'].includes(w.toLowerCase())).length;
  return hits >= 1 && hits / words >= 0.15 ? 'banglish' : 'en';
}

const KIND_OF = { messenger: 'facebook_page', instagram: 'instagram', whatsapp: 'whatsapp' };

// DATA-03: a connection changed state or was checked. `platform` is a channel platform or a kind.
export function connectionEvent(db, { workspaceId, channelId = null, platform, externalId = null, status, event, errorCode = null, errorMessage = null, tokenType = null }) {
  return fire(async () => db.insert(db.connectionEvents, {
    shop_id: workspaceId ? await teamId(db, workspaceId) : null, brand_id: workspaceId ?? null, channel_id: channelId,
    kind: KIND_OF[platform] ?? platform, external_id: externalId == null ? null : String(externalId), status, event,
    error_code: errorCode == null ? null : String(errorCode), error_message: errorMessage ? String(errorMessage).slice(0, 300) : null,
    token_type: tokenType ?? (platform === 'whatsapp' ? 'system_user' : KIND_OF[platform] ? 'user' : null),
  }).then((row) => {
    if (event === 'connected' && workspaceId) onboardingEvent(db, { workspaceId, step: 'page_connected' });
    if (event === 'connected' && workspaceId) lead.advance(db, { workspaceId }, 'page_connected', { channel: platform, page_id: externalId });
    if (event === 'connect_failed' && workspaceId) lead.activity(db, { workspaceId }, 'connect_failed', { channel: platform, error_code: errorCode });
    return row;
  }), 'connection event');
}

export function messageTypeOf(message) {
  const types = (message?.attachments ?? []).map((a) => a.type);
  if (types.includes('audio')) return 'voice';
  if (types.includes('image')) return 'photo';
  return 'text';
}

// DATA-06: onboarding progress. `step` is an onboarding step name, or a milestone
// (signed_up | page_connected | went_live). Each step is recorded once per shop.
export function onboardingEvent(db, { workspaceId, userId = null, leadId = null, step }) {
  return fire(async () => {
    const shop = workspaceId ? await teamId(db, workspaceId) : null;
    if (shop && await db.onboardingEvents.exists({ shop_id: shop, step })) return null;
    return db.insert(db.onboardingEvents, { shop_id: shop, user_id: userId, lead_id: leadId, step });
  }, 'onboarding event');
}

// DATA-08a: a chat went from the AI to the team (handoff or take over).
export function handoffEvent(db, { workspaceId, conversationId, reason = '', from = 'ai', to = 'team', escalation = false }) {
  return fire(async () => db.insert(db.handoffEvents, {
    shop_id: await teamId(db, workspaceId), conversation_id: conversationId, reason: String(reason ?? '').slice(0, 300), from_actor: from, to_actor: to, escalation,
  }), 'handoff event');
}

// DATA-08a: the chat went back to the AI; closes its latest open handoff.
export function backToAi(db, conversationId) {
  return fire(() => db.handoffEvents.findOneAndUpdate({ conversation_id: conversationId, back_to_ai_at: null },
    { $set: { back_to_ai_at: new Date() } }, { sort: { created_at: -1, _id: -1 } }), 'handoff event');
}

// DATA-08b: the shop changed what the AI knows (teach | rule | publish | rollback | self_test).
export function teachEvent(db, { workspaceId, kind, aiVersion = null, detail = null, userId = null, staffId = null }) {
  return fire(async () => db.insert(db.teachEvents, {
    shop_id: await teamId(db, workspaceId), kind, ai_version: aiVersion, detail, user_id: userId, staff_id: staffId,
  }), 'teach event');
}
