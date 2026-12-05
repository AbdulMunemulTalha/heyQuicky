import { Router } from 'express';
import { ONBOARDING_STEPS } from '../../../src/db.js';
import { STAGES, leadActivity } from '../../../src/leads.js';
import { record } from '../audit.js';
import { need } from '../permissions.js';
import { CALL_OUTCOMES } from './funnel.js';
import { LOST_REASONS } from './leadExtras.js';

const DAY = 86_400_000;
const PAGE = 50;
export const STEP_LABEL = { account: 'Account', channels: 'Connect page', business: 'Business type', shop: 'Shop details', assistant: 'AI assistant', products: 'Products',
  payments: 'Payments', team: 'Team', test: 'Test chat', live: 'Go live', done: 'Done' };
// The stage tabs on the Leads frame. Paid includes repeat payers; churned and lost share a tab.
export const TABS = [['all', null], ['captured', ['captured']], ['signed_up', ['signed_up']], ['page_connected', ['page_connected']],
  ['onboarding_complete', ['onboarding_complete']], ['first_ai_order', ['first_ai_order']], ['paid', ['paid', 'repeat_paid']], ['churned', ['churned', 'lost']]];
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Where a lead came from, from its first visit.
export function sourceOf(a) {
  if (!a) return 'direct';
  const src = String(a.utm_source ?? '').toLowerCase();
  const ref = String(a.referrer ?? '').toLowerCase();
  if (a.fbclid || a.fbc || /facebook|meta|instagram|^fb$|^ig$/.test(src)) return String(a.utm_medium ?? '').match(/paid|cpc|ad/) || a.fbclid ? 'meta_ad' : 'social';
  if (String(a.utm_medium ?? '').toLowerCase() === 'referral' || src === 'referral') return 'referral';
  if (/google|bing|duckduckgo|yahoo/.test(ref) || /google/.test(src)) return 'search';
  if (ref || src) return 'other';
  return 'direct';
}
const SOURCE_MATCH = {
  meta_ad: { $or: [{ 'first_attribution.fbclid': { $nin: [null, ''] } }, { 'first_attribution.utm_medium': { $in: ['paid', 'cpc', 'ad', 'paid_social'] }, 'first_attribution.utm_source': { $in: ['facebook', 'meta', 'instagram', 'fb', 'ig'] } }] },
  referral: { $or: [{ 'first_attribution.utm_medium': 'referral' }, { 'first_attribution.utm_source': 'referral' }] },
  search: { $or: [{ 'first_attribution.referrer': /google|bing|duckduckgo|yahoo/i }, { 'first_attribution.utm_source': /google/i }] },
  direct: { $or: [{ first_attribution: null }, { 'first_attribution.utm_source': { $in: [null, ''] }, 'first_attribution.referrer': { $in: [null, ''] }, 'first_attribution.fbclid': { $in: [null, ''] } }] },
};
const stepOf = (n) => (n ? { n, key: ONBOARDING_STEPS[n - 1], label: STEP_LABEL[ONBOARDING_STEPS[n - 1]] ?? `Step ${n}` } : null);

// Leads stage tabs, list and detail (LD-03 to LD-10, P0 parts).
export function leadRoutes(db) {
  const router = Router();

  router.get('/leads', need('view', 'see'), async (req, res) => {
    const now = new Date();
    const days = req.query.days === 'all' ? null : [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    const base = { ...(days ? { created_at: { $gte: new Date(now - days * DAY) } } : {}), ...(req.query.optedOut === '1' ? {} : { do_not_contact: { $ne: true } }) };
    const where = { ...base };
    const and = [];
    const tab = TABS.find(([k]) => k === req.query.stage) ?? TABS[0];
    if (tab[1]) where.stage = { $in: tab[1] };
    const q = String(req.query.q ?? '').trim().slice(0, 60);
    if (q) { const r = new RegExp(escape(q), 'i'); and.push({ $or: [{ name: r }, { business_name: r }, { email: r }, { phone: r }] }); }
    if (SOURCE_MATCH[req.query.source]) and.push(SOURCE_MATCH[req.query.source]);
    const step = Number(req.query.step);
    if (step >= 1 && step <= ONBOARDING_STEPS.length) where.last_onboarding_step = step;
    const stuck = { '1d': DAY, '3d': 3 * DAY, '7d': 7 * DAY }[req.query.stuck];
    const tag = String(req.query.tag ?? '').trim().toLowerCase().slice(0, 30);
    if (tag) where.tags = tag;
    if (req.query.owner === 'me') where.owner_staff_id = req.staff.id;
    else if (req.query.owner === 'none') where.owner_staff_id = null;
    if (req.query.callbacks === 'due') where.next_callback_at = { $ne: null, $lte: new Date(now.getTime() + 2 * 3_600_000) };
    if (stuck) and.push({ $or: [{ last_activity_at: { $lt: new Date(now - stuck) } }, { last_activity_at: null, created_at: { $lt: new Date(now - stuck) } }] }, { stage: { $nin: ['paid', 'repeat_paid', 'churned', 'lost'] } });
    if (and.length) where.$and = and;
    const page = Math.max(1, Number(req.query.page) || 1);
    const [rows, total, counts, optedOut] = await Promise.all([
      db.leads.find(where).sort({ last_activity_at: -1, updated_at: -1 }).skip((page - 1) * PAGE).limit(PAGE).lean(),
      db.leads.countDocuments(where),
      db.leads.aggregate([{ $match: base }, { $group: { _id: '$stage', n: { $sum: 1 } } }]),
      db.leads.countDocuments({ ...(days ? { created_at: base.created_at } : {}), do_not_contact: true }),
    ]);
    const c = Object.fromEntries(counts.map((x) => [x._id ?? 'captured', x.n]));
    const staffIds = [...new Set(rows.map((l) => l.owner_staff_id).filter(Boolean))];
    const staffName = new Map(staffIds.length ? (await db.adminUsers.find({ _id: { $in: staffIds } }, { name: 1 }).lean()).map((s) => [s._id, s.name]) : []);
    const callbacksDue = await db.leads.countDocuments({ next_callback_at: { $ne: null, $lte: now }, do_not_contact: { $ne: true } });
    const tabs = Object.fromEntries(TABS.map(([k, stages]) => [k, stages ? stages.reduce((s, st) => s + (c[st] ?? 0), 0) : Object.values(c).reduce((s, n) => s + n, 0)]));
    res.json({
      tabs, total, page, pages: Math.max(1, Math.ceil(total / PAGE)), optedOut, callbacksDue,
      leads: rows.map((l) => ({ id: l._id, name: l.name, business: l.business_name, phone: l.phone, email: l.email, stage: l.stage ?? 'captured', step: stepOf(l.last_onboarding_step),
        source: sourceOf(l.first_attribution), campaign: l.first_attribution?.utm_campaign ?? '', lastSeen: l.last_activity_at ?? l.updated_at ?? l.created_at, shopId: l.shop_id ?? l.workspace_id, dnc: Boolean(l.do_not_contact),
        owner: l.owner_staff_id ? { id: l.owner_staff_id, name: staffName.get(l.owner_staff_id) ?? '' } : null, lastCall: l.last_call ? { outcome: l.last_call.outcome, label: CALL_OUTCOMES[l.last_call.outcome], at: l.last_call.at } : null,
        nextCallback: l.next_callback_at ?? null, tags: l.tags ?? [] })),
    });
  });

  router.get('/leads/:id', need('view', 'see'), async (req, res) => {
    const l = await db.leads.findById(String(req.params.id)).lean();
    if (!l) return res.status(404).json({ error: 'No such lead' });
    const shopId = l.shop_id ?? l.workspace_id;
    const [events, activities, fields, shop, dupes, pays] = await Promise.all([
      db.leadStageEvents.find({ lead_id: l._id }).sort({ at: 1 }).lean(),
      db.leadActivities.find({ lead_id: l._id }).sort({ at: -1 }).limit(50).lean(),
      db.leadFieldHistory.find({ lead_id: l._id, old_value: { $nin: [null, ''] } }).sort({ at: -1 }).limit(20).lean(),
      shopId ? db.workspaces.findById(shopId, { name: 1, plan: 1, status: 1 }).lean() : null,
      db.leads.find({ _id: { $nin: [l._id, ...(l.not_duplicates ?? [])] }, $or: [...(l.phone ? [{ phone: l.phone }] : []), ...(l.email ? [{ email: l.email }] : []), { _id: '\u0000never' }] }, { name: 1, created_at: 1, stage: 1 }).limit(3).lean(),
      shopId ? db.platformPayments.find({ shop_id: shopId }, { status: 1, amount_bdt: 1, gateway: 1, purpose: 1, created_at: 1 }).sort({ created_at: -1 }).limit(5).lean() : [],
    ]);
    const staffIds = [...new Set([l.owner_staff_id, ...activities.map((a) => a.staff_id)].filter(Boolean))];
    const staffRows = staffIds.length ? await db.adminUsers.find({ _id: { $in: staffIds } }, { name: 1 }).lean() : [];
    const staffName = new Map(staffRows.map((s) => [s._id, s.name]));
    const owner = staffRows.find((s) => s._id === l.owner_staff_id) ?? null;
    const reached = new Map();
    for (const e of events) if (!reached.has(e.to_stage)) reached.set(e.to_stage, e.at);
    if (!reached.has('captured')) reached.set('captured', l.created_at);
    const first = l.created_at;
    res.json({
      id: l._id, name: l.name, business: l.business_name, phone: l.phone, email: l.email, stage: l.stage ?? 'captured', step: stepOf(l.last_onboarding_step),
      source: sourceOf(l.first_attribution), firstAttribution: l.first_attribution, lastAttribution: l.last_attribution,
      consent: { marketing: l.marketing_consent !== false, version: l.consent_text_version, at: l.consent_at }, dnc: Boolean(l.do_not_contact), optedOutAt: l.opted_out_at,
      createdAt: l.created_at, lastSeen: l.last_activity_at ?? l.updated_at, survey: l.survey ?? {}, tags: l.tags ?? [], lostReason: l.lost_reason, lostNote: l.lost_note ?? '',
      owner: owner ? { id: owner._id, name: owner.name } : null, lastCall: l.last_call ? { ...l.last_call, label: CALL_OUTCOMES[l.last_call.outcome] } : null, nextCallback: l.next_callback_at ?? null,
      callOutcomes: CALL_OUTCOMES, lostReasons: LOST_REASONS,
      notes: activities.filter((a) => a.type === 'note').map((a) => ({ text: a.meta?.text ?? '', at: a.at, by: staffName.get(a.staff_id) ?? 'Staff' })),
      calls: activities.filter((a) => a.type === 'call').map((a) => ({ outcome: a.meta?.outcome, label: CALL_OUTCOMES[a.meta?.outcome] ?? a.meta?.outcome, note: a.meta?.note ?? '', callbackAt: a.meta?.callback_at ?? null, at: a.at, by: staffName.get(a.staff_id) ?? 'Staff' })),
      journey: [...STAGES.filter((st) => st !== 'repeat_paid' || reached.has(st)), ...(reached.has('churned') ? ['churned'] : []), ...(reached.has('lost') ? ['lost'] : [])].map((s) => ({ stage: s, at: reached.get(s) ?? null })),
      fixes: fields.map((f) => ({ field: f.field, from: f.old_value, to: f.new_value, source: f.source, at: f.at, afterMin: first ? Math.round((f.at - first) / 60_000) : null })),
      activities: activities.filter((a) => !['note', 'call'].includes(a.type)).map((a) => ({ type: a.type, meta: a.meta, at: a.at, staff: Boolean(a.staff_id), by: a.staff_id ? staffName.get(a.staff_id) ?? 'Staff' : null })),
      payments: pays.map((p) => ({ status: p.status, amount: p.amount_bdt, gateway: p.gateway, purpose: p.purpose, at: p.created_at })),
      shop: shop ? { id: shop._id, name: shop.name, plan: shop.plan ?? 'starter' } : null,
      duplicates: dupes.map((d) => ({ id: d._id, name: d.name, stage: d.stage, at: d.created_at })),
    });
  });

  // LD-10: never contact this lead again (exports, audiences and nudges skip it). Can't be undone here.
  router.post('/leads/:id/dnc', need('view'), async (req, res) => {
    const l = await db.leads.findById(String(req.params.id), { name: 1, phone: 1, shop_id: 1, do_not_contact: 1 }).lean();
    if (!l) return res.status(404).json({ error: 'No such lead' });
    if (l.do_not_contact) return res.json({ dnc: true });
    const now = new Date();
    await db.leads.updateOne({ _id: l._id }, { $set: { do_not_contact: true, opted_out_at: now, marketing_consent: false } });
    await db.insert(db.leadActivities, { lead_id: l._id, type: 'opted_out', meta: { via: 'staff', reason: String(req.body?.reason ?? '').slice(0, 200) }, staff_id: req.staff.id, at: now });
    await record(db, req, { action: 'lead_do_not_contact', shopId: l.shop_id ?? null, targetType: 'lead', targetId: l._id, summary: `Do not contact: ${l.name || l.phone || l._id}`, reason: req.body?.reason ?? '' });
    res.json({ dnc: true });
  });

  return router;
}

// LD-07: a payment started more than 15 minutes ago and never finished is logged on the lead once.
export async function markAbandonedPayments(db, now = new Date()) {
  const stale = await db.platformPayments.find({ status: 'pending', created_at: { $lt: new Date(now - 15 * 60_000), $gte: new Date(now - 2 * DAY) } }, { shop_id: 1, amount_bdt: 1, gateway: 1, purpose: 1 }).limit(200).lean();
  let n = 0;
  for (const p of stale) {
    if (await db.leadActivities.exists({ type: 'payment_abandoned', 'meta.payment_id': p._id })) continue;
    if (await leadActivity(db, { workspaceId: p.shop_id }, 'payment_abandoned', { payment_id: p._id, amount: p.amount_bdt, gateway: p.gateway, purpose: p.purpose })) n += 1;
  }
  return n;
}
