import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSystemPrompt } from '../src/ai/prompt.js';
import { bnDays, orderSummary } from '../src/platforms/rich.js';
import { daysFor } from '../src/dashboard/orderBuild.js';

test('ORD-08: the AI knows every zone\'s charge and delivery time, and tells the customer', () => {
  const ws = { name: 'Nokshi', delivery_inside_dhaka: 70, delivery_outside_dhaka: 130, delivery_inside_days: '1-2', settings: { suburbs_charge: 100, suburbs_days: '2-3 days' } };
  const p = buildSystemPrompt({ workspace: ws, products: [], savedReplies: [] });
  const text = typeof p === 'string' ? p : p.map((b) => b.text).join('\n');
  assert.match(text, /inside Dhaka: ৳70, delivered in 1-2 days; Dhaka suburbs[^:]*: ৳100, delivered in 2-3 days; outside Dhaka: ৳130, delivered in 3-5 days/);
  assert.doesNotMatch(text, /days days/);
  assert.match(text, /tell them the delivery charge and how many days delivery takes for their zone/);
  assert.equal(daysFor(ws, 'dhaka_suburbs'), '2-3 days');
  assert.equal(daysFor(ws, 'nowhere'), '');
});

test('the order summary card shows the delivery time in Bangla', () => {
  assert.equal(bnDays('1-2 days'), '১–২ দিনে');
  assert.equal(bnDays('2-3'), '২–৩ দিনে');
  assert.equal(bnDays(''), '');
  const order = { _id: 1, number: 1042, status: 'pending', items: [{ name: 'Kurti', qty: 1, price: 1450 }], subtotal: 1450, delivery_charge: 70 };
  assert.match(orderSummary(order, { deliveryDays: '1-2 days' }).text, /ডেলিভারি: ৳70 · ১–২ দিনে/);
  assert.match(orderSummary(order).text, /ডেলিভারি: ৳70\n/, 'no time, no extra text');
});
