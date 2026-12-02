import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers.js';

test('db.transaction: all the writes land, or none do', async () => {
  const db = await freshDb();
  assert.equal(db.canTransact, true, 'tests run on a replica set, like production');
  const ws = (await db.insert(db.workspaces, { name: 'Shop' })).id;

  await db.transaction(async () => {
    await db.workspaces.updateOne({ _id: ws }, { $set: { name: 'Renamed' } });
    await db.insert(db.announcements, { kind: 'new', title: { en: 'A' }, body: {}, date: new Date() });
  });
  assert.equal((await db.workspaces.findById(ws).lean()).name, 'Renamed');
  assert.equal(await db.announcements.countDocuments(), 1);

  await assert.rejects(db.transaction(async () => {
    await db.workspaces.updateOne({ _id: ws }, { $set: { name: 'Half done' } });
    await db.insert(db.announcements, { kind: 'new', title: { en: 'B' }, body: {}, date: new Date() });
    throw new Error('step 3 failed');
  }), /step 3 failed/);
  assert.equal((await db.workspaces.findById(ws).lean()).name, 'Renamed', 'rolled back');
  assert.equal(await db.announcements.countDocuments(), 1, 'rolled back');
});
