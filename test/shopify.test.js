import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { createApp } from '../src/app.js';
import { createAdapters } from '../src/adapters/index.js';
import { shopifyDomain, productFromShopify, e164 } from '../src/dashboard/shopify.js';
import { autoSyncStores, pushOrderToStore } from '../src/dashboard/storeSync.js';
import { encryptSecret } from '../src/secrets.js';

const TOKEN = `shpat_${'a1'.repeat(16)}`;
const TOKEN_KEY = 'a'.repeat(64);

const TEE = { legacyResourceId: '501', title: 'Plain Tee', descriptionHtml: '<p>Soft &amp; light</p>', productType: 'T-shirt', tracksInventory: true,
  options: [{ name: 'Title', optionValues: [{ name: 'Default Title' }] }], media: { nodes: [{ image: { url: 'https://cdn.shopify.com/t.jpg' } }, {}] },
  variants: { nodes: [{ legacyResourceId: '9001', sku: 'TEE-1', price: '550.00', compareAtPrice: '700.00', inventoryQuantity: 4, selectedOptions: [{ name: 'Title', value: 'Default Title' }] }] } };
const SAREE = (stockRed = 2) => ({ legacyResourceId: '502', title: 'Jamdani Saree', descriptionHtml: '', productType: 'Saree', tracksInventory: true,
  options: [{ name: 'Colour', optionValues: [{ name: 'Red' }, { name: 'Blue' }] }], media: { nodes: [] },
  variants: { nodes: [
    { legacyResourceId: '9101', sku: 'JS-R', price: '4500.00', compareAtPrice: null, inventoryQuantity: stockRed, selectedOptions: [{ name: 'Colour', value: 'Red' }] },
    { legacyResourceId: '9102', sku: '', price: '4700.00', compareAtPrice: '5000.00', inventoryQuantity: -3, selectedOptions: [{ name: 'Colour', value: 'Blue' }] },
  ] } });

test('Shopify addresses and products', () => {
  assert.equal(shopifyDomain('MyStore'), 'mystore.myshopify.com');
  assert.equal(shopifyDomain('https://mystore.myshopify.com/admin/products'), 'mystore.myshopify.com');
  assert.equal(shopifyDomain('admin.shopify.com/store/mystore'), 'mystore.myshopify.com');
  assert.throws(() => shopifyDomain('mystore.com'), /myshopify/);
  assert.throws(() => shopifyDomain('evil.myshopify.com.attacker.io'), /myshopify/);
  assert.throws(() => shopifyDomain(''), /Enter/);
  assert.equal(e164('01711-000000'), '+8801711000000');
  assert.equal(e164('+880 1711 000000'), '+8801711000000');

  const t = productFromShopify(TEE);
  assert.deepEqual([t.shopify_id, t.name, t.price, t.compare_at, t.code, t.category, t.in_stock, t.variant_list.length], [501, 'Plain Tee', 550, 700, 'TEE-1', 'T-shirt', true, 0]);
  assert.deepEqual(t.photos, ['https://cdn.shopify.com/t.jpg']);
  assert.equal(t.description, 'Soft & light');
  const s = productFromShopify(SAREE());
  assert.deepEqual(s.options, [{ name: 'Colour', values: ['Red', 'Blue'] }]);
  assert.deepEqual(s.variant_list.map((v) => [v.sku, v.options.Colour, v.price, v.stock, v.shopify_id]), [['JS-R', 'Red', 4500, 2, 9101], ['S9102', 'Blue', 4700, 0, 9102]]);
  assert.deepEqual([s.price, s.compare_at], [4500, 5000]);
  assert.equal(productFromShopify({ ...TEE, variants: { nodes: [] } }), null);
});

function fakeShopify() {
  const state = { calls: [], token: null, stockRed: 2, orders: [], status: 200 };
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(url);
    if (!u.hostname.endsWith('.myshopify.com')) return fetch(url, opts);
    state.token = opts.headers?.['x-shopify-access-token'];
    if (state.status !== 200) return { ok: false, status: state.status, json: async () => ({}) };
    const { query, variables } = JSON.parse(opts.body);
    state.calls.push(query.match(/(query|mutation) (\w+)?/)?.[2] ?? 'anon');
    const ok = (data) => ({ ok: true, status: 200, json: async () => ({ data }) });
    if (query.includes('orderCreate')) { state.orders.push(variables); return ok({ orderCreate: { order: { legacyResourceId: '777', name: '#1001' }, userErrors: [] } }); }
    if (query.includes('product(id:')) return ok({ product: { variants: { nodes: [{ legacyResourceId: '9001' }] } } });
    // Two pages, so pagination is followed.
    if (!variables.after) return ok({ products: { pageInfo: { hasNextPage: true, endCursor: 'c1' }, nodes: [TEE] } });
    return ok({ products: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [SAREE(state.stockRed), { ...TEE, legacyResourceId: '503', title: 'No price', variants: { nodes: [{ legacyResourceId: '1', price: 'x', selectedOptions: [] }] } }] } });
  };
  return { state, fetchImpl };
}

test('INT-01 Shopify: connect, import, switches, automatic stock, orders sent once', async () => {
  const shop = fakeShopify();
  const ctx = await setup({ env: { DRY_RUN: '1', TOKEN_ENCRYPTION_KEY: TOKEN_KEY } });
  const app = createApp(ctx.db, ctx.config, { aiProvider: null, adapters: createAdapters({ ADAPTERS: 'fake' }), clientDir: '/nonexistent', fetchImpl: shop.fetchImpl });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}/api/dash`;
  const call = async (path, { method = 'GET', body, token } = {}) => {
    const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const owner = (await call('/auth/login', { method: 'POST', body: { login: 'owner@shop.test', password: 'password123' } })).body.token;
  try {
    assert.deepEqual((await call('/catalog/shopify', { token: owner })).body, { connected: false });
    assert.equal((await call('/catalog/shopify', { method: 'POST', token: owner, body: { url: 'mystore', token: 'nope' } })).status, 400);
    shop.state.status = 401;
    let r = await call('/catalog/shopify', { method: 'POST', token: owner, body: { url: 'mystore', token: TOKEN } });
    assert.match(r.body.error, /refused the token/);
    assert.equal((await call('/catalog/shopify', { token: owner })).body.connected, false, 'nothing saved on a wrong token');

    shop.state.status = 200;
    r = await call('/catalog/shopify', { method: 'POST', token: owner, body: { url: 'mystore', token: TOKEN } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.last, { added: 2, updated: 0, skipped: 1, more: false });
    assert.deepEqual([r.body.url, r.body.keyEnd, r.body.autoStock, r.body.pushOrders], ['mystore.myshopify.com', 'a1a1', true, false]);
    assert.equal(shop.state.token, TOKEN);
    assert.equal(JSON.stringify((await ctx.db.workspaces.findById(ctx.ws).lean()).settings.shopify).includes(TOKEN), false, 'token stored encrypted');
    const saree = await ctx.db.products.findOne({ workspace_id: ctx.ws, shopify_id: 502 }).lean();
    assert.equal(saree.variant_list.length, 2);

    // Sync now again: nothing duplicated.
    r = await call('/catalog/shopify/sync', { method: 'POST', token: owner });
    assert.deepEqual(r.body.last, { added: 0, updated: 2, skipped: 1, more: false });

    // Automatic stock: a shop edit to the name stays, the stock follows the store.
    await ctx.db.products.updateOne({ _id: saree._id }, { $set: { name: 'Dhakai Jamdani' } });
    shop.state.stockRed = 0;
    assert.equal(await autoSyncStores(ctx.db, ctx.config, { fetchImpl: shop.fetchImpl }), 1);
    let fresh = await ctx.db.products.findById(saree._id).lean();
    assert.deepEqual([fresh.name, fresh.variant_list[0].stock, fresh.in_stock], ['Dhakai Jamdani', 0, false]);
    assert.equal(await autoSyncStores(ctx.db, ctx.config, { fetchImpl: shop.fetchImpl }), 0, 'not again within 30 minutes');
    shop.state.stockRed = 5;
    assert.equal(await autoSyncStores(ctx.db, ctx.config, { fetchImpl: shop.fetchImpl, now: new Date(Date.now() + 31 * 60_000) }), 1);
    fresh = await ctx.db.products.findById(saree._id).lean();
    assert.deepEqual([fresh.variant_list[0].stock, fresh.in_stock], [5, true]);

    // Turning automatic stock off stops it.
    r = await call('/catalog/store/shopify', { method: 'PATCH', token: owner, body: { autoStock: false } });
    assert.equal(r.body.autoStock, false);
    assert.equal(await autoSyncStores(ctx.db, ctx.config, { fetchImpl: shop.fetchImpl, now: new Date(Date.now() + 120 * 60_000) }), 0);
    assert.equal((await call('/catalog/store/nope', { method: 'PATCH', token: owner, body: { autoStock: false } })).status, 404);

    // Orders: off by default, nothing sent.
    const tee = await ctx.db.products.findOne({ workspace_id: ctx.ws, shopify_id: 501 }).lean();
    const orderFields = { workspace_id: ctx.ws, customer_name: 'Rina', phone: '01711000000', address: 'House 4, Road 2, Dhanmondi', area: 'inside_dhaka', district: 'Dhaka',
      items: [{ name: 'Plain Tee', qty: 2, price: 550 }, { name: 'Jamdani Saree', qty: 1, price: 4500 }], subtotal: 5600, delivery_charge: 60, cod_amount: 5660, status: 'approved',
      product_items: [{ product_id: tee._id, name: 'Plain Tee', qty: 2, price: 550 }, { product_id: saree._id, name: 'Jamdani Saree', variant: 'Red', sku: 'JS-R', qty: 1, price: 4500 }, { name: 'Gift wrap', qty: 1, price: 50 }] };
    const o1 = (await ctx.db.insert(ctx.db.orders, orderFields)).id;
    assert.equal(await pushOrderToStore(ctx.db, ctx.config, await ctx.db.orders.findById(o1).lean(), { fetchImpl: shop.fetchImpl }), null);

    r = await call('/catalog/store/shopify', { method: 'PATCH', token: owner, body: { pushOrders: true } });
    assert.equal(r.body.pushOrders, true);
    const rec = await pushOrderToStore(ctx.db, ctx.config, await ctx.db.orders.findById(o1).lean(), { fetchImpl: shop.fetchImpl });
    assert.deepEqual([rec.status, rec.id, rec.name, rec.kind], ['sent', '777', '#1001', 'shopify'], JSON.stringify(rec));
    const sent = shop.state.orders[0];
    assert.deepEqual(sent.order.lineItems.map((l) => l.variantId ?? l.title), ['gid://shopify/ProductVariant/9001', 'gid://shopify/ProductVariant/9101', 'Gift wrap']);
    assert.equal(sent.order.shippingAddress.phone, '+8801711000000');
    assert.equal(sent.order.financialStatus, 'PENDING');
    assert.equal(sent.options.inventoryBehaviour, 'DECREMENT_OBEYING_POLICY');
    assert.match(sent.order.note, /Cash to collect: 5660 taka/);
    assert.equal((await ctx.db.orders.findById(o1).lean()).store_push.status, 'sent');
    assert.equal(await pushOrderToStore(ctx.db, ctx.config, await ctx.db.orders.findById(o1).lean(), { fetchImpl: shop.fetchImpl }), null, 'never twice');
    assert.equal(shop.state.orders.length, 1);

    // Disconnect keeps the products.
    assert.deepEqual((await call('/catalog/shopify', { method: 'DELETE', token: owner })).body, { connected: false });
    assert.equal(await ctx.db.products.countDocuments({ workspace_id: ctx.ws, shopify_id: { $ne: null } }), 2);
  } finally {
    await new Promise((r) => { app.io.close(); app.server.close(r); });
  }
});

test('INT-01 WooCommerce: approved orders go to the store; a read-only key is reported clearly', async () => {
  const ctx = await setup({ env: { TOKEN_ENCRYPTION_KEY: TOKEN_KEY } });
  const STORE = 'https://93.184.216.34';
  await ctx.db.workspaces.updateOne({ _id: ctx.ws }, { $set: { settings: { woo: { url: STORE, key: encryptSecret(`ck_${'1'.repeat(40)}`, ctx.config.tokenKey), secret: encryptSecret(`cs_${'2'.repeat(40)}`, ctx.config.tokenKey), push_orders: true } } } });
  const panjabi = (await ctx.db.insert(ctx.db.products, { workspace_id: ctx.ws, name: 'Eid Panjabi', price: 1800, woo_id: 12, variant_list: [{ sku: 'EP-M', options: { Size: 'M' }, price: 1800, stock: 3, reserved: 0, woo_id: 121 }] })).id;
  const bodies = [];
  let status = 201;
  const fetchImpl = async (url, opts) => { bodies.push({ url, body: JSON.parse(opts.body) }); return { ok: status < 300, status, json: async () => (status < 300 ? { id: 55, number: '55' } : { message: 'no' }) }; };
  const make = async () => (await ctx.db.insert(ctx.db.orders, { workspace_id: ctx.ws, customer_name: 'Rina', phone: '01711000000', address: 'Dhanmondi', area: 'inside_dhaka', items: [{ name: 'Eid Panjabi', qty: 1, price: 1800 }],
    subtotal: 1800, delivery_charge: 60, cod_amount: 1860, status: 'approved', product_items: [{ product_id: panjabi, name: 'Eid Panjabi', variant: 'M', sku: 'EP-M', qty: 1, price: 1800 }] })).id;

  const a = await make();
  const rec = await pushOrderToStore(ctx.db, ctx.config, await ctx.db.orders.findById(a).lean(), { fetchImpl });
  assert.deepEqual([rec.status, rec.id, rec.name], ['sent', '55', '#55']);
  assert.equal(bodies[0].url, `${STORE}/wp-json/wc/v3/orders`);
  assert.deepEqual(bodies[0].body.line_items, [{ product_id: 12, variation_id: 121, quantity: 1 }]);
  assert.equal(bodies[0].body.payment_method, 'cod');

  status = 401;
  const b = await make();
  const bad = await pushOrderToStore(ctx.db, ctx.config, await ctx.db.orders.findById(b).lean(), { fetchImpl });
  assert.equal(bad.status, 'failed');
  assert.match(bad.error, /Read\/Write/);
});
