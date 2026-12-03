import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin, SELLER_HOST } from './admin-helpers.js';
import { markAbandonedPayments } from '../admin/server/routes/leads.js';
import { nextRunAt, runDeletions } from '../admin/server/deletions.js';

const MIN = 60_000;
const DAY = 86_400_000;
const key = (n) => `lead-${String(n).padStart(16, 'x')}`;

async function seedLeads(db, ws) {
  const now = Date.now();
  await db.leads.create([
    { _id: key(1), name: 'Sumaiya Akter', business_name: "Sumi's Closet", phone: '01711234567', email: 'sumi@shop.test', stage: 'page_connected', last_onboarding_step: 3,
      first_attribution: { utm_source: 'facebook', utm_medium: 'paid', utm_campaign: 'eid', fbclid: 'abc', lang: 'bn', device: 'mobile' }, shop_id: ws, workspace_id: ws,
      consent_text_version: 'v1', consent_at: new Date(now - 3 * DAY), created_at: new Date(now - 3 * DAY), last_activity_at: new Date(now - 2 * DAY) },
    { _id: key(2), name: 'Arif Hossain', business_name: 'Gadget Ghor', phone: '01819552310', stage: 'captured', last_onboarding_step: 1,
      first_attribution: { utm_medium: 'referral', utm_source: 'referral' }, created_at: new Date(now - DAY), last_activity_at: new Date(now - 20 * MIN) },
    { _id: key(3), name: 'Faisal Ahmed', phone: '01313600418', stage: 'repeat_paid', created_at: new Date(now - 5 * DAY), last_activity_at: new Date(now - 5 * DAY) },
    { _id: key(4), name: 'Mitu Begum', phone: '01404552198', stage: 'churned', created_at: new Date(now - 6 * DAY) },
    { _id: key(5), name: 'Opted Out', phone: '01999999999', stage: 'captured', do_not_contact: true, created_at: new Date(now - DAY) },
    { _id: key(6), name: 'Sumaiya again', phone: '01711234567', stage: 'captured', created_at: new Date(now - 6 * DAY) },
    { _id: key(7), name: 'Old lead', stage: 'captured', created_at: new Date(now - 60 * DAY) },
  ]);
  await db.insert(db.leadStageEvents, { lead_id: key(1), from_stage: 'captured', to_stage: 'signed_up', at: new Date(now - 3 * DAY + 3 * MIN) });
  await db.insert(db.leadStageEvents, { lead_id: key(1), from_stage: 'signed_up', to_stage: 'page_connected', at: new Date(now - 3 * DAY + 9 * MIN) });
  await db.insert(db.leadFieldHistory, { lead_id: key(1), field: 'phone', old_value: '01711234568', new_value: '01711234567', source: 'onboarding_step_1', at: new Date(now - 3 * DAY + 2 * MIN) });
  await db.insert(db.leadFieldHistory, { lead_id: key(1), field: 'name', old_value: null, new_value: 'Sumaiya Akter', source: 'capture', at: new Date(now - 3 * DAY) });
  await db.insert(db.leadActivities, { lead_id: key(1), type: 'connect_failed', meta: { channel: 'instagram', error_code: '10' }, at: new Date(now - 3 * DAY + 7 * MIN) });
}

test('leads: stage tabs, filters, opted-out hidden, and the detail panel', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    await seedLeads(db, ws);
    const analyst = await s.as('analyst');
    const get = async (qs) => (await s.api(`/admin-api/leads${qs}`, { jar: analyst.jar })).body;

    const all = await get('');
    assert.equal(all.tabs.all, 5, 'the last 30 days, opted-out hidden');
    assert.equal(all.tabs.captured, 2);
    assert.equal(all.tabs.paid, 1, 'paid includes repeat payers');
    assert.equal(all.tabs.churned, 1);
    assert.equal(all.optedOut, 1);
    assert.equal(all.leads[0].id, key(2), 'most recent activity first');
    const sumi = all.leads.find((l) => l.id === key(1));
    assert.deepEqual(sumi.step, { n: 3, key: 'business', label: 'Business type' });
    assert.equal(sumi.source, 'meta_ad');
    assert.equal(sumi.campaign, 'eid');

    assert.deepEqual((await get('?stage=captured')).leads.map((l) => l.id).sort(), [key(2), key(6)]);
    assert.deepEqual((await get('?q=gadget')).leads.map((l) => l.id), [key(2)]);
    assert.deepEqual((await get('?q=01711')).leads.map((l) => l.id).sort(), [key(1), key(6)]);
    assert.deepEqual((await get('?source=meta_ad')).leads.map((l) => l.id), [key(1)]);
    assert.deepEqual((await get('?source=referral')).leads.map((l) => l.id), [key(2)]);
    assert.deepEqual((await get('?step=3')).leads.map((l) => l.id), [key(1)]);
    assert.deepEqual((await get('?stuck=1d')).leads.map((l) => l.id).sort(), [key(1), key(6)], 'paid and churned are not stuck');
    assert.equal((await get('?days=all')).tabs.all, 6);
    assert.equal((await get('?optedOut=1')).tabs.all, 6);

    const d = (await s.api(`/admin-api/leads/${key(1)}`, { jar: analyst.jar })).body;
    assert.equal(d.journey.find((j) => j.stage === 'signed_up').at != null, true);
    assert.equal(d.journey.find((j) => j.stage === 'paid').at, null);
    assert.equal(d.journey[0].stage, 'captured');
    assert.equal(d.fixes.length, 1, 'only real changes, not the first entry');
    assert.equal(d.fixes[0].afterMin, 2);
    assert.equal(d.activities[0].type, 'connect_failed');
    assert.equal(d.shop.id, ws);
    assert.equal(d.duplicates[0].id, key(6));
    assert.equal(d.consent.marketing, true);
    assert.equal((await s.api('/admin-api/leads/nope', { jar: analyst.jar })).status, 404);
  } finally { await s.close(); }
});

test('leads: do not contact is staff-only, logged, and hides the lead', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    await seedLeads(db, ws);
    const analyst = await s.as('analyst');
    const support = await s.as('support');
    assert.equal((await s.api(`/admin-api/leads/${key(2)}/dnc`, { method: 'POST', jar: analyst.jar, body: {} })).status, 403);
    assert.equal((await s.api(`/admin-api/leads/${key(2)}/dnc`, { method: 'POST', jar: support.jar, body: { reason: 'Asked on the phone' } })).status, 200);
    const l = await db.leads.findById(key(2)).lean();
    assert.equal(l.do_not_contact, true);
    assert.equal(l.marketing_consent, false);
    assert.ok(await db.leadActivities.exists({ lead_id: key(2), type: 'opted_out', 'meta.via': 'staff' }));
    assert.ok(await db.adminActions.exists({ action: 'lead_do_not_contact', target_id: key(2) }));
    assert.ok(!(await s.api('/admin-api/leads', { jar: support.jar })).body.leads.some((x) => x.id === key(2)));
  } finally { await s.close(); }
});

test('leads: a payment left unfinished for 15 minutes is logged on the lead once (LD-07)', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    await seedLeads(db, ws);
    const now = new Date();
    await db.platformPayments.collection.insertMany([
      { _id: 900001, shop_id: ws, gateway: 'bkash', purpose: 'plan', amount_bdt: 2499, status: 'pending', created_at: new Date(now - 20 * MIN) },
      { _id: 900002, shop_id: ws, gateway: 'bkash', purpose: 'topup', amount_bdt: 500, status: 'pending', created_at: new Date(now - 5 * MIN) },
    ]);
    assert.equal(await markAbandonedPayments(db, now), 1);
    assert.equal(await markAbandonedPayments(db, now), 0, 'once');
    const a = await db.leadActivities.findOne({ type: 'payment_abandoned' }).lean();
    assert.equal(a.lead_id, key(1));
    assert.equal(a.meta.amount, 2499);
  } finally { await s.close(); }
});

async function seedCustomer(db, ws) {
  const channel = await db.channels.findOne({ workspace_id: ws, platform: 'messenger' }).lean();
  const contact = (await db.insert(db.contacts, { workspace_id: ws, channel_id: channel._id, external_id: 'PSID-9', name: 'Rina Das' })).id;
  const conv = (await db.insert(db.conversations, { workspace_id: ws, channel_id: channel._id, contact_id: contact })).id;
  await db.insert(db.messages, { conversation_id: conv, workspace_id: ws, direction: 'in', sender: 'customer', text: 'my address is 12 Road' });
  const order = (await db.insert(db.orders, { workspace_id: ws, conversation_id: conv, customer_name: 'Rina Das', phone: '01700000000', address: '12 Road', area: 'inside_dhaka', items: [],
    subtotal: 1000, delivery_charge: 60, discount: 0, cod_amount: 1060 })).id;
  return { contact, conv, order };
}

test('deletion queue: log, verify, approve with a typed name, cancel, reject, and who may do what', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    await db.workspaces.updateOne({ _id: ws }, { $set: { name: 'Nokshi Threads' } });
    const { contact } = await seedCustomer(db, ws);
    const founder = await s.as('founder');
    const support = await s.as('support');
    const analyst = await s.as('analyst');
    const post = (jar, path, body = {}) => s.api(`/admin-api${path}`, { method: 'POST', jar, body });

    // Support finds the customer and logs the request; analysts can only look.
    const found = (await s.api(`/admin-api/deletions/contacts?shop=${ws}&q=rina`, { jar: support.jar })).body.contacts;
    assert.deepEqual(found.map((c) => c.id), [contact]);
    assert.equal((await s.api(`/admin-api/deletions/contacts?shop=${ws}&q=rina`, { jar: analyst.jar })).status, 403);
    assert.equal((await post(analyst.jar, '/deletions', { kind: 'customer', shopId: ws, contactId: contact, requester: 'rina@mail.test' })).status, 403);
    assert.equal((await post(support.jar, '/deletions', { kind: 'customer', shopId: ws, contactId: contact })).status, 400, 'who asked');
    const c = await post(support.jar, '/deletions', { kind: 'customer', shopId: ws, contactId: contact, requester: 'rina@mail.test', source: 'email' });
    assert.equal(c.status, 201);
    const shopReq = await post(support.jar, '/deletions', { kind: 'shop', shopId: ws, requester: 'owner@shop.test' });
    assert.equal(shopReq.status, 201);
    assert.equal((await post(support.jar, '/deletions', { kind: 'shop', shopId: ws, requester: 'owner@shop.test' })).status, 409, 'one open request per shop');

    const list = (await s.api('/admin-api/deletions', { jar: analyst.jar })).body;
    assert.equal(list.counts.open, 2);
    assert.equal(list.requests[0].daysLeft, 30);
    assert.equal(list.requests.find((r) => r.kind === 'customer').contactName, 'Rina Das');

    // Verify needs a note; only a founder approves, by typing the name.
    assert.equal((await post(support.jar, `/deletions/${c.body.id}/verify`)).status, 400);
    assert.equal((await post(support.jar, `/deletions/${c.body.id}/verify`, { note: 'Replied from the same Messenger account' })).status, 200);
    assert.equal((await post(support.jar, `/deletions/${c.body.id}/run`, { confirm: 'Rina Das' })).status, 403);
    assert.equal((await post(founder.jar, `/deletions/${c.body.id}/run`, { confirm: 'Rina' })).status, 400);
    const ok = await post(founder.jar, `/deletions/${c.body.id}/run`, { confirm: 'rina das' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.status, 'scheduled');
    assert.equal(new Date(ok.body.runAfter).getTime(), nextRunAt(new Date()).getTime());
    assert.equal((await post(founder.jar, `/deletions/${c.body.id}/cancel`)).body.status, 'verified');
    assert.equal((await post(founder.jar, `/deletions/${c.body.id}/run`, { confirm: 'Rina Das' })).body.status, 'scheduled');

    assert.equal((await post(support.jar, `/deletions/${shopReq.body.id}/reject`)).status, 400);
    assert.equal((await post(support.jar, `/deletions/${shopReq.body.id}/reject`, { reason: 'Not from the account email' })).body.status, 'rejected');
    assert.equal((await post(founder.jar, `/deletions/${shopReq.body.id}/run`, { confirm: 'Nokshi Threads' })).status, 409);
    for (const action of ['deletion_logged', 'deletion_verified', 'deletion_approved', 'deletion_cancelled', 'deletion_rejected']) assert.ok(await db.adminActions.exists({ action }), action);
  } finally { await s.close(); }
});

test('deletion run: only at night; deletes a customer, then a whole shop, keeping payment records', async () => {
  const s = await startAdmin();
  try {
    const { db, ws, config } = s;
    const { contact, conv, order } = await seedCustomer(db, ws);
    const other = (await db.insert(db.workspaces, { name: 'Gone Shop' })).id;
    const brand = (await db.insert(db.workspaces, { name: 'Gone Kids', brand_group: other })).id;
    const u = (await db.insert(db.users, { workspace_id: other, name: 'Gone Owner', email: 'gone@shop.test', password_hash: 'x', role: 'owner' })).id;
    await db.sessions.create({ _id: 'gone-session', user_id: u, expires_at: new Date(Date.now() + DAY) });
    await db.insert(db.channels, { workspace_id: brand, platform: 'messenger', external_id: 'GONE1', name: 'Gone page', access_token: 'tok' });
    await db.insert(db.platformPayments, { shop_id: other, gateway: 'bkash', purpose: 'topup', amount_bdt: 500, status: 'paid' });
    await db.leads.create({ _id: key(9), name: 'Gone Owner', shop_id: other });

    const now = new Date();
    const due = new Date(now - MIN);
    const mk = (kind, shopId, extra = {}) => db.insert(db.deletionRequests, { kind, shop_id: shopId, shop_name: kind === 'shop' ? 'Gone Shop' : 'Shop', status: 'scheduled', run_after: due, due_at: new Date(now.getTime() + DAY), ...extra });
    const cr = await mk('customer', ws, { contact_id: contact, contact_name: 'Rina Das' });
    const sr = await mk('shop', other);

    const noon = new Date(now.getTime() + DAY); noon.setUTCHours(6, 0, 0, 0); // 12:00 Dhaka tomorrow
    assert.deepEqual(await runDeletions(db, { now: noon, config }), []);
    const night = new Date(now.getTime() + DAY); night.setUTCHours(21, 0, 0, 0); // 3:00 Dhaka
    const done = await runDeletions(db, { now: night, config });
    assert.equal(done.length, 2);

    // The customer: chats gone, the order kept without their details.
    assert.equal(await db.contacts.exists({ _id: contact }), null);
    assert.equal(await db.conversations.exists({ _id: conv }), null);
    assert.equal(await db.messages.countDocuments({ conversation_id: conv }), 0);
    const o = await db.orders.findById(order).lean();
    assert.equal(o.customer_name, 'Deleted customer');
    assert.equal(o.conversation_id, null);
    assert.ok(await db.workspaces.exists({ _id: ws }), 'the shop itself stays');

    // The shop: everything gone but the payment record.
    assert.equal(await db.workspaces.countDocuments({ _id: { $in: [other, brand] } }), 0);
    assert.equal(await db.users.exists({ _id: u }), null);
    assert.equal(await db.sessions.exists({ _id: 'gone-session' }), null);
    assert.equal(await db.channels.exists({ external_id: 'GONE1' }), null);
    assert.equal(await db.leads.exists({ _id: key(9) }), null);
    assert.equal(await db.platformPayments.countDocuments({ shop_id: other }), 1);

    const after = await db.deletionRequests.findById(sr.id).lean();
    assert.equal(after.status, 'done');
    assert.equal(after.result.channels, 1);
    assert.equal((await db.deletionRequests.findById(cr.id).lean()).result.messages, 1);
    assert.equal(await db.adminActions.countDocuments({ action: 'data_deleted' }), 2);
    assert.deepEqual(await runDeletions(db, { now: night, config }), [], 'nothing runs twice');
  } finally { await s.close(); }
});

test('view as shop: read-only by default, owner told, changes only for founders, hidden from the owner', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const support = await s.as('support');
    const founder = await s.as('founder');
    const analyst = await s.as('analyst');
    const post = (jar, body) => s.api(`/admin-api/shops/${ws}/impersonate`, { method: 'POST', jar, body });
    assert.equal((await post(analyst.jar, { reason: 'x' })).status, 403);
    assert.equal((await post(support.jar, {})).status, 400, 'a reason is required');
    assert.equal((await post(support.jar, { reason: 'x', write: true })).status, 403, 'support views read-only');

    const r = await post(support.jar, { reason: 'AI not replying' });
    assert.equal(r.status, 200);
    const token = /#imp=(.+)$/.exec(r.body.url)[1];
    assert.match(r.body.url, /\/app#imp=/);
    assert.ok(new Date(r.body.expiresAt) - Date.now() <= 30 * MIN);
    assert.ok(await db.adminActions.exists({ action: 'impersonated', shop_id: ws, reason: 'AI not replying' }));
    assert.ok(await db.notifications.exists({ workspace_id: ws, title: /opened your dashboard/ }));

    const seller = (path, opts = {}) => s.api(path, { host: SELLER_HOST, ...opts, headers: { authorization: `Bearer ${opts.token ?? token}`, ...(opts.headers ?? {}) } });
    const me = await seller('/api/dash/me');
    assert.equal(me.status, 200);
    assert.equal(me.body.impersonation.write, false);
    assert.match(me.body.impersonation.staff, /support/);
    const blocked = await seller('/api/dash/profile', { method: 'PATCH', body: { name: 'Hacked' } });
    assert.equal(blocked.status, 403);
    assert.equal((await db.users.findOne({ workspace_id: ws, role: 'owner' }).lean()).name, 'Owner');

    // The owner's own "Where you're logged in" list doesn't show staff views.
    const ownerToken = 'owner-own-session-token-1234567890';
    const owner = await db.users.findOne({ workspace_id: ws, role: 'owner' }).lean();
    await db.sessions.create({ _id: ownerToken, user_id: owner._id, expires_at: new Date(Date.now() + DAY) });
    const prof = await seller('/api/dash/profile', { token: ownerToken });
    assert.equal(prof.body.sessions.length, 1);
    assert.equal((await seller('/api/dash/me', { token: ownerToken })).body.impersonation, null);

    // Exit works even read-only.
    assert.equal((await seller('/api/auth/logout', { method: 'POST' })).status, 204);
    assert.equal((await seller('/api/dash/me')).status, 401);

    // A founder may allow changes.
    const w = await post(founder.jar, { reason: 'Fix their delivery zones', write: true });
    const wt = /#imp=(.+)$/.exec(w.body.url)[1];
    assert.equal((await seller('/api/dash/me', { token: wt })).body.impersonation.write, true);
    assert.equal((await seller('/api/dash/profile', { token: wt, method: 'PATCH', body: { name: 'Owner' } })).status, 200);
    assert.equal((await s.api(`/admin-api/shops/${ws}/impersonate/end`, { method: 'POST', jar: founder.jar })).body.ended, 1);
    assert.equal((await seller('/api/dash/me', { token: wt })).status, 401);
  } finally { await s.close(); }
});
