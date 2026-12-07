import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { encryptSecret } from '../src/secrets.js';
import { steadfastRecord, pathaoRecord, combine } from '../src/adapters/courierFraud.js';
import { courierRecord } from '../src/dashboard/courierCheck.js';

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

// A stand-in for the courier servers: Steadfast's score lookup and Pathao's token + success lookup.
function couriers({ steadfast = reply(200, { status: 200, delivery_ratio: 80, cancellation_ratio: 20, volume_band: 'low', volume_range: '10', delivered_count: null, cancelled_count: null, total_reports: 1 }), pathaoSuccess = reply(200, { data: { customer_rating: 'excellent_customer', show_count: false } }), panel = null } = {}) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, opts });
    if (url.startsWith('https://portal.packzy.com/api/v1/fraud_check/score/')) return steadfast;
    if (url.endsWith('/aladdin/api/v1/issue-token')) return reply(200, { access_token: 'tok' });
    if (url.endsWith('/aladdin/api/v1/user/success')) return pathaoSuccess;
    if (url === 'https://merchant.pathao.com/api/v1/login') return reply(200, { access_token: ' webtok ' });
    if (url === 'https://merchant.pathao.com/api/v1/user/success') return panel;
    throw new Error(`unexpected ${url}`);
  };
  return { fetchImpl, calls };
}

const SF = { api_key: 'k', secret_key: 's' };
const PT = { client_id: 'c', client_secret: 'cs', username: 'u@x.com', password: 'p', store_id: '1' };

test('CRM-02: Steadfast score lookup reads the ratios, volume and reports with the shop keys', async () => {
  const { fetchImpl, calls } = couriers();
  const r = await steadfastRecord(SF, '01712345678', fetchImpl);
  assert.deepEqual(r, { courier: 'Steadfast', rate: 0.8, total: 10, delivered: 8, rating: null, reports: 1 });
  assert.equal(calls[0].url, 'https://portal.packzy.com/api/v1/fraud_check/score/01712345678');
  assert.equal(calls[0].opts.headers['Api-Key'], 'k');
  assert.equal(calls[0].opts.headers['Secret-Key'], 's');

  const counted = await steadfastRecord(SF, '01712345678', couriers({ steadfast: reply(200, { status: 200, delivery_ratio: 75, delivered_count: 3, cancelled_count: 1 }) }).fetchImpl);
  assert.deepEqual([counted.total, counted.delivered, counted.rate], [4, 3, 0.75]);

  await assert.rejects(steadfastRecord(SF, '01712345678', couriers({ steadfast: reply(429, { error: 'Rate limit exceeded.', limit: 18, current: 18 }) }).fetchImpl), /used up/);
});

test('CRM-02: Pathao gives a rating (or counts), with the merchant panel as a fallback', async () => {
  const rated = await pathaoRecord(PT, '01712345678', couriers().fetchImpl);
  assert.deepEqual(rated, { courier: 'Pathao', rate: null, total: 0, delivered: 0, rating: 'excellent_customer', reports: 0 });

  const counts = await pathaoRecord(PT, '01712345678', couriers({ pathaoSuccess: reply(200, { data: { customer: { total_delivery: 5, successful_delivery: 4 }, show_count: true } }) }).fetchImpl);
  assert.deepEqual([counts.total, counts.delivered, counts.rate], [5, 4, 0.8]);

  const { fetchImpl, calls } = couriers({ pathaoSuccess: reply(404, {}), panel: reply(200, { data: { customer_rating: 'fraud_customer' } }) });
  assert.equal((await pathaoRecord(PT, '01712345678', fetchImpl)).rating, 'fraud_customer');
  assert.equal(calls.at(-1).opts.headers.authorization, 'Bearer webtok');
  assert.equal(JSON.parse(calls.at(-1).opts.body).phone, '01712345678');
});

test('CRM-02: records combine; a rating-only courier adds its rating without inventing numbers', () => {
  const both = combine('01712345678', [
    { courier: 'Steadfast', rate: 0.8, total: 10, delivered: 8, rating: null, reports: 1 },
    { courier: 'Pathao', rate: null, total: 0, delivered: 0, rating: 'good_customer', reports: 0 },
  ]);
  assert.deepEqual([both.total, both.delivered, both.returned, both.rate, both.source], [10, 8, 2, 0.8, 'courier']);
  assert.deepEqual(both.couriers, ['Steadfast', 'Pathao']);
  assert.equal(both.by[1].rating, 'good_customer');
  const ratingOnly = combine('01712345678', [{ courier: 'Pathao', rate: null, total: 0, delivered: 0, rating: 'new_customer', reports: 0 }]);
  assert.deepEqual([ratingOnly.rate, ratingOnly.total], [null, 0]);
});

test('CRM-02: a shop with Steadfast and Pathao connected gets real records; one without gets the sample', async () => {
  const s = await setup();
  const key = s.config.tokenKey;
  const sample = { mode: 'fake', check: async (phone) => ({ phone, total: 3, delivered: 2, rate: 2 / 3, source: 'sample' }) };
  const config = { ...s.config, dryRun: false };

  assert.equal((await courierRecord(s.db, config, { fraud: sample }, s.ws, '01712345678')).source, 'sample', 'no courier connected');

  await s.db.insert(s.db.courierAccounts, { workspace_id: s.ws, courier: 'steadfast', connected: true, credentials: encryptSecret(JSON.stringify(SF), key) });
  await s.db.insert(s.db.courierAccounts, { workspace_id: s.ws, courier: 'pathao', connected: true, credentials: encryptSecret(JSON.stringify(PT), key) });
  const real = await courierRecord(s.db, config, { fraud: sample }, s.ws, '+880 1712-345678', couriers().fetchImpl);
  assert.deepEqual([real.source, real.rate, [...real.couriers].sort().join()], ['courier', 0.8, 'Pathao,Steadfast']);

  // One courier failing still shows the other; DRY_RUN keeps the sample.
  const half = await courierRecord(s.db, config, { fraud: sample }, s.ws, '01712345678', couriers({ steadfast: reply(500, {}) }).fetchImpl);
  assert.deepEqual(half.couriers, ['Pathao']);
  assert.equal((await courierRecord(s.db, { ...config, dryRun: true }, { fraud: sample }, s.ws, '01712345678')).source, 'sample');
});
