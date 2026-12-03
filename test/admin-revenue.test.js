import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin } from './admin-helpers.js';
import { revenueData, revenueCsv, monthKey, monthStart, addMonths } from '../admin/server/routes/revenue.js';

let nextId = 7_800_000;
const id = () => { nextId += 1; return nextId; };
const put = (model, docs) => model.collection.insertMany(docs.map((d) => ({ _id: d._id ?? id(), created_at: new Date(), ...d })));
const day = (s) => new Date(`${s}T06:00:00Z`); // noon in Dhaka

test('months in Dhaka time', () => {
  assert.equal(monthKey(new Date('2026-05-31T19:00:00Z')), '2026-06', '1 AM on 1 June in Dhaka');
  assert.equal(monthStart('2026-06').toISOString(), '2026-05-31T18:00:00.000Z');
  assert.equal(addMonths('2026-01', -1), '2025-12');
});

test('RV-01 to RV-06: MRR movements, churn, retention, revenue per shop, free to paid and the export', async () => {
  const s = await startAdmin();
  try {
    const { db } = s;
    const now = day('2026-06-15');
    const env = { PLAN_PRICES: 'starter:1000,growth:2500' };
    const [a, b, c] = [id(), id(), id()];
    await put(db.workspaces, [
      { _id: a, name: 'Alpha', category: 'fashion', plan: 'growth', created_at: day('2026-01-10') },
      { _id: b, name: 'Beta', category: 'beauty', plan: 'starter', created_at: day('2026-02-01'), admin_state: { churned_at: day('2026-05-02'), churn: { reason: 'Too expensive' } } },
      { _id: c, name: 'Gamma', category: 'food', plan: 'starter', created_at: day('2026-04-01') },
    ]);
    const pay = (shop, at, amount, x = {}) => ({ shop_id: shop, gateway: 'bkash', purpose: 'plan', amount_bdt: amount, status: 'paid', trx_id: `T${id()}`, created_at: day(at), updated_at: day(at), ...x });
    const juneA = id();
    await put(db.platformPayments, [
      pay(a, '2026-03-05', 1000), pay(a, '2026-04-05', 1000), pay(a, '2026-05-05', 1000), { ...pay(a, '2026-06-05', 1000), _id: juneA },
      pay(b, '2026-03-10', 1000), pay(b, '2026-04-10', 1000),
      pay(c, '2026-04-20', 500, { purpose: 'topup' }), pay(c, '2026-06-02', 300, { purpose: 'topup', status: 'refunded', updated_at: day('2026-06-03') }),
    ]);
    await put(db.subscriptions, [{ shop_id: a, old_plan: 'starter', new_plan: 'growth', old_period: 'monthly', new_period: 'monthly', created_at: day('2026-05-10') }]);
    await put(db.credit, [{ workspace_id: c, type: 'trial', amount: 100, balance_after: 100, created_at: day('2026-04-01') },
      { workspace_id: c, type: 'ai_reply', amount: -1, balance_after: 99, created_at: day('2026-04-02') }]);
    await put(db.invoices, [{ number: 'HQ-2026-0001', payment_id: juneA, shop_id: a, item: 'Growth plan, monthly', amount_bdt: 1000, paid_at: day('2026-06-05'), token: 'tok1' }]);

    const d = await revenueData(db, { month: '2026-05', now, env });
    assert.deepEqual(d.months, ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06']);
    const m = Object.fromEntries(d.movements.map((x) => [x.month, x]));
    // RV-01
    assert.equal(m['2026-03'].new, 2000);
    assert.equal(m['2026-03'].newShops, 2);
    assert.equal(m['2026-04'].net, 0);
    assert.equal(m['2026-05'].expansion, 1500);
    assert.equal(m['2026-05'].churned, 1000);
    assert.equal(m['2026-05'].net, 500);
    assert.equal(d.mrr.value, 2500);
    assert.equal(d.mrr.paying, 1);
    // RV-02
    assert.equal(m['2026-05'].payingStart, 2);
    assert.equal(m['2026-05'].logoChurn, 50);
    assert.equal(m['2026-05'].revenueChurn, 50);
    assert.deepEqual(d.churn.reasons, [{ reason: 'Too expensive', n: 1 }]);
    // RV-03: Alpha's cohort first pays in March; Gamma's top-up is refunded in June.
    const co = Object.fromEntries(d.cohorts.map((x) => [x.month, x]));
    assert.deepEqual(co['2026-01'].cells, [null, null, 100, 100, 100, 100]);
    assert.deepEqual(co['2026-04'].cells, [100, 0, 0]);
    assert.equal(co['2026-04'].base, 500);
    // RV-04: May, only Alpha is active (Beta churned on 2 May and paid nothing in May).
    assert.equal(d.arpa.month, '2026-05');
    assert.equal(d.arpa.shops, 1);
    assert.equal(d.arpa.value, 1000);
    assert.deepEqual(d.arpa.byPlan.map((x) => [x.label, x.shops, x.mrr]), [['Growth', 1, 2500]]);
    assert.equal(d.arpa.byType[0].key, 'fashion');
    // RV-05
    const cv = Object.fromEntries(d.conversion.map((x) => [x.month, x]));
    assert.equal(cv['2026-01'].paidPct, 100);
    assert.equal(Math.round(cv['2026-01'].medianDays), 54);
    assert.equal(cv['2026-04'].usedStarter, 1);
    assert.equal(cv['2026-04'].paidAfterStarterPct, 100);
    assert.equal(Math.round(cv['2026-04'].medianDays), 19);

    // Without prices, MRR is the last plan payment.
    const raw = await revenueData(db, { now, env: {} });
    assert.equal(raw.pricesSet, false);
    assert.equal(raw.mrr.value, 1000);

    // RV-06
    const out = await revenueCsv(db, '2026-06');
    const lines = out.text.split('\n');
    assert.equal(lines.length, 4);
    assert.match(lines[0], /^Date \(Dhaka\),Invoice no,Shop,Item,Gateway,TrxID,Amount \(BDT\),Refund \(BDT\)$/);
    assert.match(lines[1], /Gamma,AI credit top-up,bkash,T\d+,300,$/);
    assert.match(lines[2], /Gamma,AI credit top-up,bkash,T\d+,,300$/);
    assert.match(lines[3], /HQ-2026-0001,Alpha,"Growth plan, monthly",bkash,T\d+,1000,$/);

    // Route permissions: everyone sees the page, only Founder and Billing export; the export is logged.
    const analyst = await s.as('analyst');
    const billing = await s.as('billing');
    assert.equal((await s.api('/admin-api/revenue', { jar: analyst.jar })).status, 200);
    assert.equal((await s.api('/admin-api/revenue/export.csv?month=2026-06', { jar: analyst.jar })).status, 403);
    assert.equal((await s.api('/admin-api/revenue/export.csv?month=2026-13', { jar: billing.jar })).status, 400);
    assert.equal((await s.api('/admin-api/revenue/export.csv?month=2026-06', { jar: billing.jar })).status, 200);
    assert.ok(await db.adminActions.exists({ action: 'revenue_exported', target_id: '2026-06' }));
  } finally { await s.close(); }
});
