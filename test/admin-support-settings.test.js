import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin, call, SELLER_HOST } from './admin-helpers.js';
import { flatPrice, inEffect, clearSettingCache, starterLimitReached, pricingNow } from '../src/dashboard/platformConfig.js';
import { wherePattern, recordError } from '../src/dashboard/support.js';
import { meter } from '../src/ai/metering.js';
import { requestTopup, approveTopup } from '../src/dashboard/credit.js';

const DAY = 86_400_000;

test('pricing helpers and error grouping', () => {
  const prices = { text: 1.5, voice: 3, photo: 2.5 };
  assert.equal(flatPrice(null, 'reply', 'text'), null, 'no prices: charge at cost');
  assert.equal(flatPrice(prices, 'reply', 'voice'), 3);
  assert.equal(flatPrice(prices, 'comment', null), 1.5, 'unknown type is a text reply');
  assert.equal(flatPrice(prices, 'voice', null), 0, 'transcribing is part of the voice reply price');
  assert.equal(flatPrice(prices, 'teach', 'text'), null, 'other AI work is charged at cost');
  const now = new Date('2026-12-01T00:00:00Z');
  const v = [{ n: 1, from: '2026-11-01' }, { n: 2, from: '2026-11-20' }, { n: 3, from: '2027-01-01' }];
  assert.equal(inEffect(v, now).n, 2, 'the newest started version, not the scheduled one');
  assert.equal(inEffect([], now), null);
  assert.equal(wherePattern('/api/dash/orders/1052/ship?x=1'), '/api/dash/orders/:id/ship');
  assert.equal(wherePattern('/api/dash/x/65a1b2c3d4e5f6a7b8c9d0e1'), '/api/dash/x/:id');
});

async function seller(s) {
  const r = await call(s.base, '/api/dash/auth/login', { host: SELLER_HOST, method: 'POST', body: { login: 'owner@shop.test', password: 'password123' } });
  assert.equal(r.status, 200, r.text);
  const token = r.body.token;
  return (path, body) => call(s.base, `/api/dash${path}`, { host: SELLER_HOST, method: body ? 'POST' : 'GET', body, headers: { authorization: `Bearer ${token}` } });
}

test('SUP-01, SUP-03, SUP-04, SUP-05: help requests, setup calls and errors', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const dash = await seller(s);
    const api = (path, body, jar) => s.api(`/admin-api${path}`, { method: body ? 'POST' : 'GET', ...(body ? { body } : {}), jar });

    // Before going live, "call me" is a setup call (SUP-04).
    assert.equal((await dash('/help/callback', { phone: '01712345678', note: 'Stuck at the page step' })).status, 200);
    const setup = await db.setupRequests.findOne({ shop_id: ws }).lean();
    assert.equal(setup.source, 'seller');
    assert.equal(setup.notes[0].text, 'Stuck at the page step');
    assert.equal(await db.supportTickets.countDocuments(), 0);

    // An error the shop hit, then a help request from the help bot: the error is attached (SUP-05).
    await recordError(db, { err: { code: 'META_TOKEN', message: 'Token expired' }, req: { user: { workspace_id: ws, _id: 1 }, originalUrl: '/api/dash/settings/channels/77/check?x=1', method: 'POST' }, status: 502 });
    await recordError(db, { err: { message: 'boom' }, req: { user: { workspace_id: ws }, originalUrl: '/api/dash/settings/channels/78/check', method: 'POST' }, status: 500 });
    assert.equal((await dash('/help/ticket', { text: '' })).status, 400);
    const t1 = await dash('/help/ticket', { text: 'My page stopped replying', question: 'why no replies', path: '/inbox' });
    assert.equal(t1.status, 200, t1.text);
    assert.ok(t1.body.number > 1000);
    const again = await dash('/help/ticket', { text: 'Still not working' });
    assert.deepEqual([again.body.number, again.body.added], [t1.body.number, true], 'a second message goes to the open ticket');
    const ticket = await db.supportTickets.findOne({ number: t1.body.number }).lean();
    assert.equal(ticket.messages.length, 2);
    assert.equal(ticket.error_ids.length, 2);

    // After going live, "call me" is a ticket.
    await db.workspaces.updateOne({ _id: ws }, { $set: { went_live_at: new Date() } });
    await db.supportTickets.updateOne({ _id: ticket._id }, { $set: { created_at: new Date(Date.now() - 2 * 3_600_000), last_activity_at: new Date(Date.now() - 2 * 3_600_000), 'messages.1.at': new Date(Date.now() - 2 * 3_600_000) } });

    const founder = await s.as('founder');
    const support = await s.as('support');
    const analyst = await s.as('analyst');
    let list = await api('/support/tickets', null, support.jar);
    assert.equal(list.status, 200);
    assert.equal(list.body.kpis.open, 1);
    assert.equal(list.body.kpis.waitingOver1h, 1);
    assert.equal(list.body.tickets[0].shopId, ws);
    assert.ok(list.body.tickets[0].waitingMin >= 119);
    assert.equal((await api('/support/tickets?q=%23' + t1.body.number, null, support.jar)).body.tickets.length, 1, 'search by number');

    const detail = await api(`/support/tickets/${ticket._id}`, null, support.jar);
    assert.equal(detail.body.errors.length, 2);
    assert.equal(detail.body.shop.id, ws);
    assert.equal((await api(`/support/tickets/${ticket._id}/reply`, { text: 'hi' }, analyst.jar)).status, 403, 'analysts read only');

    // A note is internal; a reply sets the first response, assigns the ticket and tells the seller.
    assert.equal((await api(`/support/tickets/${ticket._id}/reply`, { text: 'Token expired, ask to reconnect', note: true }, support.jar)).status, 200);
    assert.equal((await db.supportTickets.findById(ticket._id).lean()).first_response_at, null);
    const rep = await api(`/support/tickets/${ticket._id}/reply`, { text: 'Please reconnect your page in Settings › Channels.' }, support.jar);
    assert.equal(rep.status, 200);
    const after = await db.supportTickets.findById(ticket._id).lean();
    assert.ok(after.first_response_at);
    assert.equal(after.assignee_id, support.id);
    assert.ok(await db.notifications.exists({ workspace_id: ws, type: 'support' }), 'the seller hears about the reply');
    const mine = await dash('/help/tickets');
    assert.deepEqual(mine.body.tickets[0].messages.map((m) => m.from), ['seller', 'seller', 'staff'], 'notes never reach the seller');

    assert.equal((await api(`/support/tickets/${ticket._id}/assign`, { staffId: founder.id }, support.jar)).status, 200);
    assert.equal((await api('/support/tickets?view=mine', null, founder.jar)).body.tickets.length, 1);
    assert.equal((await api(`/support/tickets/${ticket._id}/solve`, {}, founder.jar)).status, 200);
    list = await api('/support/tickets?view=solved', null, founder.jar);
    assert.equal(list.body.tickets.length, 1);
    assert.equal(list.body.kpis.open, 0);
    assert.ok(list.body.kpis.resolveHours >= 2);
    assert.equal((await api(`/support/tickets/${ticket._id}/reopen`, {}, founder.jar)).status, 200);

    // Setup calls.
    const calls = await api('/support/setup', null, support.jar);
    assert.equal(calls.body.requests.length, 1);
    assert.equal(calls.body.requests[0].phone, '01712345678');
    assert.match(calls.body.requests[0].whatsapp, /^https:\/\/wa\.me\/8801712345678/);
    const sid = calls.body.requests[0].id;
    assert.equal((await api(`/support/setup/${sid}`, { status: 'nope' }, support.jar)).status, 400);
    assert.equal((await api(`/support/setup/${sid}`, { status: 'call_booked', bestTime: 'Tomorrow 4 PM', note: 'Wants help with the page', takeIt: true }, support.jar)).status, 200);
    const booked = await db.setupRequests.findById(sid).lean();
    assert.deepEqual([booked.status, booked.best_time, booked.owner_staff_id, booked.notes.length], ['call_booked', 'Tomorrow 4 PM', support.id, 2]);
    assert.equal((await api('/support/setup', null, support.jar)).body.counts.booked, 1);

    // Errors grouped by code and place.
    const errs = await api('/support/errors?days=7', null, analyst.jar);
    assert.equal(errs.status, 200);
    assert.equal(errs.body.total, 2);
    const meta = errs.body.groups.find((g) => g.code === 'META_TOKEN');
    assert.deepEqual([meta.where, meta.count, meta.shopsAffected], ['/api/dash/settings/channels/:id/check', 1, 1]);
    assert.ok(errs.body.groups.some((g) => g.code === 'SERVER_ERROR'));

    // SUP-03: the shop's support tab.
    const tab = await api(`/shops/${ws}/support`, null, analyst.jar);
    assert.equal(tab.body.tickets.length, 1);
    assert.equal(tab.body.setup.length, 1);
    assert.equal(tab.body.errors7d, 2);
    assert.ok(await db.adminActions.exists({ action: 'ticket_reply' }));
  } finally { await s.close(); }
});

test('UX-12: errors from the seller browser reach Errors sellers hit, grouped and filtered, without flooding', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const dash = await seller(s);
    const crash = { kind: 'crash', message: "Cannot read properties of undefined (reading 'name')", stack: 'TypeError: Cannot read...\n    at OrderDetail (/app/assets/OrderDetail-x.js:1:200)', path: '/app/orders/1052', component: '\n    at OrderDetail', release: '/app/assets/index-abc.js' };
    assert.equal((await dash('/client-errors', crash)).status, 204);
    assert.equal((await dash('/client-errors', { ...crash, path: '/app/orders/1060' })).status, 204);
    assert.equal((await dash('/client-errors', { kind: 'weird', message: 'x' })).status, 400);
    assert.equal((await dash('/client-errors', { kind: 'error', message: '  ' })).status, 400);
    assert.equal((await call(s.base, '/api/dash/client-errors', { host: SELLER_HOST, method: 'POST', body: crash })).status, 401, 'signed-in sellers only');
    const row = await db.errorReports.findOne({ code: 'BROWSER_CRASH' }).lean();
    assert.deepEqual([row.method, row.status, row.where, row.shop_id], ['BROWSER', 0, '/app/orders/:id', ws]);
    assert.ok(row.user_id, 'who hit it');
    assert.match(row.detail.stack, /OrderDetail/);
    await recordError(db, { err: { message: 'boom', code: 'SERVER_ERROR' }, req: { originalUrl: '/api/dash/orders', method: 'GET', user: { id: 5, workspace_id: ws } } });
    assert.equal((await db.errorReports.findOne({ code: 'SERVER_ERROR' }).lean()).user_id, 5, 'server errors keep who hit them too');

    // A loop in the browser can't flood the list: 30 per person per 10 minutes.
    for (let i = 0; i < 40; i += 1) await dash('/client-errors', { kind: 'rejection', message: `loop ${i}`, path: '/app' });
    assert.equal(await db.errorReports.countDocuments({ code: 'BROWSER_REJECTION' }), 28, '30 in total with the 2 crashes');

    const founder = await s.as('founder');
    const api = (path) => s.api(`/admin-api${path}`, { jar: founder.jar });
    const all = (await api('/support/errors?days=7')).body;
    assert.equal(all.browserCount, 30);
    const g = all.groups.find((x) => x.code === 'BROWSER_CRASH');
    assert.deepEqual([g.browser, g.count, g.where, g.release], [true, 2, '/app/orders/:id', '/app/assets/index-abc.js']);
    assert.match(g.stack, /OrderDetail/);
    const server = (await api('/support/errors?days=7&source=server')).body;
    assert.deepEqual(server.groups.map((x) => x.code), ['SERVER_ERROR']);
    assert.equal(server.groups[0].stack, '', 'no stack for server errors');
    const browser = (await api('/support/errors?days=7&source=browser')).body;
    assert.ok(browser.groups.every((x) => x.browser));
  } finally { await s.close(); }
});

test('ONB-12 / SUP-05: catalog imports show in Support, problems first, and on the shop page', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    await db.workspaces.updateOne({ _id: ws }, { $set: { name: 'Nokshi' } });
    const brand = (await db.insert(db.workspaces, { name: 'Nokshi Kids', brand_group: ws })).id;
    const old = new Date(Date.now() - 10 * DAY);
    await db.importJobs.collection.insertMany([
      { _id: 1, shop_id: ws, brand_id: ws, source: 'csv', source_name: 'products.csv', status: 'done', rows_total: 20, rows_imported: 20, rows_skipped: 0, error: null, failed_rows: [], created_at: new Date() },
      { _id: 2, shop_id: ws, brand_id: brand, source: 'google_sheet', source_name: 'https://docs.google.com/spreadsheets/d/x', status: 'partly_done', rows_total: 10, rows_imported: 8, rows_skipped: 2, error: null,
        failed_rows: [{ row: 4, reason: 'Price missing' }, { row: 9, reason: 'Duplicate SKU' }], created_at: new Date() },
      { _id: 3, shop_id: ws, brand_id: ws, source: 'csv', source_name: 'bad.csv', status: 'failed', rows_total: 0, rows_imported: 0, rows_skipped: 0, error: 'No name column', failed_rows: [], created_at: new Date() },
      { _id: 4, shop_id: ws, brand_id: ws, source: 'csv', source_name: 'old.csv', status: 'failed', rows_total: 0, rows_imported: 0, rows_skipped: 0, error: 'Empty file', failed_rows: [], created_at: old },
    ]);
    const analyst = await s.as('analyst');
    const api = (path) => s.api(`/admin-api${path}`, { jar: analyst.jar });

    const problems = (await api('/support/imports?days=7')).body;
    assert.deepEqual(problems.counts, { done: 1, partly: 1, failed: 1, rowsImported: 28 });
    assert.deepEqual(problems.imports.map((j) => j.id).sort(), [2, 3], 'problems only, last 7 days');
    const partly = problems.imports.find((j) => j.id === 2);
    assert.deepEqual([partly.shop, partly.brand, partly.source, partly.imported, partly.total], ['Nokshi', 'Nokshi Kids', 'google_sheet', 8, 10]);
    assert.deepEqual(partly.failedRows, [{ row: 4, reason: 'Price missing' }, { row: 9, reason: 'Duplicate SKU' }]);
    assert.equal(problems.imports.find((j) => j.id === 3).error, 'No name column');
    assert.equal((await api('/support/imports?days=7&show=all')).body.imports.length, 3);
    assert.equal((await api('/support/imports?days=30&show=all')).body.imports.length, 4);

    const tab = (await api(`/shops/${ws}/support`)).body;
    assert.equal(tab.imports.length, 4);
    assert.equal(tab.imports.find((j) => j.id === 1).brand, '', 'the main shop is not repeated as a brand');
  } finally { await s.close(); }
});

test('SHP-17: the seller cancel flow saves the choice, and revenue ignores it', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    await db.workspaces.updateOne({ _id: ws }, { $set: { plan: 'growth', went_live_at: new Date() } });
    const dash = await seller(s);
    assert.equal((await dash('/settings/plan/leave', { reason: 'bored', outcome: 'paused' })).status, 400);
    assert.equal((await dash('/settings/plan/leave', { reason: 'too_expensive', outcome: 'downgraded', plan: 'pro' })).status, 400, 'only a smaller plan');

    const call1 = await dash('/settings/plan/leave', { reason: 'ai_mistakes', outcome: 'call', note: 'It answered prices wrong' });
    assert.equal(call1.status, 200);
    const t = await db.supportTickets.findOne({ shop_id: ws, channel: 'cancel_flow' }).lean();
    assert.match(t.subject, /ai mistakes/);
    assert.equal(t.messages[0].text, 'It answered prices wrong');

    assert.equal((await dash('/settings/plan/leave', { reason: 'too_expensive', outcome: 'downgraded', plan: 'starter' })).status, 200);
    let ws1 = await db.workspaces.findById(ws).lean();
    assert.deepEqual([ws1.settings.plan_request.kind, ws1.settings.plan_request.plan, ws1.settings.plan_request.reason], ['downgraded', 'starter', 'too_expensive']);
    const plan = await dash('/settings/plan');
    assert.equal(plan.body.request.kind, 'downgraded');

    assert.equal((await dash('/settings/plan/leave', { reason: 'closing_shop', outcome: 'cancelled' })).status, 200);
    ws1 = await db.workspaces.findById(ws).lean();
    assert.equal(ws1.admin_state.churn.seller_reason, 'closing_shop');
    assert.equal(ws1.settings.plan_request.kind, 'cancelled');
    const rows = await db.subscriptions.find({ shop_id: ws }).sort({ _id: 1 }).lean();
    assert.deepEqual(rows.map((r) => [r.source, r.outcome]), [['seller', 'call'], ['seller', 'downgraded'], ['seller', 'cancelled']]);

    const founder = await s.as('founder');
    const billing = await s.as('billing');
    const api = (path, body, jar) => s.api(`/admin-api${path}`, { method: body ? 'POST' : 'GET', ...(body ? { body } : {}), jar });
    const rev = await api('/revenue', null, founder.jar);
    assert.equal(rev.status, 200, 'seller choices are not plan changes');
    const tab = await api(`/shops/${ws}/support`, null, founder.jar);
    assert.deepEqual(tab.body.leave.map((l) => l.outcome), ['cancelled', 'downgraded', 'call']);
    const reqs = await api('/billing/plan-requests', null, billing.jar);
    assert.equal(reqs.body.requests[0].request.kind, 'cancelled');
    assert.equal((await api(`/billing/plan-requests/${ws}/done`, {}, billing.jar)).status, 200);
    assert.equal((await db.workspaces.findById(ws).lean()).settings.plan_request, undefined);
    assert.equal((await api(`/billing/plan-requests/${ws}/done`, {}, billing.jar)).status, 404);
  } finally { await s.close(); }
});

test('ST-01, ST-02, ST-03: platform settings are Founder only, versioned, and used by the seller app', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    clearSettingCache();
    const founder = await s.as('founder');
    const support = await s.as('support');
    const api = (path, body, jar) => s.api(`/admin-api${path}`, { method: body ? 'POST' : 'GET', ...(body ? { body } : {}), jar });
    assert.equal((await api('/settings/platform', null, support.jar)).status, 403);
    assert.equal((await api('/settings/pricing', { prices: { text: 1, voice: 2, photo: 2 }, packs: [{ amount: 500 }] }, support.jar)).status, 403);

    // Real cost per reply: 2 text replies at ৳0.50, voice replies at ৳1 plus ৳0.20 to transcribe.
    const put = (docs) => db.aiReplies.collection.insertMany(docs.map((d, i) => ({ _id: 9_300_000 + Math.floor(Math.random() * 1e5) * 10 + i, workspace_id: ws, created_at: new Date(), outcome: 'sent', ...d })));
    await put([{ kind: 'reply', message_type: 'text', cost_bdt: 0.5 }, { kind: 'reply', message_type: 'text', cost_bdt: 0.5 }, { kind: 'reply', message_type: 'voice', cost_bdt: 1 }, { kind: 'voice', cost_bdt: 0.2 }]);
    let d = await api('/settings/platform', null, founder.jar);
    assert.equal(d.status, 200);
    assert.equal(d.body.pricing.current, null);
    assert.deepEqual([d.body.pricing.cost.text.cost, d.body.pricing.cost.voice.cost, d.body.pricing.cost.photo.cost], [0.5, 1.2, null]);

    assert.equal((await api('/settings/pricing', { prices: { text: 0, voice: 2, photo: 2 }, packs: [{ amount: 500 }] }, founder.jar)).status, 400);
    assert.equal((await api('/settings/pricing', { prices: { text: 1, voice: 2, photo: 2 }, packs: [{ amount: 50 }] }, founder.jar)).status, 400, 'below the top-up minimum');
    assert.equal((await api('/settings/pricing', { prices: { text: 1, voice: 2, photo: 2 }, packs: [{ amount: 500 }, { amount: 500 }] }, founder.jar)).status, 400);
    const saved = await api('/settings/pricing', { prices: { text: 1.5, voice: 1, photo: 2 }, packs: [{ amount: 1000, bonus_pct: 10 }, { amount: 500 }], note: 'Launch' }, founder.jar);
    assert.equal(saved.status, 201, saved.text);
    assert.deepEqual(saved.body.margin.text, { per: 1, pct: 67 });
    assert.deepEqual(saved.body.margin.voice, { per: -0.2, pct: -20 }, 'a price below cost shows as a loss');
    assert.deepEqual(saved.body.version.packs, [{ amount: 500, bonus_pct: 0 }, { amount: 1000, bonus_pct: 10 }]);
    // A scheduled version does not change today's prices.
    await api('/settings/pricing', { prices: { text: 9, voice: 9, photo: 9 }, packs: [{ amount: 500 }], from: new Date(Date.now() + 10 * DAY).toISOString() }, founder.jar);
    d = await api('/settings/platform', null, founder.jar);
    assert.equal(d.body.pricing.current.n, 1);
    assert.equal(d.body.pricing.versions.length, 2);
    assert.equal((await pricingNow(db)).prices.text, 1.5);

    // The seller sees the packs; a reply is charged the flat price; a pack top-up gets its bonus.
    const dash = await seller(s);
    const plan = await dash('/settings/plan');
    assert.deepEqual(plan.body.topup.amounts.map((a) => [a.amount, a.bonus_pct, a.replies]), [[500, 0, 333], [1000, 10, 733]]);
    const row = await meter(db, s.config, { workspaceId: ws, model: 'claude-haiku-5-5', usage: { input_tokens: 1000, output_tokens: 100 }, kind: 'reply', facts: { message_type: 'photo' } });
    assert.ok(row);
    const last = await db.aiReplies.findOne({ workspace_id: ws, model: 'claude-haiku-5-5' }).lean();
    assert.equal(last.cost, 2, 'photo reply price');
    assert.ok(last.cost_bdt < 1, 'the real cost is still recorded');
    const entry = await requestTopup(db, ws, { amount: 1000, method: 'bkash', trxId: 'BONUS1' });
    const before = (await db.workspaces.findById(ws).lean()).credit_balance ?? 0;
    await approveTopup(db, entry.id);
    assert.equal((await db.workspaces.findById(ws).lean()).credit_balance, before + 1100);
    assert.ok(await db.credit.exists({ workspace_id: ws, type: 'grant', ref: 'Top-up bonus 10%' }));

    // ST-02
    assert.equal((await api('/settings/models', { main: 'gpt-9', threshold: 5, windowMin: 5 }, founder.jar)).status, 400);
    assert.equal((await api('/settings/models', { main: 'claude-sonnet-5-5', fallback: 'claude-sonnet-5-5', threshold: 5, windowMin: 5 }, founder.jar)).status, 400, 'fallback must differ');
    assert.equal((await api('/settings/models', { main: 'claude-sonnet-5-5', fallback: 'off', cache: false, threshold: 8, windowMin: 10 }, founder.jar)).status, 200);
    d = await api('/settings/platform', null, founder.jar);
    assert.deepEqual([d.body.models.main, d.body.models.fallback, d.body.models.cache, d.body.models.threshold, d.body.models.windowMin], ['claude-sonnet-5-5', 'off', false, 8, 10]);

    // ST-03
    assert.equal((await api('/settings/starter', { amount: 99999 }, founder.jar)).status, 400);
    assert.equal((await api('/settings/starter', { amount: 75, trialDays: 14, maxPerPhone: 1 }, founder.jar)).status, 201);
    d = await api('/settings/platform', null, founder.jar);
    assert.deepEqual([d.body.starter.current.amount, d.body.starter.current.trial_days, d.body.starter.current.max_per_phone], [75, 14, 1]);
    // Anti-farming: the same owner phone already got free credit on another shop.
    const other = (await db.insert(db.workspaces, { name: 'Other shop' })).id;
    await db.users.updateOne({ workspace_id: ws, role: 'owner' }, { $set: { phone: '+880 1711-555666' } });
    await db.users.collection.insertOne({ _id: 9_400_001, workspace_id: other, role: 'owner', name: 'Same person', email: 'same@demo.test', phone: '01711555666', created_at: new Date() });
    assert.equal(await starterLimitReached(db, ws, 1), false);
    await db.credit.collection.insertOne({ _id: 9_400_002, workspace_id: other, type: 'trial', amount: 50, balance_after: 50, created_at: new Date() });
    assert.equal(await starterLimitReached(db, ws, 1), true);
    assert.equal(await starterLimitReached(db, ws, 2), false);
    assert.ok(await db.adminActions.exists({ action: 'pricing_changed' }));
    assert.ok(await db.adminActions.exists({ action: 'starter_credit_changed' }));
  } finally { clearSettingCache(); await s.close(); }
});
