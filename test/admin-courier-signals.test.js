import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin } from './admin-helpers.js';
import { courierSignals } from '../admin/server/courierSignals.js';

let nextId = 8_300_000;
const id = () => { nextId += 1; return nextId; };
const put = (model, docs) => model.collection.insertMany(docs.map((d) => ({ _id: d._id ?? id(), created_at: new Date(), ...d })));
const check = (phone, by, extra = {}) => ({ phone, total: 0, delivered: 0, returned: 0, rate: null, couriers: by.map((b) => b.courier), source: 'courier', checked_at: new Date(), by, ...extra });

// AB-09 with the couriers' own signals (seller CRM-02): Steadfast fraud reports and Pathao's fraud_customer rating.
test('AB-09: courier fraud signals on the shared list and on their own', async () => {
  const s = await startAdmin();
  try {
    const { db, ws } = s;
    const [w2, demo] = [id(), id()];
    await put(db.workspaces, [{ _id: w2, name: 'Shop 2' }, { _id: demo, name: 'Demo', settings: { sandbox: true } }]);
    const listed = '01711000111'; // bad history at two shops, and Steadfast reports
    const reported = '01811000222'; // only Steadfast reports
    const rated = '01911000333'; // only Pathao's fraud rating
    const clean = '01611000444'; // a good rating: no signal
    const sample = '01511000555'; // sample data never counts
    const demoOnly = '01311000666'; // only seen by a demo shop
    const old = new Date(Date.now() - 3 * 86_400_000);
    await put(db.customers, [
      { workspace_id: ws, name: 'A', phones: [listed], stats: { returned: 2 }, courier_check: check(listed, [{ courier: 'Steadfast', rate: 0.4, total: 10, rating: null, reports: 2 }], { checked_at: old }) },
      { workspace_id: w2, name: 'B', phones: [listed], stats: { cancelled: 1 }, courier_check: check(listed, [{ courier: 'Steadfast', rate: 0.3, total: 12, rating: null, reports: 3 }]) },
      { workspace_id: ws, name: 'C', phones: [reported], courier_check: check(reported, [{ courier: 'Steadfast', rate: 0.9, total: 20, rating: null, reports: 1 }, { courier: 'Pathao', rate: null, total: 0, rating: 'good_customer', reports: 0 }]) },
      { workspace_id: w2, name: 'D', phones: [rated], courier_check: check(rated, [{ courier: 'Pathao', rate: null, total: 0, rating: 'fraud_customer', reports: 0 }]) },
      { workspace_id: ws, name: 'E', phones: [clean], courier_check: check(clean, [{ courier: 'Pathao', rate: null, total: 0, rating: 'excellent_customer', reports: 0 }]) },
      { workspace_id: ws, name: 'F', phones: [sample], courier_check: check(sample, [{ courier: 'Steadfast', rate: 0.1, total: 9, rating: null, reports: 4 }], { source: 'sample' }) },
      { workspace_id: demo, name: 'G', phones: [demoOnly], courier_check: check(demoOnly, [{ courier: 'Steadfast', rate: 0.1, total: 9, rating: null, reports: 4 }]) },
    ]);

    const all = await courierSignals(db);
    assert.deepEqual([...all.keys()].sort(), [listed, reported, rated].sort());
    const l = all.get(listed);
    assert.equal(l.reports, 3, 'the newest Steadfast answer wins');
    assert.equal(l.shops, 2);
    assert.equal(all.get(rated).fraudRating, true);
    assert.deepEqual(all.get(reported).couriers.map((c) => c.courier).sort(), ['Pathao', 'Steadfast']);
    assert.equal((await courierSignals(db, { phones: [] })).size, 0);
    assert.deepEqual([...(await courierSignals(db, { phones: [clean, rated] })).keys()], [rated]);

    const analyst = await s.as('analyst');
    const res = await s.api('/admin-api/abuse/fraud', { jar: analyst.jar });
    assert.equal(res.status, 200);
    assert.equal(res.body.list.length, 1);
    assert.equal(res.body.list[0].courier.reports, 3, 'the shared list row shows what the couriers say');
    assert.deepEqual(res.body.courierOnly.map((r) => r.shown).sort(), ['018••••222', '019••••333']);
    assert.ok(res.body.courierOnly.every((r) => r.decision === null));
    const found = await s.api(`/admin-api/abuse/fraud?q=${rated}`, { jar: analyst.jar });
    assert.equal(found.body.list[0].phone, rated, 'a searched phone shows as a row with what the couriers say');
    assert.equal(found.body.list[0].courier.fraudRating, true);
    assert.equal(found.body.courierOnly.length, 0);
  } finally { await s.close(); }
});
