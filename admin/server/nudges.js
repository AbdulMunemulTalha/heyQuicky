import { dhakaHour } from '../../src/dashboard/util.js';

// LD-17: automated nudges for leads stuck in a stage. Runs every minute. A lead gets the next step of an
// automation once the step's delay has passed since the step before (the first counts from entering the stage).
// It stops when the lead moves stage, opts out or never agreed to marketing. Nothing goes out 10 PM to 9 AM Dhaka.
// Email goes through the email adapter; WhatsApp and SMS have no provider yet, so those steps are logged as
// skipped; a call step makes a call task for the lead's owner (it shows as a call back due).
// LD-19: {offer} in a message is the win-back credit; once that step is sent, the shop gets it (winback.js).
const HOUR = 3_600_000;
export const CHANNELS = ['email', 'whatsapp', 'sms', 'call'];
export const QUIET = { from: 22, to: 9 };
export const quiet = (now) => { const h = dhakaHour(now); return h >= QUIET.from || h < QUIET.to; };

// The seller sign-up page with the lead's id, so filling it in continues the same lead.
export const setupLink = (publicUrl, leadId) => `${publicUrl || ''}/?lead=${encodeURIComponent(leadId)}`;

export function fill(text, lead, link, offer = '') {
  return String(text ?? '').replace(/\{name\}/g, lead.name || 'there').replace(/\{shop\}/g, lead.business_name || 'your shop').replace(/\{link\}/g, link).replace(/\{offer\}/g, offer);
}

export function cleanSteps(steps) {
  if (!Array.isArray(steps) || !steps.length || steps.length > 6) return null;
  const out = [];
  for (const s of steps) {
    const delay = Number(s?.delay_h);
    if (!Number.isFinite(delay) || delay < 0 || delay > 24 * 60) return null;
    if (!CHANNELS.includes(s.channel)) return null;
    const message = String(s.message ?? '').trim().slice(0, 1000);
    if (!message && s.channel !== 'call') return null;
    out.push({ delay_h: delay, channel: s.channel, subject: String(s.subject ?? '').slice(0, 120), message });
  }
  return out;
}

export async function runNudges(db, { email = null, publicUrl = '', now = new Date(), limit = 200, offer = null } = {}) {
  if (quiet(now)) return { sent: 0, quiet: true };
  const autos = await db.leadAutomations.find({ on: true }).lean();
  let done = 0;
  for (const a of autos) {
    const leads = await db.leads.find({ stage: a.stage, do_not_contact: { $ne: true }, marketing_consent: { $ne: false } },
      { name: 1, business_name: 1, email: 1, phone: 1, stage_changed_at: 1, created_at: 1, owner_staff_id: 1, shop_id: 1, workspace_id: 1 }).limit(2000).lean();
    for (const l of leads) {
      if (done >= limit) return { sent: done };
      const entered = new Date(l.stage_changed_at ?? l.created_at);
      const sent = await db.leadActivities.find({ lead_id: l._id, type: 'nudge_sent', 'meta.automation_id': a._id, at: { $gte: entered } }, { at: 1 }).sort({ at: 1 }).lean();
      const step = a.steps[sent.length];
      if (!step) continue;
      const after = sent.length ? new Date(sent[sent.length - 1].at) : entered;
      if (now - after < step.delay_h * HOUR) continue;
      const link = setupLink(publicUrl, l._id);
      const offers = offer && a.stage === 'churned' && /\{offer\}/.test(`${step.subject} ${step.message}`);
      const offerText = offers ? `৳${Math.round(await offer.amount()).toLocaleString('en-IN')}` : '';
      let status = 'skipped_no_provider';
      if (step.channel === 'email') {
        if (!l.email) status = 'skipped_no_email';
        else if (!email) status = 'skipped_no_provider';
        else {
          try { await email.send({ to: l.email, subject: fill(step.subject || 'Finish setting up HeyQuicky', l, link, offerText), text: fill(step.message, l, link, offerText) }); status = 'sent'; } catch { status = 'failed'; }
        }
      } else if (step.channel === 'call') {
        status = 'call_task';
        await db.leads.updateOne({ _id: l._id }, { $set: { next_callback_at: now } });
      }
      if (offers && status === 'sent') await offer.give(l);
      await db.insert(db.leadActivities, { lead_id: l._id, type: 'nudge_sent', meta: { automation_id: a._id, automation: a.name, step: sent.length + 1, channel: step.channel, status }, staff_id: null, at: now });
      done += 1;
    }
  }
  return { sent: done };
}

// The automations table: sent, how many moved on after a nudge, and how many opted out after one.
export async function automationStats(db, ids) {
  const rows = await db.leadActivities.aggregate([{ $match: { type: 'nudge_sent', 'meta.automation_id': { $in: ids } } },
    { $group: { _id: { a: '$meta.automation_id', lead: '$lead_id' }, first: { $min: '$at' }, sent: { $sum: { $cond: [{ $eq: ['$meta.status', 'sent'] }, 1, 0] } }, all: { $sum: 1 } } }]);
  const out = new Map(ids.map((id) => [id, { leads: 0, sent: 0, steps: 0, movedOn: 0, optedOut: 0 }]));
  if (!rows.length) return out;
  const leadIds = [...new Set(rows.map((r) => r._id.lead))];
  const [moves, outs] = await Promise.all([
    db.leadStageEvents.find({ lead_id: { $in: leadIds } }, { lead_id: 1, at: 1 }).lean(),
    db.leadActivities.find({ lead_id: { $in: leadIds }, type: 'opted_out' }, { lead_id: 1, at: 1 }).lean(),
  ]);
  const after = (list, lead, t) => list.some((x) => x.lead_id === lead && x.at > t);
  for (const r of rows) {
    const s = out.get(r._id.a);
    if (!s) continue;
    s.leads += 1; s.sent += r.sent; s.steps += r.all;
    if (after(moves, r._id.lead, r.first)) s.movedOn += 1;
    if (after(outs, r._id.lead, r.first)) s.optedOut += 1;
  }
  for (const s of out.values()) s.movedOnPct = s.leads ? Math.round((s.movedOn / s.leads) * 100) : null;
  return out;
}
