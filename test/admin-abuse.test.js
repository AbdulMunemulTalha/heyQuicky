import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin, call } from './admin-helpers.js';
import { scanSpam, scanDuplicates, emailKey } from '../admin/server/abuse.js';
import { sharedRiskFor, effective } from '../src/dashboard/sharedRisk.js';
import { buildExport } from '../src/dashboard/dataExport.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
let nextId = 8_100_000;
const id = () => { nextId += 1; return nextId; };
const put = (model, docs) => model.collection.insertMany(docs.map((d) => ({ _id: d._id ?? id(), created_at: new Date(), ...d })));

test('emails and the effective fraud level', () => {
  assert.equal(emailKey('Rina.Akter+shop2@Gmail.com'), 'rinaakter@gmail.com');
  assert.equal(emailKey('a.b@shop.com.bd'), 'a.b@shop.com.bd');
  assert.equal(emailKey('nope'), null);
  const row = { delivered: 1, returned: 3, cancelled: 1 };
  assert.equal(effective(row, null).level, 'high');
  assert.equal(effective(row, { level: 'medium' }).level, 'medium');
  assert.equal(effective(row, { level: 'removed' }).level, null);
  assert.equal(effective({ delivered: 0, returned: 0, cancelled: 0 }, { level: 'suspicious' }).level, 'high');
  assert.equal(effective(row, { base_delivered: 1, base_returned: 3, base_cancelled: 1 }).level, null, 'reset forgets the history before it');
});

test('AB-01 and AB-03: spam and duplicate flags, and their actions', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const now = new Date();
    // Normal: three broadcasts of 100 in the last 30 days (10 a day). Then one of 500 an hour ago, with 4 of 60 sends failed.
    await put(db.broadcasts, [5, 12, 20].map((d) => ({ workspace_id: ws, status: 'sent', sent_at: new Date(now - d * DAY), stats: { recipients: 100, sent: 100 }, recipients: [] })));
    const big = id();
    const convs = Array.from({ length: 60 }, () => id());
    await put(db.broadcasts, [{ _id: big, workspace_id: ws, status: 'sent', sent_at: new Date(now - HOUR), stats: { recipients: 500, sent: 60 }, recipients: convs }]);
    await put(db.messages, convs.map((c, i) => ({ workspace_id: ws, conversation_id: c, direction: 'out', sender: 'automation', kind: 'broadcast', status: i < 4 ? 'failed' : 'delivered', payload: { broadcastId: big }, created_at: new Date(now - HOUR) })));
    assert.equal(await scanSpam(db, now), 2);
    assert.equal(await scanSpam(db, now), 0, 'a signal flags once');
    const vol = await db.abuseFlags.findOne({ key: `spam:volume:${big}` }).lean();
    assert.match(vol.signal, /500 people, 50x/);
    assert.match((await db.abuseFlags.findOne({ key: `spam:rate:${big}` }).lean()).signal, /6\.7% failed or blocked/);

    // Duplicates: shops A and B share an owner phone written two ways, B and C share a TrxID. All only used free credit.
    const [a, b, c] = [id(), id(), id()];
    await put(db.workspaces, [{ _id: a, name: 'Dup A' }, { _id: b, name: 'Dup B' }, { _id: c, name: 'Dup C' }]);
    await put(db.users, [{ workspace_id: a, role: 'owner', name: 'x', phone: '+880 1711-222333', email: 'x1@demo.test' },
      { workspace_id: b, role: 'owner', name: 'y', phone: '01711222333', email: 'y1@demo.test' }, { workspace_id: c, role: 'owner', name: 'z', phone: '01811000000', email: 'z1@demo.test' }]);
    await put(db.platformPayments, [{ shop_id: b, gateway: 'bkash', purpose: 'topup', amount_bdt: 100, status: 'failed', trx_id: 'ABC123' }, { shop_id: c, gateway: 'bkash', purpose: 'topup', amount_bdt: 100, status: 'pending', trx_id: 'abc123 ' }]);
    await put(db.credit, [a, b, c].map((w) => ({ workspace_id: w, type: 'trial', amount: 50, balance_after: 50 })));
    assert.equal(await scanDuplicates(db, now), 1);
    const dup = await db.abuseFlags.findOne({ kind: 'duplicate' }).lean();
    assert.deepEqual(dup.shop_ids, [a, b, c]);
    assert.match(dup.signal, /^3 shops share owner phone 017••••333, TrxID ABC123\. 3 only used free starter credit$/);

    const founder = await s.as('founder');
    const support = await s.as('support');
    const analyst = await s.as('analyst');
    const api = (path, body, jar) => s.api(`/admin-api${path}`, { method: body ? 'POST' : 'GET', ...(body ? { body } : {}), jar });
    const list = await api('/abuse/flags', null, analyst.jar);
    assert.equal(list.status, 200);
    assert.equal(list.body.counts.spam, 2);
    assert.equal(list.body.flags.find((f) => f.kind === 'duplicate').shops.length, 3);
    assert.equal((await api(`/abuse/flags/${vol._id}/dismiss`, { note: 'x' }, analyst.jar)).status, 403);
    assert.equal((await api(`/abuse/flags/${dup._id}/suspend`, { reason: 'x' }, support.jar)).status, 403, 'suspending is Founder only');
    // Pause broadcasts on the volume flag (Support can pause).
    const paused = await api(`/abuse/flags/${vol._id}/pause-broadcasts`, { reason: 'Too many messages', hours: 24 }, support.jar);
    assert.equal(paused.status, 200, paused.text);
    assert.ok((await db.workspaces.findById(ws).lean()).admin_state.broadcasts_paused_until > now);
    assert.equal((await api(`/abuse/flags/${vol._id}/dismiss`, { note: 'x' }, support.jar)).status, 409);
    // Suspend the duplicate group.
    assert.equal((await api(`/abuse/flags/${dup._id}/suspend`, { reason: 'Starter credit farming' }, founder.jar)).status, 200);
    const shops = await db.workspaces.find({ _id: { $in: [a, b, c] } }).lean();
    assert.ok(shops.every((w) => w.admin_state?.suspended_at && w.admin_state.suspend_reason === 'Starter credit farming'));
    assert.equal(await db.adminActions.countDocuments({ action: 'suspended', shop_id: { $in: [a, b, c] } }), 3);
    const handled = await api('/abuse/flags?status=handled', null, analyst.jar);
    assert.deepEqual(handled.body.flags.map((f) => f.status).sort(), ['paused', 'suspended']);
  } finally { await s.close(); }
});

test('AB-02, AB-06 and AB-07: restricted pages, data exports with expiring links, chat access log', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    await db.workspaces.updateOne({ _id: ws }, { $set: { name: 'Export Shop' } });
    await put(db.channels, [{ workspace_id: ws, platform: 'messenger', external_id: 'AB2', name: 'Page', access_token: '', meta_restricted: { action: 'block', reason: 'Spam', at: new Date() } }]);
    await put(db.products, [{ workspace_id: ws, name: 'Kurti', price: 900 }]);
    await put(db.customers, [{ workspace_id: ws, name: 'Rina, "R"', phones: ['01711000111'], stats: { orders: 1 } }]);
    const support = await s.as('support');
    const analyst = await s.as('analyst');
    const api = (path, body, jar = support.jar) => s.api(`/admin-api${path}`, { method: body ? 'POST' : 'GET', ...(body ? { body } : {}), jar });

    const r = await api('/abuse/restricted', null, analyst.jar);
    assert.equal(r.body.channels.length, 1);
    assert.equal(r.body.channels[0].action, 'block');
    assert.deepEqual(r.body.whatsapp, [], 'no low-quality numbers yet');
    // AB-02: WhatsApp numbers Meta rates yellow or red, red first; green and unknown stay off the list.
    const day = 86_400_000;
    await put(db.channels, [
      { workspace_id: ws, platform: 'whatsapp', external_id: 'WA-Y', name: '+880 1711-000001', access_token: '', wa_quality: { rating: 'YELLOW', tier: 'TIER_1K', event: 'FLAGGED', changed_at: new Date(Date.now() - day), checked_at: new Date() } },
      { workspace_id: ws, platform: 'whatsapp', external_id: 'WA-R', name: '+880 1711-000002', access_token: '', wa_quality: { rating: 'RED', tier: 'TIER_250', event: 'DOWNGRADE', changed_at: new Date(), checked_at: new Date() } },
      { workspace_id: ws, platform: 'whatsapp', external_id: 'WA-G', name: '+880 1711-000003', access_token: '', wa_quality: { rating: 'GREEN', changed_at: new Date(), checked_at: new Date() } },
    ]);
    const wa = (await api('/abuse/restricted', null, analyst.jar)).body.whatsapp;
    assert.deepEqual(wa.map((c) => [c.rating, c.tier, c.shop]), [['RED', 'TIER_250', 'Export Shop'], ['YELLOW', 'TIER_1K', 'Export Shop']]);

    // AB-06
    assert.equal((await api('/abuse/exports', { shopId: ws }, analyst.jar)).status, 403);
    const made = await api('/abuse/exports', { shopId: ws, source: 'email', note: 'from owner' });
    assert.equal(made.status, 200);
    const link = await api(`/abuse/exports/${made.body.id}/link`, {});
    assert.match(link.body.url, /\/x\/[0-9a-f]{48}$/);
    const token = link.body.url.split('/x/')[1];
    const dl = await call(s.base, `/x/${token}`, { host: 'localhost' });
    assert.equal(dl.status, 200);
    assert.equal(dl.headers['content-type'], 'application/zip');
    assert.equal((await call(s.base, `/x/${'0'.repeat(48)}`, { host: 'localhost' })).status, 404);
    const row = await db.dataExports.findById(made.body.id).lean();
    assert.equal(row.status, 'downloaded');
    assert.equal(row.downloads, 1);
    // A new link stops the old one; an expired link says so.
    const again = await api(`/abuse/exports/${made.body.id}/link`, {});
    assert.equal((await call(s.base, `/x/${token}`, { host: 'localhost' })).status, 404);
    await db.dataExports.updateOne({ _id: made.body.id }, { $set: { expires_at: new Date(Date.now() - 1000) } });
    assert.equal((await call(s.base, `/x/${again.body.url.split('/x/')[1]}`, { host: 'localhost' })).status, 410);
    const zip = await buildExport(db, ws);
    assert.equal(zip.buffer.subarray(0, 2).toString(), 'PK');
    assert.deepEqual(zip.counts, { orders: 0, customers: 1, products: 1, messages: 0 });
    assert.ok(zip.buffer.includes(Buffer.from('"Rina, ""R"""')), 'CSV quoting');

    // AB-07
    await put(db.chatAccess, [{ staff_id: support.id, staff_name: 'Sam', shop_id: ws, conversation_id: 55, reason: 'Customer complaint', note: 'T-12', source: 'ai_review' }]);
    await put(db.adminActions, [{ staff_id: support.id, action: 'impersonated', shop_id: ws, shop_name: 'Export Shop', target_type: 'workspace', target_id: String(ws), summary: 'Read-only, 30 min', reason: 'Setup help' }]);
    const log = await api(`/abuse/access?shop=${ws}`, null, analyst.jar);
    assert.deepEqual(log.body.rows.map((x) => x.what).sort(), ['Opened a chat', 'Viewed as the shop']);
    assert.equal((await api('/abuse/access?staff=999999', null, analyst.jar)).body.rows.length, 0);
  } finally { await s.close(); }
});

test('AB-09: shared fraud list, staff decisions, disputes, and what shops see', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const [w2, w3] = [id(), id()];
    await put(db.workspaces, [{ _id: w2, name: 'Shop 2' }, { _id: w3, name: 'Shop 3' }]);
    const phone = '01711000999';
    await put(db.customers, [{ workspace_id: ws, name: 'A', phones: [phone], stats: { delivered: 1, returned: 2, cancelled: 0 } },
      { workspace_id: w2, name: 'B', phones: [phone], stats: { delivered: 0, returned: 1, cancelled: 1 } },
      { workspace_id: w3, name: 'C', phones: ['01911000000'], stats: { returned: 5 } }]);
    // Shop 3 has never seen this phone: it sees the history from the other two shops. Shop 1 only sees shop 2's.
    assert.deepEqual(await sharedRiskFor(db, '+8801711000999', w3), { level: 'high', shops: 2 });
    assert.equal((await sharedRiskFor(db, phone, ws)).level, 'low');
    assert.equal(await sharedRiskFor(db, '01911000000', w3), null, 'a shop never sees its own history as shared');

    const support = await s.as('support');
    const analyst = await s.as('analyst');
    const api = (path, body, jar = support.jar) => s.api(`/admin-api${path}`, { method: body ? 'POST' : 'GET', ...(body ? { body } : {}), jar });
    const list = await api('/abuse/fraud', null, analyst.jar);
    assert.equal(list.body.list.length, 1);
    assert.equal(list.body.list[0].shown, '017••••999');
    assert.equal(list.body.list[0].level, 'high');

    assert.equal((await api(`/abuse/fraud/${phone}`, { action: 'medium', note: 'x' }, analyst.jar)).status, 403);
    assert.equal((await api(`/abuse/fraud/${phone}`, { action: 'medium' })).status, 400, 'a reason is required');
    assert.equal((await api(`/abuse/fraud/${phone}`, { action: 'medium', note: 'Courier lost two parcels' })).body.level, 'medium');
    assert.equal((await sharedRiskFor(db, phone, w3)).level, 'medium');
    // A dispute from the customer, decided with Reset history.
    const d = await api('/abuse/fraud-disputes', { phone: '017 1100 0999', from: 'customer', explanation: 'I never ordered those', otherSide: 'Shop says she refused' });
    assert.equal(d.status, 200);
    const open = await api('/abuse/fraud', null, analyst.jar);
    assert.equal(open.body.disputes.length, 1);
    assert.equal(open.body.disputes[0].history.returned, 3);
    assert.equal((await api(`/abuse/fraud/${phone}`, { action: 'reset', note: 'Wrong number on orders', disputeId: d.body.id })).body.level, null);
    assert.equal(await sharedRiskFor(db, phone, w3), null);
    assert.equal((await db.fraudDisputes.findById(d.body.id).lean()).decision, 'reset');
    assert.equal((await api('/abuse/fraud', null, analyst.jar)).body.disputes.length, 0);
    // Suspicious always shows high; every change is logged without the full number.
    assert.equal((await api(`/abuse/fraud/${phone}`, { action: 'suspicious', note: 'Same address as a known fraud ring' })).body.level, 'high');
    const logs = await db.adminActions.find({ action: 'fraud_list_changed' }).lean();
    assert.equal(logs.length, 3);
    assert.ok(logs.every((l) => !JSON.stringify(l).includes('01711000999')));
  } finally { await s.close(); }
});
