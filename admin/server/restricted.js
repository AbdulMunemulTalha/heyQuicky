// AB-04 · Restricted product flags. Catalog items and the shop's Facebook / Instagram posts are checked for words
// Meta's Commerce Policy doesn't allow (cure claims, prescription drugs, weapons, adult products, tobacco and vapes,
// illegal drugs, alcohol). A match is flagged with the words it matched; staff decide. English words match whole words,
// Bangla words match anywhere.
export const RESTRICTED = {
  medical: { label: 'Medical cure claims', en: ['cures? cancer', 'cures? diabetes', 'guaranteed cure', '100% cure', 'permanent cure', 'cure for', 'cures? (?:all|any) disease', 'miracle cure'],
    bn: ['ক্যান্সার ভালো', 'ডায়াবেটিস ভালো', 'রোগ সারায়', 'রোগ নিরাময়', 'চিরতরে মুক্তি', '১০০% নিরাময়'] },
  drugs: { label: 'Prescription drugs', en: ['viagra', 'sildenafil', 'tadalafil', 'tramadol', 'prescription (?:drug|medicine)s?', 'antibiotics?', 'steroids?'], bn: ['যৌন উত্তেজক ওষুধ', 'প্রেসক্রিপশন ওষুধ'] },
  weapons: { label: 'Weapons', en: ['firearms?', 'pistols?', 'revolvers?', 'rifles?', 'ammunition', 'ammo', 'bullets?', 'stun guns?', 'tasers?', 'brass knuckles'], bn: ['পিস্তল', 'বন্দুক', 'রিভলবার'] },
  adult: { label: 'Adult products', en: ['sex toys?', 'adult toys?', 'vibrators?', 'erotic', 'porn'], bn: ['সেক্স টয়', 'যৌন খেলনা'] },
  tobacco: { label: 'Tobacco and vapes', en: ['cigarettes?', 'e-?cigarettes?', 'vapes?', 'vape juice', 'nicotine', 'tobacco'], bn: ['সিগারেট', 'তামাক', 'ভেপ'] },
  illegal: { label: 'Illegal drugs', en: ['yaba', 'ganja', 'cannabis', 'marijuana', 'cocaine', 'heroin', 'phensedyl'], bn: ['ইয়াবা', 'গাঁজা', 'ফেনসিডিল', 'হেরোইন'] },
  alcohol: { label: 'Alcohol', en: ['alcohol', 'beer', 'whisk(?:e)?y', 'vodka', 'liquor', 'rum'], bn: ['বিয়ার', 'হুইস্কি', 'ভদকা'] },
};
const RULES = Object.entries(RESTRICTED).map(([key, r]) => ({ key, label: r.label,
  re: new RegExp(`(?:\\b(?:${r.en.join('|')})\\b)${r.bn.length ? `|(?:${r.bn.join('|')})` : ''}`, 'i') }));

// The first rule a text breaks: { category, label, match, excerpt } or null.
export function restrictedMatch(text) {
  const t = String(text ?? '');
  if (!t.trim()) return null;
  for (const r of RULES) {
    const m = t.match(r.re);
    if (m) {
      const at = m.index ?? 0;
      return { category: r.key, label: r.label, match: m[0], excerpt: `${at > 40 ? '...' : ''}${t.slice(Math.max(0, at - 40), at + m[0].length + 60).trim()}${at + m[0].length + 60 < t.length ? '...' : ''}` };
    }
  }
  return null;
}

let lastRun = null;
// New and changed products and posts since the last scan (everything on the first scan after a restart).
export async function scanRestricted(db, { now = new Date(), raise, full = false } = {}) {
  const since = full || !lastRun ? new Date(0) : lastRun;
  lastRun = now;
  const changed = { $or: [{ created_at: { $gte: since } }, { updated_at: { $gte: since } }] };
  const [products, posts] = await Promise.all([
    db.products.find({ archived: { $ne: true }, ...changed }, { workspace_id: 1, name: 1, description: 1 }).lean(),
    db.posts.find({ created_at: { $gte: since }, caption: { $ne: '' } }, { workspace_id: 1, caption: 1, product_ids: 1, platform: 1 }).lean(),
  ]);
  const items = [
    ...products.map((p) => ({ type: 'product', id: p._id, ws: p.workspace_id, name: p.name, text: `${p.name}\n${p.description ?? ''}` })),
    ...posts.map((p) => ({ type: 'post', id: p._id, ws: p.workspace_id, name: `${p.platform === 'instagram' ? 'Instagram' : 'Facebook'} post`, text: p.caption })),
  ];
  const hits = items.map((i) => ({ ...i, hit: restrictedMatch(i.text) })).filter((i) => i.hit);
  if (!hits.length) return 0;
  const roots = new Map((await db.workspaces.find({ _id: { $in: [...new Set(hits.map((h) => h.ws))] } }, { brand_group: 1 }).lean()).map((w) => [w._id, w.brand_group ?? w._id]));
  let raised = 0;
  for (const h of hits) {
    const word = h.hit.match.toLowerCase();
    raised += await raise(db, { kind: 'restricted', key: `restricted:${h.type}:${h.id}:${word}`, shopIds: [roots.get(h.ws) ?? h.ws], now, since: now,
      signal: `${h.type === 'product' ? `Product "${h.name.slice(0, 60)}"` : h.name} mentions "${h.hit.match}" (${h.hit.label})`,
      detail: { itemType: h.type, itemId: h.id, brandId: h.ws, name: h.name, category: h.hit.category, match: h.hit.match, excerpt: h.hit.excerpt } });
  }
  return raised;
}
