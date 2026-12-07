import { graphRequest } from '../platforms/meta.js';
import { connectionEvent } from '../telemetry.js';

// AB-02 · WhatsApp number quality rating. Meta rates every WhatsApp business number GREEN / YELLOW / RED by how
// customers react to its messages; a RED number gets its messaging limit cut or is blocked. We store it on the
// channel (`wa_quality`: { rating, tier, event, changed_at, checked_at }) from two sources:
//  1. the `phone_number_quality_update` webhook on the WhatsApp Business Account (instant), and
//  2. a check that reads `quality_rating` and `messaging_limit_tier` from the Graph API: within minutes of a number
//     being connected, then every 6 hours (so it works even before the webhook field is turned on in the Meta app).

export const RATINGS = ['GREEN', 'YELLOW', 'RED', 'UNKNOWN'];
const RECHECK_MS = 6 * 3_600_000;
const digits = (s) => String(s ?? '').replace(/\D/g, '');
const rating = (r) => (RATINGS.includes(String(r ?? '').toUpperCase()) ? String(r).toUpperCase() : 'UNKNOWN');

// { object: 'whatsapp_business_account', entry: [{ id: WABA, changes: [{ field: 'phone_number_quality_update',
//   value: { display_phone_number, event: FLAGGED | UNFLAGGED | UPGRADE | DOWNGRADE | ..., current_limit } }] }] }
export function parseQualityEvents(body) {
  if (body?.object !== 'whatsapp_business_account') return [];
  const out = [];
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field !== 'phone_number_quality_update') continue;
      const v = change.value ?? {};
      if (!v.display_phone_number) continue;
      out.push({ wabaId: String(entry.id ?? ''), number: digits(v.display_phone_number), event: String(v.event ?? '').toUpperCase(),
        tier: v.current_limit ? String(v.current_limit) : null });
    }
  }
  return out;
}

async function readFromMeta(config, channel, fetchImpl) {
  if (!channel.access_token || config.dryRun) return null;
  const d = await graphRequest(`https://graph.facebook.com/${config.meta.graphVersion}/${channel.external_id}?fields=quality_rating,messaging_limit_tier`,
    { accessToken: channel.access_token, fetchImpl });
  return { rating: rating(d.quality_rating), tier: d.messaging_limit_tier ?? null };
}

// Saves a rating; when it changes, records it for the admin console and tells the shop's screens.
export async function saveQuality(db, channel, { rating: r, tier = null, event = null }, { emit = () => {}, now = new Date() } = {}) {
  const before = channel.wa_quality ?? null;
  const changed = !before || before.rating !== r || (tier && before.tier !== tier);
  const next = { rating: r, tier: tier ?? before?.tier ?? null, event: event ?? before?.event ?? null, changed_at: changed ? now : before.changed_at ?? now, checked_at: now };
  await db.channels.updateOne({ _id: channel._id }, { $set: { wa_quality: next } });
  if (changed && before) {
    connectionEvent(db, {
      workspaceId: channel.workspace_id, channelId: channel._id, platform: 'whatsapp', externalId: channel.external_id,
      status: r === 'RED' ? 'broken' : r === 'YELLOW' ? 'warning' : 'ok', event: 'quality_changed', errorCode: r === 'GREEN' ? null : `quality_${r.toLowerCase()}`,
      errorMessage: r === 'GREEN' || r === 'UNKNOWN' ? null : `WhatsApp quality rating is ${r}${next.tier ? ` (limit ${next.tier})` : ''}`,
    });
    emit(channel.workspace_id, 'channels', null);
  }
  return { changed, quality: next };
}

// The webhook: find the number, read the exact rating from Meta (the event alone doesn't carry it).
export async function applyQualityEvent(db, config, ev, { fetchImpl = globalThis.fetch, emit = () => {}, now = new Date() } = {}) {
  const list = await db.channels.find({ platform: 'whatsapp', ...(ev.wabaId ? { waba_id: ev.wabaId } : {}) }).lean();
  const channel = list.find((c) => digits(c.display_number) === ev.number) ?? (list.length === 1 && !list[0].display_number ? list[0] : null);
  if (!channel) return { ignored: 'unknown number' };
  let read = null;
  try { read = await readFromMeta(config, channel, fetchImpl); } catch { /* fall back to what the event says */ }
  const r = read?.rating && read.rating !== 'UNKNOWN' ? read.rating
    : ev.event === 'FLAGGED' ? 'RED' : ev.event === 'UNFLAGGED' ? 'GREEN' : channel.wa_quality?.rating ?? 'UNKNOWN';
  return { channelId: channel._id, ...(await saveQuality(db, channel, { rating: r, tier: read?.tier ?? ev.tier, event: ev.event }, { emit, now })) };
}

// The background check: numbers never checked first, then any not checked for 6 hours.
export async function checkWhatsAppQuality(db, config, { fetchImpl = globalThis.fetch, emit = () => {}, now = new Date(), limit = 50 } = {}) {
  const due = await db.channels.find({ platform: 'whatsapp', access_token: { $ne: '' },
    $or: [{ wa_quality: null }, { 'wa_quality.checked_at': { $lt: new Date(now.getTime() - RECHECK_MS) } }] }).limit(limit).lean();
  let checked = 0;
  for (const channel of due) {
    try {
      const read = await readFromMeta(config, channel, fetchImpl);
      if (!read) continue;
      await saveQuality(db, channel, read, { emit, now });
      checked += 1;
    } catch (err) {
      // A token problem is reported elsewhere; just try again next time.
      const kept = channel.wa_quality ?? { rating: 'UNKNOWN', tier: null, event: null, changed_at: null };
      await db.channels.updateOne({ _id: channel._id }, { $set: { wa_quality: { ...kept, checked_at: now } } }).catch(() => {});
      console.warn(`whatsapp quality ${channel._id}: ${err.message}`);
    }
  }
  return checked;
}
