import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { setup } from './helpers.js';

test('serves the privacy policy, terms and data deletion pages Meta asks for', async () => {
  const ctx = await setup({ env: { OPERATOR_NAME: 'Quicky <BD>', SUPPORT_EMAIL: 'help@example.com' } });
  const { server } = createApp(ctx.db, ctx.config);
  await new Promise((resolve) => server.listen(0, resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    for (const path of ['/privacy', '/terms', '/data-deletion', '/support']) {
      const res = await fetch(`${base}${path}`);
      assert.equal(res.status, 200, path);
      assert.match(res.headers.get('content-type'), /text\/html/);
      const html = await res.text();
      assert.match(html, /mailto:help@example\.com/, path);
      assert.match(html, /Quicky &lt;BD&gt;/, `${path} escapes the operator name`);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('legal pages default to info@heyquicky.com', async () => {
  const ctx = await setup();
  const { server } = createApp(ctx.db, ctx.config);
  await new Promise((resolve) => server.listen(0, resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    for (const path of ['/privacy', '/terms', '/data-deletion', '/support']) {
      assert.match(await (await fetch(`${base}${path}`)).text(), /mailto:info@heyquicky\.com/, path);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('privacy and terms name the operator and match the Meta data-handling answers', async () => {
  const ctx = await setup();
  const { server } = createApp(ctx.db, ctx.config);
  await new Promise((resolve) => server.listen(0, resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const privacy = await (await fetch(`${base}/privacy`)).text();
    assert.match(privacy, /operated by PixHeads, Kunjochaya, East Nasirabad, Chattogram 4210, Bangladesh/);
    assert.match(privacy, /PixHeads is the data controller/);
    assert.match(privacy, /<h2 id="public-authorities">Requests from public authorities<\/h2>/);
    assert.match(privacy, /<a href="#public-authorities">the law requires it<\/a>/, 'the sharing section links to it');
    for (const p of ['Hostinger', 'Anthropic', 'OpenAI', 'Resend', 'SSLCommerz, bKash, Nagad', 'Pathao, Steadfast, RedX', 'Meta Platforms']) assert.ok(privacy.includes(p), p);
    assert.match(privacy, /not allowed to use it for its own purposes/);
    assert.match(privacy, /do not use data received\s+from Meta to train AI models/);
    assert.match(privacy, /We respond within 30 days/);

    const terms = await (await fetch(`${base}/terms`)).text();
    assert.match(terms, /agreement between PixHeads and the business/);
    assert.match(terms, /<a href="\/privacy">Privacy Policy<\/a>/);
    for (const href of ['https://developers.facebook.com/terms/', 'https://www.whatsapp.com/legal/business-terms', 'https://business.whatsapp.com/policy', 'https://www.facebook.com/policies_center/commerce']) assert.ok(terms.includes(`href="${href}"`), href);
    assert.match(terms, /obtain a customer's opt-in/);
    assert.match(terms, /fees you paid for Quicky in the 3 months/);
    assert.match(terms, /<h2>Refunds<\/h2>/);
    assert.match(terms, /at least 7 days before/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
