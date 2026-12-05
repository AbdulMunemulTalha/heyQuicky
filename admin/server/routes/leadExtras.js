import { Router } from 'express';
import { record } from '../audit.js';
import { need } from '../permissions.js';
import { csv, dhakaTime } from '../util.js';
import { STAGES, activity, advance, merge } from '../../../src/leads.js';
import { CALL_OUTCOMES } from './funnel.js';
import { SEGMENT_FIELDS, cleanConditions, matchSegment, syncAudience } from '../segments.js';
import { automationStats, cleanSteps, setupLink } from '../nudges.js';
import { sourceOf } from './leads.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const TAG = /^[\p{L}\p{N} _-]{1,30}$/u;
// LD-21: why a lead was lost. Older leads may carry earlier reasons; the report shows those as they are.
export const LOST_REASONS = ['Not a seller / testing', 'No Facebook page', 'Too expensive', 'Using a competitor', 'No reply after 3 tries', 'Other'];
const idOf = (v) => (Number.isInteger(Number(v)) ? Number(v) : -1);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };

// Lead work in Phase 2 (LD-11 to LD-18): owner, calls, notes, tags, lost, merge, setup link, segments,
// Meta audiences, nudges and the conversion report.
export function leadExtraRoutes(db, { adapters = null, config = {}, env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const router = Router();
  const leadOf = async (req, res) => {
    const l = await db.leads.findById(String(req.params.id)).lean();
    if (!l) { res.status(404).json({ error: 'No such lead' }); return null; }
    return l;
  };
  const log = (req, l, action, summary, extra = {}) => record(db, req, { action, shopId: l.shop_id ?? null, targetType: 'lead', targetId: l._id, summary: `${summary}: ${l.name || l.phone || l._id}`, ...extra });

  // LD-13: assign an owner.
  router.post('/leads/:id/assign', need('view'), async (req, res) => {
    const l = await leadOf(req, res);
    if (!l) return;
    const staffId = req.body?.staffId == null || req.body.staffId === '' ? null : idOf(req.body.staffId);
    const staff = staffId == null ? null : await db.adminUsers.findOne({ _id: staffId, status: 'active' }, { name: 1 }).lean();
    if (staffId != null && !staff) return res.status(400).json({ error: 'Pick an active staff member' });
    await db.leads.updateOne({ _id: l._id }, { $set: { owner_staff_id: staff?._id ?? null } });
    await log(req, l, 'lead_owner_set', staff ? `Owner ${staff.name}` : 'No owner', { before: { owner: l.owner_staff_id }, after: { owner: staff?._id ?? null } });
    res.json({ owner: staff ? { id: staff._id, name: staff.name } : null });
  });

  // LD-13: a call outcome. "Call back" needs a time and sets the reminder.
  router.post('/leads/:id/call', need('view'), async (req, res) => {
    const l = await leadOf(req, res);
    if (!l) return;
    const outcome = String(req.body?.outcome ?? '');
    if (!CALL_OUTCOMES[outcome]) return res.status(400).json({ error: 'Pick a call outcome' });
    const callbackAt = outcome === 'call_back' ? new Date(req.body?.callbackAt) : null;
    if (outcome === 'call_back' && (Number.isNaN(callbackAt?.getTime()) || callbackAt < new Date(Date.now() - HOUR))) return res.status(400).json({ error: 'Pick when to call back' });
    const now = new Date();
    const note = String(req.body?.note ?? '').slice(0, 500);
    await activity(db, l._id, 'call', { outcome, note, callback_at: callbackAt }, req.staff.id);
    await db.leads.updateOne({ _id: l._id }, { $set: { last_call: { outcome, at: now, staff_id: req.staff.id }, next_callback_at: callbackAt, last_activity_at: now,
      ...(l.owner_staff_id ? {} : { owner_staff_id: req.staff.id }) } });
    res.json({ outcome, callbackAt });
  });

  // LD-14: staff-only notes and reusable tags.
  router.post('/leads/:id/note', need('view'), async (req, res) => {
    const l = await leadOf(req, res);
    if (!l) return;
    const text = String(req.body?.text ?? '').trim().slice(0, 2000);
    if (!text) return res.status(400).json({ error: 'Write a note' });
    await activity(db, l._id, 'note', { text }, req.staff.id);
    res.json({ ok: true });
  });
  router.post('/leads/:id/tags', need('view'), async (req, res) => {
    const l = await leadOf(req, res);
    if (!l) return;
    const tags = [...new Set((Array.isArray(req.body?.tags) ? req.body.tags : []).map((t) => String(t).trim().toLowerCase()))].slice(0, 12);
    if (tags.some((t) => !TAG.test(t))) return res.status(400).json({ error: 'Tags are up to 30 letters, numbers, spaces or dashes' });
    await db.leads.updateOne({ _id: l._id }, { $set: { tags } });
    const added = tags.filter((t) => !(l.tags ?? []).includes(t));
    const removed = (l.tags ?? []).filter((t) => !tags.includes(t));
    if (added.length || removed.length) await activity(db, l._id, 'tags', { added, removed }, req.staff.id);
    res.json({ tags });
  });
  router.get('/lead-tags', need('view', 'see'), async (_req, res) => {
    const rows = await db.leads.aggregate([{ $unwind: '$tags' }, { $group: { _id: '$tags', n: { $sum: 1 } } }, { $sort: { n: -1, _id: 1 } }, { $limit: 100 }]);
    res.json({ tags: rows.map((r) => ({ tag: r._id, count: r.n })) });
  });

  // LD-11 and LD-21: mark lost with a reason and a note. The lead leaves every stage automation (they follow the
  // stage) and its call-back reminder is cleared; the reason feeds the lost-reasons chart in the Lead report.
  router.post('/leads/:id/lost', need('view'), async (req, res) => {
    const l = await leadOf(req, res);
    if (!l) return;
    const reason = String(req.body?.reason ?? '');
    const note = String(req.body?.note ?? '').trim().slice(0, 500);
    if (!LOST_REASONS.includes(reason)) return res.status(400).json({ error: 'Pick a reason' });
    if (reason === 'Other' && !note) return res.status(400).json({ error: 'Say why in the note' });
    await db.leads.updateOne({ _id: l._id }, { $set: { lost_reason: reason, lost_note: note, next_callback_at: null } });
    await advance(db, { leadKey: l._id }, 'lost', { reason, note, staff_id: req.staff.id });
    await log(req, l, 'lead_lost', `Lost (${reason})`, { reason: note });
    res.json({ stage: 'lost' });
  });

  // LD-12: merge a duplicate (the older lead's id stays) or say they're not the same person.
  router.post('/leads/:id/merge', need('view'), async (req, res) => {
    const l = await leadOf(req, res);
    if (!l) return;
    const other = await db.leads.findById(String(req.body?.other ?? '')).lean();
    if (!other || other._id === l._id) return res.status(400).json({ error: 'Pick the other lead' });
    const [keep, drop] = new Date(other.created_at) < new Date(l.created_at) ? [other, l] : [l, other];
    const merged = await db.transaction(() => merge(db, keep, drop, { staffId: req.staff.id }));
    await record(db, req, { action: 'lead_merged', shopId: merged.shop_id ?? null, targetType: 'lead', targetId: keep._id, summary: `Merged lead ${drop._id} into ${keep._id}`, before: { kept: keep._id, dropped: drop._id } });
    res.json({ id: merged._id, stage: merged.stage });
  });
  router.post('/leads/:id/not-duplicate', need('view'), async (req, res) => {
    const l = await leadOf(req, res);
    if (!l) return;
    const other = String(req.body?.other ?? '');
    if (!other) return res.status(400).json({ error: 'Pick the other lead' });
    await db.leads.updateOne({ _id: l._id }, { $addToSet: { not_duplicates: other } });
    await db.leads.updateOne({ _id: other }, { $addToSet: { not_duplicates: l._id } });
    await log(req, l, 'lead_not_duplicate', `Not the same as ${other}`);
    res.json({ ok: true });
  });

  // LD-11: send the setup link. Emailed when the lead has an email; the WhatsApp link is for staff to send.
  router.post('/leads/:id/setup-link', need('view'), async (req, res) => {
    const l = await leadOf(req, res);
    if (!l) return;
    if (l.do_not_contact) return res.status(400).json({ error: 'This lead asked not to be contacted' });
    const link = setupLink(config.publicUrl, l._id);
    const text = `Hi ${l.name || 'there'}, finish setting up HeyQuicky for ${l.business_name || 'your shop'} here: ${link}`;
    let emailed = false;
    if (l.email && adapters?.email) {
      try { await adapters.email.send({ to: l.email, subject: 'Finish setting up HeyQuicky', text }); emailed = true; } catch { emailed = false; }
    }
    const tel = String(l.phone ?? '').replace(/[^\d]/g, '');
    await activity(db, l._id, 'setup_link', { emailed }, req.staff.id);
    res.json({ link, emailed, whatsapp: tel ? `https://wa.me/${tel.startsWith('0') ? `88${tel}` : tel}?text=${encodeURIComponent(text)}` : null, publicUrlSet: Boolean(config.publicUrl) });
  });

  // LD-15: segments.
  const segmentOut = (s, count = null) => ({ id: s._id, name: s.name, conditions: s.conditions, count, audience: s.audience ?? null, createdAt: s.created_at, updatedAt: s.updated_at });
  router.get('/lead-segments', need('view', 'see'), async (_req, res) => {
    const list = await db.leadSegments.find().sort({ created_at: -1 }).lean();
    const counts = await Promise.all(list.map((s) => matchSegment(db, s.conditions ?? []).then((m) => m.length)));
    res.json({ fields: SEGMENT_FIELDS, segments: list.map((s, i) => segmentOut(s, counts[i])), metaReady: Boolean(env.META_ADS_TOKEN) && !config.dryRun });
  });
  router.post('/lead-segments/preview', need('view', 'see'), async (req, res) => {
    const conditions = cleanConditions(req.body?.conditions);
    if (!conditions) return res.status(400).json({ error: 'Check the conditions' });
    const m = await matchSegment(db, conditions);
    res.json({ count: m.length, sample: m.slice(0, 5).map((l) => ({ id: l._id, name: l.name, stage: l.stage })) });
  });
  const saveSegment = async (req, res, existing) => {
    const name = String(req.body?.name ?? '').trim().slice(0, 80);
    const conditions = cleanConditions(req.body?.conditions);
    if (!name) return res.status(400).json({ error: 'Name the segment' });
    if (!conditions) return res.status(400).json({ error: 'Check the conditions' });
    if (existing) {
      await db.leadSegments.updateOne({ _id: existing._id }, { $set: { name, conditions, updated_at: new Date() } });
      return res.json(segmentOut({ ...existing, name, conditions }));
    }
    const row = await db.insert(db.leadSegments, { name, conditions, created_by: req.staff.id });
    res.json(segmentOut({ _id: row.id, name, conditions, created_at: new Date() }));
  };
  router.post('/lead-segments', need('view'), (req, res) => saveSegment(req, res, null));
  router.put('/lead-segments/:id', need('view'), async (req, res) => {
    const s = await db.leadSegments.findById(idOf(req.params.id)).lean();
    if (!s) return res.status(404).json({ error: 'No such segment' });
    return saveSegment(req, res, s);
  });
  router.delete('/lead-segments/:id', need('view'), async (req, res) => {
    const r = await db.leadSegments.deleteOne({ _id: idOf(req.params.id) });
    if (!r.deletedCount) return res.status(404).json({ error: 'No such segment' });
    res.json({ ok: true });
  });

  // LD-16: export as CSV (Founder, and Analyst read-only), logged.
  router.get('/lead-segments/:id/export.csv', need('export_leads', 'see'), async (req, res) => {
    const s = await db.leadSegments.findById(idOf(req.params.id)).lean();
    if (!s) return res.status(404).json({ error: 'No such segment' });
    const m = await matchSegment(db, s.conditions ?? []);
    await record(db, req, { action: 'export', targetType: 'lead_segment', targetId: s._id, summary: `Exported segment "${s.name}" (${m.length} leads)` });
    const head = ['name', 'shop', 'phone', 'email', 'stage', 'days_in_stage', 'source', 'campaign', 'first_seen (Asia/Dhaka)'];
    const rows = m.map((l) => [l.name, l.business_name, l.phone, l.email, l.values.stage, l.values.days_in_stage, l.values.source, l.values.campaign, dhakaTime(l.created_at)]);
    res.type('text/csv').set('Content-Disposition', `attachment; filename="heyquicky-segment-${s._id}.csv"`).send(csv([head, ...rows]));
  });

  // LD-16: Meta Custom Audience. Founder only. Hashed phone and email only.
  router.post('/lead-segments/:id/audience', need('export_leads'), async (req, res) => {
    const s = await db.leadSegments.findById(idOf(req.params.id)).lean();
    if (!s) return res.status(404).json({ error: 'No such segment' });
    const adAccount = String(req.body?.adAccount ?? s.audience?.ad_account ?? '').trim();
    if (!/^act_\d+$/.test(adAccount)) return res.status(400).json({ error: 'The ad account must look like act_1234567890' });
    const audience = { ...(s.audience ?? {}), ad_account: adAccount, name: String(req.body?.name ?? s.audience?.name ?? s.name).slice(0, 100), daily: Boolean(req.body?.daily) };
    if (s.audience?.ad_account && s.audience.ad_account !== adAccount) delete audience.id;
    await db.leadSegments.updateOne({ _id: s._id }, { $set: { audience } });
    const synced = await syncAudience(db, { ...s, audience }, { token: config.dryRun ? null : env.META_ADS_TOKEN, graphVersion: config.meta?.graphVersion, fetchImpl });
    await record(db, req, { action: 'audience_sync', targetType: 'lead_segment', targetId: s._id, summary: `Sent segment "${s.name}" to Meta audience ${audience.name}${synced.error ? ` (failed: ${synced.error})` : ` (${synced.sent} leads)`}` });
    res.json({ audience: synced });
  });

  // LD-17: automations.
  const autoOut = (a, stats) => ({ id: a._id, name: a.name, stage: a.stage, on: a.on, steps: a.steps, stats: stats ?? null, updatedAt: a.updated_at });
  router.get('/lead-automations', need('view', 'see'), async (_req, res) => {
    const list = await db.leadAutomations.find().sort({ created_at: 1 }).lean();
    const stats = await automationStats(db, list.map((a) => a._id));
    res.json({ automations: list.map((a) => autoOut(a, stats.get(a._id))), emailReady: Boolean(adapters?.email) && adapters.email.mode === 'real', quietHours: '10 PM to 9 AM' });
  });
  const saveAuto = async (req, res, existing) => {
    const name = String(req.body?.name ?? '').trim().slice(0, 80);
    const stage = String(req.body?.stage ?? '');
    const steps = cleanSteps(req.body?.steps);
    if (!name) return res.status(400).json({ error: 'Name the automation' });
    if (![...STAGES, 'churned'].includes(stage)) return res.status(400).json({ error: 'Pick a stage' });
    if (!steps) return res.status(400).json({ error: 'Each step needs a delay, a channel and a message' });
    if (existing) {
      await db.leadAutomations.updateOne({ _id: existing._id }, { $set: { name, stage, steps, updated_at: new Date() } });
      await record(db, req, { action: 'automation_saved', targetType: 'lead_automation', targetId: existing._id, summary: `Changed nudge "${name}"` });
      return res.json(autoOut({ ...existing, name, stage, steps }));
    }
    const row = await db.insert(db.leadAutomations, { name, stage, steps, on: false, created_by: req.staff.id });
    await record(db, req, { action: 'automation_saved', targetType: 'lead_automation', targetId: row.id, summary: `Added nudge "${name}"` });
    res.json(autoOut({ _id: row.id, name, stage, steps, on: false }));
  };
  router.post('/lead-automations', need('export_leads'), (req, res) => saveAuto(req, res, null));
  router.put('/lead-automations/:id', need('export_leads'), async (req, res) => {
    const a = await db.leadAutomations.findById(idOf(req.params.id)).lean();
    if (!a) return res.status(404).json({ error: 'No such automation' });
    return saveAuto(req, res, a);
  });
  router.post('/lead-automations/:id/toggle', need('export_leads'), async (req, res) => {
    const a = await db.leadAutomations.findById(idOf(req.params.id)).lean();
    if (!a) return res.status(404).json({ error: 'No such automation' });
    const on = Boolean(req.body?.on);
    await db.leadAutomations.updateOne({ _id: a._id }, { $set: { on, updated_at: new Date() } });
    await record(db, req, { action: 'automation_toggled', targetType: 'lead_automation', targetId: a._id, summary: `Nudge "${a.name}" ${on ? 'on' : 'off'}` });
    res.json({ on });
  });

  // LD-18: the conversion report for one month of new leads.
  router.get('/lead-report', need('view', 'see'), async (req, res) => {
    const now = new Date();
    const month = /^\d{4}-\d{2}$/.test(req.query.month ?? '') ? req.query.month : new Date(now.getTime() + 6 * HOUR).toISOString().slice(0, 7);
    const from = new Date(`${month}-01T00:00:00+06:00`);
    const to = new Date(from); to.setUTCMonth(to.getUTCMonth() + 1);
    const leads = await db.leads.find({ created_at: { $gte: from, $lt: to } }, { first_attribution: 1, stage: 1, owner_staff_id: 1, lost_reason: 1, created_at: 1 }).lean();
    const ids = leads.map((l) => l._id);
    const [events, spend, calls, staff] = await Promise.all([
      db.leadStageEvents.find({ lead_id: { $in: ids } }, { lead_id: 1, from_stage: 1, to_stage: 1, at: 1 }).sort({ at: 1 }).lean(),
      db.adSpend.find({ month }).lean(),
      db.leadActivities.aggregate([{ $match: { type: 'call', staff_id: { $ne: null }, at: { $gte: from, $lt: to } } }, { $group: { _id: '$staff_id', n: { $sum: 1 } } }]),
      db.adminUsers.find({}, { name: 1 }).lean(),
    ]);
    const reached = new Map(ids.map((id) => [id, new Set(['captured'])]));
    for (const e of events) reached.get(e.lead_id)?.add(e.to_stage);
    for (const l of leads) { const st = l.stage ?? 'captured'; const i = STAGES.indexOf(st); if (i >= 0) STAGES.slice(0, i + 1).forEach((s) => reached.get(l._id).add(s)); }
    const has = (l, st) => reached.get(l._id).has(st) || (st === 'paid' && reached.get(l._id).has('repeat_paid'));
    const paid = leads.filter((l) => has(l, 'paid')).length;
    const totalSpend = spend.reduce((s, x) => s + x.amount_bdt, 0);
    // Conversion by source and campaign through each stage.
    const groups = new Map();
    for (const l of leads) {
      const key = `${sourceOf(l.first_attribution)}|${l.first_attribution?.utm_campaign ?? ''}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(l);
    }
    const spendOf = new Map(spend.map((x) => [x.campaign, (spend.filter((y) => y.campaign === x.campaign).reduce((s, y) => s + y.amount_bdt, 0))]));
    const bySource = [...groups].map(([key, list]) => {
      const [source, campaign] = key.split('|');
      const sp = campaign ? spendOf.get(campaign) ?? null : null;
      const p = list.filter((l) => has(l, 'paid')).length;
      return { source, campaign, leads: list.length, stages: STAGES.filter((s) => s !== 'repeat_paid').map((s) => list.filter((l) => has(l, s)).length), paid: p,
        spend: sp, costPerLead: sp != null ? Math.round(sp / list.length) : null, costPerPaid: sp != null && p ? Math.round(sp / p) : null };
    }).sort((a, b) => b.leads - a.leads);
    // Median hours spent in each stage before the next one.
    const byLead = new Map();
    for (const e of events) { if (!byLead.has(e.lead_id)) byLead.set(e.lead_id, []); byLead.get(e.lead_id).push(e); }
    const stay = new Map();
    for (const list of byLead.values()) {
      for (let i = 1; i < list.length; i += 1) {
        const st = list[i].from_stage ?? list[i - 1].to_stage;
        if (!stay.has(st)) stay.set(st, []);
        stay.get(st).push((list[i].at - list[i - 1].at) / HOUR);
      }
    }
    const timeInStage = STAGES.filter((s) => stay.has(s)).map((s) => ({ stage: s, medianH: Math.round(median(stay.get(s)) * 10) / 10, leads: stay.get(s).length }));
    const lost = {};
    for (const l of leads) if (l.lost_reason) lost[l.lost_reason] = (lost[l.lost_reason] ?? 0) + 1;
    const names = new Map(staff.map((s) => [s._id, s.name]));
    const callsOf = new Map(calls.map((c) => [c._id, c.n]));
    const owners = [...new Set([...leads.map((l) => l.owner_staff_id).filter(Boolean), ...calls.map((c) => c._id)])];
    const perStaff = owners.map((id) => {
      const mine = leads.filter((l) => l.owner_staff_id === id);
      return { staffId: id, name: names.get(id) ?? `Staff ${id}`, leads: mine.length, calls: callsOf.get(id) ?? 0, live: mine.filter((l) => has(l, 'onboarding_complete')).length, paid: mine.filter((l) => has(l, 'paid')).length };
    }).sort((a, b) => b.leads - a.leads);
    res.json({
      month, kpis: { newLeads: leads.length, paid, leadToPaid: leads.length ? Math.round((paid / leads.length) * 1000) / 10 : null, spend: totalSpend,
        costPerLead: totalSpend && leads.length ? Math.round(totalSpend / leads.length) : null, costPerPaid: totalSpend && paid ? Math.round(totalSpend / paid) : null },
      stages: STAGES.filter((s) => s !== 'repeat_paid'), bySource, timeInStage, lost: Object.entries(lost).map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n), perStaff,
      spend: spend.map((x) => ({ id: x._id, campaign: x.campaign, amount: x.amount_bdt })),
    });
  });
  router.post('/ad-spend', need('export_leads'), async (req, res) => {
    const month = String(req.body?.month ?? '');
    const campaign = String(req.body?.campaign ?? '').trim().slice(0, 100);
    const amount = Number(req.body?.amount);
    if (!/^\d{4}-\d{2}$/.test(month) || !campaign || !Number.isFinite(amount) || amount < 0) return res.status(400).json({ error: 'Month, campaign and a taka amount are needed' });
    const row = await db.insert(db.adSpend, { month, campaign, amount_bdt: Math.round(amount), staff_id: req.staff.id });
    await record(db, req, { action: 'ad_spend_added', targetType: 'ad_spend', targetId: row.id, summary: `Ad spend ${month} ${campaign}: ৳${Math.round(amount)}` });
    res.json({ id: row.id });
  });
  router.delete('/ad-spend/:id', need('export_leads'), async (req, res) => {
    const r = await db.adSpend.deleteOne({ _id: idOf(req.params.id) });
    if (!r.deletedCount) return res.status(404).json({ error: 'No such entry' });
    await record(db, req, { action: 'ad_spend_removed', targetType: 'ad_spend', targetId: req.params.id, summary: 'Removed an ad spend entry' });
    res.json({ ok: true });
  });

  return router;
}

// LD-16: segments set to sync daily go to Meta once a day after 3 AM Dhaka.
export async function dailyAudienceSync(db, { token, graphVersion, fetchImpl, now = new Date() } = {}) {
  const day = new Date(now.getTime() + 6 * HOUR).toISOString().slice(0, 10);
  if (new Date(now.getTime() + 6 * HOUR).getUTCHours() < 3) return 0;
  const due = await db.leadSegments.find({ 'audience.daily': true }).lean();
  let n = 0;
  for (const s of due) {
    const last = s.audience?.last_sync_at ?? s.audience?.last_try_at;
    if (last && new Date(new Date(last).getTime() + 6 * HOUR).toISOString().slice(0, 10) === day) continue;
    await syncAudience(db, s, { token, graphVersion, fetchImpl, now });
    n += 1;
  }
  return n;
}
