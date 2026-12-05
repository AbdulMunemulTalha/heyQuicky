import { readSetting, writeSetting } from '../../src/dashboard/platformConfig.js';
import { dhakaDayStart, dhakaHour } from '../../src/dashboard/util.js';
import { record } from './audit.js';

// AB-08: how long chats, voice notes and photos, and leads who never signed up are kept. Each is off (kept)
// until a founder sets a number of days in Platform settings. The nightly run (from 3 AM Dhaka, once a day)
// deletes what is older:
//   messages: chat messages and comments older than the limit (orders, payments and invoices stay);
//   media: the voice note and photo attachments on older messages (the text and voice transcript stay);
//   leads: leads who never signed up (no account or shop), older than the limit, with their activity.
// Whole-account deletion stays with the approved deletion runs (AB-05, within 30 days of the request).
export const RETENTION_KEY = 'data_retention';
const RUNS_KEY = 'retention_runs';
const DAY = 86_400_000;
const RUNNER = { id: null, name: 'Retention run' };
// key → [label, min days, max days]
export const RETENTION_FIELDS = {
  messages_days: ['Chat messages and comments', 90, 3650],
  media_days: ['Voice notes and photos', 30, 3650],
  leads_days: ['Leads who never signed up', 30, 3650],
};

export async function loadRetention(db) {
  const [v, runs] = await Promise.all([readSetting(db, RETENTION_KEY, { fresh: true }), readSetting(db, RUNS_KEY, { fresh: true })]);
  return { ...Object.fromEntries(Object.keys(RETENTION_FIELDS).map((k) => [k, v?.[k] ?? null])), lastRun: runs?.last ?? null };
}

export function cleanRetention(body) {
  const out = {};
  for (const [k, [label, min, max]] of Object.entries(RETENTION_FIELDS)) {
    const raw = body?.[k];
    if (raw === '' || raw == null) { out[k] = null; continue; }
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) throw Object.assign(new Error(`${label}: keep for ${min} to ${max} days, or leave empty to keep forever`), { status: 400 });
    out[k] = n;
  }
  return out;
}

export const saveRetention = (db, value, by) => writeSetting(db, RETENTION_KEY, value, by);

// What a run would delete now (also shown on the settings page before saving).
export async function retentionCounts(db, limits, now = new Date()) {
  const cut = (days) => new Date(now - days * DAY);
  const [messages, comments, media, leads] = await Promise.all([
    limits.messages_days ? db.messages.countDocuments({ created_at: { $lt: cut(limits.messages_days) } }) : 0,
    limits.messages_days ? db.comments.countDocuments({ created_at: { $lt: cut(limits.messages_days) } }) : 0,
    limits.media_days ? db.messages.countDocuments({ created_at: { $lt: cut(limits.media_days) }, 'attachments.0': { $exists: true } }) : 0,
    limits.leads_days ? db.leads.countDocuments(neverSignedUp(cut(limits.leads_days))) : 0,
  ]);
  return { messages, comments, media, leads };
}
// Never signed up: no user or shop. Leads who opted out are kept, so the opt-out keeps working if they come back.
const neverSignedUp = (before) => ({ user_id: null, shop_id: null, workspace_id: null, do_not_contact: { $ne: true }, created_at: { $lt: before } });

export async function runRetention(db, { now = new Date(), force = false } = {}) {
  const day = dhakaDayStart(now).toISOString().slice(0, 10);
  const runs = (await readSetting(db, RUNS_KEY, { fresh: true })) ?? {};
  if (!force && (dhakaHour(now) < 3 || runs.last?.day === day)) return null;
  const limits = await loadRetention(db);
  if (!Object.keys(RETENTION_FIELDS).some((k) => limits[k])) {
    await writeSetting(db, RUNS_KEY, { last: { day, at: now, off: true } }, RUNNER.name);
    return { off: true };
  }
  const cut = (days) => new Date(now - days * DAY);
  const out = { messages: 0, comments: 0, media: 0, leads: 0 };
  if (limits.messages_days) {
    out.messages = (await db.messages.deleteMany({ created_at: { $lt: cut(limits.messages_days) } })).deletedCount;
    out.comments = (await db.comments.deleteMany({ created_at: { $lt: cut(limits.messages_days) } })).deletedCount;
  }
  if (limits.media_days) {
    out.media = (await db.messages.collection.updateMany({ created_at: { $lt: cut(limits.media_days) }, 'attachments.0': { $exists: true } },
      { $set: { attachments: [], media_removed_at: now } })).modifiedCount;
  }
  if (limits.leads_days) {
    const ids = await db.leads.distinct('_id', neverSignedUp(cut(limits.leads_days)));
    if (ids.length) {
      await Promise.all([db.leadActivities, db.leadStageEvents, db.leadFieldHistory].map((m) => m?.deleteMany({ lead_id: { $in: ids } })));
      out.leads = (await db.leads.deleteMany({ _id: { $in: ids } })).deletedCount;
    }
  }
  await writeSetting(db, RUNS_KEY, { last: { day, at: now, ...out } }, RUNNER.name);
  if (Object.values(out).some(Boolean)) {
    await record(db, null, { action: 'retention_run', staff: RUNNER, targetType: 'platform_setting', targetId: RETENTION_KEY,
      summary: `Deleted ${out.messages} messages, ${out.comments} comments, media on ${out.media} messages, ${out.leads} leads`, after: out });
  }
  return out;
}
