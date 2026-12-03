import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin, call, SELLER_HOST } from './admin-helpers.js';
import { canSpend } from '../src/ai/metering.js';
import { issueInvoices, invoiceNumber } from '../src/dashboard/invoices.js';
import { closeCapEvents } from '../admin/server/routes/billingExtras.js';
import { modelRole } from '../admin/server/routes/aiCost.js';

const DAY = 86_400_000;
const settle = () => new Promise((r) => setTimeout(r, 50));

test('invoices: one per paid payment, emailed to the owner, public page in English and Bangla, resend and WhatsApp', async () => {
  const s = await startAdmin();
  try {
    const { db, ws, adapters, config } = s;
    await db.workspaces.updateOne({ _id: ws }, { $set: { name: 'Nokshi Threads', plan: 'growth' } });
    await db.users.updateOne({ workspace_id: ws, role: 'owner' }, { $set: { phone: '01712345678' } });
    const owner = await db.users.findOne({ workspace_id: ws, role: 'owner' }).lean();
    const plan = await db.insert(db.platformPayments, { shop_id: ws, gateway: 'bkash', purpose: 'plan', amount_bdt: 1499, status: 'paid', trx_id: 'BK7Q2X9A1' });
    await db.insert(db.platformPayments, { shop_id: ws, gateway: 'nagad', purpose: 'topup', amount_bdt: 500, status: 'pending' });
    // Paid long ago: gets an invoice but no email.
    const old = await db.insert(db.platformPayments, { shop_id: ws, gateway: 'card', purpose: 'topup', amount_bdt: 300, status: 'paid', created_at: new Date(Date.now() - 20 * DAY), updated_at: new Date(Date.now() - 20 * DAY) });
    const before = adapters.email.sent.length;

    assert.equal(await issueInvoices(db, { email: adapters.email, config }), 2, 'paid only');
    assert.equal(await issueInvoices(db, { email: adapters.email, config }), 0, 'once per payment');
    const sent = adapters.email.sent.slice(before);
    assert.equal(sent.length, 1, 'only the new payment is emailed');
    assert.equal(sent[0].to, owner.email);
    const inv = await db.invoices.findOne({ payment_id: plan.id }).lean();
    assert.equal(inv.number, invoiceNumber(inv._id, inv.paid_at));
    assert.match(inv.number, /^HQ-\d{4}-\d{6}$/);
    assert.equal(inv.item, 'HeyQuicky Growth plan');
    assert.equal(inv.email_status, 'emailed');
    assert.match(sent[0].text, new RegExp(`/i/${inv.token}`));
    assert.equal((await db.invoices.findOne({ payment_id: old.id }).lean()).email_status, 'pending');

    // The public page: no sign-in, both languages, PixHeads' details, TrxID.
    const page = await call(s.base, `/i/${inv.token}`, { host: SELLER_HOST });
    assert.equal(page.status, 200);
    for (const bit of ['HQ-', 'Nokshi Threads', 'BK7Q2X9A1', 'PixHeads', 'Chattogram', 'চালান', 'bKash', '1,499.00']) assert.ok(page.text.includes(bit), bit);
    assert.equal((await call(s.base, '/i/not-a-real-token-at-all-xx', { host: SELLER_HOST })).status, 404);

    // Admin list, resend, WhatsApp. Analysts see but can't send.
    const support = await s.as('support');
    const analyst = await s.as('analyst');
    const list = await s.api('/admin-api/billing/invoices', { jar: analyst.jar });
    assert.equal(list.status, 200);
    assert.ok(list.body.invoices.some((i) => i.id === inv._id), 'this month');
    assert.equal(list.body.counts.emailed, 1);
    assert.equal((await s.api(`/admin-api/billing/invoices/${inv._id}/resend`, { method: 'POST', jar: analyst.jar })).status, 403);
    const resent = await s.api(`/admin-api/billing/invoices/${inv._id}/resend`, { method: 'POST', jar: support.jar });
    assert.equal(resent.status, 200);
    assert.equal(adapters.email.sent.length, before + 2);
    const wa = await s.api(`/admin-api/billing/invoices/${inv._id}/whatsapp`, { method: 'POST', jar: support.jar });
    assert.equal(wa.status, 200);
    assert.match(wa.body.url, /^https:\/\/wa\.me\/8801712345678\?text=/);
    assert.ok(decodeURIComponent(wa.body.url).includes(`/i/${inv.token}`));
    const after = await db.invoices.findById(inv._id).lean();
    assert.deepEqual(after.sends.map((x) => x.via), ['email', 'email', 'whatsapp']);
    const view = await s.api(`/admin-api/billing/invoices/${inv._id}/view`, { jar: analyst.jar });
    assert.equal(view.status, 200);
    assert.match(view.text, /BK7Q2X9A1/);
    assert.equal(await db.adminActions.countDocuments({ action: { $in: ['invoice_resent', 'invoice_whatsapp'] } }), 2);

    // An owner with no email: no_email, and resend says so.
    const noMail = await db.invoices.findOneAndUpdate({ payment_id: old.id }, { $set: { owner_email: '' } }, { new: true, lean: true });
    const r = await s.api(`/admin-api/billing/invoices/${noMail._id}/resend`, { method: 'POST', jar: support.jar });
    assert.equal(r.status, 400);
    assert.equal((await db.invoices.findById(noMail._id).lean()).email_status, 'no_email');

    // Shop detail lists them, and a refunded payment shows as refunded on the page.
    const shop = await s.api(`/admin-api/shops/${ws}/invoices-caps`, { jar: analyst.jar });
    assert.equal(shop.body.invoices.length, 2);
    await db.platformPayments.updateOne({ _id: plan.id }, { $set: { status: 'refunded' } });
    assert.match((await call(s.base, `/i/${inv.token}`, { host: SELLER_HOST })).text, /Refunded/);
  } finally { await s.close(); }
});

test('spend cap: the AI stopping is logged once, ended by a raised cap, a removed cap or the month turning', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    await db.workspaces.updateOne({ _id: ws }, { $set: { credit_balance: 1000, 'settings.caps': { monthly: 100, alert_below: 0 } } });
    await db.insert(db.aiReplies, { workspace_id: ws, shop_id: ws, kind: 'reply', model: 'm', cost: 120, cost_bdt: 100 });

    assert.deepEqual(await canSpend(db, ws), { ok: false, reason: 'cap' });
    await settle();
    await canSpend(db, ws);
    await settle();
    const open = await db.capEvents.find({ shop_id: ws }).lean();
    assert.equal(open.length, 1, 'one event while it lasts');
    assert.equal(open[0].cap, 100);
    assert.equal(open[0].spent, 120);

    assert.equal(await closeCapEvents(db), 0, 'still over the cap');
    const support = await s.as('support');
    const analyst = await s.as('analyst');
    const list = await s.api('/admin-api/billing/caps', { jar: analyst.jar });
    assert.equal(list.body.stillOff, 1);
    assert.equal(list.body.events[0].how, 'still_off');
    assert.equal((await s.api(`/admin-api/billing/caps/${open[0]._id}/contacted`, { method: 'POST', jar: analyst.jar })).status, 403);
    const c = await s.api(`/admin-api/billing/caps/${open[0]._id}/contacted`, { method: 'POST', jar: support.jar, body: { note: 'Called, will raise it' } });
    assert.equal(c.status, 200);
    assert.ok(c.body.contactedBy);

    // The owner raises the cap.
    await db.workspaces.updateOne({ _id: ws }, { $set: { 'settings.caps.monthly': 500 } });
    assert.equal(await closeCapEvents(db), 1);
    const raised = await db.capEvents.findById(open[0]._id).lean();
    assert.equal(raised.ended_how, 'cap_raised');
    assert.equal(raised.open_key, null);
    assert.ok(raised.ended_at);

    // Hits it again, then removes the cap: a second event, ended as removed.
    await db.workspaces.updateOne({ _id: ws }, { $set: { 'settings.caps.monthly': 110 } });
    await canSpend(db, ws);
    await settle();
    await db.workspaces.updateOne({ _id: ws }, { $set: { 'settings.caps.monthly': 0 } });
    assert.equal(await closeCapEvents(db), 1);
    assert.deepEqual((await db.capEvents.find({ shop_id: ws }).sort({ _id: 1 }).lean()).map((e) => e.ended_how), ['cap_raised', 'cap_removed']);

    // Started last month: ends with the month.
    const last = await db.insert(db.capEvents, { shop_id: ws, cap: 100, spent: 100, open_key: `cap:${ws}`, created_at: new Date(Date.now() - 40 * DAY) });
    await db.workspaces.updateOne({ _id: ws }, { $set: { 'settings.caps.monthly': 100 } });
    assert.equal(await closeCapEvents(db), 1);
    assert.equal((await db.capEvents.findById(last.id).lean()).ended_how, 'month_reset');

    const shop = await s.api(`/admin-api/shops/${ws}/invoices-caps`, { jar: analyst.jar });
    assert.equal(shop.body.caps.length, 3);
    assert.deepEqual(shop.body.cap, { cap: 100, spent: 120 });
  } finally { await s.close(); }
});

test('ai cost: money saved by saved replies and spam, cost per order vs before and shops above ৳3, models by role', async () => {
  const s = await startAdmin();
  try {
    const { db, ws, config } = s;
    const main = config.ai.model;
    await db.workspaces.updateOne({ _id: ws }, { $set: { name: 'Costly Shop', category: 'clothing' } });
    const conv = await db.insert(db.conversations, { workspace_id: ws, channel_id: 1, contact_id: 991 });
    const oldConv = await db.insert(db.conversations, { workspace_id: ws, channel_id: 1, contact_id: 992 });
    const twoMonths = new Date(Date.now() - 45 * DAY);
    // This period: 2 paid replies at ৳2.5 each on one chat that ended in an order (৳5 per order).
    for (let i = 0; i < 2; i++) await db.insert(db.aiReplies, { workspace_id: ws, shop_id: ws, conversation_id: conv.id, kind: 'reply', model: main, provider: 'claude', cost: 3, cost_bdt: 2.5 });
    await db.insert(db.aiReplies, { workspace_id: ws, shop_id: ws, kind: 'reply', model: config.ai.transcribeModel, provider: 'openai', cost: 0, cost_bdt: 0, message_type: 'voice' });
    await db.insert(db.aiReplies, { workspace_id: ws, shop_id: ws, kind: 'saved', model: '', cost: 0, cost_bdt: 0 });
    await db.insert(db.conversations, { workspace_id: ws, channel_id: 1, contact_id: 993, spam: true });
    await db.insert(db.comments, { workspace_id: ws, channel_id: 1, post_id: 1, external_id: 'cm1', author_name: 'x', text: 'buy followers', status: 'hidden', hidden_reason: 'Spam' });
    await db.insert(db.orders, { workspace_id: ws, conversation_id: conv.id, source: 'ai', customer_name: 'A', phone: '01711000000', address: 'Mirpur', area: 'inside_dhaka', items: [{ name: 'Shirt', qty: 1, price: 1000 }], subtotal: 1000, delivery_charge: 60, cod_amount: 1060, status: 'pending' });
    // The period before: one order costing ৳2.
    await db.insert(db.aiReplies, { workspace_id: ws, shop_id: ws, conversation_id: oldConv.id, kind: 'reply', model: main, provider: 'claude', cost: 2, cost_bdt: 2, created_at: twoMonths });
    await db.insert(db.orders, { workspace_id: ws, conversation_id: oldConv.id, source: 'ai', customer_name: 'B', phone: '01711000001', address: 'Mirpur', area: 'inside_dhaka', items: [{ name: 'Shirt', qty: 1, price: 1000 }], subtotal: 1000, delivery_charge: 60, cod_amount: 1060, status: 'pending', created_at: twoMonths });

    const analyst = await s.as('analyst');
    const r = await s.api('/admin-api/ai-cost?days=30', { jar: analyst.jar });
    assert.equal(r.status, 200);
    const { byType, perOrder, models, moneySaved, kpis } = r.body;
    // Average per paid reply: ৳5 over 3 replies.
    assert.equal(kpis.avgPerReply, 1.667);
    const row = (k) => byType.find((t) => t.key === k);
    assert.equal(row('saved').moneySaved, 1.67);
    assert.equal(row('spam').moneySaved, 1.67);
    assert.equal(row('spamComments').replies, 1);
    assert.equal(moneySaved, 5);
    assert.equal(perOrder.all, 5);
    assert.equal(perOrder.prev, 2);
    assert.equal(perOrder.change, 150);
    assert.equal(perOrder.categories[0].orders, 1);
    assert.deepEqual(perOrder.over.map((x) => [x.name, x.perOrder]), [['Costly Shop', 5]]);
    const m = models.find((x) => x.model === main);
    assert.equal(m.provider, 'claude');
    assert.equal(m.role, 'Main (chat replies)');
    assert.equal(m.costShare, 100);
    assert.equal(models.find((x) => x.provider === 'openai').role, 'Voice notes to text');
  } finally { await s.close(); }
});

test('model roles', () => {
  const ai = { model: 'claude-haiku-5-5', transcribeModel: 'gpt-transcribe' };
  assert.equal(modelRole('claude-haiku-5-5', ai), 'Main (chat replies)');
  assert.equal(modelRole('gpt-transcribe', ai), 'Voice notes to text');
  assert.equal(modelRole('claude-sonnet-4', ai), 'Other or older model');
});
