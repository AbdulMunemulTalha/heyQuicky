import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { withModelSettings, setFallback } from '../src/ai/fallback.js';

const settle = () => new Promise((r) => setTimeout(r, 50));

test('ST-02: light tasks use the small model the admin console picks; everything else stays on the main model', async () => {
  const { db } = await setup();
  const make = ({ model }) => ({ name: 'fake', model, async generateJson() { return { data: { model }, usage: {} }; } });
  const provider = withModelSettings(db, { apiKey: 'test', model: 'claude-sonnet-5-5', fallbackModel: 'off' }, make, { refreshMs: 0 });

  // No small model picked: light tasks use the main model.
  await settle();
  assert.equal(provider.small.model, 'claude-sonnet-5-5');

  await db.platformSettings.updateOne({ _id: 'ai_models' }, { $set: { value: { main: '', small: 'claude-haiku-5-5', fallback: 'claude-opus-5-5', cache: true } } }, { upsert: true });
  provider.model; await settle();
  assert.equal(provider.model, 'claude-sonnet-5-5', 'replies stay on the main model');
  assert.equal(provider.small.model, 'claude-haiku-5-5');
  assert.deepEqual((await provider.small.generateJson({})).data, { model: 'claude-haiku-5-5' });

  // While the fallback switch is on, light tasks follow the main path to the backup model.
  await setFallback(db, { on: true });
  provider.model; await settle();
  assert.equal(provider.model, 'claude-opus-5-5');
  assert.equal(provider.small.model, 'claude-opus-5-5');
});
