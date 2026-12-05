import { Router } from 'express';
import { record } from '../audit.js';
import { level, need } from '../permissions.js';
import { CREDIT_LIMIT } from './shops.js';
import { winbackList, giveOffer, offerAmount, saveOfferAmount, OFFER_GAP_DAYS, LAPSE_DAYS } from '../winback.js';
import { loadLeadAlerts, cleanLeadAlerts, saveLeadAlerts, leadAlertText, LEAD_TRIGGERS } from '../leadAlerts.js';
import { loadAlertRules } from '../alertRules.js';

// Leads in Phase 3: the win-back list (LD-19) and new lead alerts to the sales channel (LD-20).
export function leadGrowthRoutes(db, { notify = null, team = null } = {}) {
  const router = Router();

  // LD-19
  router.get('/leads/winback', need('view', 'see'), async (_req, res) => {
    const [rows, amount, autos] = await Promise.all([winbackList(db), offerAmount(db), db.leadAutomations.find({ stage: 'churned' }, { name: 1, on: 1, steps: 1 }).lean()]);
    const withOffer = autos.filter((a) => a.steps?.some((s) => /\{offer\}/.test(`${s.subject ?? ''} ${s.message}`)));
    res.json({ rows, amount, lapseDays: LAPSE_DAYS, gapDays: OFFER_GAP_DAYS,
      automations: withOffer.map((a) => ({ id: a._id, name: a.name, on: a.on })),
      summary: { shops: rows.length, offered: rows.filter((r) => r.offer).length, cameBack: rows.filter((r) => r.offer?.cameBack).length, lostRevenue: rows.reduce((s, r) => s + r.totalPaid, 0) } });
  });

  router.post('/leads/winback/:shopId/offer', need('credit'), async (req, res) => {
    const amount = await offerAmount(db);
    if (level(req.staff.role, 'credit') === 'limit' && amount > CREDIT_LIMIT) return res.status(403).json({ error: `Offers over ৳${CREDIT_LIMIT} need a Founder` });
    const shopId = Number(req.params.shopId);
    const row = (await winbackList(db)).find((r) => r.shopId === shopId);
    if (!row) return res.status(404).json({ error: 'This shop is not on the win-back list' });
    const done = await giveOffer(db, shopId, { staff: req.staff, req, notify });
    if (!done) return res.status(409).json({ error: `This shop already had an offer in the last ${OFFER_GAP_DAYS} days` });
    res.status(201).json(done);
  });

  router.put('/leads/winback/amount', need('settings'), async (req, res) => {
    const credit = Number(req.body?.credit);
    if (!Number.isInteger(credit) || credit < 50 || credit > CREDIT_LIMIT) return res.status(400).json({ error: `The offer must be a whole ৳50 to ৳${CREDIT_LIMIT}` });
    const before = await offerAmount(db);
    await saveOfferAmount(db, credit, req.staff.name);
    await record(db, req, { action: 'winback_offer_changed', targetType: 'platform_setting', targetId: 'winback_offer', summary: `Win-back offer ৳${before} → ৳${credit}`, before: { credit: before }, after: { credit } });
    res.json({ credit });
  });

  // LD-20
  router.get('/lead-alerts', need('view', 'see'), async (_req, res) => {
    const [conf, rules] = await Promise.all([loadLeadAlerts(db), loadAlertRules(db)]);
    res.json({ ...conf, labels: Object.fromEntries(Object.entries(LEAD_TRIGGERS).map(([k, [, label]]) => [k, label])), delivery: rules.delivery,
      slackReady: Boolean(team?.configured), whatsappReady: Boolean(team?.whatsapp),
      sample: leadAlertText('first_payment', { name: 'Rahima Akter', business_name: 'Rongdhonu Fashion', phone: '01711000000', first_attribution: { utm_source: 'facebook', utm_medium: 'paid' } }, 1500) });
  });
  router.put('/lead-alerts', need('export_leads'), async (req, res) => {
    const before = await loadLeadAlerts(db);
    const value = cleanLeadAlerts(req.body);
    await saveLeadAlerts(db, value, req.staff.name);
    const on = Object.entries(value.triggers).filter(([, v]) => v).map(([k]) => LEAD_TRIGGERS[k][1].toLowerCase());
    await record(db, req, { action: 'lead_alerts_changed', targetType: 'platform_setting', targetId: 'lead_alerts',
      summary: value.on ? `New lead alerts on: ${on.join(', ') || 'no triggers'}` : 'New lead alerts off', before: { on: before.on, triggers: before.triggers }, after: value });
    res.json(value);
  });

  return router;
}
