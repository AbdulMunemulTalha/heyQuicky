import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin } from './admin-helpers.js';
import { runRollups, rollupsDue, rollupsFrom, dayKey, ROLLUP_KEY } from '../admin/server/rollups.js';
import { shopRows } from '../admin/server/shops.js';
import { homeData } from '../admin/server/home.js';
import { clearSettingCache, readSetting, writeSetting } from '../src/dashboard/platformConfig.js';

const DAY = 86_400_000;
let nextId = 9_500_000;
const id = () => { nextId += 1; return nextId; };

test('rollups: daily totals match the live numbers, late changes land in the night run, a stopped job falls back to live', async () => {
  clearSettingCache();
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const now = new Date();
    // Midday-ish times well inside each window, so whole-day and rolling windows agree.
    const at = (daysAgo) => new Date(now - daysAgo * DAY - 60_000);
    const order = (daysAgo, status = 'confirmed') => ({ _id: id(), workspace_id: ws, status, subtotal: 1000, created_at: at(daysAgo) });
    await db.orders.collection.insertMany([order(0), order(3), order(3), order(3, 'cancelled'), order(10), order(10), order(10), order(10), order(45)]);
    const reply = (daysAgo, cost) => ({ _id: id(), workspace_id: ws, shop_id: ws, kind: 'reply', outcome: 'sent', cost_bdt: cost, created_at: at(daysAgo) });
    await db.aiReplies.collection.insertMany([reply(0, 1), reply(3, 2), reply(10, 4), reply(45, 8)]);
    const charge = (daysAgo, amount) => ({ _id: id(), workspace_id: ws, type: 'ai_reply', amount: -amount, balance_after: 0, created_at: at(daysAgo) });
    await db.credit.collection.insertMany([charge(0, 3), charge(3, 5), charge(10, 7)]);
    await db.platformPayments.collection.insertOne({ _id: id(), shop_id: ws, gateway: 'bkash', amount_bdt: 500, status: 'paid', purpose: 'topup', created_at: at(3) });

    const live = (await shopRows(db, now)).find((r) => r.id === ws);
    const liveHome = await homeData(db, { now });
    assert.equal(await rollupsFrom(db), null, 'not built yet');

    const first = await runRollups(db, { now });
    assert.ok(first.backfill >= 4, 'backfilled');
    assert.equal(first.health, 1, 'first health snapshot right away');
    const day3 = await db.shopDailyStats.findOne({ workspace_id: ws, day: new Date(at(3).getTime() + 6 * 3_600_000).toISOString().slice(0, 10) }).lean();
    assert.deepEqual([day3.orders, day3.orders_kept, day3.ai_replies, day3.ai_cost, day3.ai_charged, day3.cash], [3, 2, 1, 2, 5, 500]);
    assert.ok(await rollupsFrom(db, { now }), 'built');

    const rolled = (await shopRows(db, now)).find((r) => r.id === ws);
    for (const k of ['orders30', 'margin30', 'health', 'charged30', 'cost30']) assert.equal(rolled[k], live[k], k);
    assert.equal(rolled.orders30, 7, 'today 1 + 3 days ago 2 kept + 10 days ago 4, not 45');
    assert.deepEqual((await homeData(db, { now })).daily, liveHome.daily, 'the 14-day chart is the same');

    // A cancellation 3 days later: the hourly run only rebuilds today and yesterday, the night run catches it.
    await db.orders.updateOne({ workspace_id: ws, created_at: at(3), status: 'confirmed' }, { $set: { status: 'cancelled' } });
    const later = new Date(now.getTime() + 3_600_000);
    // If `later` falls between 2 and 6 AM Dhaka the job would do its night run; mark tonight's as done so this is the hourly one.
    await writeSetting(db, ROLLUP_KEY, { ...(await readSetting(db, ROLLUP_KEY, { fresh: true })), night_day: dayKey(later) }, 'test');
    const hourly = await runRollups(db, { now: later });
    assert.ok('hourly' in hourly);
    assert.equal((await shopRows(db, later)).find((r) => r.id === ws).orders30, 7, 'not yet');
    const night = await runRollups(db, { now: later, force: true });
    assert.ok('night' in night && night.health === 1);
    assert.equal((await shopRows(db, later)).find((r) => r.id === ws).orders30, 6, 'in after the night run');

    // Due once an hour from :05; a job that hasn't run for 3 hours makes every screen read live again.
    // Times after the last run (`later`), moved to :05 or later so the minute rule doesn't decide it.
    const atOrAfter5 = (d) => { if (d.getUTCMinutes() < 5) d.setUTCMinutes(5); return d; };
    assert.equal(await rollupsDue(db, atOrAfter5(new Date(later.getTime() + 30 * 60_000))), false, 'ran within the hour');
    assert.equal(await rollupsDue(db, atOrAfter5(new Date(later.getTime() + 60 * 60_000))), true);
    const stale = new Date(later.getTime() + 4 * 3_600_000);
    clearSettingCache();
    assert.equal(await rollupsFrom(db, { now: stale }), null);

    // Shop detail carries the health snapshots.
    const founder = await s.as('founder');
    const detail = await s.api(`/admin-api/shops/${ws}`, { jar: founder.jar });
    assert.equal(detail.status, 200);
    assert.equal(detail.body.healthTrend.length, 1);
    assert.equal(detail.body.healthTrend[0].score, live.health);

    // Shop detail › AI per day reads finished days from the rollups plus today.
    clearSettingCache();
    const ai = await s.api(`/admin-api/shops/${ws}/ai`, { jar: founder.jar });
    assert.equal(ai.status, 200);
    assert.equal(ai.body.byDay.reduce((n, d) => n + d.replies, 0), 3, 'today, 3 and 10 days ago, not 45');
    assert.equal(ai.body.byDay.at(-1).cost, 1, 'today, live');
  } finally {
    await s.close();
    clearSettingCache();
  }
});

test('AIQ-05: Add to template puts an unanswered question into a business-type template', async () => {
  clearSettingCache();
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    await db.workspaces.updateOne({ _id: ws }, { $set: { category: 'food' } });
    await db.insert(db.unanswered, { workspace_id: ws, question: 'Sugar free cake hobe? 01712345678', key: 'sugar free cake', count: 4 });
    const founder = await s.as('founder');
    const support = await s.as('support');
    const api = (path, opts = {}) => s.api(`/admin-api${path}`, { jar: founder.jar, ...opts });

    const q = (await api('/ai-quality?days=7')).body;
    const u = q.unanswered.find((x) => x.key === 'sugar free cake');
    assert.deepEqual(u.typeKeys, ['food']);
    assert.equal(q.templateTypes.find((t) => t.key === 'food').label, 'Food & cakes');

    const body = { q: 'Sugar free cake hobe?', a: 'Ji apu, 2 din age order dile banano jay.', key: u.key };
    assert.equal((await api('/settings/templates/food/answers', { method: 'POST', body, jar: support.jar })).status, 403);
    assert.equal((await api('/settings/templates/cars/answers', { method: 'POST', body })).status, 404);
    assert.equal((await api('/settings/templates/food/answers', { method: 'POST', body: { ...body, a: ' ' } })).status, 400);
    const ok = await api('/settings/templates/food/answers', { method: 'POST', body });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.answers, 1);
    assert.equal((await api('/settings/templates/food/answers', { method: 'POST', body: { ...body, q: 'sugar free cake hobe?' } })).status, 409, 'same question');

    const food = (await api('/settings/templates')).body.types.find((t) => t.key === 'food');
    assert.deepEqual(food.answers, [{ q: body.q, a: body.a }]);
    assert.ok(food.modules.length > 0, 'started from the recommended modules');
    const log = await db.adminActions.findOne({ action: 'template_changed', target_id: 'food' }).lean();
    assert.match(log.summary, /added "Sugar free cake hobe\?"/);
  } finally {
    await s.close();
    clearSettingCache();
  }
});
