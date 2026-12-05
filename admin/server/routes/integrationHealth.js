import { Router } from 'express';
import { need } from '../permissions.js';
import { shopNames } from '../util.js';
import { STOCK_EVERY_MS } from '../../../src/dashboard/storeSync.js';

// CH-10 · Store & integration sync: every shop's WooCommerce / Shopify store, Meta Conversions API, webhooks and
// website widget, with the last sync and OK / Warning / Failing. Worst first.
const DAY = 86_400_000;
const RANK = { failing: 0, warning: 1, ok: 2 };
const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : 0);
export const KINDS = { woo: 'WooCommerce', shopify: 'Shopify', capi: 'Meta Conversions API', webhook: 'Webhook', widget: 'Website widget' };

export async function integrationHealth(db, { now = new Date() } = {}) {
  const since = new Date(now - 7 * DAY);
  const shops = await db.workspaces.find({ $or: [{ 'settings.woo.url': { $exists: true, $ne: '' } }, { 'settings.shopify.domain': { $exists: true, $ne: '' } },
    { 'settings.capi.pixel_id': { $exists: true, $ne: '' } }, { 'settings.webhooks.0': { $exists: true } }] }, { name: 1, settings: 1 }).lean();
  const [pushes, capi, hooks, widgets] = await Promise.all([
    db.orders.aggregate([{ $match: { 'store_push.at': { $gte: since } } }, { $group: { _id: { w: '$workspace_id', s: '$store_push.status' }, n: { $sum: 1 }, error: { $last: '$store_push.error' } } }]),
    db.capiEvents.aggregate([{ $match: { created_at: { $gte: since } } }, { $sort: { _id: 1 } },
      { $group: { _id: '$workspace_id', n: { $sum: 1 }, failed: { $sum: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] } }, last: { $last: '$created_at' }, lastStatus: { $last: '$status' }, error: { $last: { $cond: [{ $eq: ['$status', 'failed'] }, '$error', null] } } } }]),
    db.webhookDeliveries.aggregate([{ $match: { created_at: { $gte: since } } }, { $sort: { _id: 1 } },
      { $group: { _id: { w: '$workspace_id', e: '$endpoint_id' }, n: { $sum: 1 }, failed: { $sum: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] } }, last: { $last: '$created_at' }, lastStatus: { $last: '$status' }, code: { $last: '$last_code' }, error: { $last: '$last_error' } } }]),
    db.channels.find({ platform: 'web' }, { workspace_id: 1 }).lean(),
  ]);
  const pushOf = new Map();
  for (const p of pushes) { const m = pushOf.get(p._id.w) ?? { sent: 0, failed: 0, error: '' }; if (p._id.s === 'failed') { m.failed += p.n; m.error = p.error ?? ''; } else m.sent += p.n; pushOf.set(p._id.w, m); }
  const capiOf = new Map(capi.map((c) => [c._id, c]));
  const hookOf = new Map(hooks.map((h) => [`${h._id.w}|${h._id.e}`, h]));
  const rows = [];
  for (const ws of shops) {
    const s = ws.settings ?? {};
    for (const kind of ['woo', 'shopify']) {
      const st = s[kind];
      if (!(kind === 'woo' ? st?.url : st?.domain)) continue;
      const last = [st.stock_at, st.last_sync].filter(Boolean).map((d) => new Date(d)).sort((a, b) => b - a)[0] ?? null;
      const push = pushOf.get(ws._id) ?? { sent: 0, failed: 0, error: '' };
      const late = !last || now - last > 4 * STOCK_EVERY_MS;
      const status = st.stock_error ? 'failing' : push.failed || late ? 'warning' : 'ok';
      const detail = st.stock_error ? st.stock_error
        : push.failed ? `${push.failed} of ${push.sent + push.failed} orders didn't reach the store${push.error ? `: ${push.error}` : ''}`
          : late ? 'Stock not synced in the last 2 hours' : `Stock synced${st.stock_changed ? `, ${st.stock_changed} changed` : ''}${push.sent ? ` · ${push.sent} orders sent` : ''}`;
      rows.push({ shopId: ws._id, kind, target: kind === 'woo' ? st.url : st.domain, last, status, detail });
    }
    if (s.capi?.pixel_id) {
      const c = capiOf.get(ws._id);
      const rate = pct(c?.failed ?? 0, c?.n ?? 0);
      const status = !c ? 'warning' : c.lastStatus === 'failed' && rate >= 50 ? 'failing' : rate >= 10 ? 'warning' : 'ok';
      const detail = !c ? 'No events sent in 7 days' : c.failed ? `${rate}% of ${c.n} events failed${c.error ? `: ${c.error}` : ''}` : `${c.n} events sent in 7 days`;
      rows.push({ shopId: ws._id, kind: 'capi', target: `Pixel ${String(s.capi.pixel_id).slice(-6)}`, last: c?.last ?? null, status, detail });
    }
    for (const ep of (s.webhooks ?? []).filter((e) => e.active !== false)) {
      const h = hookOf.get(`${ws._id}|${ep.id}`);
      const rate = pct(h?.failed ?? 0, h?.n ?? 0);
      const status = h?.lastStatus === 'failed' ? 'failing' : rate >= 10 ? 'warning' : 'ok';
      const detail = !h ? 'Nothing to deliver in 7 days' : h.failed ? `${rate}% of ${h.n} deliveries failed${h.code ? ` (HTTP ${h.code})` : h.error ? ` (${h.error})` : ''}` : `${h.n} delivered in 7 days`;
      let host = '';
      try { host = new URL(ep.url).host; } catch { host = String(ep.url ?? '').slice(0, 60); }
      rows.push({ shopId: ws._id, kind: 'webhook', target: host, last: h?.last ?? null, status, detail });
    }
  }
  // Website widgets: no errors are recorded, so a set-up widget shows its last chat.
  const widgetShops = [...new Set(widgets.map((w) => w.workspace_id))];
  const lastChat = widgetShops.length ? await db.conversations.aggregate([{ $match: { channel_id: { $in: widgets.map((w) => w._id) } } }, { $group: { _id: '$workspace_id', last: { $max: '$created_at' }, n: { $sum: { $cond: [{ $gte: ['$created_at', since] }, 1, 0] } } } }]) : [];
  const chatOf = new Map(lastChat.map((c) => [c._id, c]));
  const offWidget = new Set((await db.workspaces.find({ _id: { $in: widgetShops }, 'settings.widget.off': true }, { _id: 1 }).lean()).map((w) => w._id));
  for (const id of widgetShops.filter((w) => !offWidget.has(w))) {
    const c = chatOf.get(id);
    rows.push({ shopId: id, kind: 'widget', target: 'Website chat', last: c?.last ?? null, status: 'ok', detail: c?.n ? `${c.n} chats in 7 days` : 'No chats in 7 days' });
  }
  const names = await shopNames(db, rows.map((r) => r.shopId));
  rows.sort((a, b) => RANK[a.status] - RANK[b.status] || new Date(a.last ?? 0) - new Date(b.last ?? 0));
  return {
    counts: { ok: rows.filter((r) => r.status === 'ok').length, warning: rows.filter((r) => r.status === 'warning').length, failing: rows.filter((r) => r.status === 'failing').length },
    rows: rows.map((r) => ({ ...r, shop: names.get(r.shopId) ?? `Shop ${r.shopId}`, label: KINDS[r.kind] })),
  };
}

export function integrationHealthRoutes(db) {
  const router = Router();
  router.get('/health/integrations', need('view', 'see'), async (_req, res) => res.json(await integrationHealth(db)));
  return router;
}
