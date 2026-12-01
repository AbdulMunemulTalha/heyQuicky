import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { remindComments, REMIND_TEXT } from '../src/dashboard/comments.js';

test('CMT-03: one reminder under the comment when the commenter hasn\'t replied to the private message in 2 hours', async () => {
  const { db, config: base, ws } = await setup();
  const config = { ...base, dryRun: false };
  const page = await db.channels.findOne({ workspace_id: ws, platform: 'messenger' }).lean();
  const on = (await db.insert(db.posts, { workspace_id: ws, channel_id: page._id, external_id: 'P_on', rules: { remind_once: true } })).id;
  const off = (await db.insert(db.posts, { workspace_id: ws, channel_id: page._id, external_id: 'P_off', rules: { remind_once: false } })).id;
  const now = new Date();
  const hoursAgo = (h) => new Date(now.getTime() - h * 3_600_000);
  const comment = async (ext, post, dmAt, recipient = '') => (await db.insert(db.comments, { workspace_id: ws, channel_id: page._id, post_id: post, external_id: ext, author_external_id: `a-${ext}`,
    status: 'replied', dm_sent: true, dm_at: dmAt, dm_recipient_id: recipient })).id;

  const silent = await comment('C_silent', on, hoursAgo(3), 'PSID_silent');
  const answered = await comment('C_answered', on, hoursAgo(3), 'PSID_answered');
  await comment('C_soon', on, hoursAgo(1), 'PSID_soon');
  await comment('C_off', off, hoursAgo(3), 'PSID_off');
  await comment('C_old', on, hoursAgo(72), 'PSID_old');
  // The one who answered wrote in the inbox after the private reply.
  const contact = (await db.insert(db.contacts, { workspace_id: ws, channel_id: page._id, external_id: 'PSID_answered' })).id;
  await db.insert(db.conversations, { workspace_id: ws, channel_id: page._id, contact_id: contact, last_inbound_at: hoursAgo(2) });

  const calls = [];
  const fetchImpl = async (url, init = {}) => { calls.push({ path: new URL(url).pathname, body: JSON.parse(init.body ?? '{}') }); return { ok: true, status: 200, json: async () => ({ id: 'r1' }) }; };
  assert.equal(await remindComments(db, config, { now, fetchImpl }), 1, 'only the silent one, on a post with the switch on');
  assert.equal(calls.length, 1);
  assert.match(calls[0].path, /\/C_silent\/comments$/);
  assert.equal(calls[0].body.message, REMIND_TEXT);
  assert.ok((await db.comments.findById(silent).lean()).reminded_at);
  assert.equal((await db.comments.findById(answered).lean()).remind_skipped, 'replied');

  assert.equal(await remindComments(db, config, { now, fetchImpl }), 0, 'never twice');
  assert.ok(!REMIND_TEXT.includes(String.fromCharCode(0x2014)), 'no long dash');
});
