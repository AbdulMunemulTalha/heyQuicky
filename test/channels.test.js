import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { createApp } from '../src/app.js';
import { createAdapters } from '../src/adapters/index.js';
import { channelNumber, removeStaleWhatsapp } from '../src/dashboard/channels.js';

const json = (status, body) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });

async function chat(db, ws, channelId, ext) {
  const contact = (await db.insert(db.contacts, { workspace_id: ws, channel_id: channelId, external_id: ext })).id;
  const conv = (await db.insert(db.conversations, { workspace_id: ws, channel_id: channelId, contact_id: contact })).id;
  await db.insert(db.messages, { conversation_id: conv, direction: 'in', text: 'hi' });
  return conv;
}

test('the number of a WhatsApp entry is read from the field or its name', () => {
  assert.equal(channelNumber({ display_number: '+880 1647-477967' }), '1647477967');
  assert.equal(channelNumber({ name: 'Wofobe · +880 1647-477967' }), '1647477967');
  assert.equal(channelNumber({ name: 'WhatsApp' }), '');
});

test('reconnecting a number removes its old empty entry, but keeps one that has chats', async () => {
  const { db, config, ws } = await setup();
  const old = (await db.insert(db.channels, { workspace_id: ws, platform: 'whatsapp', external_id: 'OLD1', name: 'Wofobe · +880 1647-477967', access_token: 't', needs_reconnect: true })).id;
  const withChats = (await db.insert(db.channels, { workspace_id: ws, platform: 'whatsapp', external_id: 'OLD2', name: 'Wofobe · +880 1647-477967', access_token: 't' })).id;
  await chat(db, ws, withChats, 'c1');
  const other = (await db.insert(db.channels, { workspace_id: ws, platform: 'whatsapp', external_id: 'OTHER', name: 'Shop · +880 1700-000000', access_token: 't' })).id;
  const fresh = (await db.insert(db.channels, { workspace_id: ws, platform: 'whatsapp', external_id: 'NEW', name: 'Wofobe · +880 1647-477967', access_token: 't' })).id;

  const removed = await removeStaleWhatsapp(db, config, ws, fresh, '+880 1647-477967', { fetchImpl: async () => { throw new Error('no Meta calls'); } });
  assert.deepEqual(removed, [old]);
  assert.equal(await db.channels.countDocuments({ _id: { $in: [withChats, other, fresh] } }), 3, 'the one with chats, another number and the new one stay');
});

test('disconnect: owner only; chats, contacts and comments go, orders stay unlinked; Meta stops sending', async () => {
  const ctx = await setup();
  const { db, ws } = ctx;
  const page = await db.channels.findOne({ workspace_id: ws, platform: 'messenger' }).lean();
  const insta = await db.channels.findOne({ workspace_id: ws, platform: 'instagram' }).lean();
  const wa = await db.channels.findOne({ workspace_id: ws, platform: 'whatsapp' }).lean();
  await db.channels.updateOne({ _id: wa._id }, { $set: { waba_id: 'WABA1' } });
  await db.channels.updateOne({ _id: insta._id }, { $set: { page_id: 'PAGE1' } });
  const conv = await chat(db, ws, wa._id, 'wa1');
  const order = (await db.insert(db.orders, { workspace_id: ws, conversation_id: conv, number: 501, customer_name: 'Rupa', phone: '01712345678', address: 'Road 1', area: 'inside_dhaka', items: [], subtotal: 100, delivery_charge: 0, cod_amount: 100, total: 100 })).id;
  await db.insert(db.comments, { workspace_id: ws, channel_id: wa._id, external_id: 'cm1', post_id: 'p', text: 'x' }).catch(() => {});

  const calls = [];
  const fetchImpl = async (url, init = {}) => { calls.push(`${init.method ?? 'GET'} ${new URL(url).pathname.replace(/^\/v[\d.]+/, '')}`); return json(200, { success: true }); };
  const app = createApp(db, { ...ctx.config, dryRun: false }, { fetchImpl, adapters: createAdapters({ ADAPTERS: 'fake' }), clientDir: '/nonexistent' });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}/api/dash`;
  const call = async (path, { method = 'GET', token } = {}) => {
    const res = await fetch(`${base}${path}`, { method, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const login = async (email) => (await (await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: email, password: 'password123' }) })).json()).token;
  try {
    const mod = await login('nadia@shop.test');
    assert.equal((await call(`/settings/channels/${wa._id}`, { method: 'DELETE', token: mod })).status, 403);
    const owner = await login('owner@shop.test');
    const list = await call('/settings/channels', { token: owner });
    assert.equal(list.body.canDisconnect, true);
    assert.equal((await call('/settings/channels/99999', { method: 'DELETE', token: owner })).status, 404);

    const r = await call(`/settings/channels/${wa._id}`, { method: 'DELETE', token: owner });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.removed.meta, 'unsubscribed');
    assert.deepEqual(calls, ['DELETE /WABA1/subscribed_apps']);
    assert.equal(await db.channels.countDocuments({ _id: wa._id }), 0);
    assert.equal(await db.conversations.countDocuments({ _id: conv }), 0);
    assert.equal(await db.messages.countDocuments({ conversation_id: conv }), 0);
    assert.equal(await db.contacts.countDocuments({ channel_id: wa._id }), 0);
    assert.equal(await db.comments.countDocuments({ channel_id: wa._id }), 0);
    const kept = await db.orders.findById(order).lean();
    assert.deepEqual([Boolean(kept), kept.conversation_id], [true, null], 'the order stays, unlinked');
    const logged = await db.audit.findOne({ workspace_id: ws, where: 'Settings · Channels' }).lean();
    assert.match(logged.action, /^Disconnected /);

    // Messenger and Instagram share the Page's subscription: the Page is only unsubscribed with the last one.
    calls.length = 0;
    assert.equal((await call(`/settings/channels/${page._id}`, { method: 'DELETE', token: owner })).body.removed.meta, 'shared');
    assert.equal((await call(`/settings/channels/${insta._id}`, { method: 'DELETE', token: owner })).body.removed.meta, 'unsubscribed');
    assert.deepEqual(calls, ['DELETE /PAGE1/subscribed_apps']);
  } finally {
    await new Promise((r) => app.server.close(r));
  }
});
