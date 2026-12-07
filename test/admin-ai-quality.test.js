import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin } from './admin-helpers.js';
import { autoFallback, handoffBucket, mediaQueue, scrub } from '../admin/server/routes/aiQuality.js';
import { fallbackState, setFallback, withFallback } from '../src/ai/fallback.js';

const MIN = 60_000;

async function chat(db, ws, n) {
  return (await db.insert(db.conversations, { workspace_id: ws, channel_id: 1, contact_id: 5000 + n })).id;
}

test('handoff buckets and scrubbing', () => {
  assert.equal(handoffBucket('Customer wants to talk to a person'), 'person');
  assert.equal(handoffBucket('anything', true), 'angry');
  assert.equal(handoffBucket("Meta's reply window has closed, so the AI couldn't answer. Please follow up."), 'window');
  assert.equal(handoffBucket('The AI has sent many replies today; please take over this customer'), 'limit');
  assert.equal(handoffBucket('Taken over'), 'taken');
  assert.equal(handoffBucket('Customer wants a lower price for 10 pieces'), 'bargain');
  assert.equal(handoffBucket('Not sure about the warranty'), 'unknown');
  assert.equal(handoffBucket('xyz'), 'other');
  assert.equal(scrub('call me on 01712-345678 or ০১৭১২৩৪৫৬৭৮'), 'call me on [phone] or [phone]');
  assert.equal(scrub('my name is Rahim, price?'), 'my name is [name] price?');
});

test('ai quality: resolution, handoff reasons, escalations, teach feed, unanswered and guardrails', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    await db.workspaces.updateOne({ _id: ws }, { $set: { name: 'Nokshi', category: 'clothing' } });
    const convs = [];
    for (let i = 0; i < 6; i++) convs.push(await chat(db, ws, i));
    for (const c of convs) await db.insert(db.aiReplies, { workspace_id: ws, shop_id: ws, conversation_id: c, kind: 'reply', outcome: 'sent', model: 'm', cost: 0 });
    // One chat a person answered, one handed over (angry), one handed over for a person.
    await db.insert(db.messages, { conversation_id: convs[0], direction: 'out', sender: 'human', text: 'Hi', workspace_id: ws });
    await db.insert(db.messages, { conversation_id: convs[1], direction: 'in', sender: 'customer', text: 'এটা কি ফাজলামি?', workspace_id: ws });
    await db.insert(db.handoffEvents, { shop_id: ws, conversation_id: convs[1], reason: 'Customer is upset', escalation: true });
    await db.insert(db.handoffEvents, { shop_id: ws, conversation_id: convs[2], reason: 'Wants to speak to a person' });
    await db.insert(db.teachEvents, { shop_id: ws, kind: 'rollback', ai_version: 3, detail: { summary: 'Back to v2' } });
    await db.insert(db.teachEvents, { shop_id: ws, kind: 'self_test', detail: { passed: 9 } });
    await db.insert(db.unanswered, { workspace_id: ws, question: 'Do you have size 44? call 01712345678', key: 'size 44', count: 3 });
    await db.insert(db.aiReplies, { workspace_id: ws, shop_id: ws, kind: 'reply', outcome: 'blocked', guardrail_hit: true, guardrail_type: 'cap', model: 'm', cost: 0 });

    const analyst = await s.as('analyst');
    const r = await s.api('/admin-api/ai-quality?days=7', { jar: analyst.jar });
    assert.equal(r.status, 200);
    const d = r.body;
    assert.equal(d.resolution.chats, 6);
    assert.equal(d.resolution.resolved, 3);
    assert.equal(d.resolution.rate, 50);
    assert.equal(d.resolution.worst[0].name, 'Nokshi');
    assert.deepEqual(d.handoffs.buckets.map((b) => b.key).sort(), ['angry', 'person']);
    assert.equal(d.escalations.today.length, 1);
    assert.equal(d.escalations.today[0].status, 'waiting');
    assert.equal(d.escalations.today[0].message, 'এটা কি ফাজলামি?');
    assert.deepEqual([d.escalations.today[0].targetMin, d.escalations.today[0].late], [15, false], 'no reply target set: 15 minutes');
    // AIQ-03: the shop's own reply target from Settings > Team > SLA decides when it turns red.
    await db.handoffEvents.updateOne({ escalation: true }, { $set: { created_at: new Date(Date.now() - 90_000) } });
    await db.workspaces.updateOne({ _id: ws }, { $set: { 'settings.team.reply_min': 1 } });
    let esc = (await s.api('/admin-api/ai-quality?days=7', { jar: analyst.jar })).body.escalations.today[0];
    assert.deepEqual([esc.targetMin, esc.late], [1, true]);
    await db.workspaces.updateOne({ _id: ws }, { $set: { 'settings.team.reply_min': 30 } });
    esc = (await s.api('/admin-api/ai-quality?days=7', { jar: analyst.jar })).body.escalations.today[0];
    assert.deepEqual([esc.targetMin, esc.late], [30, false]);
    assert.deepEqual(d.teach.map((t) => t.kind), ['rollback'], 'self-tests are not in the feed');
    assert.equal(d.unanswered[0].question, 'Do you have size 44? call [phone]');
    assert.deepEqual(d.unanswered[0].types, ['clothing']);
    assert.equal(d.guardrails.byType[0].type, 'cap');

    // A person replying after the escalation: team took over.
    await db.insert(db.messages, { conversation_id: convs[1], direction: 'out', sender: 'human', text: 'Sorry', workspace_id: ws });
    const again = await s.api('/admin-api/ai-quality?days=7', { jar: analyst.jar });
    assert.equal(again.body.escalations.today[0].status, 'taken');

    const ex = await s.api('/admin-api/ai-quality/handoffs?days=7&reason=person', { jar: analyst.jar });
    assert.equal(ex.body.handoffs.length, 1);
    assert.equal(ex.body.handoffs[0].conversationId, convs[2]);
  } finally { await s.close(); }
});

test('conversation review: needs open_chats and a reason, logged, shows the trace, respects the shop saying no', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const c = await chat(db, ws, 1);
    const reply = await db.insert(db.aiReplies, { workspace_id: ws, shop_id: ws, conversation_id: c, kind: 'reply', outcome: 'sent', model: 'claude-haiku-5-5', cost: 0.1, cost_bdt: 0.08,
      steps: ['Customer asked the price', 'Found the panjabi'], sources: [{ type: 'catalog', label: 'Panjabi · ৳1,450', note: 'live' }], took_ms: 1800, version: 4 });
    await db.insert(db.messages, { conversation_id: c, direction: 'in', sender: 'customer', text: 'dam koto?', workspace_id: ws });
    await db.insert(db.messages, { conversation_id: c, direction: 'out', sender: 'ai', sent_by_ai: true, text: '৳1,450', ai_reply_id: reply.id, workspace_id: ws });
    const support = await s.as('support');
    const billing = await s.as('billing');
    const path = `/admin-api/ai-quality/conversations/${c}/open`;
    assert.equal((await s.api(path, { method: 'POST', jar: billing.jar, body: { reason: 'Weekly review' } })).status, 403);
    assert.equal((await s.api(path, { method: 'POST', jar: support.jar, body: { reason: 'curious' } })).status, 400);
    const r = await s.api(path, { method: 'POST', jar: support.jar, body: { reason: 'Support ticket', note: '#812' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.messages.length, 2);
    assert.equal(r.body.messages[1].who, 'ai');
    assert.equal(r.body.trace[0].sources[0].label, 'Panjabi · ৳1,450');
    assert.equal(r.body.trace[0].tookMs, 1800);
    const log = await db.chatAccess.findOne({ conversation_id: c }).lean();
    assert.equal(log.reason, 'Support ticket');
    assert.equal(log.note, '#812');
    assert.equal(await db.adminActions.countDocuments({ action: 'chat_opened' }), 1);

    await db.workspaces.updateOne({ _id: ws }, { $set: { 'settings.privacy': { staff_review: false } } });
    assert.equal((await s.api(path, { method: 'POST', jar: support.jar, body: { reason: 'Support ticket' } })).status, 403);
  } finally { await s.close(); }
});

test('media queue: unanswered voice notes and photos, stuck after 5 minutes, retry', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    await db.workspaces.updateOne({ _id: ws }, { $set: { ai_mode: 'auto' } });
    const ch = (await db.channels.findOne({ workspace_id: ws }).lean())._id;
    const c1 = (await db.insert(db.conversations, { workspace_id: ws, channel_id: ch, contact_id: 7001 })).id;
    const c2 = (await db.insert(db.conversations, { workspace_id: ws, channel_id: ch, contact_id: 7002 })).id;
    const c3 = (await db.insert(db.conversations, { workspace_id: ws, channel_id: ch, contact_id: 7003, ai_handoff: true })).id;
    const old = new Date(Date.now() - 12 * MIN);
    const stuck = await db.insert(db.messages, { conversation_id: c1, direction: 'in', workspace_id: ws, attachments: [{ type: 'audio', url: 'x', transcript_failed: true }], created_at: old });
    await db.insert(db.messages, { conversation_id: c2, direction: 'in', workspace_id: ws, attachments: [{ type: 'image', url: 'y' }] });
    await db.insert(db.messages, { conversation_id: c3, direction: 'in', workspace_id: ws, attachments: [{ type: 'image', url: 'z' }], created_at: old });
    const jobs = await mediaQueue(db);
    assert.deepEqual(jobs.map((j) => [j.type, j.state]).sort(), [['photo', 'waiting'], ['voice', 'failed']], 'handed-over chats are not jobs');

    const support = await s.as('support');
    const analyst = await s.as('analyst');
    const q = await s.api('/admin-api/ai-quality/queue', { jar: analyst.jar });
    assert.equal(q.body.voice.stuck, 1);
    assert.equal(q.body.photo.waiting, 1);
    assert.equal((await s.api(`/admin-api/ai-quality/queue/${stuck.id}/retry`, { method: 'POST', jar: analyst.jar })).status, 403);
    const r = await s.api(`/admin-api/ai-quality/queue/${stuck.id}/retry`, { method: 'POST', jar: support.jar });
    assert.equal(r.status, 200);
    assert.equal((await db.messages.findById(stuck.id).lean()).attachments[0].transcript_failed, undefined, 'tried again from scratch');

    // An answer after it takes it off the list.
    await db.insert(db.messages, { conversation_id: c1, direction: 'out', sender: 'ai', workspace_id: ws, text: 'ok' });
    assert.equal((await mediaQueue(db)).length, 1);
  } finally { await s.close(); }
});

test('fallback switch: founder only, logged, the provider follows it, automatic on and off', async () => {
  const s = await startAdmin();
  try {
    const { db } = s;
    const support = await s.as('support');
    const founder = await s.as('founder');
    assert.equal((await s.api('/admin-api/ai-quality/fallback', { method: 'POST', jar: support.jar, body: { on: true, reason: 'x' } })).status, 403);
    assert.equal((await s.api('/admin-api/ai-quality/fallback', { method: 'POST', jar: founder.jar, body: { on: true } })).status, 400, 'needs a reason');
    const on = await s.api('/admin-api/ai-quality/fallback', { method: 'POST', jar: founder.jar, body: { on: true, reason: 'timeouts' } });
    assert.equal(on.status, 200);
    assert.equal(on.body.on, true);
    const view = await s.api('/admin-api/ai-quality/fallback', { jar: support.jar });
    assert.equal(view.body.live, s.config.ai.fallbackModel);
    assert.equal(await db.adminActions.countDocuments({ action: 'ai_fallback_on' }), 1);

    // The provider follows the setting.
    const main = { name: 'claude', model: 'main', generateJson: async () => ({ data: 'main' }) };
    const backup = { name: 'claude', model: 'backup', generateJson: async () => ({ data: 'backup' }) };
    const p = withFallback(db, main, backup, { refreshMs: 0 });
    await new Promise((r) => setTimeout(r, 50));
    p.model; // triggers a refresh
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(p.model, 'backup');
    assert.equal((await p.generateJson({})).data, 'backup');
    await setFallback(db, { on: false });
    p.model;
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(p.model, 'main');

    // Automatic: 2 failed of 10 in the last 5 minutes turns it on; after 15 healthy minutes, off.
    for (let i = 0; i < 10; i++) await db.insert(db.aiReplies, { workspace_id: 1, kind: 'reply', outcome: i < 2 ? 'failed' : 'sent', model: 'm', cost: 0 });
    assert.equal(await autoFallback(db), 'on');
    assert.equal((await fallbackState(db)).auto, true);
    assert.equal(await autoFallback(db, new Date(Date.now() + 5 * MIN)), null, 'stays on for 15 minutes');
    assert.equal(await autoFallback(db, new Date(Date.now() + 40 * MIN)), 'off', 'no errors in the last 15 minutes');
    // A manual switch is never turned off automatically.
    await setFallback(db, { on: true, auto: false, since: new Date() });
    assert.equal(await autoFallback(db, new Date(Date.now() + 40 * MIN)), null);
  } finally { await s.close(); }
});
