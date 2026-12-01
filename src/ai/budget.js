import { asciiDigits } from '../dashboard/util.js';

// AI-13: the most a customer said they want to spend, from their message, in taka. Understands English, Banglish
// and Bangla, with English or Bangla digits: "gift for my brother under ৳1,500", "budget 2k", "1500 er moddhe",
// "১৫০০ টাকার মধ্যে", "দুই হাজার"-style words are not read (only digits). Null when no budget is given.
const NUM = String.raw`(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(k|হাজার|hajar|hazar)?`;
const CUR = String.raw`(?:৳|tk\.?|taka|টাকা|টাকার|takar)?`;
const BEFORE = new RegExp(String.raw`(?:under|below|less than|within|up ?to|max(?:imum)?|budget|বাজেট|সর্বোচ্চ)\s*(?:of|is|:)?\s*${CUR}\s*${NUM}`, 'i');
const AFTER = new RegExp(String.raw`${NUM}\s*${CUR}\s*(?:er|এর)?\s*(?:moddhe|modhe|moddhey|vitore|bhitore|niche|nice|within|or less|max|মধ্যে|ভিতরে|ভেতরে|নিচে)`, 'i');

export function budgetFrom(text) {
  const s = asciiDigits(String(text ?? ''));
  const m = s.match(BEFORE) ?? s.match(AFTER);
  if (!m) return null;
  let n = Number(m[1].replace(/,/g, ''));
  if (m[2]) n *= 1000;
  return Number.isFinite(n) && n >= 50 && n <= 10_000_000 ? Math.round(n) : null;
}

// Products within the budget (the price the customer pays now). No budget: all of them.
export const withinBudget = (products, budget) => (budget ? products.filter((p) => Number(p.price) <= budget) : products);
