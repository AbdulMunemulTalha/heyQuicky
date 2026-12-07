import { Router } from 'express';
import { record } from '../audit.js';
import { need } from '../permissions.js';
import { shopNames } from '../util.js';
import { LOGIN_SCOPES } from '../../../src/platforms/metaConnect.js';
import { decryptSecret } from '../../../src/secrets.js';
import { notDemo } from '../sandbox.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const LABEL = { messenger: 'Facebook', facebook_page: 'Facebook', instagram: 'Instagram', whatsapp: 'WhatsApp', courier: 'Courier', payment: 'Payment', webhook: 'Webhook', integration: 'Integration' };
const GROUP = { messenger: 'facebook', facebook_page: 'facebook', instagram: 'instagram', whatsapp: 'whatsapp' };
export const OUTAGE_SHOPS = 5;
export const META_STATUS_URL = 'https://metastatus.com';
export const META_APP_KEY = 'meta_app';

// CH-12: broken events in the last hour grouped by error code (or the event name when Meta gave no code).
// A group that reached OUTAGE_SHOPS different shops is probably Meta's problem, not the shops'.
export async function outageGroups(db, now = new Date()) {
  const rows = await db.connectionEvents.aggregate([
    { $match: { status: 'broken', created_at: { $gte: new Date(now - HOUR) }, shop_id: { $ne: null } } },
    { $sort: { created_at: -1 } },
    { $group: { _id: { $ifNull: ['$error_code', '$event'] }, shops: { $addToSet: '$shop_id' }, kinds: { $addToSet: '$kind' }, sample: { $first: '$error_message' }, first: { $min: '$created_at' } } },
  ]);
  return rows.map((r) => ({ code: String(r._id ?? 'unknown'), shops: r.shops.length, shopIds: r.shops, kinds: r.kinds.map((k) => LABEL[k] ?? k), sample: r.sample ?? '', since: r.first }))
    .sort((a, b) => b.shops - a.shops);
}

// Connection health P0 (CH-01 to CH-04, CH-06, CH-09, CH-11) and the AI provider card (AIQ-09).
export function healthRoutes(db, { notify = null, graphVersion = '', meta = null, tokenKey = null, dryRun = true, fetchImpl = globalThis.fetch } = {}) {
  const router = Router();

  router.get('/health', need('view', 'see'), async (_req, res) => {
    const now = new Date();
    const [channels, latest, brokeHour, groups, failedPays, lastPays, inLastHour, in24, lastIn, couriers, capiFailed, hooksFailed, stores] = await Promise.all([
      db.channels.find(await notDemo(db), { workspace_id: 1, platform: 1, name: 1, external_id: 1, needs_reconnect: 1, meta_restricted: 1 }).lean(),
      db.connectionEvents.aggregate([{ $sort: { created_at: -1, _id: -1 } },
        { $group: { _id: { kind: '$kind', ext: '$external_id', shop: '$shop_id' }, status: { $first: '$status' }, event: { $first: '$event' }, code: { $first: '$error_code' }, error: { $first: '$error_message' },
          token: { $first: '$token_type' }, at: { $first: '$created_at' }, brand: { $first: '$brand_id' } } }]),
      db.connectionEvents.distinct('shop_id', { status: 'broken', created_at: { $gte: new Date(now - HOUR) }, shop_id: { $ne: null } }),
      outageGroups(db, now),
      db.platformPayments.find({ status: 'failed', created_at: { $gte: new Date(now - DAY) } }, { shop_id: 1, gateway: 1, amount_bdt: 1, failure_reason: 1, created_at: 1 }).sort({ created_at: -1 }).lean(),
      db.platformPayments.find({}, { gateway: 1, status: 1, created_at: 1 }).sort({ created_at: -1 }).limit(200).lean(),
      db.messages.countDocuments({ direction: 'in', created_at: { $gte: new Date(now - HOUR) } }),
      db.messages.countDocuments({ direction: 'in', created_at: { $gte: new Date(now - DAY) } }),
      db.messages.find({ direction: 'in' }, { created_at: 1 }).sort({ created_at: -1 }).limit(1).lean(),
      db.courierAccounts.find({ connected: true }, { workspace_id: 1, courier: 1, webhook_last_at: 1 }).lean(),
      db.capiEvents.countDocuments({ status: 'failed', created_at: { $gte: new Date(now - DAY) } }),
      db.webhookDeliveries.countDocuments({ status: 'failed', created_at: { $gte: new Date(now - DAY) } }),
      db.workspaces.find({ $or: [{ 'settings.woo.url': { $nin: [null, ''] } }, { 'settings.shopify.domain': { $nin: [null, ''] } }] }, { name: 1, 'settings.woo': 1, 'settings.shopify': 1 }).lean(),
    ]);

    // Where each channel's latest event says it broke (or warned), and since when.
    const eventOf = new Map(latest.map((e) => [`${GROUP[e._id.kind] ?? e._id.kind}|${e._id.ext}`, e]));
    const names = await shopNames(db, [...channels.map((c) => c.workspace_id), ...latest.map((e) => e._id.shop), ...failedPays.map((p) => p.shop_id), ...couriers.map((c) => c.workspace_id)]);
    const brands = await db.workspaces.find({ brand_group: { $ne: null } }, { brand_group: 1 }).lean();
    const rootOf = new Map(brands.map((b) => [b._id, b.brand_group]));
    const root = (id) => rootOf.get(id) ?? id;

    const problems = [];
    for (const c of channels) {
      const e = eventOf.get(`${GROUP[c.platform] ?? c.platform}|${c.external_id}`);
      const r = c.meta_restricted;
      const broken = c.needs_reconnect || e?.status === 'broken' || r?.action === 'block';
      const warning = !broken && (e?.status === 'warning' || Boolean(r));
      if (!broken && !warning) continue;
      if (r) {
        problems.push({ key: `ch${c._id}`, group: GROUP[c.platform] ?? 'other', shopId: root(c.workspace_id), shop: names.get(root(c.workspace_id)) ?? '', brand: c.workspace_id !== root(c.workspace_id) ? names.get(c.workspace_id) ?? '' : '',
          connection: `${LABEL[c.platform] ?? c.platform} · ${c.name}`, status: r.action === 'block' ? 'broken' : 'warning', since: r.at ?? e?.at ?? null,
          error: `Restricted by Meta${r.reason ? `: ${r.reason}` : ''}`, token: e?.token ?? '', canNotify: false, restricted: r.action });
        continue;
      }
      problems.push({ key: `ch${c._id}`, group: GROUP[c.platform] ?? 'other', shopId: root(c.workspace_id), shop: names.get(root(c.workspace_id)) ?? '', brand: c.workspace_id !== root(c.workspace_id) ? names.get(c.workspace_id) ?? '' : '',
        connection: `${LABEL[c.platform] ?? c.platform} · ${c.name}`, status: broken ? 'broken' : 'warning', since: e?.at ?? null,
        error: [e?.code ? `Error ${e.code}` : '', e?.error ?? (broken ? 'Needs reconnecting' : '')].filter(Boolean).join(' · '), token: e?.token ?? '', canNotify: true });
    }
    // Couriers and payment kinds come from connection events only.
    for (const e of latest.filter((x) => ['courier', 'payment', 'integration', 'webhook'].includes(x._id.kind) && x.status !== 'ok')) {
      problems.push({ key: `ev${e._id.kind}${e._id.ext}${e._id.shop}`, group: 'couriers', shopId: e._id.shop, shop: names.get(e._id.shop) ?? '', brand: '',
        connection: `${LABEL[e._id.kind]}${e._id.ext ? ` · ${e._id.ext}` : ''}`, status: e.status, since: e.at, error: [e.code ? `Error ${e.code}` : '', e.error].filter(Boolean).join(' · '), token: e.token ?? '', canNotify: Boolean(e._id.shop) });
    }
    for (const p of failedPays.slice(0, 20)) {
      problems.push({ key: `pay${p._id}`, group: 'couriers', shopId: p.shop_id, shop: names.get(p.shop_id) ?? '', brand: '', connection: `${{ bkash: 'bKash', nagad: 'Nagad' }[p.gateway] ?? 'Card'} top-up`,
        status: 'warning', since: p.created_at, error: p.failure_reason || 'Payment failed', token: '', canNotify: false, payment: true });
    }
    problems.sort((a, b) => (a.status === b.status ? new Date(a.since ?? now) - new Date(b.since ?? now) : a.status === 'broken' ? -1 : 1));

    const count = (platforms) => {
      const list = channels.filter((c) => platforms.includes(c.platform));
      const broken = problems.filter((p) => p.status === 'broken' && platforms.some((pl) => GROUP[pl] === p.group));
      const codes = broken.map((p) => /Error (\S+)/.exec(p.error)?.[1]).filter(Boolean);
      const top = codes.sort((a, b) => codes.filter((x) => x === b).length - codes.filter((x) => x === a).length)[0];
      return { total: list.length, broken: broken.length, topError: top ?? null };
    };
    const gateways = {};
    for (const p of lastPays) { (gateways[p.gateway] ??= []).push(p.status); }
    const storeErrors = stores.flatMap((w) => ['woo', 'shopify'].filter((k) => w.settings?.[k]?.stock_error).map((k) => ({ shopId: w._id, shop: w.name, kind: k, error: w.settings[k].stock_error, at: w.settings[k].stock_at })));

    res.json({
      outage: { shops: brokeHour.length, threshold: OUTAGE_SHOPS, active: groups.some((g) => g.shops >= OUTAGE_SHOPS),
        groups: groups.filter((g) => g.shops >= OUTAGE_SHOPS).map(({ shopIds: _s, ...g }) => g), statusUrl: META_STATUS_URL },
      restricted: problems.filter((p) => p.restricted).length,
      tiles: {
        facebook: count(['messenger']), instagram: count(['instagram']), whatsapp: count(['whatsapp']),
        couriers: { total: couriers.length, broken: problems.filter((p) => p.group === 'couriers' && !p.payment && p.status === 'broken').length, names: [...new Set(couriers.map((c) => c.courier))] },
        payments: { failed: failedPays.length, gateways: Object.keys(gateways) },
        integrations: { stores: stores.length, storeErrors: storeErrors.length, capiFailed, hooksFailed },
      },
      problems: problems.slice(0, 300),
      webhook: { lastHour: inLastHour, perHour24: Math.round(in24 / 24), lastEventAt: lastIn[0]?.created_at ?? null },
      meta: { graphVersion },
      stores: storeErrors,
    });
  });

  // CH-11: tell a shop to reconnect, from Connection health or the shop's Channels tab. Once a day per shop.
  async function tellShop(req, shopId) {
    const shop = await db.workspaces.findById(shopId, { name: 1, brand_group: 1 }).lean();
    if (!shop || shop.brand_group) return null;
    const ids = [shop._id, ...(await db.workspaces.find({ brand_group: shop._id }, { _id: 1 }).lean()).map((b) => b._id)];
    const broken = await db.channels.find({ workspace_id: { $in: ids }, needs_reconnect: true }, { platform: 1, name: 1 }).lean();
    if (!broken.length) return { shop, sent: false, reason: 'Nothing is broken' };
    const what = broken.map((c) => `${LABEL[c.platform] ?? c.platform} ${c.name}`).join(', ');
    const day = new Date(Date.now() + 6 * HOUR).toISOString().slice(0, 10);
    await notify?.({ workspaceId: shop._id, event: 'access', title: 'Reconnect your page so the AI can reply', body: `${what} stopped working. Open Settings › Channels and connect it again.`, link: '/settings/channels', ref: `reconnect:${shop._id}:${day}` });
    await record(db, req, { action: 'reconnect_nudge', shopId: shop._id, shopName: shop.name, targetType: 'workspace', targetId: shop._id, summary: `Asked to reconnect ${what}` });
    return { shop, sent: true };
  }

  router.post('/shops/:id/notify', need('pause'), async (req, res) => {
    const r = await tellShop(req, Number(req.params.id));
    if (!r) return res.status(404).json({ error: 'No such shop' });
    if (!r.sent) return res.status(400).json({ error: r.reason });
    res.json({ sent: true });
  });

  router.post('/health/notify-all', need('pause'), async (req, res) => {
    const broken = await db.channels.find({ ...(await notDemo(db)), needs_reconnect: true }, { workspace_id: 1 }).lean();
    const brands = await db.workspaces.find({ _id: { $in: broken.map((c) => c.workspace_id) } }, { brand_group: 1 }).lean();
    const shops = [...new Set(brands.map((w) => w.brand_group ?? w._id))];
    let sent = 0;
    for (const id of shops) if ((await tellShop(req, id))?.sent) sent += 1;
    res.json({ sent });
  });

  // CH-07: the Meta app. Graph version and its end date, permissions the app asks for vs what a working Page
  // token really has (debug_token), token types in use. Meta has no API for app review, so the founder records it.
  let metaCache = null;
  async function metaApp() {
    const now = new Date();
    const saved = (await db.platformSettings.findById(META_APP_KEY).lean())?.value ?? {};
    const latest = await db.connectionEvents.aggregate([{ $match: { kind: { $in: ['facebook_page', 'instagram', 'whatsapp'] } } }, { $sort: { created_at: -1, _id: -1 } },
      { $group: { _id: { kind: '$kind', ext: '$external_id' }, token: { $first: '$token_type' }, status: { $first: '$status' } } }]);
    const live = latest.filter((t) => t.status !== 'broken');
    const system = live.filter((t) => t.token === 'system_user').length;
    const out = {
      graphVersion, deadline: saved.graphDeadline ?? null, review: saved.review ?? '', note: saved.note ?? '', updatedBy: saved.by ?? '',
      daysLeft: saved.graphDeadline ? Math.ceil((new Date(saved.graphDeadline) - now) / DAY) : null,
      required: LOGIN_SCOPES, granted: null, missing: null, tokenExpiresAt: null, dataAccessExpiresAt: null, checkedPage: null, checkError: null,
      tokens: { total: live.length, systemUser: system, user: live.length - system, systemShare: live.length ? Math.round((system / live.length) * 100) : null },
      checkedAt: now,
    };
    if (dryRun || !meta?.appId || !meta?.appSecret || !tokenKey) {
      out.checkError = dryRun ? 'Test mode: permissions are not checked with Meta' : 'META_APP_ID, META_APP_SECRET or the token key is not set';
      return out;
    }
    const page = await db.channels.findOne({ platform: 'messenger', needs_reconnect: { $ne: true }, access_token: { $nin: [null, ''] } }, { name: 1, access_token: 1 }).sort({ _id: -1 }).lean();
    if (!page) { out.checkError = 'No working Facebook Page to check with'; return out; }
    out.checkedPage = page.name;
    try {
      const u = new URL(`https://graph.facebook.com/${graphVersion}/debug_token`);
      u.searchParams.set('input_token', decryptSecret(page.access_token, tokenKey));
      u.searchParams.set('access_token', `${meta.appId}|${meta.appSecret}`);
      const r = await fetchImpl(u.toString());
      const body = await r.json().catch(() => ({}));
      if (!r.ok || !body.data) throw new Error(body.error?.message ?? `Meta returned ${r.status}`);
      const d = body.data;
      out.granted = d.scopes ?? [];
      out.missing = LOGIN_SCOPES.filter((s) => !out.granted.includes(s));
      out.tokenExpiresAt = d.expires_at ? new Date(d.expires_at * 1000) : null;
      out.dataAccessExpiresAt = d.data_access_expires_at ? new Date(d.data_access_expires_at * 1000) : null;
      if (d.is_valid === false) out.checkError = 'The checked Page token is no longer valid';
    } catch (err) {
      out.checkError = `Couldn't ask Meta: ${String(err.message).slice(0, 160)}`;
    }
    return out;
  }

  router.get('/health/meta-app', need('view', 'see'), async (req, res) => {
    if (req.query.refresh !== '1' && metaCache && Date.now() - metaCache.at < HOUR) return res.json(metaCache.data);
    const data = await metaApp();
    metaCache = { at: Date.now(), data };
    res.json(data);
  });

  const REVIEW = ['', 'approved', 'in_review', 'changes_asked', 'rejected'];
  router.post('/health/meta-app', need('settings'), async (req, res) => {
    const { graphDeadline = null, review = '', note = '' } = req.body ?? {};
    if (graphDeadline && Number.isNaN(Date.parse(graphDeadline))) return res.status(400).json({ error: 'Pick a valid date' });
    if (!REVIEW.includes(review)) return res.status(400).json({ error: 'Unknown review status' });
    const before = (await db.platformSettings.findById(META_APP_KEY).lean())?.value ?? {};
    const value = { graphDeadline: graphDeadline || null, review, note: String(note).slice(0, 300), by: req.staff?.name ?? '' };
    await db.platformSettings.updateOne({ _id: META_APP_KEY }, { $set: { value, updated_by: value.by, updated_at: new Date() } }, { upsert: true });
    await record(db, req, { action: 'meta_app_update', targetType: 'platform', targetId: META_APP_KEY, summary: 'Updated the Meta app status', before, after: value });
    metaCache = null;
    res.json(await metaApp());
  });

  // CH-08: couriers per shop for the last 7 days. Bookings are consignments; failures are the courier
  // connection events bookCourier writes. Tracking lag is how long since the courier last called our webhook.
  router.get('/health/couriers', need('view', 'see'), async (_req, res) => {
    const now = new Date();
    const since = new Date(now - 7 * DAY);
    const [accounts, booked, fails, last] = await Promise.all([
      db.courierAccounts.find({ connected: true }, { workspace_id: 1, courier: 1, webhook_last_at: 1, auto_book: 1 }).lean(),
      db.consignments.aggregate([{ $match: { created_at: { $gte: since } } }, { $group: { _id: { w: '$workspace_id', c: '$courier' }, n: { $sum: 1 } } }]),
      db.connectionEvents.aggregate([{ $match: { kind: 'courier', status: { $ne: 'ok' }, created_at: { $gte: since } } }, { $group: { _id: { w: '$brand_id', c: '$external_id' }, n: { $sum: 1 } } }]),
      db.connectionEvents.aggregate([{ $match: { kind: 'courier' } }, { $sort: { created_at: -1, _id: -1 } },
        { $group: { _id: { w: '$brand_id', c: '$external_id' }, status: { $first: '$status' }, event: { $first: '$event' }, error: { $first: '$error_message' }, at: { $first: '$created_at' } } }]),
    ]);
    const k = (w, c) => `${w}|${c}`;
    const bookedOf = new Map(booked.map((b) => [k(b._id.w, b._id.c), b.n]));
    const failOf = new Map(fails.map((f) => [k(f._id.w, f._id.c), f.n]));
    const lastOf = new Map(last.map((l) => [k(l._id.w, l._id.c), l]));
    const names = await shopNames(db, accounts.map((a) => a.workspace_id));
    const rows = accounts.map((a) => {
      const bookings = bookedOf.get(k(a.workspace_id, a.courier)) ?? 0;
      const failures = failOf.get(k(a.workspace_id, a.courier)) ?? 0;
      const l = lastOf.get(k(a.workspace_id, a.courier));
      const tries = bookings + failures;
      return {
        shopId: a.workspace_id, shop: names.get(a.workspace_id) ?? '', courier: a.courier, autoBook: Boolean(a.auto_book), bookings, failures,
        failRate: tries ? Math.round((failures / tries) * 100) : null,
        key: l?.status === 'broken' ? 'rejected' : l?.status === 'warning' ? 'failing' : 'ok', lastError: l && l.status !== 'ok' ? l.error ?? '' : '', lastErrorAt: l && l.status !== 'ok' ? l.at : null,
        trackingAt: a.webhook_last_at ?? null, trackingLagH: a.webhook_last_at ? Math.round((now - new Date(a.webhook_last_at)) / HOUR) : null,
      };
    }).sort((x, y) => (y.key !== 'ok') - (x.key !== 'ok') || (y.failRate ?? -1) - (x.failRate ?? -1));
    const byCourier = {};
    for (const r of rows) {
      const c = (byCourier[r.courier] ??= { courier: r.courier, shops: 0, bookings: 0, failures: 0, rejected: 0, staleTracking: 0 });
      c.shops += 1; c.bookings += r.bookings; c.failures += r.failures;
      if (r.key === 'rejected') c.rejected += 1;
      if (r.bookings && (r.trackingLagH == null || r.trackingLagH > 24)) c.staleTracking += 1;
    }
    const couriers = Object.values(byCourier).map((c) => ({ ...c, failRate: c.bookings + c.failures ? Math.round((c.failures / (c.bookings + c.failures)) * 100) : null }));
    res.json({ couriers, rows });
  });

  // AIQ-09: is the AI provider answering, and how fast. Last hour.
  router.get('/ai-quality/provider', need('view', 'see'), async (_req, res) => {
    const since = new Date(Date.now() - HOUR);
    const rows = await db.aiReplies.find({ created_at: { $gte: since }, kind: { $ne: 'saved' } }, { outcome: 1, error: 1, took_ms: 1, provider: 1, message_type: 1 }).lean();
    const n = rows.length;
    const failed = rows.filter((r) => r.outcome === 'failed').length;
    const timeouts = rows.filter((r) => /timeout|timed out|ETIMEDOUT|aborted/i.test(r.error ?? '')).length;
    const times = rows.map((r) => r.took_ms).filter((t) => t > 0).sort((a, b) => a - b);
    const pct = (p) => (times.length ? times[Math.min(times.length - 1, Math.floor(p * times.length))] : null);
    const errorRate = n ? Math.round((failed / n) * 1000) / 10 : null;
    const byProvider = {};
    for (const r of rows) { const k = r.provider || 'unknown'; byProvider[k] ??= { replies: 0, failed: 0 }; byProvider[k].replies += 1; if (r.outcome === 'failed') byProvider[k].failed += 1; }
    const recent = rows.filter((r) => r.outcome === 'failed' && r.error).slice(-5).map((r) => r.error.slice(0, 160));
    res.json({
      status: n === 0 ? 'quiet' : errorRate >= 5 ? 'down' : errorRate >= 2 ? 'degraded' : 'healthy',
      replies: n, errorRate, timeouts, p50: pct(0.5), p95: pct(0.95),
      byProvider: Object.entries(byProvider).map(([provider, v]) => ({ provider, ...v })),
      voice: rows.filter((r) => r.message_type === 'voice').length, photo: rows.filter((r) => r.message_type === 'photo').length,
      recentErrors: recent,
    });
  });

  return router;
}
