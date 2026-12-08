import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin } from './admin-helpers.js';
import { teamChannel, waParam, fireAlert } from '../admin/server/alerts.js';
import { cleanAlertRules, loadAlertRules, waNumber } from '../admin/server/alertRules.js';

const WA = { ADMIN_ALERT_WA_PHONE_ID: '1098765', ADMIN_ALERT_WA_TOKEN: 'test-token', ADMIN_ALERT_WA_TEMPLATE: 'team_alert', META_GRAPH_VERSION: 'v23.0' };
// A stand-in for Meta and Slack that records each call; numbers in `refuse` get Meta's error.
function fakeFetch(refuse = []) {
  const calls = [];
  const fn = async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push({ url, auth: opts.headers.authorization, body });
    if (refuse.includes(body.to)) return { ok: false, status: 400, json: async () => ({ error: { message: 'Recipient phone number not in allowed list' } }) };
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.1' }] }) };
  };
  return { fn, calls };
}

test('ST-04 WhatsApp: numbers, the template message and where alerts go', async () => {
  assert.equal(waNumber('01711-000 111'), '8801711000111');
  assert.equal(waNumber('+880 1711 000111'), '8801711000111');
  assert.equal(waNumber('+44 7700 900123'), '447700900123');
  assert.equal(waNumber('12345'), null);
  assert.equal(waParam('HeyQuicky alert · AL-04\nShop A\n\n  https://x/alerts  '), 'HeyQuicky alert · AL-04 · Shop A · https://x/alerts');
  assert.equal(waParam('a'.repeat(2000)).length, 1000);

  assert.deepEqual(cleanAlertRules({ delivery: 'whatsapp', waTo: '01711000111\n+8801711000111, 01811000222' }).wa_to, ['8801711000111', '8801811000222'], 'cleaned and de-duplicated');
  assert.throws(() => cleanAlertRules({ delivery: 'whatsapp', waTo: '' }), /at least one WhatsApp number/);
  assert.throws(() => cleanAlertRules({ delivery: 'both', waTo: 'call me' }), /isn't a WhatsApp number/);
  assert.throws(() => cleanAlertRules({ delivery: 'whatsapp', waTo: Array.from({ length: 11 }, (_, i) => `0171100${String(i).padStart(4, '0')}`) }), /Up to 10/);
  assert.deepEqual(cleanAlertRules({ delivery: 'slack' }).wa_to, [], 'Slack only needs no numbers');

  // Not set up: nothing goes to WhatsApp.
  const off = fakeFetch();
  assert.equal(teamChannel({}, off.fn).whatsapp, false);
  assert.deepEqual(await teamChannel({}, off.fn).send('x', 'whatsapp', { to: ['8801711000111'] }), []);
  assert.equal(off.calls.length, 0);

  // Set up: one template message per number, the alert in {{1}}.
  const f = fakeFetch();
  const team = teamChannel({ ...WA, ADMIN_ALERT_SLACK_WEBHOOK: 'https://hooks.slack.test/x' }, f.fn);
  assert.equal(team.whatsapp, true);
  assert.deepEqual(await team.send('HeyQuicky alert · AL-04\nShop A', 'both', { to: ['8801711000111', '8801811000222'] }), ['slack', 'whatsapp']);
  const wa = f.calls.filter((c) => c.url.includes('graph.facebook.com'));
  assert.equal(wa.length, 2);
  assert.equal(wa[0].url, 'https://graph.facebook.com/v23.0/1098765/messages');
  assert.equal(wa[0].auth, 'Bearer test-token');
  assert.deepEqual(wa[0].body.template, { name: 'team_alert', language: { code: 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'HeyQuicky alert · AL-04 · Shop A' }] }] });
  assert.equal(wa[1].body.to, '8801811000222');
  f.calls.length = 0;
  assert.deepEqual(await team.send('x', 'slack', { to: ['8801711000111'] }), ['slack'], 'Slack only skips WhatsApp');
  assert.equal(f.calls.filter((c) => c.url.includes('graph')).length, 0);
  assert.deepEqual(await team.send('x', 'whatsapp', { to: [] }), [], 'no numbers, nothing sent');

  // Meta refusing one number still counts as sent when another went; the test reports Meta's error.
  const half = fakeFetch(['8801811000222']);
  const t2 = teamChannel(WA, half.fn);
  assert.deepEqual(await t2.send('x', 'whatsapp', { to: ['8801711000111', '8801811000222'] }), ['whatsapp']);
  assert.deepEqual(await t2.test('Test', ['8801711000111', '8801811000222']), { slack: null, whatsapp: { sent: 1, of: 2, error: 'Recipient phone number not in allowed list' } });
  const none = fakeFetch(['8801711000111']);
  assert.deepEqual(await teamChannel(WA, none.fn).send('x', 'whatsapp', { to: ['8801711000111'] }), []);
});

test('ST-04 WhatsApp: saved numbers reach fired alerts, and the settings test button', async () => {
  const f = fakeFetch();
  // The admin server takes fetch when it starts: a stand-in, so nothing reaches Meta. Test requests use node:http.
  const realFetch = globalThis.fetch;
  globalThis.fetch = f.fn;
  const s = await startAdmin({ adminEnv: WA });
  try {
    const { db } = s;
    const founder = await s.as('founder');
    const api = (path, opts = {}) => s.api(`/admin-api${path}`, { jar: founder.jar, ...opts });
    const got = (await api('/settings/alerts')).body;
    assert.deepEqual(got.waTo, []);
    const rules = Object.fromEntries(got.rules.map((r) => [r.id, { on: r.on, urgency: r.urgency, v: Object.fromEntries(r.fields.map((x) => [x.key, x.value])) }]));
    const put = await api('/settings/alerts', { method: 'PUT', body: { delivery: 'whatsapp', waTo: '01711000111', rules } });
    assert.equal(put.status, 200);
    const saved = await loadAlertRules(db);
    assert.deepEqual(saved.waTo, ['8801711000111']);
    assert.deepEqual((await api('/settings/alerts')).body.waTo, ['8801711000111']);
    const log = await db.adminActions.findOne({ action: 'alert_rules_changed' }).sort({ _id: -1 }).lean();
    assert.match(log.summary, /WhatsApp numbers changed/);
    assert.deepEqual(log.after.waTo, ['88017••••111'], 'numbers are masked in the log');

    // A fired alert goes to the saved numbers.
    const team = teamChannel(WA, f.fn);
    const a = await fireAlert(db, team, { rule: 'AL-04', target: 'test', title: 'Page broken' }, { rules: saved });
    assert.deepEqual(a.sent_to, ['whatsapp']);
    assert.equal(f.calls[0].body.to, '8801711000111');
    const row = await db.alerts.findById(a.id).lean();
    assert.ok(row.timeline.some((t) => t.text === 'Sent to the team on whatsapp'));

    // The settings test button sends through the server's own channel.
    f.calls.length = 0;
    const tested = await api('/settings/alerts/test', { method: 'POST' });
    assert.equal(tested.status, 200);
    assert.deepEqual(tested.body, { slack: null, whatsapp: { sent: 1, of: 1, error: null } });
    assert.match(f.calls[0].body.template.components[0].parameters[0].text, /^HeyQuicky alert · Test · Sent from Platform settings by /);
    assert.equal((await api('/settings/alerts/test', { method: 'POST', jar: (await s.as('support')).jar })).status, 403);
  } finally { globalThis.fetch = realFetch; await s.close(); }
});
