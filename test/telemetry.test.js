import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInbox } from '../src/inbox.js';
import { createAgent } from '../src/ai/agent.js';
import { addCredit, approveTopup, chargeReply, requestTopup } from '../src/dashboard/credit.js';
import { languageOf, messageTypeOf } from '../src/telemetry.js';
import { setup, inbound } from './helpers.js';

// Telemetry writes don't block the seller action, so tests wait for them.
async function until(check, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
}

function provider(answer) {
  return { name: 'fake', model: 'fake-1', async generateJson() { const d = await answer(); if (d instanceof Error) throw d; return { data: d, usage: {} }; } };
}

async function shop(answer, config = {}) {
  const ctx = await setup({ env: { DRY_RUN: '1' } });
  await ctx.db.workspaces.updateOne({ _id: ctx.ws }, { $set: { ai_mode: 'auto' } });
  const inbox = createInbox(ctx.db, ctx.config);
  const agent = createAgent(ctx.db, inbox, provider(answer), { replyDelayMs: 0, log: { warn() {} }, config });
  const replies = [];
  inbox.setInboundHandler((c, m) => { const p = agent.onInbound(c, m); replies.push(p); return p; });
  const settle = async () => { await new Promise((r) => setImmediate(r)); return Promise.all(replies.splice(0)); };
  return { ...ctx, inbox, settle };
}

test('language and message type of what the customer sent', () => {
  assert.equal(languageOf('দাম কত?'), 'bn');
  assert.equal(languageOf('apu ei dress ta koto taka?'), 'banglish');
  assert.equal(languageOf('Is this available in medium?'), 'en');
  assert.equal(languageOf(''), null);
  assert.equal(messageTypeOf({ attachments: [{ type: 'audio' }] }), 'voice');
  assert.equal(messageTypeOf({ attachments: [{ type: 'image' }] }), 'photo');
  assert.equal(messageTypeOf({ attachments: [] }), 'text');
});

test('DATA-01: every AI attempt gets a row with its outcome, sent, handed off or failed', async () => {
  const s = await shop(() => ({ reply: 'Ji ache, dam 1,200 taka.', handoff: false, handoff_reason: '', intent: 'price' }));
  await s.inbox.ingestMessage(inbound({ text: 'apu ei dress ta koto taka?', contactExternalId: 'c1' }));
  await s.settle();
  const row = await until(() => s.db.aiReplies.findOne({ outcome: { $ne: null } }).lean());
  assert.deepEqual([row.outcome, row.channel, row.language, row.message_type, row.shop_id, row.provider === '' || row.provider === 'fake'], ['sent', 'messenger', 'banglish', 'text', s.ws, true]);

  const failing = await shop(() => new Error('model is down'));
  await failing.inbox.ingestMessage(inbound({ text: 'hello', contactExternalId: 'c2' }));
  await failing.settle().catch(() => {});
  const failed = await until(() => failing.db.aiReplies.findOne({ outcome: 'failed' }).lean());
  assert.equal(failed.error, 'model is down');
  assert.equal(failed.provider, 'fake');
});

test('DATA-01: an AI reply blocked because credit ran out is still recorded', async () => {
  const s = await shop(() => ({ reply: 'x', handoff: false, handoff_reason: '', intent: 'other' }), { ai: { creditEnforced: true } });
  await s.db.workspaces.updateOne({ _id: s.ws }, { $set: { credit_balance: 0 } });
  await s.inbox.ingestMessage(inbound({ text: 'দাম কত?', contactExternalId: 'c3' }));
  await s.settle().catch(() => {});
  const row = await until(() => s.db.aiReplies.findOne({ outcome: 'blocked' }).lean());
  assert.deepEqual([row.guardrail_hit, row.guardrail_type, row.language, row.cost, row.channel], [true, 'credit', 'bn', 0, 'messenger']);
  assert.equal(await s.db.aiReplies.countDocuments({ outcome: 'sent' }), 0);
});

test('DATA-02: messages carry shop, channel and sender, and channel_messages reads them', async () => {
  const s = await shop(() => ({ reply: 'Ji ache.', handoff: false, handoff_reason: '', intent: 'price' }));
  await s.inbox.ingestMessage(inbound({ text: 'dam koto?', contactExternalId: 'c9' }));
  await s.settle();
  await s.inbox.ingestMessage(inbound({ text: '', attachments: [{ type: 'audio', url: 'https://x.test/a.mp4' }], contactExternalId: 'c9' }));
  const msgs = await s.db.messages.find().sort({ _id: 1 }).lean();
  assert.deepEqual(msgs.map((m) => [m.direction, m.sender, m.channel, m.workspace_id]).slice(0, 2), [['in', 'customer', 'messenger', s.ws], ['out', 'ai', 'messenger', s.ws]]);
  const view = await s.db.conn.db.collection('channel_messages').find().sort({ _id: 1 }).toArray();
  assert.deepEqual(view.map((v) => v.type), ['text', 'text', 'voice'].slice(0, view.length));
  assert.equal(view[0].shop_id, s.ws);
  assert.ok(!('text' in view[0]), 'the view never exposes message text');
});

test('DATA-03: connection events record connects, failures and token errors', async () => {
  const { db, ws } = await setup();
  const { connectionEvent } = await import('../src/telemetry.js');
  await connectionEvent(db, { workspaceId: ws, channelId: 1, platform: 'messenger', externalId: 'PAGE1', status: 'ok', event: 'connected' });
  await connectionEvent(db, { workspaceId: ws, channelId: 1, platform: 'messenger', externalId: 'PAGE1', status: 'broken', event: 'token_error', errorCode: 190, errorMessage: 'Session has expired' });
  await connectionEvent(db, { workspaceId: ws, platform: 'whatsapp', externalId: 'WA1', status: 'ok', event: 'connected' });
  const rows = await db.connectionEvents.find().sort({ _id: 1 }).lean();
  assert.deepEqual(rows.map((r) => [r.kind, r.status, r.event, r.token_type]), [
    ['facebook_page', 'ok', 'connected', 'user'], ['facebook_page', 'broken', 'token_error', 'user'], ['whatsapp', 'ok', 'connected', 'system_user']]);
  assert.equal(rows[1].error_code, '190');
  assert.equal(rows[0].shop_id, ws);
  // The latest row per connection is its status.
  const [latest] = await db.connectionEvents.find({ kind: 'facebook_page', external_id: 'PAGE1' }).sort({ created_at: -1, _id: -1 }).limit(1).lean();
  assert.equal(latest.status, 'broken');
});

test('DATA-06: onboarding steps are recorded once each, and a connected page is a milestone', async () => {
  const { db, ws } = await setup();
  const { onboardingEvent, connectionEvent } = await import('../src/telemetry.js');
  await onboardingEvent(db, { workspaceId: ws, userId: 1, step: 'signed_up' });
  await onboardingEvent(db, { workspaceId: ws, step: 'business' });
  await onboardingEvent(db, { workspaceId: ws, step: 'business' });
  await connectionEvent(db, { workspaceId: ws, channelId: 1, platform: 'messenger', externalId: 'P', status: 'ok', event: 'connected' });
  await until(() => db.onboardingEvents.exists({ step: 'page_connected' }));
  const steps = (await db.onboardingEvents.find({ shop_id: ws }).sort({ _id: 1 }).lean()).map((r) => r.step);
  assert.deepEqual(steps, ['signed_up', 'business', 'page_connected']);
});

test('DATA-08a: a handoff is recorded, and going back to the AI closes it', async () => {
  const s = await shop(() => ({ reply: 'Ek minute, team ke dichhi.', handoff: true, handoff_reason: 'Wants a refund', intent: 'other' }));
  await s.inbox.ingestMessage(inbound({ text: 'refund chai', contactExternalId: 'h1' }));
  await s.settle();
  const row = await until(() => s.db.handoffEvents.findOne().lean());
  assert.deepEqual([row.shop_id, row.reason, row.from_actor, row.to_actor, row.back_to_ai_at], [s.ws, 'Wants a refund', 'ai', 'team', null]);
  const { backToAi } = await import('../src/telemetry.js');
  await backToAi(s.db, row.conversation_id);
  assert.ok((await s.db.handoffEvents.findById(row._id).lean()).back_to_ai_at instanceof Date);
});

test('DATA-08b: teaching, rules, publishing and rollback each leave a teach event', async () => {
  const { db, ws } = await setup();
  const { publish, rollback } = await import('../src/dashboard/training.js');
  const user = await db.users.findOne({ workspace_id: ws }).lean();
  const me = { ...user, id: user._id };
  await publish(db, me, 'Taught: price', 'teach');
  await publish(db, me, 'New rule: be polite', 'rule');
  await publish(db, me, 'Persona changed');
  await rollback(db, me, 1);
  await until(async () => (await db.teachEvents.countDocuments()) >= 4);
  const rows = await db.teachEvents.find({ shop_id: ws }).sort({ ai_version: 1 }).lean();
  assert.deepEqual(rows.map((r) => [r.kind, r.ai_version]), [['teach', 1], ['rule', 2], ['publish', 3], ['rollback', 4]]);
  assert.equal(rows[0].user_id, user._id);
});

test('DATA-04: every credit change has a reason, and the balance equals the sum of the rows', async () => {
  const { db, ws } = await setup();
  await addCredit(db, ws, 100, { type: 'trial', ref: 'Free starter credit' });
  await addCredit(db, ws, 50, { type: 'grant', staffId: 7, note: 'Sorry for the outage', referenceType: 'admin_action', referenceId: 12 });
  assert.equal(await chargeReply(db, ws, 2.5, 'ai_reply:1'), true);
  assert.equal(await chargeReply(db, ws, 1000, 'ai_reply:2'), false, 'not enough credit: nothing charged');
  const pending = await requestTopup(db, ws, { amount: 500, method: 'bkash', trxId: 'TRX1' });
  const done = await approveTopup(db, pending.id, { staffId: 3 });
  assert.equal(done.staff_id, 3);
  assert.equal(await approveTopup(db, pending.id), null, 'approving twice does nothing');

  const rows = await db.credit.find().sort({ _id: 1 }).lean();
  assert.deepEqual(rows.map((r) => r.reason), ['starter', 'grant', 'reply_usage', 'topup']);
  assert.deepEqual([rows[1].staff_id, rows[1].note, rows[1].reference_type], [7, 'Sorry for the outage', 'admin_action']);
  const ws0 = await db.workspaces.findById(ws).lean();
  const sum = rows.filter((r) => r.status === 'done').reduce((a, r) => a + r.amount, 0);
  assert.equal(ws0.credit_balance, sum);
  assert.equal(ws0.credit_balance, 647.5);

  // DATA-05a: the top-up is also a platform payment, pending, then paid.
  const pay = await db.platformPayments.findOne({ credit_entry_id: pending.id }).lean();
  assert.deepEqual([pay.status, pay.gateway, pay.purpose, pay.amount_bdt, pay.trx_id, pay.staff_id], ['paid', 'bkash', 'topup', 500, 'TRX1', 3]);
  assert.equal(rows[3].reference_type, 'platform_payment');
  const { rejectTopup } = await import('../src/dashboard/credit.js');
  const bad = await requestTopup(db, ws, { amount: 200, method: 'nagad', trxId: 'NOPE' });
  await rejectTopup(db, bad.id, { staffId: 3, reason: 'TrxID not found' });
  const rejected = await db.platformPayments.findOne({ credit_entry_id: bad.id }).lean();
  assert.deepEqual([rejected.status, rejected.failure_reason], ['rejected', 'TrxID not found']);
  assert.equal((await db.workspaces.findById(ws).lean()).credit_balance, 647.5, 'a rejected top-up adds nothing');
});
