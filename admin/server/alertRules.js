import { readSetting, writeSetting } from '../../src/dashboard/platformConfig.js';

// ST-04: the numbers behind each alert (AL-01 to AL-12), its urgency, and where alerts go. Saved in
// platform_settings under `alert_rules`; anything not saved uses the defaults below (the numbers alerts used before).
export const ALERT_RULES_KEY = 'alert_rules';
export const URGENCIES = ['now', 'same_day', 'digest'];
export const DELIVERIES = ['slack', 'whatsapp', 'both'];
// Morning reports: always part of the 9 AM digest, so only on/off can change.
export const REPORTS = new Set(['AL-05', 'AL-10', 'AL-12']);

// fields: key → [default, min, max, unit]
export const ALERT_RULES = {
  'AL-01': { urgency: 'now', text: 'No customer message for {quiet_min} min while the platform usually gets {busy_per_hour} or more an hour',
    fields: { quiet_min: [5, 1, 120, 'min'], busy_per_hour: [60, 1, 100_000, 'an hour'] } },
  'AL-02': { urgency: 'now', text: '{fail_pct}% or more of AI replies failed in the last {window_min} min, with at least {min_replies} replies',
    fields: { fail_pct: [5, 1, 100, '%'], window_min: [10, 1, 120, 'min'], min_replies: [20, 1, 10_000, 'replies'] } },
  'AL-03': { urgency: 'now', text: 'The same error broke {shops} or more shops in the last hour', fields: { shops: [5, 2, 1000, 'shops'] } },
  'AL-04': { urgency: 'same_day', text: 'A page or number broken for {broken_min} min or more', fields: { broken_min: [60, 5, 10_080, 'min'] } },
  'AL-05': { urgency: 'digest', text: 'Shops whose last 7 days cost more than ৳{min_loss} over what they paid', fields: { min_loss: [0, 0, 100_000, '৳'] } },
  'AL-06': { urgency: 'same_day', text: 'AI cache hit under {floor_pct}% over the last hour, with at least {min_replies} replies',
    fields: { floor_pct: [50, 1, 99, '%'], min_replies: [50, 1, 10_000, 'replies'] } },
  'AL-07': { urgency: 'now', text: 'The last {in_a_row} top-ups through one gateway in 24 hours all failed', fields: { in_a_row: [3, 1, 20, 'in a row'] } },
  'AL-08': { urgency: 'now', text: "A broadcast {times}× the shop's usual size and {min_size} people or more; its broadcasts pause after {pause_min} min unless someone says no",
    fields: { times: [10, 2, 100, '×'], min_size: [500, 10, 1_000_000, 'people'], pause_min: [10, 1, 1440, 'min'] } },
  'AL-09': { urgency: 'same_day', text: 'Meta blocked a page', fields: {} },
  'AL-10': { urgency: 'digest', text: 'Shops that fell below health {floor} since the day before', fields: { floor: [50, 1, 99, 'health'] } },
  'AL-11': { urgency: 'same_day', text: 'A paying shop out of credit with customers writing in the last {window_min} min', fields: { window_min: [60, 5, 1440, 'min'] } },
  'AL-12': { urgency: 'digest', text: 'The daily summary at {hour}:00 Dhaka', fields: { hour: [9, 0, 23, ':00'] } },
};

// Readable names for the error messages and screen readers.
export const FIELD_LABEL = { quiet_min: 'Quiet minutes', busy_per_hour: 'Messages an hour', fail_pct: 'Failed %', window_min: 'Minutes', min_replies: 'Replies at least',
  shops: 'Shops', broken_min: 'Minutes broken', min_loss: 'Loss in taka', floor_pct: 'Cache hit %', in_a_row: 'Failures in a row', times: 'Times usual size',
  min_size: 'People at least', pause_min: 'Minutes before pausing', floor: 'Health score', hour: 'Hour' };

const defaults = (id) => Object.fromEntries(Object.entries(ALERT_RULES[id].fields).map(([k, [d]]) => [k, d]));
export const ruleText = (id, values) => ALERT_RULES[id].text.replace(/\{(\w+)\}/g, (_, k) => String(values[k] ?? ''));

// { delivery, rules: { 'AL-01': { on, urgency, v: { quiet_min, ... } } } } with defaults filled in.
export async function loadAlertRules(db, { fresh = true } = {}) {
  const saved = (await readSetting(db, ALERT_RULES_KEY, { fresh })) ?? {};
  const rules = {};
  for (const id of Object.keys(ALERT_RULES)) {
    const s = saved.rules?.[id] ?? {};
    rules[id] = { on: s.on !== false, urgency: REPORTS.has(id) ? 'digest' : URGENCIES.includes(s.urgency) ? s.urgency : ALERT_RULES[id].urgency, v: { ...defaults(id), ...(s.v ?? {}) } };
  }
  return { delivery: DELIVERIES.includes(saved.delivery) ? saved.delivery : 'slack', waTo: Array.isArray(saved.wa_to) ? saved.wa_to : [], rules, updatedBy: saved.updated_by ?? null };
}

// ST-04 team WhatsApp: up to WA_MAX_TO numbers. A number as WhatsApp wants it: digits with the country code;
// 01XXXXXXXXX means Bangladesh.
export const WA_MAX_TO = 10;
export function waNumber(input) {
  let d = String(input ?? '').replace(/[\s\-().]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (!/^\d+$/.test(d)) return null;
  if (/^01[3-9]\d{8}$/.test(d)) d = `88${d}`;
  return d.length >= 10 && d.length <= 15 ? d : null;
}

// Checks a save from the settings page. Throws { status: 400, message } on a bad number.
export function cleanAlertRules(body) {
  const bad = (message) => Object.assign(new Error(message), { status: 400 });
  const delivery = String(body?.delivery ?? 'slack');
  if (!DELIVERIES.includes(delivery)) throw bad('Pick where alerts go');
  // The team's WhatsApp numbers: one per line or comma, 01XXXXXXXXX or with the country code.
  const raw = Array.isArray(body?.waTo) ? body.waTo : String(body?.waTo ?? '').split(/[\n,;]+/);
  const typed = raw.map((x) => String(x).trim()).filter(Boolean);
  const waTo = [];
  for (const t of typed) {
    const n = waNumber(t);
    if (!n) throw bad(`${t} isn't a WhatsApp number. Use 01XXXXXXXXX or the full number with the country code`);
    if (!waTo.includes(n)) waTo.push(n);
  }
  if (waTo.length > WA_MAX_TO) throw bad(`Up to ${WA_MAX_TO} WhatsApp numbers`);
  if (delivery !== 'slack' && !waTo.length) throw bad('Add at least one WhatsApp number for alerts to go to');
  const rules = {};
  for (const [id, def] of Object.entries(ALERT_RULES)) {
    const r = body?.rules?.[id] ?? {};
    const urgency = REPORTS.has(id) ? 'digest' : String(r.urgency ?? def.urgency);
    if (!URGENCIES.includes(urgency)) throw bad(`${id}: pick Now, Same day or Digest`);
    const v = {};
    for (const [k, [d, min, max]] of Object.entries(def.fields)) {
      const raw = r.v?.[k];
      const n = raw === '' || raw == null ? d : Number(raw);
      if (!Number.isInteger(n) || n < min || n > max) throw bad(`${id}: ${FIELD_LABEL[k] ?? k} must be a whole number from ${min} to ${max.toLocaleString('en-IN')}`);
      v[k] = n;
    }
    rules[id] = { on: r.on !== false, urgency, v };
  }
  return { delivery, wa_to: waTo, rules };
}

export const saveAlertRules = (db, value, by) => writeSetting(db, ALERT_RULES_KEY, value, by);
