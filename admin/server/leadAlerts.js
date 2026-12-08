import { readSetting, writeSetting } from '../../src/dashboard/platformConfig.js';
import { sourceOf } from './routes/leads.js';

// LD-20: posts new leads to the sales team channel (the alerts channel: Slack, the team WhatsApp numbers or both)
// for the chosen triggers: a new lead, a page connected, a first payment. Runs every minute
// from the admin jobs and picks up stage changes since the last run. Off until switched on.
export const LEAD_ALERTS_KEY = 'lead_alerts';
const CURSOR_KEY = 'lead_alerts_cursor';
export const LEAD_TRIGGERS = { new_lead: ['captured', 'New lead'], page_connected: ['page_connected', 'Page connected'], first_payment: ['paid', 'First payment'] };
const SOURCE = { meta_ad: 'Meta ad', social: 'Facebook / Instagram', referral: 'Referral', search: 'Search', other: 'Other site', direct: 'Direct' };

export async function loadLeadAlerts(db) {
  const v = (await readSetting(db, LEAD_ALERTS_KEY, { fresh: true })) ?? {};
  return { on: Boolean(v.on), triggers: Object.fromEntries(Object.keys(LEAD_TRIGGERS).map((k) => [k, v.triggers?.[k] ?? k !== 'page_connected'])), updatedAt: v.updated_at ?? null };
}
export function cleanLeadAlerts(body) {
  return { on: Boolean(body?.on), triggers: Object.fromEntries(Object.keys(LEAD_TRIGGERS).map((k) => [k, Boolean(body?.triggers?.[k])])) };
}
export const saveLeadAlerts = (db, value, by) => writeSetting(db, LEAD_ALERTS_KEY, value, by);

const taka = (n) => `৳${Math.round(n).toLocaleString('en-IN')}`;
export function leadAlertText(trigger, lead, amount = null) {
  return [`HeyQuicky · ${LEAD_TRIGGERS[trigger][1]}`, lead.name || 'No name', lead.business_name || null, lead.phone || null, SOURCE[sourceOf(lead.first_attribution)],
    amount ? taka(amount) : null].filter(Boolean).join(' · ');
}

export async function runLeadAlerts(db, { team, delivery = 'slack', waTo = [], now = new Date() } = {}) {
  const conf = await loadLeadAlerts(db);
  const cursor = (await readSetting(db, CURSOR_KEY, { fresh: true }))?.at;
  // Only what happens after it's switched on (or after the first run): never a flood of old leads.
  if (!conf.on || !cursor) { await writeSetting(db, CURSOR_KEY, { at: now }, 'lead alerts'); return { sent: 0 }; }
  const wanted = Object.entries(LEAD_TRIGGERS).filter(([k]) => conf.triggers[k]);
  if (!wanted.length) { await writeSetting(db, CURSOR_KEY, { at: now }, 'lead alerts'); return { sent: 0 }; }
  const stageTo = new Map(wanted.map(([k, [stage]]) => [stage, k]));
  const events = await db.leadStageEvents.find({ at: { $gt: new Date(cursor), $lte: now }, to_stage: { $in: [...stageTo.keys()] } }).sort({ at: 1 }).limit(100).lean();
  const leads = new Map((await db.leads.find({ _id: { $in: [...new Set(events.map((e) => e.lead_id))] } }, { name: 1, business_name: 1, phone: 1, first_attribution: 1, shop_id: 1, workspace_id: 1 }).lean()).map((l) => [l._id, l]));
  let sent = 0;
  for (const e of events) {
    const lead = leads.get(e.lead_id);
    if (!lead) continue;
    const trigger = stageTo.get(e.to_stage);
    let amount = null;
    if (trigger === 'first_payment') {
      const shop = lead.shop_id ?? lead.workspace_id;
      amount = shop ? (await db.platformPayments.findOne({ shop_id: shop, status: 'paid' }, { amount_bdt: 1 }).sort({ created_at: 1 }).lean())?.amount_bdt ?? null : null;
    }
    const to = await team.send(leadAlertText(trigger, lead, amount), delivery, { to: waTo });
    if (to.length) sent += 1;
  }
  await writeSetting(db, CURSOR_KEY, { at: events.length === 100 ? events.at(-1).at : now, sent }, 'lead alerts');
  return { sent, events: events.length };
}
