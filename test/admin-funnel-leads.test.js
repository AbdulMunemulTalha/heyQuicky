import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { startAdmin } from './admin-helpers.js';
import { funnelData, stuckShops, weekOf } from '../admin/server/funnel.js';
import { hashedRow, matchSegment, syncAudience } from '../admin/server/segments.js';
import { runNudges, quiet } from '../admin/server/nudges.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const key = (n) => `lead-${String(n).padStart(16, 'y')}`;
let nextId = 7_000_000;
const id = () => { nextId += 1; return nextId; };
const put = (model, docs) => model.collection.insertMany(docs.map((d) => ({ _id: id(), created_at: new Date(), ...d })));
// 14:00 Dhaka: outside quiet hours.
const at14 = () => { const d = new Date(); d.setUTCHours(8, 0, 0, 0); return d; };

test('FN-01 to FN-03: steps from what shops did, cohorts, time between steps, stuck shops and their actions', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const now = new Date();
    // ws: signed up 10 days ago, connected a page after 30 min, added products, never tested: stuck 9 days.
    await db.workspaces.updateOne({ _id: ws }, { $set: { name: 'Stuck Shop', category: 'fashion', created_at: new Date(now - 10 * DAY) } });
    await db.users.updateOne({ workspace_id: ws, role: 'owner' }, { $set: { phone: '01711000222', name: 'Rina' } });
    await put(db.channels, [{ workspace_id: ws, platform: 'messenger', external_id: 'FNP', name: 'p', access_token: '', created_at: new Date(now - 10 * DAY + 30 * MIN) }]);
    await put(db.products, [{ workspace_id: ws, name: 'Kurti', created_at: new Date(now - 9 * DAY) }]);
    // A second shop went all the way in 3 days.
    const fast = (await db.insert(db.workspaces, { name: 'Fast Shop', created_at: new Date(now - 4 * DAY), went_live_at: new Date(now - 3 * DAY) })).id;
    await put(db.onboardingEvents, [{ shop_id: fast, step: 'business', created_at: new Date(now - 4 * DAY + 5 * MIN) }]);
    await put(db.channels, [{ workspace_id: fast, platform: 'messenger', external_id: 'FNF', name: 'f', access_token: '', created_at: new Date(now - 4 * DAY + 20 * MIN) }]);
    await put(db.products, [{ workspace_id: fast, name: 'Shirt', created_at: new Date(now - 4 * DAY + HOUR) }]);
    await put(db.aiReplies, [{ workspace_id: fast, shop_id: fast, kind: 'test', created_at: new Date(now - 4 * DAY + 2 * HOUR) }]);
    await put(db.orders, [{ workspace_id: fast, source: 'ai', status: 'pending', created_at: new Date(now - 2 * DAY) }]);
    await put(db.platformPayments, [{ shop_id: fast, gateway: 'bkash', purpose: 'topup', amount_bdt: 500, status: 'paid', created_at: new Date(now - DAY) }]);

    const f = await funnelData(db, { weeks: 4, now });
    assert.equal(f.signups, 2);
    assert.deepEqual(f.steps.map((x) => x.count), [2, 2, 2, 2, 1, 1, 1, 1], 'a shop that connected Meta counts as having answered the questions');
    assert.equal(f.steps[4].dropFromPrev, 50);
    const meta = f.timing.find((t) => t.key === 'questions>meta');
    assert.equal(meta.shops, 1, 'only shops with both times recorded');
    assert.ok(f.cohorts.length >= 1 && f.cohorts.every((c) => c.cells[0] === 100));
    assert.match(weekOf(new Date('2026-12-03T10:00:00Z')), /^2026-11-30$/, 'weeks start on Monday in Dhaka');

    const stuck = await stuckShops(db, { now });
    assert.deepEqual(stuck.map((x) => [x.shop, x.next, x.phone]), [['Stuck Shop', 'Practised in the simulator', '01711000222']]);
    assert.ok(stuck[0].hours >= 9 * 24 - 1);

    const support = await s.as('support');
    const analyst = await s.as('analyst');
    const api = (path, body, jar = support.jar) => s.api(`/admin-api${path}`, { method: body ? 'POST' : 'GET', ...(body ? { body } : {}), jar });
    const page = await api('/funnel?weeks=4', null, analyst.jar);
    assert.equal(page.status, 200);
    assert.equal(page.body.stuck.length, 1);
    assert.equal((await api(`/funnel/shops/${ws}/call`, { outcome: 'interested' }, analyst.jar)).status, 403, 'analysts read only');
    assert.equal((await api(`/funnel/shops/${ws}/call`, { outcome: 'maybe' })).status, 400);
    assert.equal((await api(`/funnel/shops/${ws}/call`, { outcome: 'no_answer', note: 'rang twice' })).status, 200);
    assert.ok(await db.adminNotes.exists({ shop_id: ws, text: /No answer/ }), 'no lead: kept as a staff note');
    const offer = await api(`/funnel/shops/${ws}/offer-help`, { step: 'Practised in the simulator' });
    assert.equal(offer.status, 200);
    assert.match(offer.body.whatsapp, /^https:\/\/wa\.me\/8801711000222\?text=/);
    assert.equal(await db.setupRequests.countDocuments({ shop_id: ws, status: 'new' }), 1);
    await api(`/funnel/shops/${ws}/offer-help`, {});
    assert.equal(await db.setupRequests.countDocuments({ shop_id: ws }), 1, 'one open request per shop');
    const take = await api('/funnel/assign-all', { shopIds: [ws, fast] });
    assert.equal(take.body.assigned, 2);
    assert.equal((await db.workspaces.findById(ws).lean()).admin_state.owner_id, support.id);
    assert.equal((await api('/funnel?weeks=4', null, analyst.jar)).body.stuck[0].setupRequest, 'new');
  } finally { await s.close(); }
});

test('LD-11 to LD-14: owner, call outcomes with call backs, notes, tags, lost, merge and setup link', async () => {
  const s = await startAdmin();
  try {
    const { db } = s;
    const now = Date.now();
    await db.leads.create([
      { _id: key(1), name: 'Sumaiya', business_name: "Sumi's Closet", phone: '01711234567', email: 'sumi@shop.test', stage: 'signed_up', created_at: new Date(now - 3 * DAY) },
      { _id: key(2), name: 'Sumaiya again', phone: '01711234567', stage: 'page_connected', tags: ['eid'], created_at: new Date(now - 5 * DAY) },
      { _id: key(3), name: 'Other Sumaiya', email: 'sumi@shop.test', stage: 'captured', created_at: new Date(now - DAY) },
    ]);
    await db.insert(db.leadActivities, { lead_id: key(1), type: 'field_captured', meta: { field: 'name' } });
    const support = await s.as('support');
    const analyst = await s.as('analyst');
    const api = (path, body, jar = support.jar) => s.api(`/admin-api${path}`, { method: body ? 'POST' : 'GET', ...(body ? { body } : {}), jar });

    assert.equal((await api(`/leads/${key(1)}/assign`, { staffId: support.id })).body.owner.id, support.id);
    assert.equal((await api(`/leads/${key(1)}/assign`, { staffId: 99999 })).status, 400);
    assert.equal((await api(`/leads/${key(1)}/call`, { outcome: 'call_back' })).status, 400, 'call back needs a time');
    const cb = new Date(now + 2 * HOUR).toISOString();
    assert.equal((await api(`/leads/${key(1)}/call`, { outcome: 'call_back', callbackAt: cb, note: 'after Asr' })).status, 200);
    assert.equal((await api(`/leads/${key(1)}/note`, { text: 'Price objection, wants a demo' })).status, 200);
    assert.equal((await api(`/leads/${key(1)}/tags`, { tags: ['Hot', 'needs help connecting'] })).body.tags.join(','), 'hot,needs help connecting');
    assert.equal((await api(`/leads/${key(1)}/tags`, { tags: ['<script>'] })).status, 400);
    assert.equal((await api(`/leads/${key(1)}/note`, { text: 'x' }, analyst.jar)).status, 403);

    const list = await api('/leads?callbacks=due&owner=me');
    assert.deepEqual(list.body.leads.map((l) => [l.id, l.lastCall.label]), [[key(1), 'Call back']]);
    assert.equal((await api('/leads?tag=hot')).body.leads.length, 1);
    const tags = await api('/lead-tags', null, analyst.jar);
    assert.ok(tags.body.tags.some((t) => t.tag === 'hot'));
    const d = (await api(`/leads/${key(1)}`, null, analyst.jar)).body;
    assert.equal(d.notes[0].text, 'Price objection, wants a demo');
    assert.equal(d.calls[0].note, 'after Asr');
    assert.ok(d.nextCallback);
    assert.deepEqual(d.duplicates.map((x) => x.id).sort(), [key(2), key(3)]);

    // Not the same person: no longer offered. Merge: the older id stays, the furthest stage and tags carry over.
    await api(`/leads/${key(1)}/not-duplicate`, { other: key(3) });
    assert.deepEqual((await api(`/leads/${key(1)}`)).body.duplicates.map((x) => x.id), [key(2)]);
    const m = await api(`/leads/${key(1)}/merge`, { other: key(2) });
    assert.equal(m.body.id, key(2), 'the older lead keeps its id');
    assert.equal(m.body.stage, 'page_connected');
    const kept = await db.leads.findById(key(2)).lean();
    assert.ok(kept.tags.includes('hot') && kept.tags.includes('eid'));
    assert.equal(await db.leads.exists({ _id: key(1) }), null);
    assert.ok(await db.leadActivities.exists({ lead_id: key(2), type: 'note' }), 'history moved over');
    assert.ok(await db.adminActions.exists({ action: 'lead_merged' }));

    const link = await api(`/leads/${key(2)}/setup-link`, {});
    assert.equal(link.status, 200);
    assert.match(link.body.link, new RegExp(`/\\?lead=${key(2)}$`));
    assert.match(link.body.whatsapp, /wa\.me\/8801711234567/);

    assert.equal((await api(`/leads/${key(3)}/lost`, { reason: 'Because' })).status, 400);
    assert.equal((await api(`/leads/${key(3)}/lost`, { reason: 'Too expensive' })).body.stage, 'lost');
    assert.equal((await db.leads.findById(key(3)).lean()).lost_reason, 'Too expensive');
  } finally { await s.close(); }
});

test('LD-15 and LD-16: segments, CSV export and hashed Meta audiences', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const now = Date.now();
    await db.leads.create([
      { _id: key(11), name: 'A', phone: '01711000001', email: 'A@Shop.test', stage: 'signed_up', stage_changed_at: new Date(now - 5 * DAY), first_attribution: { utm_source: 'facebook', utm_medium: 'paid', utm_campaign: 'eid' }, shop_id: ws },
      { _id: key(12), name: 'B', phone: '01711000002', stage: 'signed_up', stage_changed_at: new Date(now - DAY) },
      { _id: key(13), name: 'C', stage: 'signed_up', stage_changed_at: new Date(now - 6 * DAY) },
      { _id: key(14), name: 'D', phone: '01711000004', stage: 'signed_up', stage_changed_at: new Date(now - 9 * DAY), do_not_contact: true },
      { _id: key(15), name: 'E', phone: '01711000005', stage: 'signed_up', stage_changed_at: new Date(now - 9 * DAY), marketing_consent: false },
    ]);
    const conds = [{ field: 'stage', op: 'is', value: 'signed_up' }, { field: 'days_in_stage', op: 'gt', value: 3 }, { field: 'has_phone', op: 'is', value: true }];
    assert.deepEqual((await matchSegment(db, conds)).map((l) => l._id), [key(11)], 'opted-out and no-consent leads never match');
    assert.equal((await matchSegment(db, [{ field: 'last_paid_days', op: 'gt', value: 30 }])).length, 3, 'never paid counts as long ago');

    const founder = await s.as('founder');
    const analyst = await s.as('analyst');
    const support = await s.as('support');
    const api = (path, body, jar = founder.jar, method) => s.api(`/admin-api${path}`, { method: method ?? (body ? 'POST' : 'GET'), ...(body ? { body } : {}), jar });
    assert.equal((await api('/lead-segments/preview', { conditions: [{ field: 'stage', op: 'gt', value: 'x' }] })).status, 400);
    assert.equal((await api('/lead-segments/preview', { conditions: conds }, analyst.jar)).body.count, 1);
    const seg = await api('/lead-segments', { name: 'Stuck after sign-up', conditions: conds }, support.jar);
    assert.equal(seg.status, 200);
    const list = await api('/lead-segments', null, analyst.jar);
    assert.equal(list.body.segments[0].count, 1);
    assert.equal(list.body.metaReady, false);

    const csv = await api(`/lead-segments/${seg.body.id}/export.csv`, null, analyst.jar);
    assert.equal(csv.status, 200, 'analysts may export (read)');
    assert.match(csv.text, /01711000001/);
    assert.doesNotMatch(csv.text, /01711000004/);
    assert.equal((await api(`/lead-segments/${seg.body.id}/export.csv`, null, support.jar)).status, 403);
    assert.ok(await db.adminActions.exists({ action: 'export', target_type: 'lead_segment' }));

    // Hashing: 8801... digits and lowercase email, SHA-256.
    const sha = (x) => createHash('sha256').update(x).digest('hex');
    assert.deepEqual(hashedRow({ phone: '+8801711000001', email: ' A@Shop.test ' }), [sha('8801711000001'), sha('a@shop.test')]);

    // Without a token the audience is saved with the reason; with one, only hashes go to Meta.
    assert.equal((await api(`/lead-segments/${seg.body.id}/audience`, { adAccount: 'act_123', name: 'HQ stuck' }, analyst.jar)).status, 403);
    assert.equal((await api(`/lead-segments/${seg.body.id}/audience`, { adAccount: '123' })).status, 400);
    const noToken = await api(`/lead-segments/${seg.body.id}/audience`, { adAccount: 'act_123', name: 'HQ stuck', daily: true });
    assert.match(noToken.body.audience.error, /META_ADS_TOKEN/);
    const calls = [];
    const fetchImpl = async (url, opts) => {
      calls.push({ url: String(url), body: opts?.body ? JSON.parse(opts.body) : null });
      if (String(url).endsWith('/customaudiences')) return { ok: true, json: async () => ({ id: 'AUD1' }) };
      if (String(url).includes('/usersreplace')) return { ok: true, json: async () => ({ num_received: 1, num_invalid_entries: 0 }) };
      return { ok: true, json: async () => ({ approximate_count_lower_bound: 1 }) };
    };
    const segDoc = await db.leadSegments.findById(seg.body.id).lean();
    const out = await syncAudience(db, segDoc, { token: 'tok', fetchImpl });
    assert.equal(out.id, 'AUD1');
    assert.equal(out.sent, 1);
    assert.equal(out.matchRate, 100);
    const sent = JSON.stringify(calls.map((c) => c.body));
    assert.doesNotMatch(sent, /01711000001|a@shop\.test/i, 'no raw phone or email');
    assert.match(sent, new RegExp(sha('8801711000001')));
  } finally { await s.close(); }
});

test('LD-17: nudges follow the steps, respect quiet hours, consent and stage, and count results', async () => {
  const s = await startAdmin();
  try {
    const { db, adapters } = s;
    const now = at14();
    await db.leads.create([
      { _id: key(21), name: 'Nila', business_name: 'Nila Crafts', email: 'nila@shop.test', stage: 'signed_up', stage_changed_at: new Date(now - 30 * HOUR) },
      { _id: key(22), name: 'No consent', email: 'nc@shop.test', stage: 'signed_up', stage_changed_at: new Date(now - 30 * HOUR), marketing_consent: false },
      { _id: key(23), name: 'Too new', email: 'new@shop.test', stage: 'signed_up', stage_changed_at: new Date(now - 2 * HOUR) },
    ]);
    const founder = await s.as('founder');
    const support = await s.as('support');
    const api = (path, body, jar = founder.jar, method) => s.api(`/admin-api${path}`, { method: method ?? (body ? 'POST' : 'GET'), ...(body ? { body } : {}), jar });
    const steps = [{ delay_h: 24, channel: 'email', subject: 'Finish {shop}', message: 'Hi {name}, continue here: {link}' }, { delay_h: 24, channel: 'call', message: '' }];
    assert.equal((await api('/lead-automations', { name: 'Connect your page', stage: 'signed_up', steps }, support.jar)).status, 403);
    assert.equal((await api('/lead-automations', { name: 'Bad', stage: 'signed_up', steps: [{ delay_h: 1, channel: 'pigeon', message: 'x' }] })).status, 400);
    const a = await api('/lead-automations', { name: 'Connect your page', stage: 'signed_up', steps });
    assert.equal(a.body.on, false, 'new nudges start off');
    assert.equal((await runNudges(db, { email: adapters.email, now })).sent, 0);
    await api(`/lead-automations/${a.body.id}/toggle`, { on: true });

    assert.equal(quiet(new Date(now.getTime() + 9 * HOUR)), true, '23:00 Dhaka is quiet');
    assert.equal((await runNudges(db, { email: adapters.email, now: new Date(now.getTime() + 9 * HOUR) })).quiet, true);
    const before = adapters.email.sent.length;
    assert.equal((await runNudges(db, { email: adapters.email, publicUrl: 'https://app.test', now })).sent, 1);
    const mail = adapters.email.sent.slice(before);
    assert.deepEqual(mail.map((m) => m.to), ['nila@shop.test']);
    assert.match(mail[0].subject, /Finish Nila Crafts/);
    assert.match(mail[0].text, new RegExp(`https://app\\.test/\\?lead=${key(21)}`));
    assert.equal((await runNudges(db, { email: adapters.email, now: new Date(now.getTime() + HOUR) })).sent, 0, 'step 2 waits 24 hours');
    await runNudges(db, { email: adapters.email, now: new Date(now.getTime() + 25 * HOUR) });
    const lead = await db.leads.findById(key(21)).lean();
    assert.ok(lead.next_callback_at, 'the call step becomes a call back due');
    // The lead moves on: counted, and no more nudges.
    await db.insert(db.leadStageEvents, { lead_id: key(21), from_stage: 'signed_up', to_stage: 'page_connected', at: new Date(now.getTime() + 26 * HOUR) });
    const stats = (await api('/lead-automations')).body.automations[0].stats;
    assert.deepEqual([stats.leads, stats.sent, stats.steps, stats.movedOnPct], [2, 2, 3, 50], 'the newer lead got its first email by then too');
  } finally { await s.close(); }
});

test('LD-18: the monthly report with ad spend, sources, time in stage, lost reasons and staff', async () => {
  const s = await startAdmin();
  try {
    const { db } = s;
    const founder = await s.as('founder');
    const month = '2026-11';
    const t = (d, h = 0) => new Date(`2026-11-${String(d).padStart(2, '0')}T10:00:00+06:00`).getTime() + h * HOUR;
    await db.leads.create([
      { _id: key(31), name: 'P', stage: 'paid', first_attribution: { utm_source: 'facebook', utm_medium: 'paid', utm_campaign: 'eid', fbclid: 'x' }, owner_staff_id: founder.id, created_at: new Date(t(3)) },
      { _id: key(32), name: 'Q', stage: 'signed_up', first_attribution: { utm_source: 'facebook', utm_medium: 'paid', utm_campaign: 'eid', fbclid: 'y' }, created_at: new Date(t(4)) },
      { _id: key(33), name: 'R', stage: 'lost', lost_reason: 'Too expensive', created_at: new Date(t(5)) },
      { _id: key(34), name: 'Old', stage: 'paid', created_at: new Date('2026-10-20T10:00:00+06:00') },
    ]);
    await put(db.leadStageEvents, [
      { lead_id: key(31), from_stage: null, to_stage: 'captured', at: new Date(t(3)) },
      { lead_id: key(31), from_stage: 'captured', to_stage: 'signed_up', at: new Date(t(3, 2)) },
      { lead_id: key(31), from_stage: 'signed_up', to_stage: 'paid', at: new Date(t(3, 50)) },
    ]);
    await put(db.leadActivities, [{ lead_id: key(31), type: 'call', staff_id: founder.id, at: new Date(t(6)) }]);
    const api = (path, body) => s.api(`/admin-api${path}`, { method: body ? 'POST' : 'GET', ...(body ? { body } : {}), jar: founder.jar });
    assert.equal((await api('/ad-spend', { month, campaign: 'eid', amount: 2000 })).status, 200);
    assert.equal((await api('/ad-spend', { month: 'Nov', campaign: 'eid', amount: 1 })).status, 400);
    const r = (await api(`/lead-report?month=${month}`)).body;
    assert.deepEqual([r.kpis.newLeads, r.kpis.paid, r.kpis.leadToPaid, r.kpis.spend, r.kpis.costPerLead, r.kpis.costPerPaid], [3, 1, 33.3, 2000, 667, 2000]);
    const eid = r.bySource.find((x) => x.campaign === 'eid');
    assert.deepEqual([eid.source, eid.leads, eid.paid, eid.costPerLead, eid.costPerPaid], ['meta_ad', 2, 1, 1000, 2000]);
    assert.deepEqual(r.timeInStage.find((x) => x.stage === 'signed_up'), { stage: 'signed_up', medianH: 48, leads: 1 });
    assert.deepEqual(r.lost, [{ reason: 'Too expensive', n: 1 }]);
    assert.deepEqual(r.perStaff.map((x) => [x.leads, x.calls, x.paid]), [[1, 1, 1]]);
  } finally { await s.close(); }
});
