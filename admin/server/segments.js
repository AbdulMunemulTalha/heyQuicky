import { createHash } from 'node:crypto';
import { STAGES, SIDE_STAGES } from '../../src/leads.js';
import { normalizeBdPhone } from '../../src/orders.js';
import { sourceOf } from './routes/leads.js';
import { shopRows } from './shops.js';

// LD-15: segments. Every condition must match. Opted-out and do-not-contact leads are never in a segment,
// and neither are leads that didn't agree to marketing.
const DAY = 86_400_000;
export const SEGMENT_FIELDS = {
  stage: { label: 'Stage', type: 'enum', ops: ['is', 'is_not'], options: [...STAGES, ...SIDE_STAGES] },
  days_in_stage: { label: 'Days in stage', type: 'number', ops: ['gt', 'lt'] },
  step: { label: 'Stopped at step', type: 'number', ops: ['is', 'gt', 'lt'] },
  source: { label: 'Source', type: 'enum', ops: ['is', 'is_not'], options: ['meta_ad', 'social', 'referral', 'search', 'other', 'direct'] },
  campaign: { label: 'Campaign', type: 'text', ops: ['is', 'contains'] },
  business_type: { label: 'Business type', type: 'text', ops: ['is', 'is_not'] },
  city: { label: 'City', type: 'text', ops: ['is', 'is_not'] },
  has_phone: { label: 'Has phone', type: 'bool', ops: ['is'] },
  credit_left: { label: 'Credit left (৳)', type: 'number', ops: ['gt', 'lt'] },
  last_paid_days: { label: 'Last paid (days ago)', type: 'number', ops: ['gt', 'lt'] },
};

export function cleanConditions(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const c of list.slice(0, 12)) {
    const f = SEGMENT_FIELDS[c?.field];
    if (!f || !f.ops.includes(c.op)) return null;
    let value = c.value;
    if (f.type === 'number') { value = Number(value); if (!Number.isFinite(value)) return null; }
    else if (f.type === 'bool') value = value === true || value === 'true' || value === 'yes';
    else { value = String(value ?? '').trim().slice(0, 80); if (!value) return null; if (f.type === 'enum' && !f.options.includes(value)) return null; }
    out.push({ field: c.field, op: c.op, value });
  }
  return out;
}

const test = (op, actual, want, type) => {
  if (type === 'text' || type === 'enum') {
    const a = String(actual ?? '').toLowerCase();
    const w = String(want).toLowerCase();
    return op === 'is' ? a === w : op === 'is_not' ? a !== w : a.includes(w);
  }
  if (type === 'bool') return Boolean(actual) === want;
  if (actual == null) return false; // never paid is Infinity, so 'more than N days ago' matches it
  return op === 'is' ? actual === want : op === 'gt' ? actual > want : actual < want;
};

// The leads a segment matches, with the values its conditions use.
export async function matchSegment(db, conditions, { now = new Date(), limit = 50_000 } = {}) {
  const leads = await db.leads.find({ do_not_contact: { $ne: true }, marketing_consent: { $ne: false } },
    { name: 1, business_name: 1, phone: 1, email: 1, stage: 1, stage_changed_at: 1, created_at: 1, last_onboarding_step: 1, first_attribution: 1, survey: 1, shop_id: 1 }).limit(limit).lean();
  const needShop = conditions.some((c) => ['business_type', 'city', 'credit_left', 'last_paid_days'].includes(c.field));
  const shops = needShop ? new Map((await shopRows(db, now)).map((r) => [r.id, r])) : new Map();
  const paidAt = needShop ? new Map((await db.platformPayments.aggregate([{ $match: { status: 'paid' } }, { $group: { _id: '$shop_id', at: { $max: '$created_at' } } }])).map((r) => [r._id, r.at])) : new Map();
  const out = [];
  for (const l of leads) {
    const shop = l.shop_id != null ? shops.get(l.shop_id) : null;
    const last = l.shop_id != null ? paidAt.get(l.shop_id) : null;
    const v = {
      stage: l.stage ?? 'captured',
      days_in_stage: Math.floor((now - new Date(l.stage_changed_at ?? l.created_at)) / DAY),
      step: l.last_onboarding_step ?? null,
      source: sourceOf(l.first_attribution),
      campaign: l.first_attribution?.utm_campaign ?? '',
      business_type: shop?.category || l.survey?.business_type || '',
      city: shop?.city && shop.city !== 'unknown' ? shop.city : '',
      has_phone: Boolean(l.phone),
      credit_left: shop ? shop.credit : null,
      last_paid_days: last ? Math.floor((now - new Date(last)) / DAY) : Infinity,
    };
    if (conditions.every((c) => test(c.op, v[c.field], c.value, SEGMENT_FIELDS[c.field].type))) out.push({ ...l, values: v });
  }
  return out;
}

// LD-16: Meta wants phone as country code + number, digits only, and email lowercased, both SHA-256 hashed.
const sha = (s) => createHash('sha256').update(s).digest('hex');
export function hashedRow(lead) {
  const p = normalizeBdPhone(lead.phone);
  const e = String(lead.email ?? '').trim().toLowerCase();
  return [p ? sha(`88${p}`) : '', e && e.includes('@') ? sha(e) : ''];
}

// Creates the Custom Audience on first sync, then replaces its users. Raw phone numbers and emails never leave.
export async function syncAudience(db, segment, { token, graphVersion = 'v23.0', fetchImpl = globalThis.fetch, now = new Date() } = {}) {
  const aud = segment.audience ?? {};
  const save = async (patch) => {
    const audience = { ...aud, ...patch };
    await db.leadSegments.updateOne({ _id: segment._id }, { $set: { audience, updated_at: now } });
    return audience;
  };
  if (!token) return save({ error: 'META_ADS_TOKEN is not set, so audiences can\'t be sent to Meta yet', last_try_at: now });
  if (!/^act_\d+$/.test(aud.ad_account ?? '')) return save({ error: 'The ad account must look like act_1234567890', last_try_at: now });
  const graph = (path, body) => fetchImpl(`https://graph.facebook.com/${graphVersion}/${path}`, {
    method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok || j.error) throw new Error(j.error?.message ?? `Meta returned ${r.status}`); return j; });
  try {
    let id = aud.id;
    if (!id) {
      const made = await graph(`${aud.ad_account}/customaudiences`, { name: aud.name || segment.name, subtype: 'CUSTOM', customer_file_source: 'USER_PROVIDED_ONLY', description: 'HeyQuicky lead segment' });
      id = made.id;
    }
    const leads = await matchSegment(db, segment.conditions ?? [], { now });
    const rows = leads.map(hashedRow).filter(([p, e]) => p || e);
    let received = 0;
    let invalid = 0;
    const session = { session_id: Number(String(now.getTime()).slice(-9)), batch_seq: 0, estimated_num_total: rows.length };
    for (let i = 0; i < Math.max(rows.length, 1); i += 10_000) {
      const chunk = rows.slice(i, i + 10_000);
      session.batch_seq += 1;
      session.last_batch_flag = i + 10_000 >= rows.length;
      const r = await graph(`${id}/usersreplace`, { session, payload: { schema: ['PHONE', 'EMAIL'], data: chunk } });
      received += r.num_received ?? chunk.length;
      invalid += r.num_invalid_entries ?? 0;
    }
    const info = await graph(`${id}?fields=approximate_count_lower_bound`).catch(() => ({}));
    const approx = info.approximate_count_lower_bound ?? null;
    return save({ id, error: null, last_sync_at: now, sent: rows.length, received, invalid, approx, matchRate: approx != null && rows.length ? Math.min(100, Math.round((approx / rows.length) * 100)) : null });
  } catch (err) {
    return save({ error: `Meta said: ${String(err.message).slice(0, 200)}`, last_try_at: now });
  }
}
