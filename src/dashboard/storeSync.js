import { decryptSecret } from '../secrets.js';
import { wooStoreUrl, fetchWooProducts, createWooOrder } from './woo.js';
import { fetchShopifyProducts, createShopifyOrder, shopifyGraphql } from './shopify.js';

// INT-01 · Keeping HeyQuicky and the shop's WooCommerce / Shopify store in step.
// 1. Stock: every 30 minutes the store's stock is read and copied onto the matching products (stock only, so the
//    shop's own edits to names, prices and photos in HeyQuicky stay; "Sync now" brings everything).
// 2. Orders: when an order is approved it is created in the store too (if the shop turned that on), which lowers
//    the store's stock; the next stock run brings that back here.

export const STOCK_EVERY_MS = 30 * 60_000;
export const STORES = {
  woo: { idKey: 'woo_id', label: 'WooCommerce' },
  shopify: { idKey: 'shopify_id', label: 'Shopify' },
};

// The saved store and its keys, or null when it isn't connected or the keys can't be read.
export async function storeCreds(config, kind, s) {
  if (!s) return null;
  try {
    if (kind === 'woo' && s.url) {
      const key = decryptSecret(s.key, config.tokenKey);
      const secret = decryptSecret(s.secret, config.tokenKey);
      return key && secret ? { store: await wooStoreUrl(s.url), key, secret } : null;
    }
    if (kind === 'shopify' && s.domain) {
      const token = decryptSecret(s.token, config.tokenKey);
      return token ? { domain: s.domain, token } : null;
    }
  } catch { /* keys changed on the server, or the address no longer resolves */ }
  return null;
}

export async function fetchStoreProducts(kind, creds, fetchImpl) {
  return kind === 'woo' ? fetchWooProducts({ ...creds, fetchImpl }) : fetchShopifyProducts({ ...creds, fetchImpl });
}

// Copies the store's stock onto products already imported from it. Units held by open orders stay held.
export async function syncStock(db, workspaceId, products, idKey) {
  const have = await db.products.find({ workspace_id: workspaceId, [idKey]: { $ne: null } }, { [idKey]: 1, variant_list: 1, in_stock: 1 }).lean();
  const byId = new Map(have.map((p) => [p[idKey], p]));
  let changed = 0;
  for (const p of products) {
    const mine = byId.get(p[idKey]);
    if (!mine) continue;
    const fresh = new Map();
    for (const v of p.variant_list ?? []) { if (v[idKey]) fresh.set(`id:${v[idKey]}`, v.stock); fresh.set(`sku:${v.sku}`, v.stock); }
    let touched = false;
    const variant_list = (mine.variant_list ?? []).map((v) => {
      const key = v[idKey] && fresh.has(`id:${v[idKey]}`) ? `id:${v[idKey]}` : `sku:${v.sku}`;
      if (!fresh.has(key) || fresh.get(key) === v.stock) return v;
      touched = true;
      return { ...v, stock: fresh.get(key) };
    });
    const in_stock = variant_list.length ? variant_list.some((v) => v.stock === null || v.stock === undefined || v.stock - (v.reserved ?? 0) > 0) : p.in_stock;
    if (!touched && in_stock === mine.in_stock) continue;
    await db.products.updateOne({ _id: mine._id }, { $set: { variant_list, in_stock, updated_at: new Date() } });
    changed += 1;
  }
  return changed;
}

// One run over every shop with a connected store and automatic stock on (the default).
export async function autoSyncStores(db, config, { now = new Date(), fetchImpl = globalThis.fetch } = {}) {
  const due = new Date(now.getTime() - STOCK_EVERY_MS + 60_000);
  let runs = 0;
  for (const [kind, { idKey }] of Object.entries(STORES)) {
    const field = `settings.${kind}`;
    const list = await db.workspaces.find({
      [`${field}.${kind === 'woo' ? 'url' : 'domain'}`]: { $exists: true, $ne: '' },
      [`${field}.auto_stock`]: { $ne: false },
      $or: [{ [`${field}.stock_at`]: { $exists: false } }, { [`${field}.stock_at`]: null }, { [`${field}.stock_at`]: { $lte: due } }],
    }, { [field]: 1 }).limit(200).lean();
    for (const ws of list) {
      // Claim the run, so two servers never read the same store at once.
      const claimed = await db.workspaces.updateOne({ _id: ws._id, [`${field}.stock_at`]: ws.settings[kind].stock_at ?? null }, { $set: { [`${field}.stock_at`]: now } });
      if (!claimed.modifiedCount) continue;
      const creds = await storeCreds(config, kind, ws.settings[kind]);
      if (!creds) { await db.workspaces.updateOne({ _id: ws._id }, { $set: { [`${field}.stock_error`]: 'The saved store keys can no longer be read. Connect the store again' } }); continue; }
      try {
        const { products } = await fetchStoreProducts(kind, creds, fetchImpl);
        const changed = await syncStock(db, ws._id, products, idKey);
        await db.workspaces.updateOne({ _id: ws._id }, { $set: { [`${field}.stock_error`]: '', [`${field}.stock_changed`]: changed } });
        runs += 1;
      } catch (err) {
        await db.workspaces.updateOne({ _id: ws._id }, { $set: { [`${field}.stock_error`]: String(err.message).slice(0, 300) } });
      }
    }
  }
  return runs;
}

// The order's lines with the store's own product / variant ids where we know them.
async function storeLines(db, order, idKey) {
  const items = order.product_items?.length ? order.product_items : (order.items ?? []).map((i) => ({ name: i.name, qty: i.qty, price: i.price }));
  const ids = items.map((i) => i.product_id).filter(Boolean);
  const products = ids.length ? await db.products.find({ _id: { $in: ids }, workspace_id: order.workspace_id }, { [idKey]: 1, variant_list: 1 }).lean() : [];
  const byId = new Map(products.map((p) => [p._id, p]));
  return items.map((i) => {
    const p = byId.get(i.product_id);
    const v = p && (p.variant_list ?? []).find((x) => (i.sku && x.sku === i.sku));
    const title = [i.name, i.variant].filter(Boolean).join(' - ').slice(0, 250) || 'Item';
    const qty = Math.max(1, Number(i.qty) || 1);
    const price = Number(i.price) || 0;
    if (!p?.[idKey]) return { title, qty, price };
    if ((p.variant_list ?? []).length && !v?.[idKey]) return { title, qty, price }; // a size we can't match: sent as a custom line
    return { productId: p[idKey], variationId: v?.[idKey] ?? null, variantId: v?.[idKey] ?? null, simple: !v, title, qty, price };
  });
}

// Sends an approved order to the shop's store once. Returns the store_push record, or null when nothing to do.
export async function pushOrderToStore(db, config, order, { fetchImpl = globalThis.fetch } = {}) {
  if (order.draft) return null;
  const ws = await db.workspaces.findById(order.workspace_id, { 'settings.woo': 1, 'settings.shopify': 1 }).lean();
  const kind = ['shopify', 'woo'].find((k) => ws?.settings?.[k]?.push_orders === true && (ws.settings[k].url || ws.settings[k].domain));
  if (!kind) return null;
  const claimed = await db.orders.updateOne({ _id: order._id, store_push: null }, { $set: { store_push: { kind, status: 'sending', at: new Date() } } });
  if (!claimed.modifiedCount) return null; // already sent (or being sent)
  const fail = async (error) => {
    const rec = { kind, status: 'failed', error: String(error).slice(0, 300), at: new Date() };
    await db.orders.updateOne({ _id: order._id }, { $set: { store_push: rec } });
    return rec;
  };
  const creds = await storeCreds(config, kind, ws.settings[kind]);
  if (!creds) return fail('The saved store keys can no longer be read. Connect the store again');
  try {
    let lines = await storeLines(db, order, STORES[kind].idKey);
    let r;
    if (kind === 'woo') {
      r = await createWooOrder({ ...creds, order, lines, fetchImpl });
    } else {
      // A simple Shopify product has one variant; its id isn't stored, so it goes by the product's single variant.
      lines = await shopifySimpleVariants(lines, creds, fetchImpl);
      r = await createShopifyOrder({ ...creds, order, lines, fetchImpl });
    }
    const rec = { kind, status: 'sent', id: r.id, name: r.name, at: new Date() };
    await db.orders.updateOne({ _id: order._id }, { $set: { store_push: rec } });
    return rec;
  } catch (err) {
    return fail(err.message);
  }
}

async function shopifySimpleVariants(lines, creds, fetchImpl) {
  const out = [];
  for (const l of lines) {
    if (!l.simple || !l.productId) { out.push(l); continue; }
    const data = await shopifyGraphql(creds.domain, creds.token, `query($id: ID!) { product(id: $id) { variants(first: 1) { nodes { legacyResourceId } } } }`,
      { id: `gid://shopify/Product/${l.productId}` }, { fetchImpl }).catch(() => null);
    const vid = data?.product?.variants?.nodes?.[0]?.legacyResourceId;
    out.push(vid ? { ...l, variantId: vid } : { title: l.title, qty: l.qty, price: l.price });
  }
  return out;
}
