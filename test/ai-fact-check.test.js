import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInbox } from '../src/inbox.js';
import { createAgent } from '../src/ai/agent.js';
import { checkReply, claimsIn } from '../src/ai/factCheck.js';
import { setup, inbound } from './helpers.js';

const CATALOG = `Products:
- Saree: ৳2,500; was ৳3,000; in stock; id #12
- Kurti: ৳1,200; options: M, L; available: M, L (only 2 left); id #13
Delivery charge and time by zone: inside Dhaka: ৳60, delivered in 1-2 days; outside Dhaka: ৳120, delivered in 3-5 days.
Customer support number: 01712345678
Coupons:
- EID10: 10% off on orders over ৳2,000`;
const check = (reply, extra = []) => checkReply(reply, [CATALOG, ...extra]);

test('AI-10: prices, totals and coupons from the catalog pass', () => {
  for (const reply of [
    'Saree er dam ৳2,500 apu, Dhakar moddhe delivery 60 taka.',
    'শাড়ির দাম ৳২,৫০০, ঢাকার ভিতরে ডেলিভারি ৬০ টাকা।',
    'Total 2560 tk (2500 + 60 delivery).',
    '2 ta kurti ৳2,400, outside Dhaka delivery ৳120, mot ৳2,520.',
    'Saree ar kurti mile ৳3,700, delivery shoho ৳3,760.',
    'EID10 diye 10% off: ৳2,500 theke ৳2,250.',
    '100% cotton, dam ৳1,200.',
    'Kurti M size stock e matro 2 ta ache.',
    'Amader number 01712345678. Saree 2500/-',
    'Ager dam ৳3,000 chilo, ekhon ৳2,500.',
  ]) assert.equal(check(reply), null, reply);
});

test('AI-10: a figure the AI was not given is caught', () => {
  assert.equal(check('Saree ৳1,999 only!').type, 'invented_price');
  assert.equal(check('Saree 2200 taka te dite parbo').type, 'invented_price');
  assert.equal(check('Apni 20% discount paben').type, 'invented_discount');
  assert.equal(check('আপনার জন্য ১৫% ছাড়').type, 'invented_discount');
  assert.equal(check('Only 5 pieces left!').type, 'invented_stock');
  assert.match(check('Saree ৳1,999 only!').reason, /৳1,999/);
});

test('AI-10: a figure the customer gave or the shop notes mention is fine', () => {
  assert.equal(check('Ji, 1800 taka budget e kurti ache: ৳1,200.', ['Amar budget 1800 taka']), null);
  assert.equal(check('Wholesale e 15% kom paben.', ['About the shop: wholesale orders get 15% less']), null);
  assert.deepEqual(claimsIn('Dam ৳1,200, 1-2 diner moddhe delivery').map((c) => c.kind), ['price']);
});

async function shop(answer) {
  const ctx = await setup({ online: true, env: { DRY_RUN: '1' } });
  await ctx.db.workspaces.updateOne({ _id: ctx.ws }, { $set: { ai_mode: 'auto' } });
  await ctx.db.insert(ctx.db.products, { workspace_id: ctx.ws, name: 'Red kurti', price: 1200, variants: 'M, L', in_stock: true });
  const provider = { name: 'fake', model: 'fake-1', async generateJson() { return { data: answer, usage: {} }; } };
  const inbox = createInbox(ctx.db, ctx.config);
  const agent = createAgent(ctx.db, inbox, provider, { replyDelayMs: 0, log: { warn() {} } });
  const replies = [];
  inbox.setInboundHandler((c, m) => { const p = agent.onInbound(c, m); replies.push(p); return p; });
  const settle = async () => { await new Promise((r) => setImmediate(r)); return Promise.all(replies.splice(0)); };
  return { ...ctx, inbox, settle };
}

test('AI-10: a made-up price waits as a draft for a person and is counted for the admin console', async () => {
  const s = await shop({ reply: 'Red kurti ekhon matro ৳999!', handoff: false, handoff_reason: '', intent: 'price' });
  const { conversation } = await s.inbox.ingestMessage(inbound({ text: 'kurti dam koto?' }));
  assert.deepEqual(await s.settle(), ['blocked_invented']);
  assert.equal(await s.db.messages.countDocuments({ sent_by_ai: true }), 0, 'nothing reached the customer');
  const conv = await s.db.conversations.findById(conversation.id).lean();
  assert.equal(conv.ai_handoff, true);
  assert.match(conv.ai_handoff_reason, /৳999.*Check the draft/);
  assert.equal(conv.ai_draft.text, 'Red kurti ekhon matro ৳999!');
  assert.equal(conv.ai_draft.handoff, true);
  await new Promise((r) => setTimeout(r, 50));
  const row = await s.db.aiReplies.findOne({ conversation_id: conversation.id, guardrail_hit: true }).lean();
  assert.equal(row.guardrail_type, 'invented_price');
  assert.equal(row.guardrail_detail, '৳999');
  assert.equal(row.outcome, 'handed_off');
});

test('AI-10: a correct price is sent as usual', async () => {
  const s = await shop({ reply: 'Red kurti ৳1,200, M ar L size ache.', handoff: false, handoff_reason: '', intent: 'price' });
  await s.inbox.ingestMessage(inbound({ text: 'kurti dam koto?' }));
  assert.deepEqual(await s.settle(), ['sent']);
  assert.equal(await s.db.messages.countDocuments({ sent_by_ai: true }), 1);
});
