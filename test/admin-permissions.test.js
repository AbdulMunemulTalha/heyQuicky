import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin } from './admin-helpers.js';
import { PERMISSIONS, ROLES, canDo, canSee, level } from '../admin/server/permissions.js';

test('the role matrix matches the Staff & roles screen', () => {
  assert.deepEqual(ROLES, ['founder', 'billing', 'support', 'analyst']);
  assert.equal(PERMISSIONS.length, 14);
  // Founder can do everything.
  for (const p of PERMISSIONS) assert.equal(canDo('founder', p.key), true, p.key);
  const row = (key) => ROLES.map((r) => level(r, key));
  assert.deepEqual(row('view'), [true, true, true, 'read']);
  assert.deepEqual(row('credit'), [true, 'limit', 'limit', false]);
  assert.deepEqual(row('refund'), [true, true, false, false]);
  assert.deepEqual(row('impersonate_write'), [true, false, false, false]);
  assert.deepEqual(row('export_leads'), [true, false, false, 'read']);
  assert.deepEqual(row('staff'), [true, false, false, false]);
  // "Read" lets you look, never act.
  assert.equal(canSee('analyst', 'view'), true);
  assert.equal(canDo('analyst', 'export_leads'), false);
  assert.equal(canDo('billing', 'credit'), true, 'up to a limit');
  assert.equal(canDo('nobody', 'view'), false);
  assert.throws(() => canSee('support', 'nope'), /Unknown permission/, 'a typo in a route fails loudly');
});

test('every admin route checks the role', async () => {
  const s = await startAdmin();
  try {
    const who = {};
    for (const r of ROLES) who[r] = await s.as(r);
    const ws = (await s.db.workspaces.findOne().lean())._id;
    const cases = [
      // [method, path, body, roles allowed]
      ['GET', '/staff', undefined, ROLES],
      ['GET', '/audit', undefined, ROLES],
      ['GET', '/audit.csv', undefined, ['founder']],
      ['POST', '/staff', { email: 'p@heyquicky.test', role: 'analyst' }, ['founder']],
      ['GET', '/billing/failed', undefined, ROLES],
      ['POST', '/billing/topups/999999/approve', {}, ['founder', 'billing']],
      ['POST', '/billing/topups/999999/reject', {}, ['founder', 'billing']],
      ['POST', `/shops/${ws}/plan`, { plan: 'nope' }, ['founder', 'billing']],
      ['POST', '/announcements', {}, ['founder']],
      ['DELETE', '/announcements/999999', undefined, ['founder']],
      ['PATCH', '/requests/999999', { status: 'planned' }, ['founder']],
      ['GET', '/leads.csv', undefined, ['founder']],
      ['GET', '/shops', undefined, ROLES],
      ['GET', `/shops/${ws}`, undefined, ROLES],
      ['GET', `/shops/${ws}/team`, undefined, ROLES],
      ['GET', `/shops/${ws}/channels`, undefined, ROLES],
      ['GET', `/shops/${ws}/billing`, undefined, ROLES],
      ['GET', `/shops/${ws}/ai`, undefined, ROLES],
      ['GET', `/shops/${ws}/log`, undefined, ROLES],
      ['POST', `/shops/${ws}/notes`, { text: '' }, ['founder', 'billing', 'support']],
      ['POST', `/shops/${ws}/credit`, { amount: 0 }, ['founder', 'billing', 'support']],
      ['GET', '/billing/grants', undefined, ROLES],
      ['GET', '/home', undefined, ROLES],
      ['GET', '/billing/summary', undefined, ROLES],
      ['GET', '/billing/payments', undefined, ROLES],
      ['GET', '/billing/ledger', undefined, ROLES],
      ['GET', '/billing/liability', undefined, ROLES],
      ['GET', '/billing/refunds-grants', undefined, ROLES],
      ['POST', '/billing/payments/999999/refund', { reason: 'x' }, ['founder', 'billing']],
      ['GET', '/ai-cost', undefined, ROLES],
      ['GET', '/health', undefined, ROLES],
      ['GET', '/leads', undefined, ROLES],
      ['GET', '/leads/lead-xxxxxxxxxxxxxxxx', undefined, ROLES],
      ['POST', '/leads/lead-xxxxxxxxxxxxxxxx/dnc', {}, ['founder', 'billing', 'support']],
      ['GET', '/deletions', undefined, ROLES],
      ['GET', `/deletions/contacts?shop=${ws}&q=x`, undefined, ['founder', 'support']],
      ['POST', '/deletions', {}, ['founder', 'support']],
      ['POST', '/deletions/999999/verify', {}, ['founder', 'support']],
      ['POST', '/deletions/999999/reject', {}, ['founder', 'support']],
      ['POST', '/deletions/999999/run', {}, ['founder']],
      ['POST', '/deletions/999999/cancel', {}, ['founder']],
      ['POST', `/shops/${ws}/impersonate`, {}, ['founder', 'support']],
      ['POST', `/shops/${ws}/impersonate/end`, {}, ['founder', 'support']],
      ['GET', '/ai-quality/provider', undefined, ROLES],
      ['GET', '/alerts', undefined, ROLES],
      ['GET', '/alerts/count', undefined, ROLES],
      ['POST', `/shops/${ws}/notify`, {}, ['founder', 'support']],
      ['POST', '/health/notify-all', {}, ['founder', 'support']],
      ['POST', '/alerts/999999/handle', {}, ['founder', 'support']],
      ['POST', '/alerts/999999/resolve', {}, ['founder', 'support']],
      ['POST', '/alerts/999999/snooze', {}, ['founder', 'support']],
      ['POST', '/alerts/999999/cancel-pause', {}, ['founder', 'support']],
      ['POST', '/alerts/999999/pause-now', {}, ['founder', 'support']],
      ['POST', '/billing/grants/999999/approve', {}, ['founder', 'billing', 'support']],
      ['POST', `/shops/${ws}/pause`, { reason: '' }, ['founder', 'support']],
      ['POST', `/shops/${ws}/resume`, {}, ['founder', 'support']],
      ['POST', `/shops/${ws}/status`, { status: 'nope' }, ['founder']],
      ['GET', '/search?q=shop', undefined, ROLES],
      ['GET', '/views', undefined, ROLES],
      ['POST', '/views', { name: '' }, ROLES],
      ['DELETE', '/views/999999', undefined, ROLES],
      ['GET', '/staff-list', undefined, ROLES],
      ['POST', `/shops/${ws}/owner`, { staffId: 999999 }, ['founder', 'billing', 'support']],
      ['GET', `/shops/${ws}/orders`, undefined, ROLES],
      ['GET', `/shops/${ws}/ai-state`, undefined, ROLES],
      ['POST', `/shops/${ws}/churn`, { reason: 'nope' }, ['founder', 'billing']],
      ['POST', `/shops/${ws}/channels/999999/recheck`, {}, ['founder', 'support']],
      ['POST', `/shops/${ws}/ai/rollback`, {}, ['founder']],
      ['GET', '/billing/invoices', undefined, ROLES],
      ['GET', '/billing/invoices/999999/view', undefined, ROLES],
      ['POST', '/billing/invoices/999999/resend', {}, ['founder', 'billing', 'support']],
      ['POST', '/billing/invoices/999999/whatsapp', {}, ['founder', 'billing', 'support']],
      ['GET', '/billing/caps', undefined, ROLES],
      ['POST', '/billing/caps/999999/contacted', {}, ['founder', 'billing', 'support']],
      ['GET', `/shops/${ws}/invoices-caps`, undefined, ROLES],
      ['GET', '/ai-quality?days=7', undefined, ROLES],
      ['GET', '/ai-quality/handoffs?reason=person', undefined, ROLES],
      ['GET', '/ai-quality/queue', undefined, ROLES],
      ['POST', '/ai-quality/queue/999999/retry', {}, ['founder', 'support']],
      ['GET', '/ai-quality/fallback', undefined, ROLES],
      ['POST', '/ai-quality/fallback', { on: false }, ['founder']],
      ['POST', '/ai-quality/conversations/999999/open', {}, ['founder', 'support']],
    ];
    for (const [method, path, body, allowed] of cases) {
      for (const r of ROLES) {
        const res = await s.api(`/admin-api${path}`, { method, body, jar: who[r].jar });
        if (allowed.includes(r)) assert.notEqual(res.status, 403, `${r} ${method} ${path}`);
        else assert.equal(res.status, 403, `${r} ${method} ${path}`);
      }
      assert.equal((await s.api(`/admin-api${path}`, { method, body })).status, 401, `signed out ${method} ${path}`);
    }
  } finally { await s.close(); }
});

test('the action log is append-only', async () => {
  const s = await startAdmin();
  try {
    const founder = await s.as('founder');
    const row = await s.db.adminActions.findOne({ action: 'login' });
    assert.ok(row);
    const nope = /append-only/;
    await assert.rejects(s.db.adminActions.updateOne({ _id: row._id }, { $set: { summary: 'x' } }), nope);
    await assert.rejects(s.db.adminActions.updateMany({}, { $set: { summary: 'x' } }), nope);
    await assert.rejects(s.db.adminActions.findOneAndUpdate({ _id: row._id }, { summary: 'x' }), nope);
    await assert.rejects(s.db.adminActions.replaceOne({ _id: row._id }, { action: 'x' }), nope);
    await assert.rejects(s.db.adminActions.deleteOne({ _id: row._id }), nope);
    await assert.rejects(s.db.adminActions.deleteMany({}), nope);
    await assert.rejects(s.db.adminActions.findOneAndDelete({ _id: row._id }), nope);
    await assert.rejects(s.db.adminActions.bulkWrite([{ deleteOne: { filter: { _id: row._id } } }]), nope);
    row.summary = 'changed';
    await assert.rejects(row.save(), nope);
    // The raw driver collection refuses too.
    await assert.rejects(s.db.adminActions.collection.deleteOne({ _id: row._id }), nope);
    await assert.rejects(s.db.adminActions.collection.updateOne({ _id: row._id }, { $set: { summary: 'x' } }), nope);
    await assert.rejects(s.db.adminActions.collection.drop(), nope);
    assert.equal((await s.db.adminActions.findById(row._id).lean()).action, 'login');
    // Reading through the API works; the IP is masked.
    const page = (await s.api('/admin-api/audit', { jar: founder.jar })).body;
    assert.ok(page.rows.some((r) => r.action === 'login'));
    assert.ok(page.rows.every((r) => !r.ip || /x\.x$/.test(r.ip)));
    const csvRes = await s.api('/admin-api/audit.csv', { jar: founder.jar });
    assert.match(csvRes.headers['content-type'], /text\/csv/);
    assert.equal(await s.db.adminActions.countDocuments({ action: 'export', target_type: 'audit_log' }), 1);
  } finally { await s.close(); }
});
