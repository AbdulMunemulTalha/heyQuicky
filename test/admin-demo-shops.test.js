import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAdmin } from './admin-helpers.js';
import { seedNokshi } from '../src/dashboard/demoSeed.js';
import { homeData } from '../admin/server/home.js';
import { listShops } from '../admin/server/shops.js';
import { commerceData } from '../admin/server/routes/commerce.js';
import { adoptionData } from '../admin/server/adoption.js';
import { scanDuplicates } from '../admin/server/abuse.js';
import { rebuildDays } from '../admin/server/rollups.js';
import { signupSources } from '../admin/server/routes/funnelExtras.js';
import { notDemo, REAL_SHOP } from '../admin/server/sandbox.js';

// ONB-09: demo shops (settings.sandbox) are full copies of the demo seed with chats, orders and channels.
// None of it may reach the admin console's counts, stats, billing or abuse lists.
test('demo shops stay out of admin counts and stats', async () => {
  const s = await startAdmin();
  const before = process.env.FEATURE_SANDBOX;
  process.env.FEATURE_SANDBOX = '1';
  try {
    const { db } = s;
    const now = new Date();
    // Mongo's $group order isn't fixed, so the connection list is sorted before comparing.
    const home = async () => { const h = await homeData(db, { range: '30d', now }); h.connections.sort((a, b) => a.key.localeCompare(b.key)); return h; };
    const look = async () => JSON.parse(JSON.stringify({
      home: await home(),
      shops: await listShops(db, {}),
      commerce: await commerceData(db, { range: '30d', now }),
      adoption: await adoptionData(db, { now }),
      sources: await signupSources(db, { now }),
    }));
    assert.deepEqual(await notDemo(db), {}, 'no demo shops, no filter');
    const plain = await look();

    const { workspaceId } = await seedNokshi(db, { sandbox: true, email: 'visitor@demo.heyquicky.test', password: 'x'.repeat(24) });
    await db.workspaces.updateOne({ _id: workspaceId }, { $set: { created_at: new Date(now - 60_000) } });
    assert.ok(await db.orders.countDocuments({ workspace_id: workspaceId }), 'the demo shop has orders');
    assert.ok(await db.channels.countDocuments({ workspace_id: workspaceId }), 'and channels');
    assert.deepEqual(await notDemo(db), { workspace_id: { $nin: [workspaceId] } });
    assert.equal(await db.workspaces.countDocuments({ _id: workspaceId, ...REAL_SHOP }), 0);

    const withDemo = await look();
    for (const key of Object.keys(plain)) assert.deepEqual(withDemo[key], plain[key], `${key} ignores the demo shop`);
    assert.equal(await scanDuplicates(db, now), 0, 'no duplicate-account flags from demo shops');
    await rebuildDays(db, { days: 30, now });
    assert.equal(await db.shopDailyStats.countDocuments({ workspace_id: workspaceId }), 0, 'no daily rollups for demo shops');

    // The same shop, once it is not a demo, shows up: the checks above would catch a leak.
    await db.workspaces.updateOne({ _id: workspaceId }, { $set: { 'settings.sandbox': false } });
    const real = await look();
    assert.notDeepEqual(real.shops, plain.shops);
    assert.notDeepEqual(real.home, plain.home);
    assert.notDeepEqual(real.commerce, plain.commerce);
  } finally {
    if (before === undefined) delete process.env.FEATURE_SANDBOX; else process.env.FEATURE_SANDBOX = before;
    await s.close();
  }
});
