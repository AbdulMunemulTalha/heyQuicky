import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, inbound } from './helpers.js';
import { createApp } from '../src/app.js';
import { createAdapters } from '../src/adapters/index.js';
import { keepsFacts, replyFacts } from '../src/dashboard/util.js';

test('SR-08: the facts a rewrite must keep are its links and numbers, in any digits', () => {
  const saved = 'দাম ৳১,২০০, ডেলিভারি ৳70। অর্ডার: https://heyquicky.com/p/abc ফোন 01712345678';
  assert.deepEqual(replyFacts(saved), { links: ['https://heyquicky.com/p/abc'], numbers: ['1200', '70', '01712345678'] });
  assert.equal(keepsFacts(saved, 'Apu, price 1200 taka, delivery 70. Order: https://heyquicky.com/p/abc phone 01712345678').ok, true);
  assert.deepEqual(keepsFacts(saved, 'Apu, price 1100 taka, delivery 70. https://heyquicky.com/p/abc 01712345678').missing, ['1200']);
  assert.deepEqual(keepsFacts(saved, 'price 1200, delivery 70, phone 01712345678').missing, ['https://heyquicky.com/p/abc']);
});

test('Adapt with AI: a rewrite that keeps the facts is used; one that changes a price is not', async () => {
  const ctx = await setup();
  const replies = ['জি আপু, দাম ৳১,২০০ আর ডেলিভারি ৳70', 'জি আপু, দাম ৳১,১০০ আর ডেলিভারি ৳70'];
  let asked = '';
  const provider = { name: 'fake', model: 'claude-haiku-5-5', async generateJson(req) {
    asked = req.messages[0].content;
    return { data: { text: replies.shift() }, usage: { input_tokens: 50, output_tokens: 20 } };
  } };
  const app = createApp(ctx.db, ctx.config, { aiProvider: provider, adapters: createAdapters({ ADAPTERS: 'fake' }), clientDir: '/nonexistent' });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}/api/dash`;
  const call = async (path, { method = 'GET', body, token } = {}) => {
    const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const token = (await (await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: 'owner@shop.test', password: 'password123' }) })).json()).token;
  try {
    await app.inbox.ingestMessage(inbound({ contactExternalId: 'adapt-1', contactName: 'Sadia', text: 'apu dam koto?' }));
    const id = (await call('/inbox', { token })).body.items.find((c) => c.name === 'Sadia').id;
    const saved = 'Price ৳1,200. Delivery ৳70.';

    const good = await call(`/inbox/${id}/adapt`, { method: 'POST', token, body: { text: saved } });
    assert.equal(good.status, 200, JSON.stringify(good.body));
    assert.deepEqual([good.body.adapted, good.body.text], [true, 'জি আপু, দাম ৳১,২০০ আর ডেলিভারি ৳70']);
    assert.match(asked, /Customer: Sadia/);
    assert.match(asked, /apu dam koto\?/);
    assert.match(asked, /Saved reply:\nPrice ৳1,200\. Delivery ৳70\./);

    const bad = await call(`/inbox/${id}/adapt`, { method: 'POST', token, body: { text: saved } });
    assert.deepEqual([bad.body.adapted, bad.body.text, bad.body.missing], [false, saved, ['1200']], 'the saved reply goes back unchanged');

    assert.equal((await call(`/inbox/${id}/adapt`, { method: 'POST', token, body: { text: '  ' } })).status, 400);
  } finally {
    await new Promise((r) => app.server.close(r));
  }
});
