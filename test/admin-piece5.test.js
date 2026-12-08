import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin, call, SELLER_HOST } from './admin-helpers.js';
import { runAlerts } from '../admin/server/alerts.js';
import { cleanAlertRules, loadAlertRules, saveAlertRules } from '../admin/server/alertRules.js';
import { runRetention } from '../admin/server/retention.js';
import { runLeadAlerts } from '../admin/server/leadAlerts.js';
import { markChurnedLeads, automationOffer } from '../admin/server/winback.js';
import { runNudges } from '../admin/server/nudges.js';
import { signupSources, demoUsage } from '../admin/server/routes/funnelExtras.js';

const DAY = 86_400_000;
const MIN = 60_000;
let nextId = 9_300_000;
const id = () => { nextId += 1; return nextId; };
const key = (n) => `piece5-lead-key-${String(n).padStart(4, '0')}`;
const team = () => { const sent = []; return { sent, configured: true, async send(text, delivery) { sent.push({ text, delivery }); return delivery === 'whatsapp' ? [] : ['slack']; } }; };

test('ST-04: alert rules are checked, saved and used', async () => {
  const s = await startAdmin();
  try {
    const { db } = s;
    assert.throws(() => cleanAlertRules({ delivery: 'slack', rules: { 'AL-02': { v: { fail_pct: 0 } } } }), /AL-02: Failed % must be a whole number from 1 to 100/);
    assert.throws(() => cleanAlertRules({ delivery: 'pigeon' }), /where alerts go/);
    const founder = await s.as('founder');
    const support = await s.as('support');
    const api = (path, opts = {}) => s.api(`/admin-api${path}`, { jar: founder.jar, ...opts });
    assert.equal((await api('/settings/alerts', { jar: support.jar })).status, 403);
    const got = (await api('/settings/alerts')).body;
    assert.equal(got.rules.length, 12);
    assert.equal(got.rules.find((r) => r.id === 'AL-02').now, '5% or more of AI replies failed in the last 10 min, with at least 20 replies');
    const rules = Object.fromEntries(got.rules.map((r) => [r.id, { on: r.on, urgency: r.urgency, v: Object.fromEntries(r.fields.map((f) => [f.key, f.value])) }]));
    rules['AL-02'].v = { fail_pct: 50, window_min: 10, min_replies: 4 };
    rules['AL-07'].urgency = 'digest';
    rules['AL-04'].on = false;
    assert.equal((await api('/settings/alerts', { method: 'PUT', body: { delivery: 'both', rules: { ...rules, 'AL-02': { ...rules['AL-02'], v: { fail_pct: 101 } } } } })).status, 400);
    assert.equal((await api('/settings/alerts', { method: 'PUT', body: { delivery: 'both', rules } })).status, 400, 'WhatsApp needs a number');
    const put = await api('/settings/alerts', { method: 'PUT', body: { delivery: 'both', waTo: '01711000111', rules } });
    assert.equal(put.status, 200);
    assert.deepEqual(put.body.changed, ['AL-02', 'AL-04', 'AL-07']);

    // AL-02 at 50% over at least 4 replies: 2 of 5 failed doesn't fire, 3 of 5 does.
    const now = new Date();
    const reply = (outcome) => ({ _id: id(), workspace_id: s.ws, kind: 'reply', outcome, created_at: new Date(now - MIN) });
    await db.aiReplies.collection.insertMany([reply('failed'), reply('failed'), reply('sent'), reply('sent'), reply('sent')]);
    const t = team();
    assert.equal((await runAlerts(db, { team: t, now })).filter((a) => a.rule === 'AL-02').length, 0);
    await db.aiReplies.updateOne({ outcome: 'sent' }, { $set: { outcome: 'failed' } });
    const fired = await runAlerts(db, { team: t, now });
    assert.equal(fired.filter((a) => a.rule === 'AL-02').length, 1);
    assert.equal(t.sent.at(-1).delivery, 'both');
    assert.match(t.sent.at(-1).text, /AL-02/);

    // AL-07 is digest now: it fires in the console but isn't sent; the morning summary lists it.
    for (let i = 0; i < 3; i++) await db.insert(db.platformPayments, { shop_id: s.ws, gateway: 'bkash', amount_bdt: 500, status: 'failed', purpose: 'topup', created_at: new Date(now - (i + 1) * MIN) });
    const before = t.sent.length;
    const f2 = await runAlerts(db, { team: t, now });
    const a7 = f2.find((a) => a.rule === 'AL-07');
    assert.ok(a7, 'fired');
    assert.equal(t.sent.length, before, 'held for the digest');
    assert.equal((await db.alerts.findById(a7.id).lean()).kind, 'digest');

    // A rule turned off never fires.
    await db.channels.collection.insertOne({ _id: id(), workspace_id: s.ws, platform: 'messenger', name: 'Broken page', external_id: 'bp1', needs_reconnect: true });
    assert.equal((await runAlerts(db, { team: t, now })).filter((a) => a.rule === 'AL-04').length, 0);
    assert.equal((await loadAlertRules(db)).rules['AL-04'].on, false);
  } finally { await s.close(); }
});

test('AB-08: retention deletes old chats, media and never-signed-up leads at night', async () => {
  const s = await startAdmin();
  try {
    const { db } = s;
    const founder = await s.as('founder');
    const api = (path, opts = {}) => s.api(`/admin-api${path}`, { jar: founder.jar, ...opts });
    const old = new Date(Date.now() - 200 * DAY);
    const mid = new Date(Date.now() - 60 * DAY);
    const conv = id();
    await db.messages.collection.insertMany([
      { _id: id(), conversation_id: conv, direction: 'in', text: 'old', attachments: [], created_at: old },
      { _id: id(), conversation_id: conv, direction: 'in', text: 'photo', attachments: [{ type: 'image', url: 'https://x.test/a.jpg' }], created_at: mid },
      { _id: id(), conversation_id: conv, direction: 'in', text: 'new', attachments: [{ type: 'audio', url: 'https://x.test/a.mp3' }], created_at: new Date() },
    ]);
    await db.leads.collection.insertMany([
      { _id: key(1), name: 'Gone', stage: 'captured', created_at: old },
      { _id: key(2), name: 'Opted out', stage: 'captured', do_not_contact: true, created_at: old },
      { _id: key(3), name: 'Signed up', stage: 'signed_up', user_id: 5, shop_id: s.ws, created_at: old },
    ]);
    assert.equal((await api('/settings/retention', { method: 'PUT', body: { messages_days: 30 } })).status, 400, 'messages need 90 days at least');
    assert.equal((await runRetention(db, { force: true })).off, true, 'nothing set: nothing deleted');
    const prev = await api('/settings/retention/preview', { method: 'POST', body: { messages_days: 180, media_days: 30, leads_days: 90 } });
    assert.deepEqual(prev.body.wouldDelete, { messages: 1, comments: 0, media: 1, leads: 1 });
    assert.equal((await api('/settings/retention', { method: 'PUT', body: { messages_days: 180, media_days: 30, leads_days: 90, note: 'Policy v3' } })).status, 200);
    const out = await runRetention(db, { force: true });
    assert.deepEqual(out, { messages: 1, comments: 0, media: 1, leads: 1 });
    assert.equal(await db.messages.countDocuments({ conversation_id: conv }), 2);
    assert.deepEqual((await db.messages.findOne({ text: 'photo' }).lean()).attachments, []);
    assert.equal((await db.messages.findOne({ text: 'new' }).lean()).attachments.length, 1);
    assert.deepEqual((await db.leads.find({ _id: { $in: [key(1), key(2), key(3)] } }).lean()).map((l) => l.name).sort(), ['Opted out', 'Signed up']);
    assert.equal(await runRetention(db, { now: new Date(Date.now() + 60_000) }), null, 'once a day');
    assert.ok(await db.adminActions.exists({ action: 'retention_run' }));
  } finally { await s.close(); }
});

test('ST-05: a new shop starts from its business-type template; set-up shops are not changed', async () => {
  const s = await startAdmin();
  try {
    const { db, base } = s;
    const founder = await s.as('founder');
    const api = (path, opts = {}) => s.api(`/admin-api${path}`, { jar: founder.jar, ...opts });
    assert.equal((await api('/settings/templates/cars', { method: 'PUT', body: {} })).status, 404);
    assert.equal((await api('/settings/templates/food', { method: 'PUT', body: { answers: [{ q: 'Cake order koto din age?', a: '' }] } })).status, 400);
    const put = await api('/settings/templates/food', { method: 'PUT', body: { answers: [{ q: 'Cake order koto din age dite hobe?', a: 'Kompokkhe 2 din age, apu.' }], rules: ['Never promise delivery the same day outside Dhaka'], modules: ['courier', 'catalog', 'payments'] } });
    assert.equal(put.status, 200);
    const list = (await api('/settings/templates')).body;
    assert.equal(list.types.find((t) => t.key === 'food').answers.length, 1);
    assert.deepEqual(list.types.find((t) => t.key === 'salon').modules, ['bookings', 'payments', 'growth', 'tickets', 'content'], 'unsaved types show the recommended modules');

    const signup = await call(base, '/api/auth/signup', { host: SELLER_HOST, method: 'POST', body: { businessName: 'Mishti Mukh', name: 'Rina', email: 'rina@cake.test', password: 'password123' } });
    assert.equal(signup.status, 201, signup.text);
    const headers = { authorization: `Bearer ${signup.body.token}` };
    assert.equal((await call(base, '/api/workspace', { host: SELLER_HOST, method: 'PATCH', headers, body: { category: 'food' } })).status, 200);
    const shopId = (await db.users.findOne({ email: 'rina@cake.test' }).lean()).workspace_id;
    const [k, r, w] = await Promise.all([db.knowledge.find({ workspace_id: shopId }).lean(), db.aiRules.find({ workspace_id: shopId }).lean(), db.workspaces.findById(shopId).lean()]);
    assert.deepEqual(k.map((x) => [x.title, x.source]), [['Cake order koto din age dite hobe?', 'template']]);
    assert.deepEqual(r.map((x) => [x.text, x.category]), [['Never promise delivery the same day outside Dhaka', 'safety']]);
    assert.equal(w.settings.modules.courier, true);
    assert.equal(w.settings.modules.growth, false);
    // Picking the type again doesn't add it twice.
    await call(base, '/api/workspace', { host: SELLER_HOST, method: 'PATCH', headers, body: { category: 'food' } });
    assert.equal(await db.knowledge.countDocuments({ workspace_id: shopId }), 1);
    assert.equal((await api('/settings/templates')).body.types.find((t) => t.key === 'food').shops, 1);

    // The seeded shop finished onboarding long ago: changing its type in settings brings no template.
    const login = await call(base, '/api/dash/auth/login', { host: SELLER_HOST, method: 'POST', body: { login: 'owner@shop.test', password: 'password123' } });
    await db.workspaces.updateOne({ _id: s.ws }, { $set: { onboarding_step: 'done' } });
    await call(base, '/api/workspace', { host: SELLER_HOST, method: 'PATCH', headers: { authorization: `Bearer ${login.body.token}` }, body: { category: 'food' } });
    assert.equal(await db.knowledge.countDocuments({ workspace_id: s.ws, source: 'template' }), 0);
  } finally { await s.close(); }
});

test('LD-19, LD-20, LD-21: win-back, new lead alerts and lost reasons', async () => {
  const s = await startAdmin();
  try {
    const { db } = s;
    const now = new Date();
    const founder = await s.as('founder');
    const support = await s.as('support');
    const analyst = await s.as('analyst');
    const api = (path, opts = {}) => s.api(`/admin-api${path}`, { jar: founder.jar, ...opts });

    // A shop that paid 60 days ago and stopped; its lead is still at Paid.
    await db.insert(db.platformPayments, { shop_id: s.ws, gateway: 'bkash', amount_bdt: 1500, status: 'paid', purpose: 'plan', created_at: new Date(now - 60 * DAY) });
    await db.leads.collection.insertOne({ _id: key(10), name: 'Owner', phone: '01711000000', email: 'owner@shop.test', stage: 'paid', shop_id: s.ws, workspace_id: s.ws, user_id: 1, marketing_consent: true, created_at: new Date(now - 90 * DAY) });
    const list = (await api('/leads/winback', { jar: analyst.jar })).body;
    assert.equal(list.rows.length, 1);
    assert.deepEqual([list.rows[0].shopId, list.rows[0].totalPaid, list.rows[0].daysSince, list.amount, list.rows[0].lead.id], [s.ws, 1500, 60, 300, key(10)]);
    assert.equal(await markChurnedLeads(db, now), 1);
    assert.equal((await db.leads.findById(key(10)).lean()).stage, 'churned');
    assert.equal(await markChurnedLeads(db, now), 0, 'once');

    assert.equal((await api('/leads/winback/amount', { method: 'PUT', body: { credit: 400 }, jar: support.jar })).status, 403);
    assert.equal((await api('/leads/winback/amount', { method: 'PUT', body: { credit: 400 } })).status, 200);
    const balance = (await db.workspaces.findById(s.ws).lean()).credit_balance ?? 0;
    assert.equal((await api(`/leads/winback/${s.ws}/offer`, { method: 'POST', body: {}, jar: analyst.jar })).status, 403);
    const given = await api(`/leads/winback/${s.ws}/offer`, { method: 'POST', body: {}, jar: support.jar });
    assert.equal(given.status, 201);
    assert.equal(given.body.balance, balance + 400);
    assert.equal((await api(`/leads/winback/${s.ws}/offer`, { method: 'POST', body: {} })).status, 409, 'one offer in 90 days');
    assert.ok(await db.leadActivities.exists({ lead_id: key(10), type: 'winback_offer' }));
    assert.deepEqual([(await api('/leads/winback')).body.rows[0].offer.amount, (await api('/leads/winback')).body.rows[0].canOffer], [400, false]);

    // A Churned-stage nudge with {offer} gives it once the email goes out (here the offer was given already, so no second credit).
    await db.insert(db.leadAutomations, { name: 'Win back', stage: 'churned', on: true, steps: [{ delay_h: 0, channel: 'email', subject: 'Come back', message: 'Hi {name}, here is {offer} of AI credit: {link}' }] });
    const mails = [];
    // A time after now that's outside the 10 PM to 9 AM Dhaka quiet hours.
    let at = new Date(Date.now() + MIN);
    while ((at.getUTCHours() + 6) % 24 < 9 || (at.getUTCHours() + 6) % 24 >= 22) at = new Date(at.getTime() + 3_600_000);
    await runNudges(db, { email: { send: async (m) => { mails.push(m); } }, now: at, offer: automationOffer(db) });
    assert.match(mails[0].text, /here is ৳400 of AI credit/);
    assert.equal((await db.workspaces.findById(s.ws).lean()).credit_balance, balance + 400);

    // LD-20: the first run only starts the clock; then each new lead goes to the channel.
    const t = team();
    assert.equal((await api('/lead-alerts', { method: 'PUT', body: { on: true, triggers: { new_lead: true, first_payment: true } }, jar: support.jar })).status, 403);
    assert.equal((await api('/lead-alerts', { method: 'PUT', body: { on: true, triggers: { new_lead: true, first_payment: true } } })).status, 200);
    assert.equal((await runLeadAlerts(db, { team: t, now: new Date(now - 1000) })).sent, 0);
    await db.leads.collection.insertOne({ _id: key(11), name: 'Nadia', business_name: 'Nadia Boutique', phone: '01811000000', stage: 'captured', first_attribution: { fbclid: 'x' }, created_at: now });
    await db.insert(db.leadStageEvents, { lead_id: key(11), from_stage: null, to_stage: 'captured', at: now });
    await db.insert(db.leadStageEvents, { lead_id: key(11), from_stage: 'captured', to_stage: 'page_connected', at: now });
    const r = await runLeadAlerts(db, { team: t, now: new Date(now.getTime() + 1000) });
    assert.deepEqual([r.sent, t.sent.length], [1, 1], 'page connected is not a chosen trigger');
    assert.equal(t.sent[0].text, 'HeyQuicky · New lead · Nadia · Nadia Boutique · 01811000000 · Meta ad');
    assert.equal((await runLeadAlerts(db, { team: t, now: new Date(now.getTime() + 2000) })).sent, 0, 'not twice');

    // LD-21
    assert.equal((await api(`/leads/${key(11)}/lost`, { method: 'POST', body: { reason: 'Other' } })).status, 400);
    assert.equal((await api(`/leads/${key(11)}/lost`, { method: 'POST', body: { reason: 'Using a competitor', note: 'Went with another inbox tool' } })).body.stage, 'lost');
    const detail = (await api(`/leads/${key(11)}`)).body;
    assert.deepEqual([detail.lostReason, detail.lostNote, detail.lostReasons.length], ['Using a competitor', 'Went with another inbox tool', 6]);
  } finally { await s.close(); }
});

test('FN-04 and FN-05: signup sources and demo shop use', async () => {
  const s = await startAdmin();
  try {
    const { db, base } = s;
    const now = new Date();
    const shop = async (n, { survey, attribution, live }) => {
      const sid = id();
      await db.workspaces.collection.insertOne({ _id: sid, name: `Shop ${n}`, brand_group: null, created_at: new Date(now - 5 * DAY), went_live_at: live ? new Date(now - DAY) : null, signup_survey: survey });
      await db.leads.collection.insertOne({ _id: key(100 + n), shop_id: sid, workspace_id: sid, stage: 'signed_up', first_attribution: attribution, survey, created_at: new Date(now - 5 * DAY) });
      return sid;
    };
    await shop(1, { survey: { messages_per_day: '200_1000' }, attribution: { fbclid: 'a', utm_campaign: 'eid' }, live: true });
    await shop(2, { survey: { messages_per_day: '200_1000' }, attribution: { fbclid: 'b', utm_campaign: 'eid' }, live: false });
    const demoShop = await shop(3, { survey: { messages_per_day: 'under_50' }, attribution: null, live: true });
    const x = await signupSources(db, { days: 30, now });
    assert.ok(x.total.signups >= 3);
    const meta = x.sources.find((r) => r.key === 'meta_ad');
    assert.deepEqual([meta.signups, meta.livePct], [2, 50]);
    assert.deepEqual(x.campaigns[0], { key: 'eid', signups: 2, live: 1, livePct: 50, paidPct: 0 });
    const mpd = x.questions.find((q) => q.key === 'messages_per_day');
    assert.deepEqual(mpd.answers.find((a) => a.key === '200_1000').livePct, 50);
    assert.deepEqual(mpd.answers.find((a) => a.key === 'under_50').livePct, 100);

    // FN-05: the public demo endpoint, then the numbers.
    const ev = (body) => call(base, '/api/demo-events', { host: SELLER_HOST, method: 'POST', body });
    assert.equal((await ev({ session: 'short', kind: 'start' })).status, 400);
    for (const [session, steps, finish] of [[key(103), 4, true], [key(200), 2, false], [key(201), 2, false]]) {
      assert.equal((await ev({ session, kind: 'start' })).status, 204);
      for (let i = 1; i <= steps; i++) await ev({ session, kind: 'step', step: i });
      if (finish) await ev({ session, kind: 'finish' });
    }
    const d = await demoUsage(db, { days: 30 });
    assert.deepEqual([d.tried, d.signedUp, d.signedUpPct, d.finishedPct, d.liveDemo, d.dropStep], [3, 1, 33.3, 33.3, 100, 2]);
    assert.ok(d.liveOthers < 100);
    assert.ok(demoShop);
    const founder = await s.as('analyst');
    assert.equal((await s.api('/admin-api/funnel/sources?days=90', { jar: founder.jar })).status, 200);
    assert.equal((await s.api('/admin-api/funnel/demo', { jar: founder.jar })).body.on, false);
  } finally { await s.close(); }
});
