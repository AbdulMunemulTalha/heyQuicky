import { dhakaDayStart, dhakaHour } from '../../src/dashboard/util.js';
import { record } from './audit.js';
import { shopRows } from './shops.js';
import { outageGroups, META_STATUS_URL } from './routes/health.js';
import { loadAlertRules, REPORTS, WA_MAX_TO } from './alertRules.js';
import { REAL_SHOP, notDemo } from './sandbox.js';

// Alerts (AL-01 to AL-12 and the inbox, AL-13). runAlerts() is called every minute: each rule
// either fires (once per target while open) or clears its open alert. New alerts go to the team channel.
// The numbers, urgency and on/off for each rule come from Platform settings (ST-04, alertRules.js).

const MIN = 60_000;
const HOUR = 60 * MIN;
export const RULES = {
  'AL-01': 'Meta webhook went quiet',
  'AL-02': 'AI errors',
  'AL-03': 'Many connections broke at once',
  'AL-04': 'A page has been broken for an hour',
  'AL-05': 'Shops losing money',
  'AL-06': 'AI cache hit dropped',
  'AL-07': 'Top-up callbacks failing',
  'AL-08': 'Broadcast much bigger than usual',
  'AL-09': 'Meta restricted a page',
  'AL-10': 'Shops dropped below health 50',
  'AL-11': 'Paying shop out of credit with customers waiting',
  'AL-12': 'Daily summary',
};
export const AUTO_PAUSE_MIN = 10;
const SYSTEM = { id: null, name: 'Alerts' };

// The team channel (ST-04 `delivery`: slack, whatsapp or both).
// Slack: an incoming webhook in ADMIN_ALERT_SLACK_WEBHOOK.
// WhatsApp: HeyQuicky's own WhatsApp Business number through the Cloud API. Meta has no group sending, so each
// alert goes to every team number saved in Platform settings > Alerts. Messages outside a 24-hour chat need an
// approved template: ADMIN_ALERT_WA_TEMPLATE, a utility template whose body has one {{1}} that holds the alert
// (Meta doesn't allow line breaks in it, so lines are joined with " · "). Also ADMIN_ALERT_WA_PHONE_ID (the
// number's phone number ID), ADMIN_ALERT_WA_TOKEN (a system user token with whatsapp_business_messaging) and
// ADMIN_ALERT_WA_LANG (the template's language code, en if not set).
export const waParam = (text) => String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join(' · ').replace(/\s{4,}/g, '   ').slice(0, 1000);

export function teamChannel(env = process.env, fetchImpl = globalThis.fetch) {
  const slack = env.ADMIN_ALERT_SLACK_WEBHOOK || '';
  const wa = { phoneId: env.ADMIN_ALERT_WA_PHONE_ID || '', token: env.ADMIN_ALERT_WA_TOKEN || '', template: env.ADMIN_ALERT_WA_TEMPLATE || '', lang: env.ADMIN_ALERT_WA_LANG || 'en' };
  const graph = env.META_GRAPH_VERSION || 'v23.0';
  const waReady = Boolean(wa.phoneId && wa.token && wa.template);

  async function toSlack(text) {
    if (!slack) return false;
    try {
      const r = await fetchImpl(slack, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
      return r.ok;
    } catch (err) {
      console.warn('team alert not sent to Slack:', err.message);
      return false;
    }
  }

  // Returns how many numbers Meta accepted, and the first error.
  async function toWhatsApp(text, to) {
    let ok = 0;
    let error = null;
    for (const number of to.slice(0, WA_MAX_TO)) {
      try {
        const r = await fetchImpl(`https://graph.facebook.com/${graph}/${encodeURIComponent(wa.phoneId)}/messages`, {
          method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${wa.token}` },
          body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: number, type: 'template',
            template: { name: wa.template, language: { code: wa.lang }, components: [{ type: 'body', parameters: [{ type: 'text', text: waParam(text) }] }] } }),
        });
        if (r.ok) ok += 1;
        else {
          const body = await r.json().catch(() => ({}));
          error ??= body?.error?.message || `Meta said ${r.status}`;
        }
      } catch (err) {
        error ??= err.message;
      }
    }
    if (error) console.warn('team alert not sent to WhatsApp:', error);
    return { ok, error };
  }

  return {
    configured: Boolean(slack),
    whatsapp: waReady,
    // `to`: the team's WhatsApp numbers (Platform settings > Alerts). Returns where it went: ['slack', 'whatsapp'].
    async send(text, delivery = 'slack', { to = [] } = {}) {
      const sent = [];
      if (delivery !== 'whatsapp' && await toSlack(text)) sent.push('slack');
      if (delivery !== 'slack' && waReady && to.length && (await toWhatsApp(text, to)).ok) sent.push('whatsapp');
      return sent;
    },
    // Settings > Alerts > Send a test: each channel's own result, with Meta's error if any.
    async test(text, to = []) {
      const slackOk = slack ? await toSlack(text) : null;
      const w = waReady && to.length ? await toWhatsApp(text, to) : null;
      return { slack: slackOk, whatsapp: w ? { sent: w.ok, of: Math.min(to.length, WA_MAX_TO), error: w.error } : null };
    },
  };
}

const at = (now, text, by = '') => ({ at: now, text, by });

// Fires a rule for a target, unless it's already open. Returns the alert if it's new.
export async function fireAlert(db, team, { rule, target, title, summary = '', detail = '', severity = 'medium', kind = 'now', shopId = null, payload = null, link = '/alerts' }, { now = new Date(), host = '', rules = null } = {}) {
  const conf = rules?.rules?.[rule];
  if (conf && !conf.on) return null;
  if (conf) kind = conf.urgency;
  // Digest urgency: kept for the 9 AM summary instead of sent now (the morning reports themselves are sent).
  const hold = kind === 'digest' && !REPORTS.has(rule);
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
  const sentTo = hold ? [] : await team.send(message, rules?.delivery, { to: rules?.waTo ?? [] });
  await db.alerts.updateOne({ _id: row.id }, { $set: { sent_to: sentTo }, $push: { timeline: at(now, hold ? 'Held for the daily summary' : sentTo.length ? `Sent to the team on ${sentTo.join(', ')}` : 'Team channel not set up: shown in the console only') } });
  return { ...row, sent_to: sentTo };
}

// Resolves an open alert whose problem went away by itself.
export async function clearAlert(db, rule, target, now = new Date()) {
  await db.alerts.updateOne({ open_key: `${rule}|${target}` }, { $set: { status: 'resolved', open_key: null, resolved_at: now, resolved_by: 'Cleared by itself' }, $push: { timeline: at(now, 'Cleared by itself') } });
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

export async function runAlerts(db, { team = teamChannel(), now = new Date(), host = '', notify = null, rules = null } = {}) {
  const R = rules ?? await loadAlertRules(db);
  const v = (id) => R.rules[id].v;
  const opts = { now, host, rules: R };
  const fired = [];
  const add = (a) => { if (a) fired.push(a); };

  // AL-01: no customer message for 5 minutes while the platform is normally busy (about 1 a minute or more).
  const a1 = v('AL-01');
  const [lastIn] = await db.messages.find({ direction: 'in' }, { created_at: 1 }).sort({ created_at: -1 }).limit(1).lean();
  const perHour = (await db.messages.countDocuments({ direction: 'in', created_at: { $gte: new Date(now - 24 * HOUR) } })) / 24;
  if (perHour >= a1.busy_per_hour && lastIn && now - lastIn.created_at >= a1.quiet_min * MIN) {
    add(await fireAlert(db, team, { rule: 'AL-01', target: 'platform', severity: 'high', title: 'Meta webhook went quiet',
      summary: `No customer message for ${Math.round((now - lastIn.created_at) / MIN)} min. Usual: ${Math.round(perHour)} an hour.`,
      detail: 'Check the server, the webhook URL in the Meta app and the Meta status page. If deliveries keep failing, Meta unsubscribes the app from pages.', link: '/health' }, opts));
  } else await clearAlert(db, 'AL-01', 'platform', now);

  // AL-02: 5% or more of AI replies failed in the last 10 minutes (with at least 20 replies).
  const a2 = v('AL-02');
  const [ai] = await db.aiReplies.aggregate([{ $match: { created_at: { $gte: new Date(now - a2.window_min * MIN) }, kind: { $ne: 'saved' } } },
    { $group: { _id: null, n: { $sum: 1 }, failed: { $sum: { $cond: [{ $eq: ['$outcome', 'failed'] }, 1, 0] } } } }]);
  if (ai && ai.n >= a2.min_replies && ai.failed / ai.n >= a2.fail_pct / 100) {
    add(await fireAlert(db, team, { rule: 'AL-02', target: 'platform', severity: 'high', title: `AI errors at ${Math.round((ai.failed / ai.n) * 100)}%`,
      summary: `${ai.failed} of ${ai.n} AI replies failed in the last ${a2.window_min} minutes.`, detail: 'Check the AI provider status. Customers get no reply while this lasts.', link: '/ai-quality' }, opts));
  } else await clearAlert(db, 'AL-02', 'platform', now);

  // AL-03 / CH-12: the same error (code, or event when there's no code) broke 5 or more shops in the last hour.
  const outages = (await outageGroups(db, now)).filter((g) => g.shops >= v('AL-03').shops);
  for (const g of outages) {
    add(await fireAlert(db, team, { rule: 'AL-03', target: `code:${g.code}`, severity: 'high', title: `${g.shops} shops lost a connection in the last hour (${g.code})`,
      summary: `Same error on ${g.kinds.join(', ')}: looks like a Meta outage, not one shop.`, payload: { code: g.code, shops: g.shops, statusUrl: META_STATUS_URL },
      detail: `${g.sample ? `${g.sample}\n` : ''}Check ${META_STATUS_URL} and our app review state before calling shops.`, link: '/health' }, opts));
  }
  const live = new Set(outages.map((g) => `code:${g.code}`));
  for (const a of await db.alerts.find({ rule: 'AL-03', open_key: { $ne: null } }, { target: 1 }).lean()) {
    if (!live.has(a.target)) await clearAlert(db, 'AL-03', a.target, now);
  }

  await brokenPages(db, team, opts, add);
  await restrictedPages(db, team, opts, add);
  await cacheDrop(db, team, opts, add);
  await outOfCredit(db, team, opts, add, notify);
  const inARow = v('AL-07').in_a_row;

  // AL-07: the last 3 payments through a gateway (last 24 hours) all failed.
  for (const gateway of ['bkash', 'nagad', 'card', 'sslcommerz']) {
    const last = await db.platformPayments.find({ gateway, created_at: { $gte: new Date(now - 24 * HOUR) } }, { status: 1, amount_bdt: 1, failure_reason: 1 }).sort({ created_at: -1 }).limit(inARow).lean();
    if (last.length === inARow && last.every((p) => p.status === 'failed')) {
      const label = { bkash: 'bKash', nagad: 'Nagad', card: 'Card', sslcommerz: 'Card' }[gateway];
      add(await fireAlert(db, team, { rule: 'AL-07', target: `gateway:${gateway}`, severity: 'high', title: `${label} top-ups failing`,
        summary: `${label}: ${inARow} failed callback${inARow === 1 ? '' : 's'} in a row (${last[0].failure_reason || 'no reason given'}).`, detail: 'Shops are paying but not getting credit. Check the merchant panel and the callback URL.', link: '/billing' }, opts));
    } else if (last[0]?.status === 'paid') await clearAlert(db, 'AL-07', `gateway:${gateway}`, now);
  }

  // AL-08: a broadcast 10 times the shop's usual size (at least 500 people). It pauses the shop's broadcasts
  // in 10 minutes unless someone cancels.
  const a8 = v('AL-08');
  const recent = await db.broadcasts.find({ $or: [{ status: 'sending' }, { status: 'sent', sent_at: { $gte: new Date(now - 30 * MIN) } }] }, { workspace_id: 1, stats: 1, recipients: 1, status: 1 }).lean();
  for (const b of recent) {
    const size = b.stats?.recipients || b.recipients?.length || 0;
    if (size < a8.min_size) continue;
    const before = await db.broadcasts.find({ workspace_id: b.workspace_id, status: 'sent', _id: { $ne: b._id } }, { stats: 1 }).sort({ sent_at: -1 }).limit(10).lean();
    const usual = Math.max(50, median(before.map((x) => x.stats?.recipients ?? 0)));
    if (size < usual * a8.times) continue;
    const shop = await db.workspaces.findById(b.workspace_id, { name: 1, brand_group: 1 }).lean();
    const shopId = shop?.brand_group ?? b.workspace_id;
    add(await fireAlert(db, team, { rule: 'AL-08', target: `broadcast:${b._id}`, severity: 'high', shopId,
      title: `Spam broadcast · ${shop?.name ?? `Shop ${shopId}`}`, summary: `${size.toLocaleString('en-IN')} people · ${Math.round(size / usual)}× normal.`,
      detail: `Auto-pause of this shop's broadcasts in ${a8.pause_min} min unless someone says no. Meta may lower the WhatsApp quality rating.`,
      payload: { broadcastId: b._id, size, usual, auto_pause_at: new Date(now.getTime() + a8.pause_min * MIN) }, link: '/alerts' }, opts));
  }
  await autoPause(db, now, notify);

  // AL-12: the daily summary at 9:00 Dhaka, once a day.
  if (dhakaHour(now) >= v('AL-12').hour) {
    const day = dhakaDayStart(now).toISOString().slice(0, 10);
    if (!(await db.alerts.exists({ rule: 'AL-12', target: `digest:${day}` }))) add(await digest(db, team, now, day, host, R));
    if (!(await db.platformSettings.exists({ _id: `alerts_daily:${day}` }))) {
      await db.platformSettings.updateOne({ _id: `alerts_daily:${day}` }, { $set: { value: { ran: true }, updated_by: 'alerts', updated_at: now } }, { upsert: true });
      const rows = await shopRows(db, now);
      add(await losingMoney(db, team, now, day, host, R));
      add(await healthDrops(db, team, now, day, host, rows, R));
    }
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

async function digest(db, team, now, day, host, R) {
  const from = dhakaDayStart(now, -1);
  const to = dhakaDayStart(now);
  const span = { $gte: from, $lt: to };
  const [cash, newShops, open, broken, failed, held] = await Promise.all([
    db.platformPayments.aggregate([{ $match: { status: 'paid', created_at: span } }, { $group: { _id: null, n: { $sum: '$amount_bdt' } } }]),
    db.workspaces.countDocuments({ ...REAL_SHOP, brand_group: null, created_at: span }),
    db.alerts.countDocuments({ status: { $ne: 'resolved' } }),
    db.channels.countDocuments({ ...(await notDemo(db)), needs_reconnect: true }),
    db.platformPayments.countDocuments({ status: 'failed', created_at: span }),
    db.alerts.find({ kind: 'digest', rule: { $nin: [...REPORTS] }, created_at: span }, { rule: 1, title: 1 }).sort({ created_at: 1 }).limit(20).lean(),
  ]);
  const lines = [
    `Cash in yesterday: ৳${Math.round(cash[0]?.n ?? 0).toLocaleString('en-IN')}`,
    `New shops: ${newShops}`,
    `Broken connections now: ${broken}`,
    `Failed payments yesterday: ${failed}`,
    `Open alerts: ${open}`,
    ...(held.length ? [`Held for this summary: ${held.map((a) => `${a.rule} ${a.title}`).join('; ')}`] : []),
  ];
  return fireAlert(db, team, { rule: 'AL-12', target: `digest:${day}`, kind: 'digest', severity: 'low', title: 'Daily summary', summary: lines.join(' · '), detail: lines.join('\n'), link: '/' }, { now, host, rules: R })
    .then(async (a) => { if (a) await db.alerts.updateOne({ _id: a.id }, { $set: { status: 'resolved', open_key: null, resolved_at: now, resolved_by: 'Summary' } }); return a; });
}

// A digest fires once and is resolved straight away: it's a report, not something to work on.
const report = (db, now) => async (a) => {
  if (a) await db.alerts.updateOne({ _id: a.id }, { $set: { status: 'resolved', open_key: null, resolved_at: now, resolved_by: 'Summary' } });
  return a;
};
const rootIds = async (db) => {
  const brands = await db.workspaces.find({ brand_group: { $ne: null } }, { brand_group: 1 }).lean();
  const m = new Map(brands.map((b) => [b._id, b.brand_group]));
  return (id) => m.get(id) ?? id;
};
const ownerOf = (db, shopId) => db.users.findOne({ workspace_id: shopId, role: 'owner' }, { name: 1, phone: 1 }).lean();
const taka = (n) => `৳${Math.round(n).toLocaleString('en-IN')}`;
const LABEL = { messenger: 'Facebook', instagram: 'Instagram', whatsapp: 'WhatsApp' };

// AL-04: a page or number broken for an hour or more. Clears when it's fixed.
async function brokenPages(db, team, { now, host, rules }, add) {
  const after = rules.rules['AL-04'].v.broken_min * MIN;
  const rootOf = await rootIds(db);
  const broken = await db.channels.find({ ...(await notDemo(db)), needs_reconnect: true }, { workspace_id: 1, platform: 1, name: 1 }).lean();
  const live = new Set();
  for (const c of broken) {
    const ev = await db.connectionEvents.findOne({ channel_id: c._id, status: 'broken' }, { created_at: 1, error_code: 1, error_message: 1 }).sort({ created_at: -1, _id: -1 }).lean();
    const since = ev?.created_at ?? null;
    if (since && now - since < after) continue;
    live.add(`channel:${c._id}`);
    const shopId = rootOf(c.workspace_id);
    const [shop, owner, waiting] = await Promise.all([
      db.workspaces.findById(shopId, { name: 1 }).lean(),
      ownerOf(db, shopId),
      db.conversations.countDocuments({ channel_id: c._id, unread_count: { $gt: 0 }, ...(since ? { last_message_at: { $gte: since } } : {}) }),
    ]);
    const hours = since ? Math.floor((now - since) / HOUR) : null;
    add(await fireAlert(db, team, { rule: 'AL-04', target: `channel:${c._id}`, kind: 'same_day', severity: 'medium', shopId,
      title: `${LABEL[c.platform] ?? c.platform} ${c.name} broken${hours ? ` for ${hours}h` : ''} · ${shop?.name ?? `Shop ${shopId}`}`,
      summary: `${waiting} chat${waiting === 1 ? '' : 's'} waiting. Owner ${owner?.phone || 'has no phone on file'}.`,
      detail: [ev?.error_message, 'Notify the shop so the owner reconnects it in Settings › Channels.'].filter(Boolean).join('\n'),
      payload: { channelId: c._id, waiting, ownerPhone: owner?.phone ?? '', since, notify: true }, link: `/shops/${shopId}` }, { now, host, rules }));
  }
  for (const a of await db.alerts.find({ rule: 'AL-04', open_key: { $ne: null } }, { target: 1 }).lean()) {
    if (!live.has(a.target)) await clearAlert(db, 'AL-04', a.target, now);
  }
}

// AL-09: Meta blocked a page (CH-05). Clears when Meta unblocks it.
async function restrictedPages(db, team, { now, host, rules }, add) {
  const rootOf = await rootIds(db);
  const blocked = await db.channels.find({ 'meta_restricted.action': 'block' }, { workspace_id: 1, platform: 1, name: 1, meta_restricted: 1 }).lean();
  const live = new Set();
  for (const c of blocked) {
    live.add(`channel:${c._id}`);
    const shopId = rootOf(c.workspace_id);
    const shop = await db.workspaces.findById(shopId, { name: 1 }).lean();
    add(await fireAlert(db, team, { rule: 'AL-09', target: `channel:${c._id}`, kind: 'same_day', severity: 'high', shopId,
      title: `Meta restricted ${LABEL[c.platform] ?? c.platform} ${c.name} · ${shop?.name ?? `Shop ${shopId}`}`,
      summary: c.meta_restricted.reason ? `Reason: ${c.meta_restricted.reason}` : 'Meta gave no reason.',
      detail: 'The AI can\'t send from this page until Meta lifts it. Check the shop for spam or policy problems (Abuse & compliance).',
      payload: { channelId: c._id, reason: c.meta_restricted.reason ?? '' }, link: '/health' }, { now, host, rules }));
  }
  for (const a of await db.alerts.find({ rule: 'AL-09', open_key: { $ne: null } }, { target: 1 }).lean()) {
    if (!live.has(a.target)) await clearAlert(db, 'AL-09', a.target, now);
  }
}

// AL-06: the share of AI input read from the cache fell under 50% over the last hour (50 replies at least).
export const CACHE_FLOOR = 0.5;
async function cacheDrop(db, team, { now, host, rules }, add) {
  const { floor_pct: floorPct, min_replies: minReplies } = rules.rules['AL-06'].v;
  const floor = floorPct / 100;
  const demo = await notDemo(db);
  const sums = (from) => db.aiReplies.aggregate([{ $match: { ...demo, created_at: { $gte: from }, kind: { $ne: 'saved' }, outcome: { $ne: 'failed' } } },
    { $group: { _id: null, n: { $sum: 1 }, input: { $sum: '$input_tokens' }, cached: { $sum: '$cache_read_tokens' }, saved: { $sum: '$saved' } } }]);
  const [[h], [w]] = await Promise.all([sums(new Date(now - HOUR)), sums(new Date(now - 7 * 24 * HOUR))]);
  const hit = h && h.input + h.cached > 0 ? h.cached / (h.input + h.cached) : null;
  if (h && h.n >= minReplies && hit != null && hit < floor) {
    const usual = w && w.input + w.cached > 0 ? w.cached / (w.input + w.cached) : null;
    const perToken = w?.cached ? w.saved / w.cached : 0;
    const extraHour = usual && usual > hit ? (usual * (h.input + h.cached) - h.cached) * perToken : 0;
    add(await fireAlert(db, team, { rule: 'AL-06', target: 'platform', kind: 'same_day', severity: 'medium', title: `AI cache hit down to ${Math.round(hit * 100)}%`,
      summary: `${usual != null ? `Usual ${Math.round(usual * 100)}%. ` : ''}About ${taka(extraHour * 24)} extra a day at this rate.`,
      detail: 'Something is changing the prompt on every reply (a new rule, a date or a shop field in the cached part). Check the last deploy.',
      payload: { hit: Math.round(hit * 100), usual: usual == null ? null : Math.round(usual * 100), extraPerDay: Math.round(extraHour * 24) }, link: '/ai-cost' }, { now, host, rules }));
  } else if (!h || h.n < minReplies || hit == null || hit >= floor) await clearAlert(db, 'AL-06', 'platform', now);
}

// AL-11: a paying shop (it has topped up before) out of credit while customers wrote in the last hour.
// The seller gets a top-up nudge once a day. Clears when the shop has credit again.
async function outOfCredit(db, team, { now, host, rules }, add, notify) {
  const windowMs = rules.rules['AL-11'].v.window_min * MIN;
  const rootOf = await rootIds(db);
  const empty = await db.workspaces.find({ ...REAL_SHOP, brand_group: null, credit_balance: { $lte: 0 }, 'admin_state.suspended_at': null, 'admin_state.churned_at': null }, { name: 1, credit_balance: 1 }).lean();
  const live = new Set();
  if (empty.length) {
    const paid = new Set(await db.platformPayments.distinct('shop_id', { status: 'paid', shop_id: { $in: empty.map((w) => w._id) } }));
    const wrote = await db.messages.aggregate([{ $match: { direction: 'in', created_at: { $gte: new Date(now - windowMs) } } }, { $group: { _id: '$workspace_id', n: { $sum: 1 } } }]);
    const waiting = new Map();
    for (const r of wrote) waiting.set(rootOf(r._id), (waiting.get(rootOf(r._id)) ?? 0) + r.n);
    const day = dhakaDayStart(now).toISOString().slice(0, 10);
    for (const w of empty.filter((x) => paid.has(x._id) && waiting.get(x._id))) {
      live.add(`shop:${w._id}`);
      const owner = await ownerOf(db, w._id);
      const a = await fireAlert(db, team, { rule: 'AL-11', target: `shop:${w._id}`, kind: 'same_day', severity: 'high', shopId: w._id,
        title: `${w.name} is out of credit with customers waiting`,
        summary: `${waiting.get(w._id)} customer message${waiting.get(w._id) === 1 ? '' : 's'} in the last ${Math.round(windowMs / MIN)} min got no AI reply. Owner ${owner?.phone || 'has no phone on file'}.`,
        detail: 'The seller was sent a top-up reminder. Call if it stays empty.', payload: { waiting: waiting.get(w._id), ownerPhone: owner?.phone ?? '' }, link: `/shops/${w._id}` }, { now, host, rules });
      add(a);
      await notify?.({ workspaceId: w._id, event: 'credit', title: 'Top up so the AI can reply', body: 'Your credit ran out and customers are writing. Top up to turn AI replies back on.', link: '/billing', ref: `topup-nudge:${w._id}:${day}` });
    }
  }
  for (const a of await db.alerts.find({ rule: 'AL-11', open_key: { $ne: null } }, { target: 1 }).lean()) {
    if (!live.has(a.target)) {
      const w = await db.workspaces.findById(Number(a.target.split(':')[1]), { credit_balance: 1 }).lean();
      if (!w || (w.credit_balance ?? 0) > 0) await clearAlert(db, 'AL-11', a.target, now);
    }
  }
}

// AL-05: the 9 AM list of shops whose last 7 days cost more (AI + Meta fees) than they paid in AI credit.
async function losingMoney(db, team, now, day, host, R) {
  const minLoss = R.rules['AL-05'].v.min_loss;
  const from = new Date(now - 7 * 24 * HOUR);
  const rootOf = await rootIds(db);
  const [ai, meta] = await Promise.all([
    db.aiReplies.aggregate([{ $match: { ...(await notDemo(db)), created_at: { $gte: from } } }, { $group: { _id: '$workspace_id', cost: { $sum: { $ifNull: ['$cost_bdt', 0] } }, charged: { $sum: { $ifNull: ['$credit_charged', 0] } } } }]),
    db.messages.aggregate([{ $match: { ...(await notDemo(db)), created_at: { $gte: from }, meta_fee_bdt: { $gt: 0 } } }, { $group: { _id: '$workspace_id', n: { $sum: '$meta_fee_bdt' } } }]),
  ]);
  const by = new Map();
  const get = (id) => { const k = rootOf(id); if (!by.has(k)) by.set(k, { cost: 0, charged: 0 }); return by.get(k); };
  for (const r of ai) { const x = get(r._id); x.cost += r.cost; x.charged += r.charged; }
  for (const r of meta) get(r._id).cost += r.n;
  const losing = [...by].filter(([, x]) => x.cost > x.charged + minLoss && x.cost >= 1).map(([id, x]) => ({ id, ...x, margin: x.charged - x.cost })).sort((a, b) => a.margin - b.margin);
  if (!losing.length) return null;
  const names = new Map((await db.workspaces.find({ _id: { $in: losing.map((l) => l.id) } }, { name: 1 }).lean()).map((w) => [w._id, w.name]));
  const lines = losing.slice(0, 10).map((l) => `${names.get(l.id) ?? `Shop ${l.id}`}: cost ${taka(l.cost)}, paid ${taka(l.charged)}, ${taka(l.margin)}`);
  const total = losing.reduce((s, l) => s + l.margin, 0);
  return fireAlert(db, team, { rule: 'AL-05', target: `digest:${day}`, kind: 'digest', severity: 'low', title: `${losing.length} shop${losing.length === 1 ? '' : 's'} losing money (7 days)`,
    summary: `Together ${taka(total)} over the last 7 days.`, detail: lines.join('\n'), payload: { shops: losing.slice(0, 50).map((l) => ({ id: l.id, cost: Math.round(l.cost), charged: Math.round(l.charged) })) },
    link: '/shops?tab=losing-money' }, { now, host, rules: R }).then(report(db, now));
}

// AL-10: the 9 AM list of shops that fell under health 50 since yesterday's list.
export const HEALTH_FLOOR = 50;
async function healthDrops(db, team, now, day, host, rows, R) {
  const floor = R.rules['AL-10'].v.floor;
  const below = rows.filter((r) => r.health < floor && r.status !== 'churned');
  const prev = (await db.platformSettings.findById('alerts_health_below').lean())?.value?.ids;
  await db.platformSettings.updateOne({ _id: 'alerts_health_below' }, { $set: { value: { ids: below.map((r) => r.id), day }, updated_by: 'alerts', updated_at: now } }, { upsert: true });
  if (!prev) return null; // first run: nothing to compare with
  const before = new Set(prev);
  const fresh = below.filter((r) => !before.has(r.id)).sort((a, b) => a.health - b.health);
  if (!fresh.length) return null;
  const lines = fresh.slice(0, 15).map((r) => `${r.name}: ${r.health}${r.weakest ? ` (${r.weakest})` : ''}`);
  return fireAlert(db, team, { rule: 'AL-10', target: `digest:${day}`, kind: 'digest', severity: 'low', title: `${fresh.length} shop${fresh.length === 1 ? '' : 's'} dropped below health ${floor}`,
    summary: lines.slice(0, 3).join(' · '), detail: lines.join('\n'), payload: { shops: fresh.slice(0, 50).map((r) => ({ id: r.id, health: r.health })) }, link: '/shops?tab=at-risk' }, { now, host, rules: R }).then(report(db, now));
}
