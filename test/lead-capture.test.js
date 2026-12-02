import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { setup } from './helpers.js';
import { capture, advance, contactable, optOut, optOutToken, cleanField, paymentSucceeded, syncContact } from '../src/leads.js';
import { connectionEvent } from '../src/telemetry.js';
import { approveTopup, requestTopup } from '../src/dashboard/credit.js';

const KEY_A = 'browserAAAAAAAAAAAAAA1';
const KEY_B = 'browserBBBBBBBBBBBBBB2';

async function until(check, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function start() {
  const ctx = await setup();
  const app = createApp(ctx.db, ctx.config);
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (path, { method = 'POST', body, token, raw } = {}) => {
    const res = await fetch(`${base}/api${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { ...ctx, call, close: () => new Promise((r) => { app.io?.close(); app.server.close(r); }) };
}

const seqs = {};
const cap = (db, key, field, value, extra = {}) => {
  seqs[key + field] = (seqs[key + field] ?? 0) + 1;
  return capture(db, { leadKey: key, field, value, seq: seqs[key + field], ts: Date.now(), ...extra });
};

test('phones in Bangla digits and +880 are normalised; invalid phone or email is never stored', async () => {
  assert.equal(cleanField('phone', '+৮৮০ ১৭১১-১১১১১১'), '01711111111');
  assert.equal(cleanField('phone', '8801711111111'), '01711111111');
  assert.equal(cleanField('phone', '0121'), null);
  assert.equal(cleanField('email', 'Talha@Shop.COM '), 'talha@shop.com');
  assert.equal(cleanField('email', 'nope'), null);
  const { db } = await setup();
  assert.equal(await cap(db, KEY_A, 'phone', '12345'), null);
  assert.equal(await cap(db, KEY_A, 'email', 'not-an-email'), null);
  assert.equal(await db.leads.countDocuments(), 0);
});

test('one phone typed then the tab closed makes one captured lead; all four fields make one lead, not four', async () => {
  const { db } = await setup();
  await cap(db, KEY_A, 'phone', '01711111111', { attribution: { utm_source: 'fb', lang: 'bn', device: 'mobile' } });
  let leads = await db.leads.find().lean();
  assert.equal(leads.length, 1);
  assert.deepEqual([leads[0].stage, leads[0].phone, leads[0].first_attribution.utm_source], ['captured', '01711111111', 'fb']);
  await cap(db, KEY_A, 'name', 'Talha');
  await cap(db, KEY_A, 'email', 'talha@shop.test', { attribution: { utm_source: 'google' } });
  await cap(db, KEY_A, 'shop_name', 'Nokshi');
  leads = await db.leads.find().lean();
  assert.equal(leads.length, 1);
  assert.deepEqual([leads[0].name, leads[0].email, leads[0].business_name], ['Talha', 'talha@shop.test', 'Nokshi']);
  assert.equal(leads[0].first_attribution.utm_source, 'fb', 'the first attribution is kept');
  assert.equal(leads[0].last_attribution.utm_source, 'google');
  const acts = await db.leadActivities.find({ type: 'field_captured' }).lean();
  assert.equal(acts.length, 4);
  assert.ok(acts.every((a) => !('value' in (a.meta ?? {}))), 'activities hold the field name only');
  assert.equal(await db.leadStageEvents.countDocuments(), 1, 'one stage event: captured');
});

test('the same phone from a second browser joins the same lead', async () => {
  const { db } = await setup();
  await cap(db, KEY_A, 'phone', '01711111111');
  await cap(db, KEY_B, 'phone', '01711111111');
  await cap(db, KEY_B, 'name', 'Talha');
  const leads = await db.leads.find().lean();
  assert.equal(leads.length, 1);
  assert.deepEqual(leads[0].lead_keys.sort(), [KEY_A, KEY_B].sort());
  assert.equal(leads[0].name, 'Talha');
});

test('a typo fix updates the same lead with history; clearing keeps the value; a slow older request is ignored', async () => {
  const { db } = await setup();
  await cap(db, KEY_A, 'phone', '01711111112');
  await cap(db, KEY_A, 'phone', '01711111111');
  await cap(db, KEY_A, 'email', 'talha@shpo.test');
  await cap(db, KEY_A, 'email', 'talha@shop.test');
  await cap(db, KEY_A, 'name', '');
  let [lead] = await db.leads.find().lean();
  assert.equal(await db.leads.countDocuments(), 1);
  assert.deepEqual([lead.phone, lead.email], ['01711111111', 'talha@shop.test']);
  const hist = await db.leadFieldHistory.find({ field: 'phone' }).sort({ _id: 1 }).lean();
  assert.deepEqual(hist.map((h) => [h.old_value, h.new_value]), [[null, '01711111112'], ['01711111112', '01711111111']]);
  await cap(db, KEY_A, 'name', 'Talha');
  await cap(db, KEY_A, 'name', '   ');
  [lead] = await db.leads.find().lean();
  assert.equal(lead.name, 'Talha', 'clearing a field keeps the saved value');
  // An earlier request (seq 1) arriving after the fix doesn't win.
  await capture(db, { leadKey: KEY_A, field: 'phone', value: '01711111112', seq: 1, ts: Date.now() - 5000 });
  [lead] = await db.leads.find().lean();
  assert.equal(lead.phone, '01711111111');
  // The freed typo can become its own lead.
  await cap(db, KEY_B, 'phone', '01711111112');
  assert.equal(await db.leads.countDocuments(), 2);
});

test('fixing a phone to one another lead already has merges the two, keeping the older lead and the furthest stage', async () => {
  const { db } = await setup();
  await cap(db, KEY_A, 'phone', '01811111111');
  await db.leads.updateOne({ _id: KEY_A }, { $set: { created_at: new Date(Date.now() - 60_000) } });
  await cap(db, KEY_B, 'phone', '01911111111');
  await cap(db, KEY_B, 'name', 'Talha');
  await advance(db, { leadKey: KEY_B }, 'signed_up');
  await cap(db, KEY_B, 'phone', '01811111111');
  const leads = await db.leads.find().lean();
  assert.equal(leads.length, 1);
  const [l] = leads;
  assert.equal(l._id, KEY_A, 'the older lead is kept');
  assert.deepEqual([l.stage, l.name, l.phone], ['signed_up', 'Talha', '01811111111']);
  assert.ok(l.lead_keys.includes(KEY_B));
  assert.ok(await db.leadActivities.exists({ lead_id: KEY_A, type: 'merged' }));
  assert.equal(await db.leadActivities.countDocuments({ lead_id: KEY_B }), 0, 'activities moved to the kept lead');
});

test('stages go forward through signup, connect, go-live, first AI order and payments, never back', async () => {
  const s = await start();
  try {
    await cap(s.db, KEY_A, 'phone', '01711111111');
    const signup = await s.call('/auth/signup', { body: { businessName: 'Nokshi', name: 'Talha', email: 'talha@nokshi.test', password: 'password123', phone: '01711111111', leadId: KEY_A } });
    assert.equal(signup.status, 201);
    let l = await until(async () => { const x = await s.db.leads.findById(KEY_A).lean(); return x?.stage === 'signed_up' && x; });
    assert.ok(l, 'signed up');
    assert.equal(await s.db.leads.countDocuments(), 1, 'the sign-up joined the captured lead');
    const ws = l.shop_id;
    assert.equal(typeof l.user_id, 'number');
    const token = signup.body.token;

    await connectionEvent(s.db, { workspaceId: ws, platform: 'messenger', externalId: 'P9', status: 'warning', event: 'connect_failed', errorCode: 'access_denied' });
    await until(() => s.db.leadActivities.exists({ type: 'connect_failed' }));
    assert.equal((await s.db.leads.findById(KEY_A).lean()).stage, 'signed_up', 'a failed connect does not move the stage');

    await connectionEvent(s.db, { workspaceId: ws, channelId: 9, platform: 'messenger', externalId: 'P9', status: 'ok', event: 'connected' });
    await until(async () => (await s.db.leads.findById(KEY_A).lean()).stage === 'page_connected');

    assert.equal((await s.call('/workspace', { method: 'PATCH', token, body: { onboardingStep: 'products' } })).status, 200);
    await until(async () => (await s.db.leads.findById(KEY_A).lean()).last_onboarding_step === 6);
    await s.call('/workspace', { method: 'PATCH', token, body: { onboardingStep: 'done' } });
    await until(async () => (await s.db.leads.findById(KEY_A).lean()).stage === 'onboarding_complete');

    await advance(s.db, { workspaceId: ws }, 'first_ai_order');
    await connectionEvent(s.db, { workspaceId: ws, channelId: 9, platform: 'messenger', externalId: 'P9', status: 'ok', event: 'connected' });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await s.db.leads.findById(KEY_A).lean()).stage, 'first_ai_order', 'a second connect does not move it back');

    const t = await requestTopup(s.db, ws, { amount: 500, method: 'bkash', trxId: 'T1' });
    await approveTopup(s.db, t.id);
    await until(async () => (await s.db.leads.findById(KEY_A).lean()).stage === 'paid');
    await paymentSucceeded(s.db, ws, null, new Date(Date.now() + 40 * 86_400_000));
    assert.equal((await s.db.leads.findById(KEY_A).lean()).stage, 'repeat_paid');

    await advance(s.db, { workspaceId: ws }, 'churned');
    await advance(s.db, { workspaceId: ws }, 'signed_up');
    assert.equal((await s.db.leads.findById(KEY_A).lean()).stage, 'signed_up', 'a forward event brings a churned lead back');
    const moves = (await s.db.leadStageEvents.find({ lead_id: KEY_A }).sort({ _id: 1 }).lean()).map((e) => e.to_stage);
    assert.deepEqual(moves, ['captured', 'signed_up', 'page_connected', 'onboarding_complete', 'first_ai_order', 'paid', 'repeat_paid', 'churned', 'signed_up']);

    // Changes after sign-up keep the lead current.
    await s.call('/account', { method: 'PATCH', token, body: { name: 'Talha Rahman', businessName: 'Nokshi House' } });
    await until(async () => (await s.db.leads.findById(KEY_A).lean()).business_name === 'Nokshi House');
    await syncContact(s.db, l.user_id, { phone: '01722222222' }, { source: 'profile' });
    l = await s.db.leads.findById(KEY_A).lean();
    assert.deepEqual([l.name, l.phone], ['Talha Rahman', '01722222222']);
    assert.ok(await s.db.leadFieldHistory.exists({ lead_id: KEY_A, source: 'profile', field: 'phone' }));
  } finally {
    await s.close();
  }
});

test('capture always answers 204, rejects big bodies, and is rate limited', async () => {
  const s = await start();
  try {
    const ok = await s.call('/leads/capture', { body: { lead_key: KEY_A, field: 'phone', value: '01711111111', seq: 1, ts: Date.now() } });
    assert.equal(ok.status, 204);
    await until(() => s.db.leads.exists({ phone: '01711111111' }));
    assert.equal((await s.call('/leads/capture', { body: { lead_key: 'short', field: 'phone', value: 'x' } })).status, 204, 'bad input still 204');
    assert.equal((await s.call('/leads/capture', { body: { lead_key: KEY_B, field: 'name', value: 'x'.repeat(3000), seq: 1 } })).status, 204);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(await s.db.leads.exists({ _id: KEY_B }), null, 'a body over 2 KB is dropped');
    for (let i = 2; i <= 40; i++) await s.call('/leads/capture', { body: { lead_key: KEY_A, field: 'name', value: `Name ${i}`, seq: i, ts: Date.now() } });
    await new Promise((r) => setTimeout(r, 200));
    const l = await s.db.leads.findById(KEY_A).lean();
    assert.ok(l.name && l.name !== 'Name 40', `later requests past 30 a minute are dropped (got ${l.name})`);
  } finally {
    await s.close();
  }
});

test('opt-out by phone or by a signed link removes the lead from contactable()', async () => {
  const s = await start();
  try {
    await cap(s.db, KEY_A, 'phone', '01711111111');
    await cap(s.db, KEY_B, 'email', 'b@shop.test');
    assert.equal((await contactable(s.db).lean()).length, 2);
    assert.equal((await s.call('/leads/opt-out', { body: { phone: '01711111111' } })).status, 204);
    await until(async () => (await s.db.leads.findById(KEY_A).lean()).do_not_contact);
    assert.deepEqual((await contactable(s.db).lean()).map((l) => l._id), [KEY_B]);
    const key = Buffer.alloc(32, 7);
    assert.equal(await optOut(s.db, { lead: KEY_B, token: 'forged' }, { key }), 0);
    assert.equal(await optOut(s.db, { lead: KEY_B, token: optOutToken(key, KEY_B) }, { key }), 1);
    assert.equal((await contactable(s.db).lean()).length, 0);
    assert.ok(await s.db.leadActivities.exists({ lead_id: KEY_A, type: 'opted_out' }));
  } finally {
    await s.close();
  }
});

test('migration 007: old autosave leads get a stage, a key and their user; same-phone leads become one', async () => {
  const { db, ws, owner } = await setup();
  const old = new Date(Date.now() - 86_400_000);
  await db.leads.collection.insertMany([
    { _id: 'oldAAAAAAAAAAAAAAAAA1', phone: '01711111111', name: 'Talha', created_at: old },
    { _id: 'oldBBBBBBBBBBBBBBBBB2', phone: '01711111111', email: 't@x.test', workspace_id: ws, converted_at: new Date(), created_at: new Date() },
    { _id: 'oldCCCCCCCCCCCCCCCCC3', email: 'c@x.test', created_at: new Date() },
  ]);
  const { MIGRATIONS } = await import('../src/dashboard/migrations.js');
  await MIGRATIONS.find((m) => m.id === '007-lead-stages').up(db);
  const leads = await db.leads.find().sort({ created_at: 1 }).lean();
  assert.equal(leads.length, 2);
  const [a, c] = leads;
  assert.deepEqual([a._id, a.email, a.stage, a.shop_id, a.user_id], ['oldAAAAAAAAAAAAAAAAA1', 't@x.test', 'signed_up', ws, owner]);
  assert.deepEqual(a.lead_keys.sort(), ['oldAAAAAAAAAAAAAAAAA1', 'oldBBBBBBBBBBBBBBBBB2']);
  assert.deepEqual([c.stage, c.lead_keys], ['captured', ['oldCCCCCCCCCCCCCCCCC3']]);
});
