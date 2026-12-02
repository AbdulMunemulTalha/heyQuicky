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
});
