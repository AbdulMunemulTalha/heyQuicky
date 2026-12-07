import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { parseQualityEvents, applyQualityEvent, checkWhatsAppQuality } from '../src/dashboard/waQuality.js';

const hook = (event, limit = 'TIER_1K') => ({ object: 'whatsapp_business_account', entry: [{ id: 'WABA1', changes: [
  { field: 'phone_number_quality_update', value: { display_phone_number: '8801712345678', event, current_limit: limit } },
  { field: 'messages', value: {} },
] }] });

test('AB-02: WhatsApp quality rating from the webhook and the background check', async () => {
  const { db, config: base, ws } = await setup();
  const config = { ...base, dryRun: false };
  await db.channels.deleteMany({ platform: 'whatsapp' });
  const id = (await db.insert(db.channels, { workspace_id: ws, platform: 'whatsapp', external_id: 'PNID1', name: 'Shop WA', access_token: 'tok',
    waba_id: 'WABA1', display_number: '+880 1712-345678' })).id;
  let rating = 'GREEN';
  const calls = [];
  const fetchImpl = async (url) => { calls.push(url); return { ok: true, status: 200, json: async () => ({ quality_rating: rating, messaging_limit_tier: 'TIER_1K' }) }; };

  assert.deepEqual(parseQualityEvents(hook('DOWNGRADE')), [{ wabaId: 'WABA1', number: '8801712345678', event: 'DOWNGRADE', tier: 'TIER_1K' }]);
  assert.deepEqual(parseQualityEvents({ object: 'page', entry: [] }), []);

  // A newly connected number is read on the first check.
  assert.equal(await checkWhatsAppQuality(db, config, { fetchImpl }), 1);
  assert.match(calls[0], /\/PNID1\?fields=quality_rating,messaging_limit_tier$/);
  let ch = await db.channels.findById(id).lean();
  assert.deepEqual([ch.wa_quality.rating, ch.wa_quality.tier], ['GREEN', 'TIER_1K']);
  assert.equal(await checkWhatsAppQuality(db, config, { fetchImpl }), 0, 'not again within 6 hours');

  // The webhook: the exact rating comes from Meta; the change is recorded for the admin console.
  rating = 'YELLOW';
  const r = await applyQualityEvent(db, config, parseQualityEvents(hook('FLAGGED', 'TIER_250'))[0], { fetchImpl });
  assert.equal(r.quality.rating, 'YELLOW');
  ch = await db.channels.findById(id).lean();
  assert.deepEqual([ch.wa_quality.rating, ch.wa_quality.event], ['YELLOW', 'FLAGGED']);
  await new Promise((done) => setTimeout(done, 50)); // the admin record is written in the background
  const ev = await db.connectionEvents.findOne({ channel_id: id, event: 'quality_changed' }).lean();
  assert.deepEqual([ev.status, ev.error_code], ['warning', 'quality_yellow']);

  // Meta unreachable: the event itself decides (FLAGGED = low).
  const down = async () => { throw new Error('offline'); };
  await applyQualityEvent(db, config, parseQualityEvents(hook('FLAGGED'))[0], { fetchImpl: down });
  assert.equal((await db.channels.findById(id).lean()).wa_quality.rating, 'RED');
  assert.deepEqual(await applyQualityEvent(db, config, { wabaId: 'OTHER', number: '1', event: 'FLAGGED' }, { fetchImpl }), { ignored: 'unknown number' });
});
