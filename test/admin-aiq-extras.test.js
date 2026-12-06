import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin, call, SELLER_HOST } from './admin-helpers.js';
import { selfTestData, languageData, weekOf } from '../admin/server/routes/aiQualityExtras.js';

const DAY = 86_400_000;
let nextId = 8_900_000;
const id = () => { nextId += 1; return nextId; };
const put = (model, docs) => model.collection.insertMany(docs.map((d) => ({ _id: d._id ?? id(), created_at: new Date(), ...d })));

test('weekOf gives the Dhaka Monday', () => {
  // Sunday 2026-12-06 23:00 Dhaka is still the week of Monday 2026-11-30; Monday 00:30 Dhaka starts a new one.
  assert.equal(weekOf(new Date('2026-12-06T17:00:00Z')).toISOString(), '2026-11-29T18:00:00.000Z');
  assert.equal(weekOf(new Date('2026-12-06T18:30:00Z')).toISOString(), '2026-12-06T18:00:00.000Z');
});

test('AIQ-07, AIQ-08, AIQ-13 and SUP-02', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const now = new Date();
    const other = id();
    await put(db.workspaces, [{ _id: other, name: 'Private shop', settings: { privacy: { staff_review: false } } }]);

    // AIQ-07: the last self-test against the one before.
    await put(db.selfTestRuns, [
      { workspace_id: ws, status: 'done', tested: 10, passed: 10, finished_at: new Date(now - 8 * DAY), results: [] },
      { workspace_id: ws, status: 'done', tested: 10, passed: 6, finished_at: new Date(now - DAY), trigger: 'weekly',
        results: [{ question: 'Delivery to Sylhet? call 01712345678', expected: '120 taka', pass: false, newly_broken: true }, { question: 'COD?', expected: 'Yes', pass: true }] },
      { workspace_id: other, status: 'done', tested: 5, passed: 5, finished_at: new Date(now - DAY), results: [] },
    ]);
    const st = await selfTestData(db, { now });
    assert.equal(st.below.length, 1);
    assert.deepEqual([st.below[0].id, st.below[0].score, st.below[0].change], [ws, 60, -40]);
    assert.equal(st.below[0].failed.length, 1);
    assert.ok(!st.below[0].failed[0].question.includes('01712345678'), 'phone numbers are taken out');
    assert.deepEqual([st.testedThisWeek, st.average, st.dropped], [2, 80, 1]);

    // AIQ-08: language of each AI chat and how often it was handed over.
    const [c1, c2, c3] = [id(), id(), id()];
    // Inside this week (between Monday 00:00 Dhaka and now), so these chats never fall into last week's review sample.
    const thisWeek = new Date((+weekOf(now) + +now) / 2);
    await put(db.aiReplies, [
      { workspace_id: ws, conversation_id: c1, kind: 'reply', outcome: 'sent', language: 'bn', created_at: thisWeek },
      { workspace_id: ws, conversation_id: c1, kind: 'reply', outcome: 'sent', language: 'bn', created_at: thisWeek },
      { workspace_id: ws, conversation_id: c2, kind: 'reply', outcome: 'sent', language: 'banglish', created_at: thisWeek },
      { workspace_id: ws, conversation_id: c3, kind: 'reply', outcome: 'failed', language: 'en', created_at: thisWeek },
    ]);
    await put(db.handoffEvents, [{ shop_id: ws, conversation_id: c2, reason: 'asked for a person' }]);
    const lang = await languageData(db, { from: new Date(now - 7 * DAY), to: new Date() });
    const L = Object.fromEntries(lang.languages.map((l) => [l.key, l]));
    assert.deepEqual([lang.total, lang.chats], [3, 2]);
    assert.deepEqual([L.bn.share, L.bn.handoffRate, L.banglish.handoffRate, L.en.chats], [66.7, 0, 100, 0]);
    assert.equal(L.other, undefined, 'no unknown-language row when there are none');

    // AIQ-13: the sample comes from last week's AI chats, never from shops that said no to review.
    const lastWeek = new Date(+weekOf(now) - 2 * DAY);
    const mine = [id(), id(), id()];
    const theirs = id();
    await put(db.conversations, mine.map((c) => ({ _id: c, workspace_id: ws, contact_id: c, status: 'open' })));
    await put(db.aiReplies, [...mine.map((c) => ({ workspace_id: ws, conversation_id: c, kind: 'reply', outcome: 'sent', created_at: lastWeek })),
      { workspace_id: other, conversation_id: theirs, kind: 'reply', outcome: 'sent', created_at: lastWeek }]);
    const founder = await s.as('founder');
    const analyst = await s.as('analyst');
    const api = (path, { method = 'GET', body, jar = founder.jar } = {}) => s.api(`/admin-api${path}`, { method, ...(body ? { body } : {}), jar });
    const rv = (await api('/ai-quality/reviews', { jar: analyst.jar })).body;
    assert.deepEqual(rv.sample.map((x) => x.conversationId).sort(), [...mine].sort());
    assert.equal((await api('/ai-quality/reviews')).body.sample.length, 3, 'picked once a week');
    const [first, second] = rv.sample;
    assert.equal((await api(`/ai-quality/reviews/${first.id}`, { method: 'POST', body: { score: 'good' }, jar: analyst.jar })).status, 403);
    assert.equal((await api(`/ai-quality/reviews/${first.id}`, { method: 'POST', body: { score: 'good' } })).status, 400, 'open it first');
    for (const x of [first, second]) assert.equal((await api(`/ai-quality/conversations/${x.conversationId}/open`, { method: 'POST', body: { reason: 'Weekly review' } })).status, 200);
    assert.equal((await api(`/ai-quality/reviews/${first.id}`, { method: 'POST', body: { score: 'great' } })).status, 400);
    assert.equal((await api(`/ai-quality/reviews/${second.id}`, { method: 'POST', body: { score: 'wrong' } })).status, 400, 'say what was wrong');
    assert.equal((await api(`/ai-quality/reviews/${first.id}`, { method: 'POST', body: { score: 'good' } })).status, 200);
    assert.equal((await api(`/ai-quality/reviews/${second.id}`, { method: 'POST', body: { score: 'wrong', note: 'Gave the wrong delivery charge' } })).status, 200);
    const after = (await api('/ai-quality/reviews')).body;
    const h = after.history.at(-1);
    assert.deepEqual([h.sampled, h.scored, h.good, h.wrong, h.goodPct], [3, 2, 1, 1, 50]);
    assert.ok(await db.adminActions.exists({ action: 'ai_review_scored' }));
    assert.equal((await api('/ai-quality/extras?days=7', { jar: analyst.jar })).status, 200);

    // SUP-02: questions no help article answers are kept and grouped; staff plan a video from them.
    const login = await call(s.base, '/api/dash/auth/login', { host: SELLER_HOST, method: 'POST', body: { login: 'owner@shop.test', password: 'password123' } });
    const ask = (question) => call(s.base, '/api/dash/help/ask', { host: SELLER_HOST, method: 'POST', body: { question }, headers: { authorization: `Bearer ${login.body.token}` } });
    for (const q of ['Can I sell on TikTok?', 'can i sell on tiktok', 'how to connect courier']) assert.equal((await ask(q)).status, 200);
    await new Promise((r) => setTimeout(r, 100));
    const gaps = (await api('/support/gaps', { jar: analyst.jar })).body;
    assert.equal(gaps.gaps.length, 1);
    assert.deepEqual([gaps.gaps[0].count, gaps.gaps[0].shops, gaps.gaps[0].video], [2, 1, null]);
    const key = gaps.gaps[0].key;
    assert.equal((await api('/support/gaps/video', { method: 'POST', body: { keys: [key], title: 'Selling on TikTok' }, jar: analyst.jar })).status, 403);
    assert.equal((await api('/support/gaps/video', { method: 'POST', body: { keys: [key] } })).status, 400);
    const made = await api('/support/gaps/video', { method: 'POST', body: { keys: [key], title: 'Selling on TikTok' } });
    assert.equal(made.status, 201);
    assert.equal(made.body.asked, 2);
    const planned = (await api('/support/gaps')).body;
    assert.equal(planned.gaps[0].video.status, 'todo');
    assert.equal((await api(`/support/videos/${made.body._id}/done`, { method: 'POST' })).status, 200);
    assert.equal((await api('/support/gaps')).body.videos[0].status, 'done');
    assert.ok(await db.adminActions.exists({ action: 'help_video_made' }));
  } finally { await s.close(); }
});
