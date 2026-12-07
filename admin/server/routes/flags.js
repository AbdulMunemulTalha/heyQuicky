import { Router } from 'express';
import { need } from '../permissions.js';
import { record } from '../audit.js';
import { FEATURES, FEATURE_IDS } from '../../../src/dashboard/featureCatalog.js';
import { MODES, flagOn, clearFlagCache, shopType } from '../../../src/dashboard/featureFlags.js';
import { BUSINESS_TYPES } from '../../../src/dashboard/settings.js';
import { dhakaDay } from '../../../src/dashboard/featureUse.js';
import { REAL_SHOP } from '../sandbox.js';

// AC-03 · Per-shop feature flags (Founder). A flag limits one seller feature to its rollout; removing it turns the
// feature back on for everyone. The table shows how many shops have it, uses and server errors over 7 days.
const NAME = new Map(FEATURES.map(([id, module, name, priority]) => [id, { module, name, priority }]));
const DAY = 86_400_000;

function clean(body, before) {
  const mode = MODES.includes(body?.mode) ? body.mode : before?.mode ?? 'off';
  const shops = [...new Set((Array.isArray(body?.shops) ? body.shops : before?.shops ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 500);
  const percent = Math.max(0, Math.min(100, Math.round(Number(body?.percent ?? before?.percent ?? 0)) || 0));
  const types = [...new Set((Array.isArray(body?.types) ? body.types : before?.types ?? []).map(String).filter((t) => BUSINESS_TYPES.includes(t)))];
  if (mode === 'shops' && !shops.length) throw new Error('Pick at least one shop');
  if (mode === 'types' && !types.length) throw new Error('Pick at least one business type');
  if (mode === 'percent' && (percent < 1 || percent > 99)) throw new Error('Give a % between 1 and 99');
  // Switching off keeps the rollout so the switch can bring it back.
  const resume_mode = mode === 'off' ? (before && before.mode !== 'off' ? before.mode : before?.resume_mode ?? null) : null;
  return { mode, shops, percent, types, resume_mode, note: String(body?.note ?? before?.note ?? '').trim().slice(0, 300) };
}

const describe = (f) => ({ off: 'off for everyone', shops: `on for ${f.shops.length} chosen shop${f.shops.length === 1 ? '' : 's'}`, percent: `on for ${f.percent}% of shops`,
  types: `on for ${f.types.join(', ')}`, everyone: 'on for everyone' }[f.mode]);

export function flagRoutes(db) {
  const router = Router();

  router.get('/flags', need('view', 'see'), async (_req, res) => {
    const [flags, roots] = await Promise.all([
      db.featureFlags.find({}).sort({ updated_at: -1 }).lean(),
      db.workspaces.find({ ...REAL_SHOP, $or: [{ brand_group: null }, { $expr: { $eq: ['$brand_group', '$_id'] } }], 'admin_state.suspended_at': null }, { name: 1, category: 1 }).lean(),
    ]);
    const since = dhakaDay(new Date(Date.now() - 6 * DAY));
    const usage = flags.length ? await db.featureEvents.aggregate([
      { $match: { feature: { $in: flags.map((f) => f.feature) }, day: { $gte: since } } },
      { $group: { _id: '$feature', uses: { $sum: '$n' }, errors: { $sum: { $ifNull: ['$e', 0] } }, shops: { $addToSet: '$shop_id' } } },
    ]) : [];
    const byFeature = new Map(usage.map((u) => [u._id, u]));
    const names = new Map(roots.map((r) => [r._id, r.name]));
    const shopIds = [...new Set(flags.flatMap((f) => f.shops ?? []))].filter((id) => !names.has(id));
    for (const w of shopIds.length ? await db.workspaces.find({ _id: { $in: shopIds } }, { name: 1 }).lean() : []) names.set(w._id, w.name);
    const staff = new Map((await db.adminUsers.find({ _id: { $in: flags.map((f) => f.updated_by).filter(Boolean) } }, { name: 1 }).lean()).map((s) => [String(s._id), s.name]));
    res.json({
      flags: flags.map((f) => {
        const u = byFeature.get(f.feature);
        const calls = (u?.uses ?? 0) + (u?.errors ?? 0);
        return { ...f, ...NAME.get(f.feature), rollout: describe(f), reach: roots.filter((r) => flagOn(f, r)).length,
          shopNames: (f.shops ?? []).map((id) => ({ id, name: names.get(id) ?? `Shop ${id}` })),
          uses7d: u?.uses ?? 0, errors7d: u?.errors ?? 0, errorRate: calls ? Math.round(((u?.errors ?? 0) / calls) * 1000) / 10 : null, shops7d: u?.shops.length ?? 0,
          updatedBy: staff.get(String(f.updated_by)) ?? '' };
      }),
      liveShops: roots.length,
      types: BUSINESS_TYPES,
      features: FEATURES.map(([id, module, name, priority]) => ({ id, module, name, priority })),
    });
  });

  // Create or change a flag.
  router.put('/flags/:feature', need('flags'), async (req, res) => {
    const feature = String(req.params.feature);
    if (!FEATURE_IDS.has(feature)) return res.status(400).json({ error: 'Not a seller feature' });
    const before = await db.featureFlags.findOne({ feature }).lean();
    let next;
    try { next = clean(req.body, before); } catch (err) { return res.status(400).json({ error: err.message }); }
    if (next.shops.length && await db.workspaces.countDocuments({ _id: { $in: next.shops } }) !== next.shops.length) return res.status(400).json({ error: 'One of those shops does not exist' });
    const after = await db.featureFlags.findOneAndUpdate({ feature }, { $set: { ...next, updated_by: req.staff?.id ?? null, updated_at: new Date() }, $setOnInsert: { created_at: new Date() } }, { upsert: true, new: true }).lean();
    clearFlagCache();
    await record(db, req, { action: before ? 'flag_changed' : 'flag_created', targetType: 'feature_flag', targetId: feature,
      summary: `${feature} ${NAME.get(feature)?.name ?? ''}: ${describe(after)}`, before, after, reason: next.note });
    res.json(after);
  });

  // Remove a flag: the feature is on for every shop again.
  router.delete('/flags/:feature', need('flags'), async (req, res) => {
    const before = await db.featureFlags.findOne({ feature: String(req.params.feature) }).lean();
    if (!before) return res.status(404).json({ error: 'No such flag' });
    await db.featureFlags.deleteOne({ _id: before._id });
    clearFlagCache();
    await record(db, req, { action: 'flag_removed', targetType: 'feature_flag', targetId: before.feature, summary: `${before.feature} flag removed, on for everyone`, before });
    res.json({ ok: true });
  });

  // Shop detail: every flag and whether it's on for this shop; Founder can add or take the shop out of a chosen-shops flag.
  router.get('/shops/:id/flags', need('view', 'see'), async (req, res) => {
    const shop = await db.workspaces.findById(Number(req.params.id), { name: 1, category: 1, brand_group: 1 }).lean();
    if (!shop) return res.status(404).json({ error: 'No such shop' });
    const root = shop.brand_group ?? shop._id;
    const main = root === shop._id ? shop : await db.workspaces.findById(root, { category: 1 }).lean();
    const flags = await db.featureFlags.find({}).sort({ feature: 1 }).lean();
    res.json({ shopId: root, type: shopType(main?.category), flags: flags.map((f) => ({ feature: f.feature, ...NAME.get(f.feature), mode: f.mode, rollout: describe(f), on: flagOn(f, { _id: root, category: main?.category }) })) });
  });

  router.post('/shops/:id/flags/:feature', need('flags'), async (req, res) => {
    const shop = await db.workspaces.findById(Number(req.params.id), { name: 1, brand_group: 1 }).lean();
    if (!shop) return res.status(404).json({ error: 'No such shop' });
    const root = shop.brand_group ?? shop._id;
    const before = await db.featureFlags.findOne({ feature: String(req.params.feature) }).lean();
    if (!before) return res.status(404).json({ error: 'No such flag' });
    if (!['off', 'shops'].includes(before.mode)) return res.status(400).json({ error: `This flag is ${describe(before)}. Change it on the Flags page.` });
    const on = Boolean(req.body?.on);
    const shops = on ? [...new Set([...(before.shops ?? []), root])] : (before.shops ?? []).filter((s) => s !== root);
    const after = await db.featureFlags.findOneAndUpdate({ _id: before._id }, { $set: { mode: shops.length ? 'shops' : 'off', shops, updated_by: req.staff?.id ?? null, updated_at: new Date() } }, { new: true }).lean();
    clearFlagCache();
    await record(db, req, { action: 'flag_changed', shopId: root, shopName: shop.name, targetType: 'feature_flag', targetId: before.feature,
      summary: `${before.feature} turned ${on ? 'on' : 'off'} for ${shop.name}`, before, after, reason: String(req.body?.reason ?? '').slice(0, 300) });
    res.json(after);
  });

  return router;
}
