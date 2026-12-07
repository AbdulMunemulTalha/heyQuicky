import { dhakaDayStart } from '../../src/dashboard/util.js';
import { readSetting, writeSetting } from '../../src/dashboard/platformConfig.js';
import { shopRows } from './shops.js';
import { notDemo } from './sandbox.js';

// Rollups: per workspace and Dhaka day totals in `shop_daily_stats`, and a daily health score snapshot per main
// shop in `health_scores`. Screens read finished days from here and today live, so today's numbers are never stale.
// Hourly (at :05) the job rebuilds today and yesterday; the night run (2 to 6 AM Dhaka, once a day) rebuilds the last
// 35 days, so late changes (an order cancelled days later) are in by the morning, and writes the health snapshot.
// The first run fills the last BACKFILL_DAYS days. Until then readers use the live queries they always had.

const DAY = 86_400_000;
export const ROLLUP_KEY = 'rollups';
export const BACKFILL_DAYS = 120;
const NIGHT_DAYS = 35;
const FIELDS = ['orders', 'orders_kept', 'ai_replies', 'ai_cost', 'ai_charged', 'meta_fees', 'cash'];

export const dayKey = (date) => new Date(new Date(date).getTime() + 6 * 3_600_000).toISOString().slice(0, 10);
const keyExpr = { $dateToString: { format: '%Y-%m-%d', date: '$created_at', timezone: 'Asia/Dhaka' } };
const r2 = (n) => Math.round((n ?? 0) * 100) / 100;

// Totals per (workspace, day) from `from` (a Dhaka day start) up to `to`.
async function totals(db, from, to) {
  const at = { $gte: from, $lt: to };
  const demo = await notDemo(db);
  const by = (field) => ({ _id: { w: field, d: keyExpr } });
  const [orders, ai, charged, meta, cash] = await Promise.all([
    db.orders.aggregate([{ $match: { ...demo, created_at: at } }, { $group: { ...by('$workspace_id'), orders: { $sum: 1 }, orders_kept: { $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 0, 1] } } } }]),
    db.aiReplies.aggregate([{ $match: { ...demo, created_at: at } }, { $group: { ...by('$workspace_id'), ai_replies: { $sum: 1 }, ai_cost: { $sum: { $ifNull: ['$cost_bdt', 0] } } } }]),
    db.credit.aggregate([{ $match: { ...demo, type: 'ai_reply', created_at: at } }, { $group: { ...by('$workspace_id'), ai_charged: { $sum: { $abs: '$amount' } } } }]),
    db.messages.aggregate([{ $match: { ...demo, created_at: at, meta_fee_bdt: { $gt: 0 } } }, { $group: { ...by('$workspace_id'), meta_fees: { $sum: '$meta_fee_bdt' } } }]),
    db.platformPayments.aggregate([{ $match: { status: 'paid', created_at: at } }, { $group: { ...by('$shop_id'), cash: { $sum: '$amount_bdt' } } }]),
  ]);
  const rows = new Map();
  for (const list of [orders, ai, charged, meta, cash]) {
    for (const r of list) {
      if (r._id.w == null) continue;
      const id = `${r._id.w}:${r._id.d}`;
      const row = rows.get(id) ?? { _id: id, workspace_id: r._id.w, day: r._id.d, ...Object.fromEntries(FIELDS.map((f) => [f, 0])) };
      for (const f of FIELDS) if (r[f] != null) row[f] = f.startsWith('orders') || f === 'ai_replies' ? r[f] : r2(r[f]);
      rows.set(id, row);
    }
  }
  return rows;
}

// Rebuilds the last `days` Dhaka days up to today: replaces each row and removes rows for days
// in that range that have nothing any more.
export async function rebuildDays(db, { days, now = new Date() }) {
  const from = dhakaDayStart(now, -(days - 1));
  const rows = await totals(db, from, new Date(dhakaDayStart(now).getTime() + DAY));
  const at = new Date();
  const ops = [...rows.values()].map((row) => ({ replaceOne: { filter: { _id: row._id }, replacement: { ...row, updated_at: at }, upsert: true } }));
  for (let i = 0; i < ops.length; i += 1000) await db.shopDailyStats.bulkWrite(ops.slice(i, i + 1000), { ordered: false });
  await db.shopDailyStats.deleteMany({ day: { $gte: dayKey(from) }, _id: { $nin: [...rows.keys()] } });
  return rows.size;
}

// Today's health score for every main shop, kept one per day.
export async function snapshotHealth(db, { now = new Date() } = {}) {
  const day = dayKey(now);
  const rows = await shopRowsWithParts(db, now);
  const ops = rows.map((r) => ({ replaceOne: { filter: { _id: `${r.id}:${day}` }, upsert: true,
    replacement: { shop_id: r.id, day, score: r.health, parts: r.parts, weakest: r.weakest, created_at: new Date() } } }));
  for (let i = 0; i < ops.length; i += 1000) await db.healthScores.bulkWrite(ops.slice(i, i + 1000), { ordered: false });
  return ops.length;
}
async function shopRowsWithParts(db, now) {
  const rows = await shopRows(db, now, { parts: true });
  return rows.map((r) => ({ id: r.id, health: r.health, weakest: r.weakest, parts: Object.fromEntries((r.healthParts ?? []).map((p) => [p.key, p.points])) }));
}

// Once an hour, from :05 past (a missed minute just runs at the next one).
export async function rollupsDue(db, now = new Date()) {
  if (now.getUTCMinutes() < 5) return false;
  const last = (await readSetting(db, ROLLUP_KEY, { fresh: true }))?.last_run;
  return !last || now - new Date(last) > 55 * 60_000;
}

// The job. Returns what it did, for the log and tests.
export async function runRollups(db, { now = new Date(), force = false } = {}) {
  const state = (await readSetting(db, ROLLUP_KEY, { fresh: true })) ?? {};
  const today = dayKey(now);
  const hourDhaka = (now.getUTCHours() + 6) % 24;
  const done = {};
  if (!state.built_at) {
    done.backfill = await rebuildDays(db, { days: BACKFILL_DAYS, now });
    state.built_at = now;
    state.from_day = dayKey(dhakaDayStart(now, -(BACKFILL_DAYS - 1)));
  } else if (force || hourDhaka >= 2 && hourDhaka < 6 && state.night_day !== today) {
    done.night = await rebuildDays(db, { days: NIGHT_DAYS, now });
    done.health = await snapshotHealth(db, { now });
    state.night_day = today;
  } else {
    // Normally today and yesterday; after the job was stopped, every day since its last run.
    const missed = state.last_run ? Math.ceil((now - new Date(state.last_run)) / DAY) + 1 : 2;
    done.hourly = await rebuildDays(db, { days: Math.min(BACKFILL_DAYS, Math.max(2, missed)), now });
  }
  // The first health snapshot doesn't wait for the night.
  if (!state.health_day) done.health ??= await snapshotHealth(db, { now });
  if (done.health != null) state.health_day = today;
  state.last_run = now;
  await writeSetting(db, ROLLUP_KEY, state, 'rollups');
  return done;
}

// --- Readers ---------------------------------------------------------------------------------------------------

// The first day the rollups cover, or null while they aren't built or the job hasn't run for 3 hours (jobs off, or
// failing): readers then use the live queries, so a stopped job never shows missing days.
export async function rollupsFrom(db, { now = new Date() } = {}) {
  const s = await readSetting(db, ROLLUP_KEY);
  if (!s?.built_at || !s.from_day || !s.last_run || now - new Date(s.last_run) > 3 * 3_600_000) return null;
  return s.from_day;
}

// Sums of `fields` per workspace over finished Dhaka days [fromDay, toDay or today); the caller adds today live.
// `ids` limits the workspaces.
export async function sumDays(db, { fromDay, toDay = null, fields, ids = null, now = new Date() }) {
  const today = dayKey(now);
  const match = { day: { $gte: fromDay, $lt: toDay && toDay < today ? toDay : today }, ...(ids ? { workspace_id: { $in: ids } } : {}) };
  const rows = await db.shopDailyStats.aggregate([{ $match: match }, { $group: { _id: '$workspace_id', ...Object.fromEntries(fields.map((f) => [f, { $sum: `$${f}` }])) } }]);
  return new Map(rows.map((r) => [r._id, r]));
}

// Per day totals over all workspaces (or `ids`) for finished days, as Map(day → row).
export async function perDay(db, { fromDay, fields, ids = null, now = new Date() }) {
  const today = dayKey(now);
  const match = { day: { $gte: fromDay, $lt: today }, ...(ids ? { workspace_id: { $in: ids } } : {}) };
  const rows = await db.shopDailyStats.aggregate([{ $match: match }, { $group: { _id: '$day', ...Object.fromEntries(fields.map((f) => [f, { $sum: `$${f}` }])) } }]);
  return new Map(rows.map((r) => [r._id, r]));
}

// The last `days` health snapshots for one shop, oldest first.
export async function healthTrend(db, shopId, { days = 30, now = new Date() } = {}) {
  const from = dayKey(new Date(now - (days - 1) * DAY));
  const rows = await db.healthScores.find({ shop_id: shopId, day: { $gte: from } }, { day: 1, score: 1, weakest: 1 }).sort({ day: 1 }).lean();
  return rows.map((r) => ({ day: r.day, score: r.score, weakest: r.weakest }));
}
