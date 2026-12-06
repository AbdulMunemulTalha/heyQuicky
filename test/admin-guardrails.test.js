import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin } from './admin-helpers.js';

test('AIQ-06: made-up figures show in Guardrail blocks with the figure and the chat', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const now = new Date();
    await db.insert(db.aiReplies, { workspace_id: ws, shop_id: ws, conversation_id: 77, kind: 'reply', outcome: 'handed_off', guardrail_hit: true, guardrail_type: 'invented_price', guardrail_detail: '৳999', created_at: now });
    await db.insert(db.aiReplies, { workspace_id: ws, shop_id: ws, conversation_id: 78, kind: 'reply', outcome: 'blocked', guardrail_hit: true, guardrail_type: 'credit', created_at: now });
    const founder = await s.as('founder');
    const d = (await s.api('/admin-api/ai-quality?days=7', { jar: founder.jar })).body;
    assert.equal(d.guardrails.total, 2);
    assert.deepEqual(d.guardrails.byType.map((g) => g.type).sort(), ['credit', 'invented_price']);
    assert.equal(d.guardrails.invented.length, 1, 'only made-up figures in the list');
    assert.equal(d.guardrails.invented[0].claim, '৳999');
    assert.equal(d.guardrails.invented[0].conversationId, 77);
    assert.equal(d.guardrails.invented[0].shopId, ws);
  } finally { await s.close(); }
});
