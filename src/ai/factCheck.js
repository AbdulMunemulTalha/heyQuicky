// AI-10 / AIQ-06: the last check before an AI reply goes out. Every price, discount and stock count the reply
// states must come from what the AI was given (shop information, catalog, coupons, delivery charges, the customer's
// own context and the chat itself), or be simple arithmetic on those numbers: a quantity times a price, a price plus
// delivery, two items added up, a coupon or a percentage taken off. Anything else is treated as made up, and the
// reply waits for a person instead of reaching the customer.

const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
const toAscii = (s) => String(s ?? '').replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));
const NUM = String.raw`\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?`;
const parse = (s) => Number(String(s).replace(/,/g, ''));

// Every number in a text, as written (commas and Bangla digits understood). "1-2 days" gives 1 and 2.
export function numbersIn(text) {
  const out = [];
  for (const m of toAscii(text).matchAll(new RegExp(NUM, 'g'))) {
    const n = parse(m[0]);
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

const CURRENCY = String.raw`(?:৳|tk\.?|taka|টাকা|টাকার|bdt)`;
const MONEY_BEFORE = new RegExp(String.raw`${CURRENCY}\s*(${NUM})`, 'gi');
const MONEY_AFTER = new RegExp(String.raw`(${NUM})\s*(?:/-\s*)?${CURRENCY}`, 'gi');
const SLASH_DASH = new RegExp(String.raw`(${NUM})\s*/-`, 'g');
const PERCENT = new RegExp(String.raw`(${NUM})\s*(?:%|percent|শতাংশ|পার্সেন্ট)`, 'gi');
// Matched on NFD text, so ড় written either way (one letter, or ড + nukta) starts with ছাড.
const DISCOUNT_WORD = /(off|discount|ছাড|ডিসকাউন্ট|less|sale|offer|অফার|কম)/i;
const STOCK = [
  new RegExp(String.raw`only\s+(${NUM})\s*(?:pcs?|pieces?|items?|units?|ta|ti|টা|টি|পিস)?\s*(?:left|remaining|available|in stock)`, 'gi'),
  new RegExp(String.raw`(${NUM})\s*(?:pcs?|pieces?|items?|units?|ta|ti|টা|টি|পিস)?\s*(?:left|remaining|in stock|available in stock)`, 'gi'),
  new RegExp(String.raw`(?:stock\s*(?:e|a)?|স্টকে|স্টক\s*এ)\s*(?:only|matro|মাত্র|ache|আছে)?\s*(${NUM})`, 'gi'),
  new RegExp(String.raw`(?:মাত্র|matro)\s*(${NUM})\s*(?:টা|টি|পিস|ta|ti|pcs?)\s*(?:বাকি|আছে|baki|ache)`, 'gi'),
];

// The claims a reply makes: { kind: 'price' | 'discount' | 'stock', value, text }.
export function claimsIn(reply) {
  const text = toAscii(reply);
  const claims = [];
  const seen = new Set();
  const add = (kind, m, idx = 1) => {
    const value = parse(m[idx]);
    const key = `${kind}:${m.index}`;
    if (!Number.isFinite(value) || seen.has(key)) return;
    seen.add(key);
    claims.push({ kind, value, text: m[0].trim() });
  };
  for (const m of text.matchAll(MONEY_BEFORE)) add('price', m);
  for (const m of text.matchAll(MONEY_AFTER)) add('price', m);
  for (const m of text.matchAll(SLASH_DASH)) add('price', m);
  for (const m of text.matchAll(PERCENT)) {
    // "100% cotton" is no discount: only a percentage with a discount word near it counts.
    const around = text.slice(Math.max(0, m.index - 25), m.index + m[0].length + 25);
    if (DISCOUNT_WORD.test(around.normalize('NFD'))) add('discount', m);
  }
  for (const re of STOCK) for (const m of text.matchAll(re)) add('stock', m);
  // One figure matched twice (৳ before and after) counts once.
  const uniq = new Map();
  for (const c of claims) uniq.set(`${c.kind}:${c.value}:${c.text}`, c);
  return [...uniq.values()];
}

// The same amount (paisa ignored); `round` allows a taka either way where a percentage was worked out.
const near = (a, b) => Math.abs(a - b) < 0.5;
const round = (a, b) => Math.abs(a - b) <= 1;

// What a stated amount may be: a number given to the AI, or simple arithmetic on them.
// `given` is every number the AI saw (a figure the customer wrote counts as is); arithmetic only uses `money`, the
// amounts written as money (৳, Tk, taka) in what it saw, so a phone number or a product id never makes a sum.
export function moneyAllowed(value, given, percents = [], money = given) {
  if (value === 0) return true;
  if (given.some((n) => near(value, n))) return true;
  const list = [...new Set(money.filter((n) => n > 0 && n <= 10_000_000))];
  if (list.some((n) => near(value, n))) return true;
  // Quantity × price (up to 20 pieces), and the same plus one other figure (delivery, an add-on).
  for (const p of list) for (let q = 2; q <= 20; q += 1) if (near(value, p * q)) return true;
  const small = list.slice(0, 600);
  const set = small;
  // Two figures together (price and delivery), or one taken off another (a coupon).
  for (let i = 0; i < set.length; i += 1) {
    for (let j = 0; j < set.length; j += 1) {
      const a = set[i]; const b = set[j];
      if (near(value, a + b) || near(value, a - b)) return true;
      for (let q = 2; q <= 10; q += 1) if (near(value, a * q + b) || near(value, a * q - b)) return true;
    }
  }
  // A percentage the AI was given, taken off a figure (or a total of two).
  for (const pct of percents) {
    if (!(pct > 0 && pct < 100)) continue;
    const off = 1 - pct / 100;
    for (const a of small) {
      if (round(value, a * pct / 100)) return true;
      for (let q = 1; q <= 10; q += 1) if (round(value, a * q * off)) return true;
      for (const b of small) {
        if (round(value, (a + b) * off) || round(value, a * off + b)) return true;
        for (let q = 2; q <= 10; q += 1) if (round(value, a * q * off + b)) return true;
      }
    }
  }
  // Three figures added up (e.g. two items and delivery), checked last because it's the widest.
  if (set.length <= 150) {
    for (const a of set) for (const b of set) for (const c of set) if (near(value, a + b + c)) return true;
  }
  return false;
}

// Checks a reply against everything the AI was given. `given` is a list of texts (system prompt, context, the chat).
// Returns null when the reply is fine, or { type, claim, reason } for the first made-up figure.
export function checkReply(reply, given) {
  if (!reply) return null;
  const claims = claimsIn(reply);
  if (!claims.length) return null;
  const source = given.filter(Boolean).join('\n');
  const numbers = numbersIn(source);
  const percents = [];
  for (const m of toAscii(source).matchAll(PERCENT)) percents.push(parse(m[1]));
  const stated = claimsIn(source);
  const money = stated.filter((c) => c.kind === 'price').map((c) => c.value);
  // Stock counts only from where the catalog or the chat states stock ("only 2 left"), never from "3-5 days".
  const stock = stated.filter((c) => c.kind === 'stock').map((c) => c.value);
  for (const c of claims) {
    if (c.kind === 'price' && !moneyAllowed(c.value, numbers, percents, money)) {
      return { type: 'invented_price', claim: c.text, reason: `The AI's reply said ${c.text}, which doesn't match the shop's prices, delivery charges or offers.` };
    }
    if (c.kind === 'discount' && !percents.some((p) => near(c.value, p))) {
      return { type: 'invented_discount', claim: c.text, reason: `The AI's reply offered ${c.text}, but the shop has no such discount.` };
    }
    if (c.kind === 'stock' && !stock.includes(c.value)) {
      return { type: 'invented_stock', claim: c.text, reason: `The AI's reply said "${c.text}", but the catalog doesn't show that stock.` };
    }
  }
  return null;
}
