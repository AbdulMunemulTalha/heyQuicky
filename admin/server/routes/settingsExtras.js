import { Router } from 'express';
import { need } from '../permissions.js';
import { record } from '../audit.js';
import { ALERT_RULES, FIELD_LABEL, REPORTS, loadAlertRules, cleanAlertRules, saveAlertRules, ruleText } from '../alertRules.js';
import { RULES as RULES_LABEL } from '../alerts.js';
import { RETENTION_FIELDS, loadRetention, cleanRetention, saveRetention, retentionCounts } from '../retention.js';
import { TEMPLATES_KEY, SWITCHABLE, blankTemplate } from '../../../src/dashboard/templates.js';
import { BUSINESS_TYPES } from '../../../src/dashboard/settings.js';
import { readSetting, writeSetting } from '../../../src/dashboard/platformConfig.js';

// Platform settings in Phase 3: alert rules and where alerts go (ST-04), data retention (AB-08), business-type
// templates (ST-05). Founder only; every save is in the audit log.
export const TYPE_LABEL = { clothing: 'Clothing & fashion', cosmetics: 'Beauty & cosmetics', electronics: 'Gadgets & electronics', mobile_accessories: 'Mobile accessories',
  jewellery: 'Jewellery', shoes: 'Shoes', grocery: 'Grocery', food: 'Food & cakes', salon: 'Salon & spa', clinic: 'Clinic', coaching: 'Coaching', other: 'Other' };

const maskNumber = (n) => `${String(n).slice(0, 5)}••••${String(n).slice(-3)}`;

export function settingsExtraRoutes(db, { team = null } = {}) {
  const router = Router();
  const founder = need('settings');

  // ST-04
  router.get('/settings/alerts', founder, async (_req, res) => {
    const r = await loadAlertRules(db);
    res.json({ delivery: r.delivery, slackReady: Boolean(team?.configured), whatsappReady: Boolean(team?.whatsapp), waTo: r.waTo,
      rules: Object.entries(ALERT_RULES).map(([id, def]) => ({ id, name: RULES_LABEL[id], report: REPORTS.has(id), on: r.rules[id].on, urgency: r.rules[id].urgency, text: def.text,
        fields: Object.entries(def.fields).map(([k, [d, min, max, unit]]) => ({ key: k, label: FIELD_LABEL[k] ?? k, value: r.rules[id].v[k], dflt: d, min, max, unit })), now: ruleText(id, r.rules[id].v) })) });
  });
  router.put('/settings/alerts', founder, async (req, res) => {
    let value;
    try { value = cleanAlertRules(req.body); } catch (err) { return res.status(err.status ?? 400).json({ error: err.message }); }
    const before = await loadAlertRules(db);
    await saveAlertRules(db, value, req.staff.name);
    const changed = Object.keys(ALERT_RULES).filter((id) => JSON.stringify({ ...before.rules[id] }) !== JSON.stringify(value.rules[id]));
    const waChanged = before.waTo.join() !== value.wa_to.join();
    await record(db, req, { action: 'alert_rules_changed', targetType: 'platform_setting', targetId: 'alert_rules',
      summary: `Alerts to ${value.delivery}${changed.length ? `; changed ${changed.join(', ')}` : ''}${waChanged ? '; WhatsApp numbers changed' : ''}`,
      before: { delivery: before.delivery, waTo: before.waTo.map(maskNumber), rules: Object.fromEntries(changed.map((id) => [id, before.rules[id]])) },
      after: { delivery: value.delivery, waTo: value.wa_to.map(maskNumber), rules: Object.fromEntries(changed.map((id) => [id, value.rules[id]])) } });
    res.json({ ok: true, changed });
  });

  // ST-04: a test message to the saved channels, with each one's result.
  router.post('/settings/alerts/test', founder, async (req, res) => {
    if (!team?.test) return res.status(400).json({ error: 'No team channel on this server' });
    const r = await loadAlertRules(db);
    const result = await team.test(`HeyQuicky alert · Test\nSent from Platform settings by ${req.staff.name}. Alerts will look like this.`, r.delivery === 'slack' ? [] : r.waTo);
    await record(db, req, { action: 'alert_test_sent', targetType: 'platform_setting', targetId: 'alert_rules', summary: 'Sent a test alert' });
    res.json(result);
  });

  // AB-08
  router.get('/settings/retention', founder, async (_req, res) => {
    const r = await loadRetention(db);
    res.json({ ...r, fields: Object.entries(RETENTION_FIELDS).map(([key, [label, min, max]]) => ({ key, label, min, max })), wouldDelete: await retentionCounts(db, r) });
  });
  router.post('/settings/retention/preview', founder, async (req, res) => {
    let v;
    try { v = cleanRetention(req.body); } catch (err) { return res.status(400).json({ error: err.message }); }
    res.json({ wouldDelete: await retentionCounts(db, v) });
  });
  router.put('/settings/retention', founder, async (req, res) => {
    let value;
    try { value = cleanRetention(req.body); } catch (err) { return res.status(400).json({ error: err.message }); }
    const before = await loadRetention(db);
    await saveRetention(db, value, req.staff.name);
    const desc = (v) => Object.entries(RETENTION_FIELDS).map(([k, [label]]) => `${label}: ${v[k] ? `${v[k]} days` : 'kept'}`).join('; ');
    await record(db, req, { action: 'retention_changed', targetType: 'platform_setting', targetId: 'data_retention', summary: desc(value),
      before: Object.fromEntries(Object.keys(RETENTION_FIELDS).map((k) => [k, before[k]])), after: value, reason: String(req.body?.note ?? '').slice(0, 200) });
    res.json({ ...value, wouldDelete: await retentionCounts(db, value) });
  });

  // ST-05
  router.get('/settings/templates', founder, async (_req, res) => {
    const saved = (await readSetting(db, TEMPLATES_KEY, { fresh: true })) ?? {};
    const applied = await db.workspaces.aggregate([{ $match: { 'settings.template_applied.had_template': true } }, { $group: { _id: '$settings.template_applied.type', n: { $sum: 1 } } }]);
    const used = new Map(applied.map((a) => [a._id, a.n]));
    res.json({ modules: SWITCHABLE, types: BUSINESS_TYPES.map((t) => ({ key: t, label: TYPE_LABEL[t] ?? t, saved: Boolean(saved[t]), shops: used.get(t) ?? 0,
      ...(saved[t] ?? blankTemplate(t)), updatedBy: saved[t]?.by ?? null, updatedAt: saved[t]?.at ?? null })) });
  });
  router.put('/settings/templates/:type', founder, async (req, res) => {
    const type = req.params.type;
    if (!BUSINESS_TYPES.includes(type)) return res.status(404).json({ error: 'No such business type' });
    const clip = (v, n) => String(v ?? '').trim().slice(0, n);
    const answers = (Array.isArray(req.body?.answers) ? req.body.answers : []).map((x) => ({ q: clip(x?.q, 200), a: clip(x?.a, 1000) })).filter((x) => x.q || x.a);
    if (answers.length > 30) return res.status(400).json({ error: 'Up to 30 starter answers' });
    if (answers.some((x) => !x.q || !x.a)) return res.status(400).json({ error: 'Every starter answer needs a question and an answer' });
    const rules = (Array.isArray(req.body?.rules) ? req.body.rules : []).map((r) => clip(r, 300)).filter(Boolean);
    if (rules.length > 20) return res.status(400).json({ error: 'Up to 20 rules' });
    const modules = (Array.isArray(req.body?.modules) ? req.body.modules : []).filter((m) => SWITCHABLE.includes(m));
    const all = (await readSetting(db, TEMPLATES_KEY, { fresh: true })) ?? {};
    const before = all[type] ?? null;
    const tpl = { answers, rules, modules, by: req.staff.name, at: new Date() };
    await writeSetting(db, TEMPLATES_KEY, { ...all, [type]: tpl }, req.staff.name);
    await record(db, req, { action: 'template_changed', targetType: 'business_template', targetId: type,
      summary: `${TYPE_LABEL[type]} template: ${answers.length} answers, ${rules.length} rules, modules ${modules.join(', ') || 'none'}`,
      before: before ? { answers: before.answers.length, rules: before.rules.length, modules: before.modules } : null, after: { answers: answers.length, rules: rules.length, modules } });
    res.json(tpl);
  });

  // AIQ-05: Add to template, from AI quality's questions the AI couldn't answer. Adds one starter answer to a type's
  // template (made from the recommended modules if it has none); only shops that start after this get it.
  router.post('/settings/templates/:type/answers', founder, async (req, res) => {
    const type = req.params.type;
    if (!BUSINESS_TYPES.includes(type)) return res.status(404).json({ error: 'No such business type' });
    const q = String(req.body?.q ?? '').trim().slice(0, 200);
    const a = String(req.body?.a ?? '').trim().slice(0, 1000);
    if (!q || !a) return res.status(400).json({ error: 'Write the question and the answer' });
    const all = (await readSetting(db, TEMPLATES_KEY, { fresh: true })) ?? {};
    const before = all[type] ?? null;
    const tpl = before ?? { ...blankTemplate(type), answers: [] };
    if (tpl.answers.length >= 30) return res.status(400).json({ error: 'This template has 30 starter answers already. Remove one in Platform settings first.' });
    if (tpl.answers.some((x) => x.q.trim().toLowerCase() === q.toLowerCase())) return res.status(409).json({ error: 'This template already has that question' });
    const next = { ...tpl, answers: [...tpl.answers, { q, a }], by: req.staff.name, at: new Date() };
    await writeSetting(db, TEMPLATES_KEY, { ...all, [type]: next }, req.staff.name);
    await record(db, req, { action: 'template_changed', targetType: 'business_template', targetId: type,
      summary: `${TYPE_LABEL[type]} template: added "${q.slice(0, 80)}" from unanswered questions`,
      before: before ? { answers: before.answers.length } : null, after: { answers: next.answers.length }, reason: String(req.body?.key ?? '').slice(0, 120) });
    res.json({ type, label: TYPE_LABEL[type], answers: next.answers.length });
  });

  return router;
}
