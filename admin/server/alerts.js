import { dhakaDayStart, dhakaHour } from '../../src/dashboard/util.js';
import { record } from './audit.js';

// Alerts (AL-01, 02, 03, 07, 08, 12 and the inbox, AL-13). runAlerts() is called every minute: each rule
// either fires (once per target while open) or clears its open alert. New alerts go to the team channel.

const MIN = 60_000;
const HOUR = 60 * MIN;
export const RULES = {
  'AL-01': 'Meta webhook went quiet',
  'AL-02': 'AI errors',
  'AL-03': 'Many connections broke at once',
  'AL-07': 'Top-up callbacks failing',
  'AL-08': 'Broadcast much bigger than usual',
  'AL-12': 'Daily summary',
};
export const AUTO_PAUSE_MIN = 10;
const SYSTEM = { id: null, name: 'Alerts' };

// The team channel: a Slack incoming webhook when ADMIN_ALERT_SLACK_WEBHOOK is set. The WhatsApp group
// waits for a provider; until then alerts show in the console only.
export function teamChannel(env = process.env, fetchImpl = globalThis.fetch) {
  const slack = env.ADMIN_ALERT_SLACK_WEBHOOK || '';
  return {
    configured: Boolean(slack),
    async send(text) {
      if (!slack) return [];
      try {
        const r = await fetchImpl(slack, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
        return r.ok ? ['slack'] : [];
      } catch (err) {
        console.warn('team alert not sent:', err.message);
        return [];
      }
    },
  };
}

const at = (now, text, by = '') => ({ at: now, text, by });

// Fires a rule for a target, unless it's already open. Returns the alert if it's new.
export async function fireAlert(db, team, { rule, target, title, summary = '', detail = '', severity = 'medium', kind = 'now', shopId = null, payload = null, link = '/alerts' }, { now = new Date(), host = '' } = {}) {
  const key = `${rule}|${target}`;
  const open = await db.alerts.findOne({ open_key: key }).lean();
  if (open) {
    await db.alerts.updateOne({ _id: open._id }, { $set: { last_seen_at: now, summary, ...(payload ? { payload: { ...open.payload, ...payload, auto_pause_at: open.payload?.auto_pause_at ?? payload.auto_pause_at } } : {}) } });
    return null;
  }
  const message = [`HeyQuicky alert · ${rule}`, title, summary, host ? `https://${host}${link}` : ''].filter(Boolean).join('\n');
  let row;
  try {
    row = await db.insert(db.alerts, { rule, target, open_key: key, title, summary, detail, severity, kind, shop_id: shopId, payload, message, timeline: [at(now, 'Fired')], last_seen_at: now, created_at: now });
  } catch (err) {
    if (err.code === 11000) return null; // another server fired it first
    throw err;
  }
  const sentTo = await team.send(message);
  await db.alerts.updateOne({ _id: row.id }, { $set: { sent_to: sentTo }, $push: { timeline: at(now, sentTo.length ? `Sent to the team on ${sentTo.join(', ')}` : 'Team channel not set up: shown in the console only') } });
  return { ...row, sent_to: sentTo };
}

// Resolves an open alert whose problem went away by itself.
export async function clearAlert(db, rule, target, now = new Date()) {
  await db.alerts.updateOne({ open_key: `${rule}|${target}` }, { $set: { status: 'resolved', open_key: null, resolved_at: now, resolved_by: 'Cleared by itself' }, $push: { timeline: at(now, 'Cleared by itself') } });
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

export async function runAlerts(db, { team = teamChannel(), now = new Date(), host = '', notify = null } = {}) {
  const opts = { now, host };
  const fired = [];
  const add = (a) => { if (a) fired.push(a); };

  // AL-01: no customer message for 5 minutes while the platform is normally busy (about 1 a minute or more).
  const [lastIn] = await db.messages.find({ direction: 'in' }, { created_at: 1 }).sort({ created_at: -1 }).limit(1).lean();
  const perHour = (await db.messages.countDocuments({ direction: 'in', created_at: { $gte: new Date(now - 24 * HOUR) } })) / 24;
  if (perHour >= 60 && lastIn && now - lastIn.created_at >= 5 * MIN) {
    add(await fireAlert(db, team, { rule: 'AL-01', target: 'platform', severity: 'high', title: 'Meta webhook went quiet',
      summary: `No customer message for ${Math.round((now - lastIn.created_at) / MIN)} min. Usual: ${Math.round(perHour)} an hour.`,
      detail: 'Check the server, the webhook URL in the Meta app and the Meta status page. If deliveries keep failing, Meta unsubscribes the app from pages.', link: '/health' }, opts));
  } else await clearAlert(db, 'AL-01', 'platform', now);

  // AL-02: 5% or more of AI replies failed in the last 10 minutes (with at least 20 replies).
  const [ai] = await db.aiReplies.aggregate([{ $match: { created_at: { $gte: new Date(now - 10 * MIN) }, kind: { $ne: 'saved' } } },
    { $group: { _id: null, n: { $sum: 1 }, failed: { $sum: { $cond: [{ $eq: ['$outcome', 'failed'] }, 1, 0] } } } }]);
  if (ai && ai.n >= 20 && ai.failed / ai.n >= 0.05) {
    add(await fireAlert(db, team, { rule: 'AL-02', target: 'platform', severity: 'high', title: `AI errors at ${Math.round((ai.failed / ai.n) * 100)}%`,
      summary: `${ai.failed} of ${ai.n} AI replies failed in the last 10 minutes.`, detail: 'Check the AI provider status. Customers get no reply while this lasts.', link: '/ai-quality' }, opts));
  } else await clearAlert(db, 'AL-02', 'platform', now);

  // AL-03: 5 or more shops had a connection break in the last hour.
  const brokeShops = await db.connectionEvents.distinct('shop_id', { status: 'broken', created_at: { $gte: new Date(now - HOUR) }, shop_id: { $ne: null } });
  if (brokeShops.length >= 5) {
    add(await fireAlert(db, team, { rule: 'AL-03', target: 'platform', severity: 'high', title: `${brokeShops.length} shops lost a connection in the last hour`,
      summary: 'Looks like a mass outage, not one shop.', detail: 'Check the Meta status page and our app review state before calling shops.', link: '/health' }, opts));
  } else await clearAlert(db, 'AL-03', 'platform', now);

  // AL-07: the last 3 payments through a gateway (last 24 hours) all failed.
  for (const gateway of ['bkash', 'nagad', 'card', 'sslcommerz']) {
    const last = await db.platformPayments.find({ gateway, created_at: { $gte: new Date(now - 24 * HOUR) } }, { status: 1, amount_bdt: 1, failure_reason: 1 }).sort({ created_at: -1 }).limit(3).lean();
    if (last.length === 3 && last.every((p) => p.status === 'failed')) {
      const label = { bkash: 'bKash', nagad: 'Nagad', card: 'Card', sslcommerz: 'Card' }[gateway];
      add(await fireAlert(db, team, { rule: 'AL-07', target: `gateway:${gateway}`, severity: 'high', title: `${label} top-ups failing`,
        summary: `${label}: 3 failed callbacks in a row (${last[0].failure_reason || 'no reason given'}).`, detail: 'Shops are paying but not getting credit. Check the merchant panel and the callback URL.', link: '/billing' }, opts));
    } else if (last[0]?.status === 'paid') await clearAlert(db, 'AL-07', `gateway:${gateway}`, now);
  }

  // AL-08: a broadcast 10 times the shop's usual size (at least 500 people). It pauses the shop's broadcasts
  // in 10 minutes unless someone cancels.
  const recent = await db.broadcasts.find({ $or: [{ status: 'sending' }, { status: 'sent', sent_at: { $gte: new Date(now - 30 * MIN) } }] }, { workspace_id: 1, stats: 1, recipients: 1, status: 1 }).lean();
  for (const b of recent) {
    const size = b.stats?.recipients || b.recipients?.length || 0;
    if (size < 500) continue;
    const before = await db.broadcasts.find({ workspace_id: b.workspace_id, status: 'sent', _id: { $ne: b._id } }, { stats: 1 }).sort({ sent_at: -1 }).limit(10).lean();
    const usual = Math.max(50, median(before.map((x) => x.stats?.recipients ?? 0)));
    if (size < usual * 10) continue;
    const shop = await db.workspaces.findById(b.workspace_id, { name: 1, brand_group: 1 }).lean();
    const shopId = shop?.brand_group ?? b.workspace_id;
    add(await fireAlert(db, team, { rule: 'AL-08', target: `broadcast:${b._id}`, severity: 'high', shopId,
      title: `Spam broadcast · ${shop?.name ?? `Shop ${shopId}`}`, summary: `${size.toLocaleString('en-IN')} people · ${Math.round(size / usual)}× normal.`,
      detail: `Auto-pause of this shop's broadcasts in ${AUTO_PAUSE_MIN} min unless someone says no. Meta may lower the WhatsApp quality rating.`,
      payload: { broadcastId: b._id, size, usual, auto_pause_at: new Date(now.getTime() + AUTO_PAUSE_MIN * MIN) }, link: '/alerts' }, opts));
  }
  await autoPause(db, now, notify);

  // AL-12: the daily summary at 9:00 Dhaka, once a day.
  if (dhakaHour(now) >= 9) {
    const day = dhakaDayStart(now).toISOString().slice(0, 10);
    if (!(await db.alerts.exists({ rule: 'AL-12', target: `digest:${day}` }))) add(await digest(db, team, now, day, host));
  }
  return fired;
}

// AL-08: open spam alerts past their time pause the shop's broadcasts for 24 hours.
async function autoPause(db, now, notify) {
  const due = await db.alerts.find({ rule: 'AL-08', status: { $ne: 'resolved' }, 'payload.auto_pause_at': { $lte: now }, 'payload.paused': { $ne: true }, 'payload.cancelled': { $ne: true } }).lean();
  for (const a of due) {
    await pauseBroadcasts(db, a, { staff: SYSTEM, reason: `Paused automatically: ${a.summary}`, now, notify });
  }
}

export async function pauseBroadcasts(db, alert, { staff, reason, now = new Date(), notify = null, req = null }) {
  const shop = await db.workspaces.findById(alert.shop_id).lean();
  if (!shop) return null;
  const before = shop.admin_state ?? {};
  const set = { ...before, broadcasts_paused_until: new Date(now.getTime() + 24 * HOUR), pause_reason: reason.slice(0, 300), by_staff_id: staff.id };
  await db.workspaces.updateOne({ _id: shop._id }, { $set: { admin_state: set } });
  await db.alerts.updateOne({ _id: alert._id }, { $set: { 'payload.paused': true }, $push: { timeline: at(now, `Broadcasts paused for 24h${staff.id ? '' : ' automatically'}`, staff.name) } });
  await record(db, req, { action: 'paused', staff, shopId: shop._id, shopName: shop.name, targetType: 'workspace', targetId: shop._id,
    summary: `Broadcasts on → paused for 24h (alert ${alert.rule})`, before, after: set, reason });
  await notify?.({ workspaceId: shop._id, event: 'handoff', title: 'HeyQuicky paused your broadcasts', body: 'A broadcast was much bigger than usual. Talk to us to turn broadcasts back on.', link: '/', ref: `alertpause:${alert._id}` });
  return set;
}

async function digest(db, team, now, day, host) {
  const from = dhakaDayStart(now, -1);
  const to = dhakaDayStart(now);
  const span = { $gte: from, $lt: to };
  const [cash, newShops, open, broken, failed] = await Promise.all([
    db.platformPayments.aggregate([{ $match: { status: 'paid', created_at: span } }, { $group: { _id: null, n: { $sum: '$amount_bdt' } } }]),
    db.workspaces.countDocuments({ brand_group: null, created_at: span }),
    db.alerts.countDocuments({ status: { $ne: 'resolved' } }),
    db.channels.countDocuments({ needs_reconnect: true }),
    db.platformPayments.countDocuments({ status: 'failed', created_at: span }),
  ]);
  const lines = [
    `Cash in yesterday: ৳${Math.round(cash[0]?.n ?? 0).toLocaleString('en-IN')}`,
    `New shops: ${newShops}`,
    `Broken connections now: ${broken}`,
    `Failed payments yesterday: ${failed}`,
    `Open alerts: ${open}`,
  ];
  return fireAlert(db, team, { rule: 'AL-12', target: `digest:${day}`, kind: 'digest', severity: 'low', title: 'Daily summary', summary: lines.join(' · '), detail: lines.join('\n'), link: '/' }, { now, host })
    .then(async (a) => { if (a) await db.alerts.updateOne({ _id: a.id }, { $set: { status: 'resolved', open_key: null, resolved_at: now, resolved_by: 'Summary' } }); return a; });
}
