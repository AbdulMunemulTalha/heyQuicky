import { useState } from 'react';
import { api } from '../api.js';
import { taka, when } from '../format.js';
import { Dialog, Empty, Loaded, NoAccess, Pill, toast, useAction, useApi } from '../ui.jsx';

// Platform settings (ST-01 credit pricing, ST-02 AI models, ST-03 starter credit, ST-04 alerts, ST-05 business-type templates,
// AB-08 data retention). Founder only; every save is in the audit log.
const TYPES = [['text', 'Text reply'], ['voice', 'Voice note reply'], ['photo', 'Photo reply']];
const paisa = (n) => `৳${Number(n).toFixed(2)}`; // per-reply amounts need paisa
const today = () => new Date(Date.now() + 6 * 3_600_000).toISOString().slice(0, 10);

export default function Settings({ me }) {
  if (me.permissions.settings !== true) return <NoAccess />;
  return <SettingsBody />;
}

function SettingsBody() {
  const q = useApi('/settings/platform');
  return (
    <>
      <div className="hq-head">
        <div className="t">
          <h1>Platform settings</h1>
          <p>What sellers pay, which AI answers, the free credit and templates new shops get, alerts and how long data is kept. Every change is saved in the audit log.</p>
        </div>
      </div>
      <Loaded q={q} rows={8}>{(d) => (
        <>
          <Pricing d={d.pricing} onSaved={q.reload} />
          <Models d={d.models} onSaved={q.reload} />
          <Starter d={d.starter} onSaved={q.reload} />
        </>
      )}</Loaded>
      <Templates />
      <AlertRules />
      <Retention />
    </>
  );
}

// ST-01
function Pricing({ d, onSaved }) {
  const cur = d.current;
  const [form, setForm] = useState(() => ({
    prices: Object.fromEntries(TYPES.map(([k]) => [k, cur?.prices?.[k] ?? ''])),
    packs: (cur?.packs ?? d.defaultPacks).map((p) => ({ amount: String(p.amount), bonus_pct: String(p.bonus_pct ?? 0) })),
    from: '', note: '',
  }));
  const act = useAction();
  const setPrice = (k, v) => setForm({ ...form, prices: { ...form.prices, [k]: v } });
  const setPack = (i, patch) => setForm({ ...form, packs: form.packs.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  const margin = (k) => {
    const p = Number(form.prices[k]);
    const c = d.cost[k].cost;
    if (!(p > 0) || c == null) return null;
    return { per: Math.round((p - c) * 100) / 100, pct: Math.round(((p - c) / p) * 100) };
  };
  const save = (e) => {
    e.preventDefault();
    act.run(async () => {
      const r = await api('/settings/pricing', { method: 'POST', body: { ...form, packs: form.packs.map((p) => ({ amount: Number(p.amount), bonus_pct: Number(p.bonus_pct || 0) })) } });
      toast(`Pricing v${r.version.n} saved, in effect ${new Date(r.version.from) <= new Date() ? 'now' : `from ${when(r.version.from)}`}`);
      onSaved();
    });
  };
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t"><h2>Credit pricing</h2>
        <p>{cur ? `v${cur.n} in effect since ${when(cur.from)}${cur.by ? ` · ${cur.by}` : ''}.` : `No prices set: replies cost the real AI cost${d.markupPct ? ` plus ${d.markupPct}%` : ''}.`} Margin uses the real cost per reply over the last 30 days.</p></div></div>
      <form className="hq-card-body" onSubmit={save}>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        <div className="hq-price-grid">
          {TYPES.map(([k, label]) => {
            const m = margin(k);
            const c = d.cost[k];
            return (
              <div key={k} className="hq-price">
                <label className="hq-field" style={{ margin: 0 }}><span>{label} (৳)</span>
                  <input className="hq-input num" inputMode="decimal" value={form.prices[k]} onChange={(e) => setPrice(k, e.target.value)} placeholder="e.g. 1.50" /></label>
                <span className="m">Real cost {c.cost == null ? 'not known yet' : paisa(c.cost)}{c.replies ? ` · ${c.replies.toLocaleString('en-IN')} replies` : ''}</span>
                {m && <span className={`m ${m.per < 0 ? 'bad' : 'good'}`}>{m.per < 0 ? `Loses ${paisa(-m.per)} a reply` : `Margin ${paisa(m.per)} a reply (${m.pct}%)`}</span>}
              </div>
            );
          })}
        </div>
        <h3 style={{ fontSize: 13, margin: '18px 0 8px' }}>Top-up packs</h3>
        <div className="hq-packs">
          <div className="hq-pack muted" style={{ fontSize: 12 }}><span>Amount (৳)</span><span>Bonus credit (%)</span><span /></div>
          {form.packs.map((p, i) => (
            <div key={i} className="hq-pack">
              <input className="hq-input num" inputMode="numeric" value={p.amount} onChange={(e) => setPack(i, { amount: e.target.value })} aria-label={`Pack ${i + 1} amount`} />
              <input className="hq-input num" inputMode="numeric" value={p.bonus_pct} onChange={(e) => setPack(i, { bonus_pct: e.target.value })} aria-label={`Pack ${i + 1} bonus`} />
              <button type="button" className="hq-btn sm" aria-label={`Remove pack ${i + 1}`} disabled={form.packs.length <= 1} onClick={() => setForm({ ...form, packs: form.packs.filter((_, j) => j !== i) })}>×</button>
            </div>
          ))}
          {form.packs.length < 6 && <button type="button" className="hq-btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => setForm({ ...form, packs: [...form.packs, { amount: '', bonus_pct: '0' }] })}>Add a pack</button>}
        </div>
        <div className="hq-two" style={{ marginTop: 16 }}>
          <label className="hq-field"><span>Starts</span><input className="hq-input" type="date" min={today()} value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} /></label>
          <label className="hq-field"><span>Why (for the log)</span><input className="hq-input" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="e.g. Launch prices" /></label>
        </div>
        <div className="row"><span className="muted" style={{ fontSize: 12.5 }}>Empty start date means now. Sellers see the new packs on their Plan page.</span><button className="hq-btn dark" disabled={act.busy}>Save as a new version</button></div>
      </form>
      <Versions rows={d.versions} render={(v) => `Text ৳${v.prices.text} · voice ৳${v.prices.voice} · photo ৳${v.prices.photo} · packs ${v.packs.map((p) => `৳${p.amount}${p.bonus_pct ? ` +${p.bonus_pct}%` : ''}`).join(', ')}`} current={cur} />
    </section>
  );
}

// ST-02
function Models({ d, onSaved }) {
  const [form, setForm] = useState({ main: d.main, small: d.small, fallback: d.fallback, cache: d.cache, threshold: String(d.threshold), windowMin: String(d.windowMin) });
  const act = useAction();
  const save = (e) => {
    e.preventDefault();
    act.run(async () => { await api('/settings/models', { method: 'POST', body: form }); toast('AI models saved. Replies use them within a few seconds.'); onSaved(); });
  };
  const pick = (key, label, { off = false, hint } = {}) => (
    <label className="hq-field"><span>{label}</span>
      <select className="hq-select" value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })}>
        <option value="">{hint}</option>
        {off && <option value="off">Off (no fallback)</option>}
        {d.choices.map((m) => <option key={m} value={m}>{m}</option>)}
      </select>
    </label>
  );
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t"><h2>AI models</h2><p>Which model writes replies, and the backup that takes over when too many calls fail.{d.fallbackOn ? ' The fallback is on right now.' : ''}</p></div>
        {d.fallbackOn && <Pill tone="yellow">Fallback in use</Pill>}</div>
      <form className="hq-card-body" onSubmit={save}>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        <div className="hq-two">
          {pick('main', 'Main model', { hint: `Server default (${d.defaults.main || 'not set'})` })}
          {pick('small', 'Small model (simple tasks)', { hint: 'Same as main' })}
        </div>
        <div className="hq-two">
          {pick('fallback', 'Fallback model', { off: true, hint: `Server default (${d.defaults.fallback || 'off'})` })}
          <div className="hq-two" style={{ gap: 8 }}>
            <label className="hq-field"><span>Switch when errors pass (%)</span><input className="hq-input num" inputMode="numeric" value={form.threshold} onChange={(e) => setForm({ ...form, threshold: e.target.value })} /></label>
            <label className="hq-field"><span>Over (minutes)</span><input className="hq-input num" inputMode="numeric" value={form.windowMin} onChange={(e) => setForm({ ...form, windowMin: e.target.value })} /></label>
          </div>
        </div>
        <label className="hq-check"><input type="checkbox" checked={form.cache} onChange={(e) => setForm({ ...form, cache: e.target.checked })} /> Prompt caching (cheaper repeat prompts; turn off only to debug)</label>
        <div className="row"><span className="muted" style={{ fontSize: 12.5 }}>The small model runs light tasks (shortening a reply, copilot answers, the help bot); replies use the main model.</span><button className="hq-btn dark" disabled={act.busy}>Save models</button></div>
      </form>
    </section>
  );
}

// ST-03
function Starter({ d, onSaved }) {
  const cur = d.current;
  const [form, setForm] = useState({ amount: String(cur?.amount ?? d.envAmount ?? 0), trialDays: cur?.trial_days ? String(cur.trial_days) : '', maxPerPhone: cur?.max_per_phone ? String(cur.max_per_phone) : '', from: '', note: '' });
  const act = useAction();
  const save = (e) => {
    e.preventDefault();
    act.run(async () => { const r = await api('/settings/starter', { method: 'POST', body: form }); toast(`Starter credit v${r.version.n} saved`); onSaved(); });
  };
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t"><h2>Starter credit</h2>
        <p>{cur ? `v${cur.n} in effect since ${when(cur.from)}.` : `Not set here: new shops get ${taka(d.envAmount)} from the server setting.`} Given once when a shop goes live.</p></div></div>
      <form className="hq-card-body" onSubmit={save}>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        <div className="hq-price-grid">
          <label className="hq-field"><span>Free credit (৳)</span><input className="hq-input num" inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></label>
          <label className="hq-field"><span>Trial length (days)</span><input className="hq-input num" inputMode="numeric" value={form.trialDays} onChange={(e) => setForm({ ...form, trialDays: e.target.value })} placeholder="No end" /></label>
          <label className="hq-field"><span>Free shops per phone</span><input className="hq-input num" inputMode="numeric" value={form.maxPerPhone} onChange={(e) => setForm({ ...form, maxPerPhone: e.target.value })} placeholder="No limit" /></label>
        </div>
        <div className="hq-two">
          <label className="hq-field"><span>Starts</span><input className="hq-input" type="date" min={today()} value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} /></label>
          <label className="hq-field"><span>Why (for the log)</span><input className="hq-input" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="e.g. Eid promotion" /></label>
        </div>
        <div className="row"><span className="muted" style={{ fontSize: 12.5 }}>A phone that already got free credit on that many shops gets none on the next one (stops credit farming).</span><button className="hq-btn dark" disabled={act.busy}>Save as a new version</button></div>
      </form>
      <Versions rows={d.versions} current={cur} render={(v) => `${taka(v.amount)} · ${v.trial_days ? `${v.trial_days}-day trial` : 'no trial end'} · ${v.max_per_phone ? `${v.max_per_phone} per phone` : 'no phone limit'}`} />
    </section>
  );
}

function Versions({ rows, render, current }) {
  if (!rows.length) return <div className="hq-foot">No versions yet.</div>;
  return (
    <details className="hq-foot">
      <summary>Version history ({rows.length})</summary>
      {rows.length === 0 ? <Empty title="No versions" /> : rows.map((v) => (
        <div key={v.n} style={{ padding: '6px 0', fontSize: 13 }}>
          <strong>v{v.n}</strong> {current?.n === v.n && <Pill tone="green">In effect</Pill>} {new Date(v.from) > new Date() && <Pill tone="blue">Scheduled</Pill>} from {when(v.from)} · {render(v)}{v.by ? ` · ${v.by}` : ''}{v.note ? ` · "${v.note}"` : ''}
        </div>
      ))}
    </details>
  );
}

// ST-04: where alerts go and the numbers behind each one.
const URGENCY = [['now', 'Now'], ['same_day', 'Same day'], ['digest', 'Digest']];
function AlertRules() {
  const q = useApi('/settings/alerts');
  return <Loaded q={q} rows={6}>{(d) => <AlertRulesBody d={d} onSaved={q.reload} />}</Loaded>;
}
function AlertRulesBody({ d, onSaved }) {
  const [delivery, setDelivery] = useState(d.delivery);
  const [waTo, setWaTo] = useState(() => d.waTo.map((n) => `+${n}`).join('\n'));
  const [tested, setTested] = useState(null);
  const tester = useAction();
  const sendTest = () => tester.run(async () => setTested(await api('/settings/alerts/test', { method: 'POST' })));
  const [rules, setRules] = useState(() => Object.fromEntries(d.rules.map((r) => [r.id, { on: r.on, urgency: r.urgency, v: Object.fromEntries(r.fields.map((f) => [f.key, String(f.value)])) }])));
  const act = useAction();
  const set = (id, patch) => setRules((x) => ({ ...x, [id]: { ...x[id], ...patch } }));
  const setV = (id, k, val) => setRules((x) => ({ ...x, [id]: { ...x[id], v: { ...x[id].v, [k]: val } } }));
  const save = (e) => { e.preventDefault(); act.run(async () => { const r = await api('/settings/alerts', { method: 'PUT', body: { delivery, waTo, rules } }); toast(r.changed.length ? `Saved: ${r.changed.join(', ')}` : 'Saved'); onSaved(); }); };
  // The rule's sentence with an input where each number goes.
  const sentence = (r) => r.text.split(/(\{\w+\})/).map((part, i) => {
    const m = part.match(/^\{(\w+)\}$/);
    if (!m) return <span key={i}>{part}</span>;
    const f = r.fields.find((x) => x.key === m[1]);
    return <input key={i} className="hq-input num hq-inline-num" inputMode="numeric" aria-label={`${r.id} ${f.label}`} title={`${f.min} to ${f.max.toLocaleString('en-IN')}`}
      value={rules[r.id].v[f.key]} disabled={!rules[r.id].on} onChange={(e) => setV(r.id, f.key, e.target.value)} />;
  });
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t"><h2>Alerts</h2><p>Where alerts go and when each one fires. Digest alerts wait for the morning summary instead of going out straight away.</p></div></div>
      <form className="hq-card-body" onSubmit={save}>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        <div className="hq-two">
          <label className="hq-field"><span>Send alerts to</span>
            <select className="hq-select" value={delivery} onChange={(e) => setDelivery(e.target.value)}>
              <option value="slack">Slack</option><option value="whatsapp">Team WhatsApp numbers</option><option value="both">Both</option>
            </select></label>
          <div className="hq-lock" style={{ alignSelf: 'end' }}>
            Slack: {d.slackReady ? 'set up' : 'not set up (ADMIN_ALERT_SLACK_WEBHOOK on the server)'}. WhatsApp: {d.whatsappReady ? 'set up' : 'not set up (ADMIN_ALERT_WA_PHONE_ID, ADMIN_ALERT_WA_TOKEN and ADMIN_ALERT_WA_TEMPLATE on the server)'}. Alerts always show in the console.
          </div>
        </div>
        {delivery !== 'slack' && (
          <div className="hq-two">
            <label className="hq-field"><span>Team WhatsApp numbers</span>
              <textarea className="hq-textarea num" rows={3} value={waTo} onChange={(e) => setWaTo(e.target.value)} placeholder={'01XXXXXXXXX\n+8801XXXXXXXXX'} aria-describedby="wa-to-help" />
            </label>
            <p id="wa-to-help" className="muted" style={{ fontSize: 12.5, alignSelf: 'end', margin: 0 }}>
              One per line, up to 10. WhatsApp can't post into a group from a business number, so each alert goes to every number here from HeyQuicky's WhatsApp number, using the approved alert template.
            </p>
          </div>
        )}
        <div className="hq-scroll"><div className="hq-table hq-table-flat" style={{ '--cols': '64px minmax(170px, 1fr) minmax(320px, 2.4fr) 130px', '--min': '820px' }}>
          <div className="hq-tr th" role="row"><span>On</span><span>Alert</span><span>Fires when</span><span>Urgency</span></div>
          {d.rules.map((r) => (
            <div className="hq-tr" role="row" key={r.id}>
              <span><input type="checkbox" aria-label={`${r.id} on`} checked={rules[r.id].on} onChange={(e) => set(r.id, { on: e.target.checked })} /></span>
              <span><strong>{r.id}</strong><span className="sub">{r.name}</span></span>
              <span className="hq-rule-text">{sentence(r)}</span>
              <span>{r.report ? <Pill>Morning report</Pill> : (
                <select className="hq-select sm" aria-label={`${r.id} urgency`} value={rules[r.id].urgency} disabled={!rules[r.id].on} onChange={(e) => set(r.id, { urgency: e.target.value })}>
                  {URGENCY.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                </select>)}</span>
            </div>
          ))}
        </div></div>
        {tester.error && <div className="hq-error" role="alert">{tester.error}</div>}
        {tested && (
          <p className="muted" role="status" style={{ fontSize: 12.5, margin: 0 }}>
            Test: Slack {tested.slack == null ? 'not set up' : tested.slack ? 'sent' : 'failed'}. WhatsApp {tested.whatsapp == null ? 'not set up or no saved numbers' : `sent to ${tested.whatsapp.sent} of ${tested.whatsapp.of}${tested.whatsapp.error ? ` (Meta: ${tested.whatsapp.error})` : ''}`}.
          </p>
        )}
        <div className="row"><span className="muted" style={{ fontSize: 12.5 }}>Numbers are checked when you save. Changes apply within a minute.</span>
          <span className="row" style={{ gap: 8 }}><button type="button" className="hq-btn" disabled={tester.busy} onClick={sendTest} title="Sends to the saved settings">Send a test</button><button className="hq-btn dark" disabled={act.busy}>Save alerts</button></span></div>
      </form>
    </section>
  );
}

// AB-08: how long data is kept.
function Retention() {
  const q = useApi('/settings/retention');
  return <Loaded q={q} rows={3}>{(d) => <RetentionBody d={d} onSaved={q.reload} />}</Loaded>;
}
function RetentionBody({ d, onSaved }) {
  const [form, setForm] = useState(() => Object.fromEntries(d.fields.map((f) => [f.key, d[f.key] == null ? '' : String(d[f.key])])));
  const [note, setNote] = useState('');
  const [preview, setPreview] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const act = useAction();
  const check = (e) => { e.preventDefault(); act.run(async () => { const r = await api('/settings/retention/preview', { method: 'POST', body: form }); setPreview(r.wouldDelete); setConfirm(true); }); };
  const save = () => act.run(async () => { await api('/settings/retention', { method: 'PUT', body: { ...form, note } }); setConfirm(false); toast('Retention saved. The next nightly run applies it.'); onSaved(); });
  const w = d.wouldDelete;
  const last = d.lastRun;
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t"><h2>Data retention</h2>
        <p>How long chats, voice notes and photos, and leads who never signed up are kept. Empty means kept. A nightly run after 3 AM Dhaka deletes what is older. Keep this in line with the privacy policy.</p></div></div>
      <form className="hq-card-body" onSubmit={check}>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        <div className="hq-price-grid">
          {d.fields.map((f) => (
            <label className="hq-field" key={f.key}><span>{f.label} (days)</span>
              <input className="hq-input num" inputMode="numeric" aria-label={`${f.label} (days)`} placeholder="Kept" value={form[f.key]} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />
              <span className="muted" style={{ fontSize: 12 }}>{f.min} to {f.max.toLocaleString('en-IN')} days</span></label>
          ))}
        </div>
        <label className="hq-field"><span>Why (for the log)</span><input className="hq-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Matches privacy policy v3" /></label>
        <p className="muted" style={{ fontSize: 12.5 }}>
          With what is saved now, tonight would delete {w.messages.toLocaleString('en-IN')} messages, {w.comments.toLocaleString('en-IN')} comments, the media on {w.media.toLocaleString('en-IN')} messages and {w.leads.toLocaleString('en-IN')} leads.
          {last ? ` Last run ${when(last.at)}${last.off ? ' (nothing set)' : `: ${last.messages ?? 0} messages, ${last.media ?? 0} media, ${last.leads ?? 0} leads`}.` : ' No run yet.'}
          {' '}Orders, payments, invoices and the admin log are never deleted here. Whole-account deletions follow the deletion runs (within 30 days).
        </p>
        <div className="row"><span /><button className="hq-btn dark" disabled={act.busy}>Review and save</button></div>
      </form>
      {confirm && preview && (
        <Dialog title="Save data retention?" intro="Deleted data can't be brought back." onClose={() => setConfirm(false)}>
          <p style={{ fontSize: 14 }}>The next nightly run will delete {preview.messages.toLocaleString('en-IN')} messages, {preview.comments.toLocaleString('en-IN')} comments, the voice notes and photos on {preview.media.toLocaleString('en-IN')} messages and {preview.leads.toLocaleString('en-IN')} leads, and keep doing so every night.</p>
          <div className="row"><button type="button" className="hq-btn" onClick={() => setConfirm(false)}>Cancel</button><button type="button" className="hq-btn danger" disabled={act.busy} onClick={save}>Save</button></div>
        </Dialog>
      )}
    </section>
  );
}

// ST-05: starter templates per business type.
const MODULE_LABEL = { courier: 'Courier & delivery', catalog: 'Catalog & size charts', growth: 'Follow-ups & broadcasts', coupons: 'Coupons', payments: 'bKash / Nagad checks', tickets: 'Support tickets', bookings: 'Bookings', quotes: 'Quotes', content: 'Content studio' };
function Templates() {
  const q = useApi('/settings/templates');
  const [type, setType] = useState('clothing');
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t"><h2>Business-type templates</h2>
        <p>What a new shop starts with when it picks its business type in onboarding: starter answers for the AI, AI rules and modules on. Shops that already started are not changed.</p></div></div>
      <Loaded q={q} rows={5}>{(d) => {
        const t = d.types.find((x) => x.key === type) ?? d.types[0];
        return (
          <div className="hq-card-body">
            <div className="hq-chips" role="tablist" aria-label="Business type" style={{ marginBottom: 14 }}>
              {d.types.map((x) => <button key={x.key} type="button" role="tab" aria-selected={x.key === t.key} className={`hq-chip${x.key === t.key ? ' on' : ''}`} onClick={() => setType(x.key)}>{x.label}{x.saved ? ` · ${x.answers.length}` : ''}</button>)}
            </div>
            <TemplateForm key={t.key} t={t} modules={d.modules} onSaved={q.reload} />
          </div>
        );
      }}</Loaded>
    </section>
  );
}
function TemplateForm({ t, modules, onSaved }) {
  const [answers, setAnswers] = useState(t.answers.length ? t.answers : [{ q: '', a: '' }]);
  const [rules, setRules] = useState(t.rules.length ? t.rules.join('\n') : '');
  const [mods, setMods] = useState(t.modules);
  const act = useAction();
  const setA = (i, patch) => setAnswers(answers.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const save = (e) => {
    e.preventDefault();
    act.run(async () => {
      await api(`/settings/templates/${t.key}`, { method: 'PUT', body: { answers: answers.filter((x) => x.q.trim() || x.a.trim()), rules: rules.split('\n').map((r) => r.trim()).filter(Boolean), modules: mods } });
      toast(`${t.label} template saved`); onSaved();
    });
  };
  return (
    <form onSubmit={save}>
      {act.error && <div className="hq-error" role="alert">{act.error}</div>}
      <p className="muted" style={{ fontSize: 12.5, marginTop: 0 }}>{t.saved ? `Saved${t.updatedBy ? ` by ${t.updatedBy}` : ''}${t.updatedAt ? ` ${when(t.updatedAt)}` : ''}. ${t.shops} shop${t.shops === 1 ? '' : 's'} started from it.` : 'Not saved yet: new shops of this type start empty, with the recommended modules.'}</p>
      <h3 className="hq-mini-h">Starter answers</h3>
      {answers.map((x, i) => (
        <div className="hq-two" key={i} style={{ marginBottom: 8, alignItems: 'start' }}>
          <input className="hq-input" aria-label={`Question ${i + 1}`} maxLength={200} value={x.q} onChange={(e) => setA(i, { q: e.target.value })} placeholder="Customer asks, e.g. Delivery charge koto?" />
          <div style={{ display: 'flex', gap: 6 }}>
            <textarea className="hq-input" aria-label={`Answer ${i + 1}`} rows={1} maxLength={1000} value={x.a} onChange={(e) => setA(i, { a: e.target.value })} placeholder="The answer the AI starts from" />
            <button type="button" className="hq-btn sm" aria-label={`Remove answer ${i + 1}`} onClick={() => setAnswers(answers.length > 1 ? answers.filter((_, j) => j !== i) : [{ q: '', a: '' }])}>Remove</button>
          </div>
        </div>
      ))}
      {answers.length < 30 && <button type="button" className="hq-btn sm" onClick={() => setAnswers([...answers, { q: '', a: '' }])}>Add an answer</button>}
      <h3 className="hq-mini-h" style={{ marginTop: 18 }}>AI rules <span className="muted">· one per line</span></h3>
      <textarea className="hq-input" rows={4} value={rules} onChange={(e) => setRules(e.target.value)} placeholder={'Call women customers apu\nNever promise delivery the same day outside Dhaka'} />
      <h3 className="hq-mini-h" style={{ marginTop: 18 }}>Modules on</h3>
      <div className="hq-checks-row" style={{ marginLeft: 0 }}>
        {modules.map((m) => <label className="hq-check" key={m}><input type="checkbox" checked={mods.includes(m)} onChange={(e) => setMods(e.target.checked ? [...mods, m] : mods.filter((x) => x !== m))} /> {MODULE_LABEL[m] ?? m}</label>)}
      </div>
      <div className="row"><span className="muted" style={{ fontSize: 12.5 }}>Inbox, Orders and Analytics are always on.</span><button className="hq-btn dark" disabled={act.busy}>Save {t.label} template</button></div>
    </form>
  );
}
