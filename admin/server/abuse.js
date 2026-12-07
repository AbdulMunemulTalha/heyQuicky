import { bdPhone } from '../../src/dashboard/util.js';
import { scanRestricted } from './restricted.js';
import { STOP_WORDS } from './routes/commerce.js';
import { REAL_SHOP, notDemo } from './sandbox.js';

// AB-01 and AB-03: the abuse scan. Runs every hour and when staff open the Flags tab; each signal raises one flag.
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const VOLUME_TIMES = 10; // a broadcast this many times the shop's daily normal
export const VOLUME_MIN = 200; // and at least this many people
export const FIRST_BIG = 1000; // a shop's first broadcasts with no history
export const RATE_MAX = 3; // % failed or blocked, or % replies asking to stop
export const RATE_MIN_SENT = 50;

const rootOf = (ws) => ws.brand_group ?? ws._id;

async function raise(db, { kind, key, shopIds, signal, detail, since, now }) {
  if ((await db.abuseFlags.updateOne({ key }, { $set: { last_seen: now } })).matchedCount) return 0;
  try {
    await db.insert(db.abuseFlags, { kind, key, shop_ids: shopIds, signal, detail, since, status: 'open', last_seen: now, created_at: now });
    return 1;
  } catch (err) {
    if (err.code === 11000) return 0; // another scan raised it first
    throw err;
  }
}

// AB-01: a broadcast much bigger than the shop's normal, or one where many sends failed (blocked or unreachable) or many replied "stop".
export async function scanSpam(db, now = new Date()) {
  let raised = 0;
  const recent = await db.broadcasts.find({ ...(await notDemo(db)), status: 'sent', sent_at: { $gte: new Date(now - 7 * DAY), $lte: now } }, { workspace_id: 1, sent_at: 1, recipients: 1, stats: 1 }).lean();
  if (!recent.length) return 0;
  const shops = await db.workspaces.find({ _id: { $in: [...new Set(recent.map((b) => b.workspace_id))] } }, { brand_group: 1 }).lean();
  const root = new Map(shops.map((w) => [w._id, rootOf(w)]));
  for (const b of recent) {
    const shopId = root.get(b.workspace_id) ?? b.workspace_id;
    const size = b.stats?.recipients ?? b.recipients?.length ?? 0;
    // Volume: only for broadcasts in the last day, against the 30 days before it.
    if (b.sent_at >= new Date(now - DAY)) {
      const before = await db.broadcasts.aggregate([{ $match: { workspace_id: b.workspace_id, status: 'sent', _id: { $ne: b._id }, sent_at: { $gte: new Date(b.sent_at - 30 * DAY), $lt: b.sent_at } } },
        { $group: { _id: null, n: { $sum: { $ifNull: ['$stats.recipients', { $size: { $ifNull: ['$recipients', []] } }] } } } }]);
      const normal = (before[0]?.n ?? 0) / 30;
      const big = normal > 0 ? size >= VOLUME_TIMES * normal && size >= VOLUME_MIN : size >= FIRST_BIG;
      if (big) {
        raised += await raise(db, { kind: 'spam', key: `spam:volume:${b._id}`, shopIds: [shopId], since: b.sent_at, now,
          signal: normal > 0 ? `Broadcast to ${size.toLocaleString('en-IN')} people, ${Math.round(size / normal)}x the shop's daily normal` : `First big broadcast: ${size.toLocaleString('en-IN')} people with no history`,
          detail: { broadcastId: b._id, size, normal: Math.round(normal) } });
      }
    }
    // Rates: once the broadcast has had a day for replies.
    const msgs = await db.messages.aggregate([{ $match: { 'payload.broadcastId': b._id } }, { $group: { _id: null, sent: { $sum: 1 }, failed: { $sum: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] } } } }]);
    const sent = msgs[0]?.sent ?? b.stats?.sent ?? 0;
    if (sent < RATE_MIN_SENT) continue;
    const ids = b.recipients ?? [];
    const back = ids.length ? await db.messages.find({ conversation_id: { $in: ids }, direction: 'in', created_at: { $gt: b.sent_at, $lt: new Date(+b.sent_at + 3 * DAY) } }, { conversation_id: 1, text: 1 }).lean() : [];
    const stops = new Set(back.filter((m) => STOP_WORDS.test(m.text ?? '')).map((m) => m.conversation_id)).size;
    const failedPct = msgs[0] ? (msgs[0].failed / sent) * 100 : 0;
    const stopPct = (stops / sent) * 100;
    if (failedPct > RATE_MAX || stopPct > RATE_MAX) {
      const parts = [failedPct > RATE_MAX ? `${failedPct.toFixed(1)}% failed or blocked` : null, stopPct > RATE_MAX ? `${stopPct.toFixed(1)}% replied asking to stop` : null].filter(Boolean);
      raised += await raise(db, { kind: 'spam', key: `spam:rate:${b._id}`, shopIds: [shopId], since: b.sent_at, now,
        signal: `Broadcast to ${sent.toLocaleString('en-IN')}: ${parts.join(', ')}`, detail: { broadcastId: b._id, sent, failedPct: Math.round(failedPct * 10) / 10, stopPct: Math.round(stopPct * 10) / 10 } });
    }
  }
  return raised;
}

// Gmail ignores dots and anything after +.
export function emailKey(email) {
  const e = String(email ?? '').trim().toLowerCase();
  const [user, domain] = e.split('@');
  if (!user || !domain) return null;
  const u = user.split('+')[0];
  return `${domain === 'gmail.com' || domain === 'googlemail.com' ? u.replace(/\./g, '') : u}@${domain === 'googlemail.com' ? 'gmail.com' : domain}`;
}

// AB-03: shops linked by the same owner phone, owner email or payment TrxID. Starter credit farming when two or more
// of them only ever used free credit.
export async function scanDuplicates(db, now = new Date()) {
  const shops = await db.workspaces.find({ ...REAL_SHOP, $or: [{ brand_group: null }, { $expr: { $eq: ['$brand_group', '$_id'] } }] }, { name: 1, admin_state: 1, created_at: 1 }).lean();
  const ids = new Set(shops.map((s) => s._id));
  const [owners, pays, trial] = await Promise.all([
    db.users.find({ workspace_id: { $in: [...ids] }, role: 'owner' }, { workspace_id: 1, phone: 1, email: 1 }).lean(),
    db.platformPayments.find({ shop_id: { $in: [...ids] }, trx_id: { $ne: null } }, { shop_id: 1, trx_id: 1, status: 1 }).lean(),
    db.credit.distinct('workspace_id', { type: 'trial' }),
  ]);
  const links = new Map(); // key -> Set(shop)
  const add = (key, shop) => { if (!key) return; if (!links.has(key)) links.set(key, new Set()); links.get(key).add(shop); };
  for (const o of owners) { add(bdPhone(o.phone) && `phone:${bdPhone(o.phone)}`, o.workspace_id); add(emailKey(o.email) && `email:${emailKey(o.email)}`, o.workspace_id); }
  for (const p of pays) add(`trx:${String(p.trx_id).trim().toUpperCase()}`, p.shop_id);
  // Union the shops that share any key.
  const parent = new Map();
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  for (const s of ids) parent.set(s, s);
  const shared = [...links].filter(([, set]) => set.size > 1);
  for (const [, set] of shared) { const [first, ...rest] = [...set]; for (const r of rest) parent.set(find(r), find(first)); }
  const groups = new Map();
  for (const [key, set] of shared) { const g = find([...set][0]); if (!groups.has(g)) groups.set(g, { shops: new Set(), keys: [] }); for (const s of set) groups.get(g).shops.add(s); groups.get(g).keys.push(key); }
  const allPaid = new Set((await db.platformPayments.distinct('shop_id', { status: 'paid' })));
  const trialSet = new Set(trial);
  const byId = new Map(shops.map((s) => [s._id, s]));
  let raised = 0;
  for (const { shops: set, keys } of groups.values()) {
    const list = [...set].sort((a, b) => a - b);
    if (list.every((id) => byId.get(id)?.admin_state?.suspended_at)) continue;
    const label = (k) => (k.startsWith('phone:') ? `owner phone ${k.slice(6, 9)}••••${k.slice(-3)}` : k.startsWith('email:') ? `owner email ${k.slice(6).replace(/^(.).*@/, '$1•••@')}` : `TrxID ${k.slice(4)}`);
    const freeOnly = list.filter((id) => trialSet.has(id) && !allPaid.has(id)).length;
    const signal = `${list.length} shops share ${[...new Set(keys.map(label))].join(', ')}${freeOnly >= 2 ? `. ${freeOnly} only used free starter credit` : ''}`;
    raised += await raise(db, { kind: 'duplicate', key: `dup:${list.join('-')}`, shopIds: list, signal, now,
      since: new Date(Math.max(...list.map((id) => +new Date(byId.get(id)?.created_at ?? now)))), detail: { keys: keys.map(label), freeOnly } });
  }
  return raised;
}

let lastScan = 0;
export async function scanAbuse(db, { now = new Date(), force = false } = {}) {
  if (!force && now - lastScan < 5 * 60_000) return 0;
  lastScan = +now;
  return (await scanSpam(db, now)) + (await scanDuplicates(db, now)) + (await scanRestricted(db, { now, raise })); // AB-04
}
