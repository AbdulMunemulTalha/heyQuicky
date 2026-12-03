import { useState } from 'react';
import { api } from '../api.js';
import { taka, when } from '../format.js';
import { Empty, Loaded, NoAccess, Pill, toast, useAction, useApi } from '../ui.jsx';

// Platform settings (ST-01 credit pricing, ST-02 AI models, ST-03 starter credit). Founder only; every save is in the audit log.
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
          <p>What sellers pay, which AI answers, and the free credit new shops get. Changes are versioned and saved in the audit log.</p>
        </div>
      </div>
      <Loaded q={q} rows={8}>{(d) => (
        <>
          <Pricing d={d.pricing} onSaved={q.reload} />
          <Models d={d.models} onSaved={q.reload} />
          <Starter d={d.starter} onSaved={q.reload} />
        </>
      )}</Loaded>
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
        <div className="row"><span className="muted" style={{ fontSize: 12.5 }}>The small model is saved for tasks that move to it later; replies use the main model.</span><button className="hq-btn dark" disabled={act.busy}>Save models</button></div>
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
