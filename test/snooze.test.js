import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { remindSnoozed } from '../src/dashboard/snooze.js';

test('a snoozed chat reminds the person who snoozed it once, when its time comes', async () => {
  const { db, ws, owner, mods } = await setup();
  const channel = await db.channels.findOne({ workspace_id: ws, platform: 'messenger' }).lean();
  const chat = async (name, set) => {
    const contact = (await db.insert(db.contacts, { workspace_id: ws, channel_id: channel._id, external_id: `c-${name}`, name })).id;
    const id = (await db.insert(db.conversations, { workspace_id: ws, channel_id: channel._id, contact_id: contact })).id;
    await db.conversations.updateOne({ _id: id }, { $set: set });
    return id;
  };
  const now = new Date();
  const past = new Date(now.getTime() - 60_000);
  const due = await chat('Sadia', { snooze_until: past, snooze_note: 'check if size 42 arrived', snoozed_by: mods[0], assigned_user_id: owner });
  const orphan = await chat('Rakib', { snooze_until: past, snoozed_by: null, assigned_user_id: owner });
  await chat('Later', { snooze_until: new Date(now.getTime() + 3_600_000), snoozed_by: mods[0] });
  await chat('Woke up', { snooze_until: null, snoozed_by: mods[0] });
  await chat('Long gone', { snooze_until: new Date(now.getTime() - 3 * 86_400_000), snoozed_by: mods[0] });

  const sent = [];
  const notify = async (n) => { sent.push(n); return [1]; };
  assert.equal(await remindSnoozed(db, notify, { now }), 2, 'only the two that are due now');
  const forSadia = sent.find((n) => n.link === `/inbox/${due}`);
  assert.deepEqual([forSadia.title, forSadia.body, forSadia.userIds, forSadia.event], ['Back from snooze: Sadia', 'check if size 42 arrived', [mods[0]], 'handoff']);
  assert.deepEqual(sent.find((n) => n.link === `/inbox/${orphan}`).userIds, [owner], 'nobody snoozed it: the assignee hears');

  assert.equal(await remindSnoozed(db, notify, { now }), 0, 'never twice');
  // Snoozing again starts a new reminder.
  await db.conversations.updateOne({ _id: due }, { $set: { snooze_until: past, snooze_reminded_at: null } });
  assert.equal(await remindSnoozed(db, notify, { now }), 1);
});
