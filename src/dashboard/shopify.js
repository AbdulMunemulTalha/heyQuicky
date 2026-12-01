import { InboxError } from '../inbox.js';
import { plainText } from './woo.js';

// INT-01 · Shopify. The shop makes a custom app in Shopify admin (Settings → Apps and sales channels → Develop apps),
// gives it read_products, read_inventory (and write_orders to send orders), installs it and copies the Admin API
// access token. Only https://<name>.myshopify.com is ever called, so the address can't point anywhere else.

export const SHOPIFY_API = '2025-07';
const PAGE = 10; // products per request; keeps each query well under Shopify's cost limit
const MAX_PAGES = 50; // 500 products at most
const TIMEOUT = 20_000;

// "mystore", "mystore.myshopify.com", "https://mystore.myshopify.com/admin" → "mystore.myshopify.com".
export function shopifyDomain(input) {
  let raw = String(input ?? '').trim().toLowerCase();
  if (!raw) throw new InboxError(400, 'Enter your Shopify address, e.g. mystore.myshopify.com');
  raw = raw.replace(/^[a-z]+:\/\//, '').replace(/^admin\.shopify\.com\/store\//, '').split(/[/?#]/)[0];
  if (/^[a-z0-9][a-z0-9-]{1,60}$/.test(raw)) raw = `${raw}.myshopify.com`;
  if (!/^[a-z0-9][a-z0-9-]{1,60}\.myshopify\.com$/.test(raw)) {
    throw new InboxError(400, 'Use your .myshopify.com address. You see it in Shopify admin under Settings → Domains');
  }
  return raw;
}

export const validShopifyToken = (s) => /^shp(at|ca|pa)_[A-Za-z0-9]{20,64}$/.test(String(s ?? ''));

// One GraphQL call. Retries a couple of times when Shopify says the shop is busy (THROTTLED).
export async function shopifyGraphql(domain, token, query, variables = {}, { fetchImpl = fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    let res;
    try {
      res = await fetchImpl(`https://${domain}/admin/api/${SHOPIFY_API}/graphql.json`, {
        method: 'POST',
        headers: { 'x-shopify-access-token': token, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ query, variables }), redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT),
      });
    } catch {
      throw new InboxError(502, "We couldn't reach your Shopify store. Try again in a moment");
    }
    if (res.status === 401 || res.status === 403) throw new InboxError(400, 'Shopify refused the token. Check the Admin API access token and that the app is installed');
    if (res.status === 404 || (res.status >= 300 && res.status < 400)) throw new InboxError(400, "We couldn't find a Shopify store at that address");
    if (res.status === 429 && attempt < 3) { await wait(2000); continue; }
    if (!res.ok) throw new InboxError(502, `Shopify answered with an error (${res.status}). Try again in a moment`);
    const body = await res.json().catch(() => null);
    if (!body) throw new InboxError(502, "Shopify's answer couldn't be read. Try again in a moment");
    const errors = body.errors ?? [];
    if (errors.some((e) => e?.extensions?.code === 'THROTTLED') && attempt < 3) { await wait(2000); continue; }
    if (errors.some((e) => e?.extensions?.code === 'ACCESS_DENIED' || /access denied|scope/i.test(e?.message ?? ''))) {
      throw new InboxError(400, 'The Shopify app is missing a permission. Give it read_products and read_inventory (and write_orders to send orders), then install it again');
    }
    if (errors.length && !body.data) throw new InboxError(502, `Shopify: ${errors[0]?.message ?? 'unknown error'}`);
    return body.data;
  }
}

const PRODUCTS = `query Products($first: Int!, $after: String) {
  products(first: $first, after: $after, query: "status:active") {
    pageInfo { hasNextPage endCursor }
    nodes {
      legacyResourceId title descriptionHtml productType tracksInventory
      options { name optionValues { name } }
      media(first: 6) { nodes { ... on MediaImage { image { url } } } }
      variants(first: 80) { nodes { legacyResourceId sku price compareAtPrice inventoryQuantity selectedOptions { name value } } }
    }
  }
}`;

const taka = (v) => { const n = Number.parseFloat(v); return Number.isFinite(n) && n >= 0 ? Math.round(n) : null; };

// One Shopify product → a HeyQuicky catalog product. Null when it can't be sold (no price).
export function productFromShopify(p) {
  const name = plainText(p.title).slice(0, 120);
  if (!name) return null;
  const variants = p.variants?.nodes ?? [];
  if (!variants.length) return null;
  const stockOf = (v) => (p.tracksInventory && Number.isFinite(v.inventoryQuantity) ? Math.max(0, v.inventoryQuantity) : null);
  const photos = (p.media?.nodes ?? []).map((m) => m?.image?.url).filter((s) => /^https:\/\//.test(s ?? '')).slice(0, 8);
  const base = {
    shopify_id: Number(p.legacyResourceId), name, description: plainText(p.descriptionHtml).slice(0, 1000), photos,
    category: plainText(p.productType ?? '').slice(0, 60),
  };
  // A product without real options has one variant called "Default Title".
  const real = (p.options ?? []).filter((o) => !(o.name === 'Title' && o.optionValues?.length === 1 && o.optionValues[0].name === 'Default Title'));
  if (!real.length) {
    const v = variants[0];
    const price = taka(v.price);
    if (price === null) return null;
    const compare = taka(v.compareAtPrice);
    const stock = stockOf(v);
    return { ...base, code: String(v.sku ?? '').slice(0, 40), price, compare_at: compare && compare > price ? compare : null, options: [], variant_list: [], in_stock: stock !== 0, variants: '' };
  }
  const options = real.map((o) => ({ name: plainText(o.name).slice(0, 30), values: (o.optionValues ?? []).map((x) => plainText(x.name).slice(0, 30)) }));
  const variant_list = [];
  for (const v of variants) {
    const vp = taka(v.price);
    if (vp === null) continue;
    const picked = {};
    for (const s of v.selectedOptions ?? []) if (real.some((o) => o.name === s.name)) picked[plainText(s.name).slice(0, 30)] = plainText(s.value).slice(0, 30);
    variant_list.push({ sku: String(v.sku || `S${v.legacyResourceId}`).slice(0, 40), options: picked, price: vp, stock: stockOf(v), reserved: 0, shopify_id: Number(v.legacyResourceId) });
  }
  if (!variant_list.length) return null;
  const cheapest = Math.min(...variant_list.map((v) => v.price));
  const compares = variants.map((v) => taka(v.compareAtPrice)).filter((n) => n !== null);
  const compare = compares.length ? Math.max(...compares) : null;
  return {
    ...base, code: '', price: cheapest, compare_at: compare && compare > cheapest ? compare : null, options, variant_list,
    in_stock: variant_list.some((v) => v.stock === null || v.stock > 0),
    variants: options.map((o) => o.values.join(', ')).join(' / ').slice(0, 300),
  };
}

// All active products, mapped to catalog products.
export async function fetchShopifyProducts({ domain, token, fetchImpl = fetch, wait }) {
  const products = [];
  let skipped = 0;
  let after = null;
  let more = false;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const data = await shopifyGraphql(domain, token, PRODUCTS, { first: PAGE, after }, { fetchImpl, wait });
    const conn = data?.products;
    if (!conn) throw new InboxError(400, "That address didn't answer like a Shopify store");
    for (const p of conn.nodes ?? []) {
      const mapped = productFromShopify(p);
      if (mapped) products.push(mapped); else skipped += 1;
    }
    if (!conn.pageInfo?.hasNextPage) { more = false; break; }
    after = conn.pageInfo.endCursor;
    more = true;
  }
  return { products, skipped, more };
}

// Bangladeshi mobile numbers in the international form Shopify expects.
export function e164(phone) {
  const d = String(phone ?? '').replace(/[^\d]/g, '');
  if (/^8801\d{9}$/.test(d)) return `+${d}`;
  if (/^01\d{9}$/.test(d)) return `+88${d}`;
  return '';
}

const ORDER_CREATE = `mutation OrderCreate($order: OrderCreateOrderInput!, $options: OrderCreateOptionsInput) {
  orderCreate(order: $order, options: $options) { order { legacyResourceId name } userErrors { field message } }
}`;

// Creates the order in Shopify (cash on delivery, payment pending) and lowers Shopify's stock.
// lines: [{ variantId (Shopify variant id) | null, title, qty, price }]
export async function createShopifyOrder({ domain, token, order, lines, fetchImpl = fetch, wait }) {
  const money = (n) => ({ shopMoney: { amount: String(Number(n) || 0), currencyCode: 'BDT' } });
  const phone = e164(order.phone);
  const input = {
    currency: 'BDT',
    lineItems: lines.map((l) => (l.variantId
      ? { variantId: `gid://shopify/ProductVariant/${l.variantId}`, quantity: l.qty }
      : { title: l.title, quantity: l.qty, priceSet: money(l.price) })),
    shippingAddress: { firstName: order.customer_name, address1: order.address, city: order.district || order.thana || 'Bangladesh', countryCode: 'BD', ...(phone ? { phone } : {}) },
    shippingLines: order.delivery_charge ? [{ title: 'Delivery', priceSet: money(order.delivery_charge) }] : [],
    financialStatus: 'PENDING',
    note: [`HeyQuicky order #${order.number ?? order._id}`, order.note, order.discount ? `Discount given: ${order.discount} taka` : '', order.advance_paid ? `Advance paid: ${order.advance_paid} taka` : '', `Cash to collect: ${order.cod_amount} taka`].filter(Boolean).join('\n'),
    tags: ['HeyQuicky'],
    sourceIdentifier: `heyquicky-${order._id}`,
  };
  const data = await shopifyGraphql(domain, token, ORDER_CREATE, { order: input, options: { inventoryBehaviour: 'DECREMENT_OBEYING_POLICY' } }, { fetchImpl, wait });
  const r = data?.orderCreate;
  if (r?.userErrors?.length) throw new InboxError(400, `Shopify: ${r.userErrors[0].message}`);
  if (!r?.order) throw new InboxError(502, "Shopify didn't create the order");
  return { id: String(r.order.legacyResourceId), name: r.order.name ?? '' };
}
