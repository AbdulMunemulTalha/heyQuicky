import { bdPhone } from '../dashboard/util.js';

// CRM-02 · Courier fraud check through the shop's own courier accounts (Settings → Couriers).
//   Steadfast: the official score lookup, GET /fraud_check/score/{phone}. Delivery, cancel and return
//     ratios across every Steadfast merchant, plus fraud reports. Steadfast limits these lookups per
//     account (429 when used up), so results are cached a day on the customer.
//   Pathao: the customer success lookup, POST /aladdin/api/v1/user/success on the merchant API, with the
//     merchant panel's same lookup as a fallback. Most accounts only get a rating, no counts.
// Each returns { courier, rate (0..1 or null), total, delivered, rating, reports } or throws.

const PATHAO_RATINGS = ['excellent_customer', 'good_customer', 'regular_customer', 'new_customer', 'fraud_customer'];
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export async function steadfastRecord(creds, phone, fetchImpl = fetch) {
  const res = await fetchImpl(`https://portal.packzy.com/api/v1/fraud_check/score/${encodeURIComponent(phone)}`, {
    headers: { 'Api-Key': creds.api_key, 'Secret-Key': creds.secret_key, accept: 'application/json' },
  });
  const d = await res.json().catch(() => ({}));
  if (res.status === 429) throw new Error('Steadfast fraud lookups are used up for now');
  if (!res.ok || d.error || (d.status !== undefined && Number(d.status) !== 200)) throw new Error(d.error || d.message || `Steadfast returned ${res.status}`);
  const ratio = num(d.delivery_ratio);
  const counted = num(d.delivered_count) !== null && num(d.cancelled_count) !== null;
  const total = counted ? num(d.delivered_count) + num(d.cancelled_count) : num(String(d.volume_range ?? '').match(/\d+/)?.[0]);
  const rate = ratio === null ? null : ratio / 100;
  return {
    courier: 'Steadfast', rate, total: total ?? 0,
    delivered: counted ? num(d.delivered_count) : (rate !== null && total ? Math.round(total * rate) : 0),
    rating: null, reports: num(d.total_reports ?? d.fraud_reports) ?? 0,
  };
}

function pathaoParse(body) {
  const d = body?.data ?? {};
  const pick = (keys) => { for (const src of [d.customer ?? {}, d]) for (const k of keys) if (num(src[k]) !== null) return num(src[k]); return null; };
  const raw = String(d.customer_rating ?? d.customer?.rating ?? '').toLowerCase();
  const rating = PATHAO_RATINGS.includes(raw) ? raw : null;
  const delivered = d.show_count === false ? null : pick(['successful_delivery', 'successful_deliveries', 'success', 'delivered', 'total_delivered']);
  const total = d.show_count === false ? null : pick(['total_delivery', 'total_deliveries', 'total', 'total_parcel', 'total_order']);
  const counted = delivered !== null && total;
  if (!rating && !counted) throw new Error('Pathao had no record for this number');
  return { courier: 'Pathao', rate: counted ? Math.min(1, delivered / total) : null, total: counted ? total : 0, delivered: counted ? delivered : 0, rating, reports: 0 };
}

export async function pathaoRecord(creds, phone, fetchImpl = fetch) {
  const json = { 'content-type': 'application/json', accept: 'application/json' };
  // The merchant API, with the same keys used to book parcels.
  const api = 'https://api-hermes.pathao.com/aladdin/api/v1';
  const tokenRes = await fetchImpl(`${api}/issue-token`, {
    method: 'POST', headers: json,
    body: JSON.stringify({ client_id: creds.client_id, client_secret: creds.client_secret, username: creds.username, password: creds.password, grant_type: 'password' }),
  });
  const token = (await tokenRes.json().catch(() => ({}))).access_token;
  if (!tokenRes.ok || !token) throw new Error('Pathao login failed, check the keys in Settings → Couriers');
  const res = await fetchImpl(`${api}/user/success`, { method: 'POST', headers: { ...json, authorization: `Bearer ${token}` }, body: JSON.stringify({ phone }) });
  if (res.ok) return pathaoParse(await res.json().catch(() => ({})));
  if (res.status !== 404) throw new Error(`Pathao returned ${res.status}`);
  // Not on this API: the merchant panel's lookup, signed in with the same Pathao email and password.
  const panel = 'https://merchant.pathao.com/api/v1';
  const web = { ...json, origin: 'https://merchant.pathao.com', referer: 'https://merchant.pathao.com/' };
  const login = await fetchImpl(`${panel}/login`, { method: 'POST', headers: web, body: JSON.stringify({ username: creds.username, password: creds.password }) });
  const webToken = String((await login.json().catch(() => ({}))).access_token ?? '').trim();
  if (!login.ok || !webToken) throw new Error('Pathao merchant panel login failed');
  const res2 = await fetchImpl(`${panel}/user/success`, { method: 'POST', headers: { ...web, authorization: `Bearer ${webToken}` }, body: JSON.stringify({ phone }) });
  if (!res2.ok) throw new Error(`Pathao returned ${res2.status}`);
  return pathaoParse(await res2.json().catch(() => ({})));
}

const LOOKUPS = { steadfast: steadfastRecord, pathao: pathaoRecord };
export const FRAUD_COURIERS = Object.keys(LOOKUPS);

// Puts the per-courier records together in the shape the screens and the risk score already use.
// rate and total come from the couriers that gave numbers; a rating-only courier adds its rating.
export function combine(phone, records) {
  const counted = records.filter((r) => r.rate !== null && r.total > 0);
  const total = counted.reduce((n, r) => n + r.total, 0);
  const delivered = counted.reduce((n, r) => n + r.delivered, 0);
  const ratioOnly = records.find((r) => r.rate !== null && !r.total);
  const rate = total ? delivered / total : ratioOnly?.rate ?? null;
  return {
    phone, total, delivered, returned: Math.max(0, total - delivered), rate,
    couriers: records.map((r) => r.courier), source: 'courier',
    by: records.map(({ courier, rate: r, total: n, rating, reports }) => ({ courier, rate: r, total: n, rating, reports })),
  };
}

// accounts: [{ courier, creds }] for the shop's connected couriers. Throws only when every lookup failed.
export async function shopCourierCheck(accounts, rawPhone, fetchImpl = fetch) {
  const phone = bdPhone(rawPhone);
  if (!phone) throw new Error('Not a Bangladesh mobile number');
  const usable = accounts.filter((a) => LOOKUPS[a.courier] && a.creds);
  const settled = await Promise.allSettled(usable.map((a) => LOOKUPS[a.courier](a.creds, phone, fetchImpl)));
  const records = settled.filter((s) => s.status === 'fulfilled').map((s) => s.value);
  if (!records.length) throw new Error(settled.find((s) => s.status === 'rejected')?.reason?.message ?? 'No courier could check this number');
  return combine(phone, records);
}
