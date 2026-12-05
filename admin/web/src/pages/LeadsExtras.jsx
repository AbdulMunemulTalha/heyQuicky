import { useEffect, useState } from 'react';
import { api, download } from '../api.js';
import { ago, when } from '../format.js';
import { Dialog, Empty, Loaded, Pill, toast, useAction, useApi } from '../ui.jsx';

const STAGE = { captured: 'Captured', signed_up: 'Signed up', page_connected: 'Page connected', onboarding_complete: 'Onboarded', first_ai_order: 'First AI order',
  paid: 'Paid', repeat_paid: 'Paid again', churned: 'Churned', lost: 'Lost' };
const SOURCE = { meta_ad: 'Meta ad', social: 'Facebook / Instagram', referral: 'Referral', search: 'Organic search', other: 'Other site', direct: 'Direct' };
const OP = { is: 'is', is_not: 'is not', gt: 'more than', lt: 'less than', contains: 'contains' };
const CHANNEL = { email: 'Email', whatsapp: 'WhatsApp template', sms: 'SMS', call: 'Call task' };
const taka = (n) => (n == null ? '-' : `৳${Math.round(n).toLocaleString('en-IN')}`);
const localInput = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

// LD-11 to LD-14: the work part of the lead detail: owner, call outcomes, setup link, tags, notes, lost, merge.
export function LeadWork({ l, me, reload }) {
  const act = useAction();
  const can = me.permissions?.view === true;
  const staff = useApi('/staff-list');
  const [callback, setCallback] = useState(false);
  const [lost, setLost] = useState(false);
  const [note, setNote] = useState('');
  const [tag, setTag] = useState('');
  const post = (path, body, msg) => act.run(async () => { const r = await api(`/leads/${l.id}/${path}`, { method: 'POST', body }); if (msg) toast(msg); reload(); return r; });
  const setupLink = () => act.run(async () => {
    const r = await api(`/leads/${l.id}/setup-link`, { method: 'POST' });
    toast(r.emailed ? 'Setup link emailed' : 'Setup link ready to send on WhatsApp');
    if (r.whatsapp) window.open(r.whatsapp, '_blank', 'noopener');
    reload();
  });
  const addTag = (e) => { e.preventDefault(); const t = tag.trim().toLowerCase(); if (!t) return; setTag(''); post('tags', { tags: [...new Set([...l.tags, t])] }); };
  return (
    <>
      {act.error && <p className="hq-error" role="alert">{act.error}</p>}
      {l.duplicates.length > 0 && can && (
        <div className="hq-banner">
          {l.duplicates.map((x) => (
            <div key={x.id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span>Possible duplicate: "{x.name || 'No name'}" ({STAGE[x.stage] ?? x.stage}, captured {when(x.at)}) has the same phone or email.</span>
              <button type="button" className="hq-btn sm dark" disabled={act.busy} onClick={() => post('merge', { other: x.id }, 'Merged: the older lead keeps everything')}>Merge into this lead</button>
              <button type="button" className="hq-btn sm" disabled={act.busy} onClick={() => post('not-duplicate', { other: x.id }, 'Marked as different people')}>Not the same</button>
            </div>
          ))}
        </div>
      )}
      <div className="hq-kv two" style={{ marginTop: 12 }}>
        <div><span>Owner</span>
          {can ? (
            <select className="hq-select sm" aria-label="Lead owner" value={l.owner?.id ?? ''} disabled={act.busy} onChange={(e) => post('assign', { staffId: e.target.value || null }, 'Owner saved')}>
              <option value="">Nobody</option>{(staff.data?.staff ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          ) : <b>{l.owner?.name ?? 'Nobody'}</b>}
        </div>
        <div><span>Last call</span><b>{l.lastCall ? `${l.lastCall.label} · ${ago(l.lastCall.at)}` : 'Not called'}</b>{l.nextCallback && <em className={new Date(l.nextCallback) <= new Date() ? 'neg' : 'muted'}>Call back {when(l.nextCallback)}</em>}</div>
      </div>
      {can && !l.dnc && (
        <>
          <h3 className="hq-sub">Log a call</h3>
          <div className="hq-actions-row">
            {Object.entries(l.callOutcomes).map(([k, v]) => (
              <button key={k} type="button" className="hq-btn sm" disabled={act.busy} onClick={() => (k === 'call_back' ? setCallback(true) : post('call', { outcome: k }, `Logged: ${v}`))}>{v}{k === 'call_back' ? '…' : ''}</button>
            ))}
            <button type="button" className="hq-btn sm dark" disabled={act.busy} onClick={setupLink}>Send setup link</button>
          </div>
        </>
      )}

      <h3 className="hq-sub">Tags</h3>
      <div className="hq-chips">
        {l.tags.map((t) => <Pill key={t}>{t}{can && <button type="button" className="hq-x" aria-label={`Remove ${t}`} onClick={() => post('tags', { tags: l.tags.filter((x) => x !== t) })}>×</button>}</Pill>)}
        {can && <form onSubmit={addTag} style={{ display: 'inline-flex', gap: 6 }}><input className="hq-input sm" list="hq-lead-tags" aria-label="Add a tag" value={tag} maxLength={30} onChange={(e) => setTag(e.target.value)} placeholder="Add tag, e.g. hot" /><TagList /></form>}
        {!can && !l.tags.length && <span className="muted" style={{ fontSize: 13 }}>No tags</span>}
      </div>

      <h3 className="hq-sub">Notes and calls</h3>
      {can && (
        <form onSubmit={(e) => { e.preventDefault(); if (note.trim()) { post('note', { text: note }, 'Note saved'); setNote(''); } }} style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
          <input className="hq-input sm" aria-label="Note" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} placeholder="Staff only, e.g. price objection, wants a demo on Friday" />
          <button className="hq-btn sm" disabled={act.busy || !note.trim()}>Add</button>
        </form>
      )}
      {l.notes.length + l.calls.length === 0 ? <p className="muted" style={{ fontSize: 13 }}>No notes or calls yet.</p> : (
        <ul className="hq-tries">
          {[...l.notes.map((n) => ({ ...n, kind: 'note' })), ...l.calls.map((c) => ({ ...c, kind: 'call' }))].sort((a, b) => new Date(b.at) - new Date(a.at)).map((x, i) => (
            <li key={i}><Pill tone={x.kind === 'call' ? 'blue' : undefined}>{x.kind === 'call' ? x.label : 'Note'}</Pill>
              <span>{x.kind === 'call' ? [x.note, x.callbackAt ? `call back ${when(x.callbackAt)}` : ''].filter(Boolean).join(' · ') || 'Call logged' : x.text}<span className="muted sub">{x.by} · {when(x.at)}</span></span></li>
          ))}
        </ul>
      )}
      {can && !['lost', 'paid', 'repeat_paid'].includes(l.stage) && <button type="button" className="hq-btn sm block" style={{ marginTop: 16 }} onClick={() => setLost(true)}>Mark lost</button>}
      {l.lostReason && <p className="muted" style={{ fontSize: 13, marginTop: 10 }}>Lost: {l.lostReason}{l.lostNote ? `. ${l.lostNote}` : ''}</p>}
      {callback && <CallbackDialog onClose={() => setCallback(false)} onSave={(at, n) => { setCallback(false); post('call', { outcome: 'call_back', callbackAt: at, note: n }, 'Call back saved'); }} />}
      {lost && <LostDialog reasons={l.lostReasons} onClose={() => setLost(false)} onSave={(r, note) => { setLost(false); post('lost', { reason: r, note }, 'Marked lost'); }} />}
    </>
  );
}

function TagList() {
  const q = useApi('/lead-tags');
  return <datalist id="hq-lead-tags">{(q.data?.tags ?? []).map((t) => <option key={t.tag} value={t.tag} />)}</datalist>;
}

function CallbackDialog({ onClose, onSave }) {
  const [at, setAt] = useState(() => localInput(new Date(Date.now() + 24 * 3600000)));
  const [n, setN] = useState('');
  return (
    <Dialog title="Call back" intro="The lead shows under Call backs due at this time." onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onSave(new Date(at).toISOString(), n); }}>
        <label className="hq-field"><span>When</span><input type="datetime-local" className="hq-input" required value={at} onChange={(e) => setAt(e.target.value)} /></label>
        <label className="hq-field"><span>Note (optional)</span><input className="hq-input" value={n} maxLength={500} onChange={(e) => setN(e.target.value)} placeholder="e.g. busy at the shop, call after Asr" /></label>
        <div className="row"><button type="button" className="hq-btn" onClick={onClose}>Cancel</button><button className="hq-btn dark">Save</button></div>
      </form>
    </Dialog>
  );
}

// LD-21
function LostDialog({ reasons, onClose, onSave }) {
  const [r, setR] = useState('');
  const [note, setNote] = useState('');
  return (
    <Dialog title="Mark lost" intro="They leave the pipeline and every stage nudge stops. A later step they take (signing up, connecting a page) brings them back. The reason shows in the Lead report." onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onSave(r, note.trim()); }}>
        <label className="hq-field"><span>Why</span><select className="hq-select" required value={r} onChange={(e) => setR(e.target.value)}><option value="">Pick a reason</option>{reasons.map((x) => <option key={x}>{x}</option>)}</select></label>
        <label className="hq-field"><span>Note{r === 'Other' ? '' : ' (optional)'}</span><textarea className="hq-input" rows={2} maxLength={500} required={r === 'Other'} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Sells only offline, maybe after Eid" /></label>
        <div className="row"><button type="button" className="hq-btn" onClick={onClose}>Cancel</button><button className="hq-btn danger" disabled={!r || (r === 'Other' && !note.trim())}>Mark lost</button></div>
      </form>
    </Dialog>
  );
}

// LD-15 / LD-16
export function Segments({ me }) {
  const q = useApi('/lead-segments');
  const [edit, setEdit] = useState(null);
  const [aud, setAud] = useState(null);
  const act = useAction();
  const canExport = Boolean(me.permissions?.export_leads);
  const remove = (s) => act.run(async () => { await api(`/lead-segments/${s.id}`, { method: 'DELETE' }); toast('Segment deleted'); q.reload(); });
  return (
    <Loaded q={q} rows={6}>{(d) => (
      <section className="hq-card">
        <div className="hq-card-head">
          <div className="t"><h2>Segments</h2><p>Saved lists of leads for calls, exports and Meta ads. Every condition must match.</p></div>
          {me.permissions?.view === true && <button type="button" className="hq-btn sm dark" onClick={() => setEdit({ name: '', conditions: [{ field: 'stage', op: 'is', value: 'signed_up' }] })}>New segment</button>}
        </div>
        <div className="hq-lock" style={{ margin: '0 20px 12px' }}>Opted-out, do-not-contact and no-consent leads are always left out.</div>
        {act.error && <p className="hq-error" role="alert" style={{ margin: '0 20px' }}>{act.error}</p>}
        {d.segments.length === 0 ? <Empty title="No segments yet">Make one, for example: signed up, more than 3 days in stage, has phone.</Empty> : (
          <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(150px, 1.2fr) minmax(220px, 2fr) 80px minmax(170px, 1.3fr) 260px', '--min': '980px' }}>
            <div className="hq-tr th" role="row"><span>Segment</span><span>Conditions</span><span className="r">Leads</span><span>Meta audience</span><span /></div>
            {d.segments.map((s) => (
              <div className="hq-tr" role="row" key={s.id}>
                <strong>{s.name}</strong>
                <span className="muted">{s.conditions.map((c) => `${d.fields[c.field]?.label ?? c.field} ${OP[c.op]} ${c.field === 'stage' ? STAGE[c.value] : c.field === 'source' ? SOURCE[c.value] : String(c.value)}`).join(' · ')}</span>
                <span className="r num">{s.count?.toLocaleString('en-IN') ?? '-'}</span>
                <span className="muted">{s.audience?.ad_account ? (s.audience.error ? <span className="neg">{s.audience.error}</span>
                  : `${s.audience.name}${s.audience.last_sync_at ? ` · ${ago(s.audience.last_sync_at)}` : ''}${s.audience.matchRate != null ? ` · ${s.audience.matchRate}% matched` : ''}${s.audience.daily ? ' · daily' : ''}`) : 'Not sent'}</span>
                <span className="cell-actions">
                  {canExport && <button type="button" className="hq-btn sm" onClick={() => download(`/lead-segments/${s.id}/export.csv`)}>Export CSV</button>}
                  {me.permissions?.export_leads === true && <button type="button" className="hq-btn sm" onClick={() => setAud(s)}>Meta audience</button>}
                  {me.permissions?.view === true && <button type="button" className="hq-btn sm" onClick={() => setEdit(s)}>Edit</button>}
                  {me.permissions?.view === true && <button type="button" className="hq-btn sm danger" disabled={act.busy} onClick={() => remove(s)}>Delete</button>}
                </span>
              </div>
            ))}
          </div></div>
        )}
        {edit && <SegmentDialog seg={edit} fields={d.fields} onClose={() => setEdit(null)} onDone={() => { setEdit(null); q.reload(); }} />}
        {aud && <AudienceDialog seg={aud} ready={d.metaReady} onClose={() => setAud(null)} onDone={() => { setAud(null); q.reload(); }} />}
      </section>
    )}</Loaded>
  );
}

function SegmentDialog({ seg, fields, onClose, onDone }) {
  const [name, setName] = useState(seg.name);
  const [conds, setConds] = useState(seg.conditions);
  const [count, setCount] = useState(null);
  const act = useAction();
  useEffect(() => {
    const t = setTimeout(() => { api('/lead-segments/preview', { method: 'POST', body: { conditions: conds } }).then((r) => setCount(r.count), () => setCount(null)); }, 350);
    return () => clearTimeout(t);
  }, [conds]);
  const setC = (i, patch) => setConds((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const changeField = (i, field) => { const f = fields[field]; setC(i, { field, op: f.ops[0], value: f.type === 'enum' ? f.options[0] : f.type === 'bool' ? true : f.type === 'number' ? 3 : '' }); };
  const save = (e) => {
    e.preventDefault();
    act.run(async () => {
      await api(seg.id ? `/lead-segments/${seg.id}` : '/lead-segments', { method: seg.id ? 'PUT' : 'POST', body: { name, conditions: conds } });
      toast('Segment saved');
      onDone();
    });
  };
  return (
    <Dialog wide title={seg.id ? 'Edit segment' : 'New segment'} intro="All conditions must match." onClose={onClose}>
      <form onSubmit={save}>
        {act.error && <p className="hq-error" role="alert">{act.error}</p>}
        <label className="hq-field"><span>Name</span><input className="hq-input" required value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="e.g. Signed up, no page after 3 days" /></label>
        {conds.map((c, i) => {
          const f = fields[c.field];
          return (
            <div className="hq-cond" key={i}>
              <select className="hq-select sm" aria-label="Field" value={c.field} onChange={(e) => changeField(i, e.target.value)}>{Object.entries(fields).map(([k, x]) => <option key={k} value={k}>{x.label}</option>)}</select>
              <select className="hq-select sm" aria-label="Operator" value={c.op} onChange={(e) => setC(i, { op: e.target.value })}>{f.ops.map((o) => <option key={o} value={o}>{OP[o]}</option>)}</select>
              {f.type === 'enum' ? <select className="hq-select sm" aria-label="Value" value={c.value} onChange={(e) => setC(i, { value: e.target.value })}>{f.options.map((o) => <option key={o} value={o}>{STAGE[o] ?? SOURCE[o] ?? o}</option>)}</select>
                : f.type === 'bool' ? <select className="hq-select sm" aria-label="Value" value={String(c.value)} onChange={(e) => setC(i, { value: e.target.value === 'true' })}><option value="true">Yes</option><option value="false">No</option></select>
                  : <input className="hq-input sm" aria-label="Value" type={f.type === 'number' ? 'number' : 'text'} value={c.value} onChange={(e) => setC(i, { value: e.target.value })} />}
              <button type="button" className="hq-btn sm" aria-label="Remove condition" disabled={conds.length === 1} onClick={() => setConds((cs) => cs.filter((_, j) => j !== i))}>Remove</button>
            </div>
          );
        })}
        <button type="button" className="hq-btn sm" disabled={conds.length >= 12} onClick={() => setConds((cs) => [...cs, { field: 'has_phone', op: 'is', value: true }])}>Add condition</button>
        <p style={{ margin: '12px 0', fontSize: 14 }}><b className="num">{count == null ? '…' : count.toLocaleString('en-IN')}</b> leads match now.</p>
        <div className="row"><button type="button" className="hq-btn" onClick={onClose}>Cancel</button><button className="hq-btn dark" disabled={act.busy}>Save</button></div>
      </form>
    </Dialog>
  );
}

function AudienceDialog({ seg, ready, onClose, onDone }) {
  const [account, setAccount] = useState(seg.audience?.ad_account ?? '');
  const [name, setName] = useState(seg.audience?.name ?? `HeyQuicky · ${seg.name}`);
  const [daily, setDaily] = useState(Boolean(seg.audience?.daily));
  const act = useAction();
  const save = (e) => {
    e.preventDefault();
    act.run(async () => {
      const r = await api(`/lead-segments/${seg.id}/audience`, { method: 'POST', body: { adAccount: account, name, daily } });
      toast(r.audience.error ? `Saved, but not sent: ${r.audience.error}` : `Sent ${r.audience.sent} leads to Meta`);
      onDone();
    });
  };
  return (
    <Dialog title="Send to a Meta Custom Audience" intro="Phone numbers (as 8801…) and emails (lowercase) are SHA-256 hashed before they leave. Raw values never go to Meta. Logged." onClose={onClose}>
      <form onSubmit={save}>
        {!ready && <div className="hq-banner">META_ADS_TOKEN isn't set (or test mode is on), so the audience is saved but not sent yet.</div>}
        {act.error && <p className="hq-error" role="alert">{act.error}</p>}
        <label className="hq-field"><span>Ad account</span><input className="hq-input" required pattern="act_\d+" value={account} onChange={(e) => setAccount(e.target.value)} placeholder="act_1234567890" /></label>
        <label className="hq-field"><span>Audience name</span><input className="hq-input" required value={name} maxLength={100} onChange={(e) => setName(e.target.value)} /></label>
        <label className="hq-check"><input type="checkbox" checked={daily} onChange={(e) => setDaily(e.target.checked)} /> Sync every day</label>
        {seg.audience?.last_sync_at && <p className="muted" style={{ fontSize: 12 }}>Last sent {when(seg.audience.last_sync_at)} · {seg.audience.sent} leads{seg.audience.matchRate != null ? ` · Meta matched about ${seg.audience.matchRate}%` : ''}</p>}
        <div className="row"><button type="button" className="hq-btn" onClick={onClose}>Cancel</button><button className="hq-btn dark" disabled={act.busy}>Save and send</button></div>
      </form>
    </Dialog>
  );
}

// LD-17
export function Nudges({ me }) {
  const q = useApi('/lead-automations');
  const [edit, setEdit] = useState(null);
  const act = useAction();
  const canEdit = me.permissions?.export_leads === true;
  const toggle = (a) => act.run(async () => { await api(`/lead-automations/${a.id}/toggle`, { method: 'POST', body: { on: !a.on } }); toast(a.on ? 'Turned off' : 'Turned on'); q.reload(); });
  return (
    <Loaded q={q} rows={5}>{(d) => (
      <section className="hq-card">
        <div className="hq-card-head">
          <div className="t"><h2>Automated nudges</h2><p>Messages and call tasks for leads stuck in a stage. They stop when the lead moves on or opts out. Nothing is sent {d.quietHours} Dhaka, and only to leads who agreed to marketing.</p></div>
          {canEdit && <button type="button" className="hq-btn sm dark" onClick={() => setEdit({ name: '', stage: 'signed_up', steps: [{ delay_h: 24, channel: 'email', subject: 'Finish setting up {shop}', message: 'Hi {name}, your HeyQuicky setup is almost done. Pick up where you left off: {link}' }] })}>New nudge</button>}
        </div>
        <div className="hq-lock" style={{ margin: '0 20px 12px' }}>{d.emailReady ? 'Email is live.' : 'Email is in test mode, so emails are only logged.'} WhatsApp templates and SMS have no provider yet: those steps are logged as skipped. Call tasks show as call backs due.</div>
        {act.error && <p className="hq-error" role="alert" style={{ margin: '0 20px' }}>{act.error}</p>}
        {d.automations.length === 0 ? <Empty title="No nudges yet">Add one for each stage where leads get stuck.</Empty> : (
          <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(160px, 1.4fr) 120px minmax(160px, 1.4fr) 70px 70px 90px 80px 150px', '--min': '960px' }}>
            <div className="hq-tr th" role="row"><span>Nudge</span><span>Stage</span><span>Steps</span><span className="r">Leads</span><span className="r">Sent</span><span className="r">Moved on</span><span className="r">Opt-outs</span><span /></div>
            {d.automations.map((a) => (
              <div className="hq-tr" role="row" key={a.id}>
                <strong>{a.name}</strong>
                <span>{STAGE[a.stage]}</span>
                <span className="muted">{a.steps.map((s) => `${s.delay_h}h ${CHANNEL[s.channel]}`).join(' → ')}</span>
                <span className="r num">{a.stats?.leads ?? 0}</span>
                <span className="r num">{a.stats?.sent ?? 0}</span>
                <span className="r num">{a.stats?.movedOnPct == null ? '-' : `${a.stats.movedOnPct}%`}</span>
                <span className={`r num${a.stats?.optedOut ? ' neg' : ''}`}>{a.stats?.optedOut ?? 0}</span>
                <span className="cell-actions">
                  <Pill tone={a.on ? 'green' : undefined}>{a.on ? 'On' : 'Off'}</Pill>
                  {canEdit && <button type="button" className="hq-btn sm" disabled={act.busy} onClick={() => toggle(a)}>{a.on ? 'Turn off' : 'Turn on'}</button>}
                  {canEdit && <button type="button" className="hq-btn sm" onClick={() => setEdit(a)}>Edit</button>}
                </span>
              </div>
            ))}
          </div></div>
        )}
        {edit && <NudgeDialog a={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); q.reload(); }} />}
      </section>
    )}</Loaded>
  );
}

function NudgeDialog({ a, onClose, onDone }) {
  const [name, setName] = useState(a.name);
  const [stage, setStage] = useState(a.stage);
  const [steps, setSteps] = useState(a.steps);
  const act = useAction();
  const setS = (i, patch) => setSteps((ss) => ss.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const save = (e) => {
    e.preventDefault();
    act.run(async () => {
      await api(a.id ? `/lead-automations/${a.id}` : '/lead-automations', { method: a.id ? 'PUT' : 'POST', body: { name, stage, steps: steps.map((s) => ({ ...s, delay_h: Number(s.delay_h) })) } });
      toast(a.id ? 'Nudge saved' : 'Nudge added. Turn it on when it reads right.');
      onDone();
    });
  };
  return (
    <Dialog wide title={a.id ? 'Edit nudge' : 'New nudge'} intro="Placeholders: {name}, {shop}, {link} (their own setup link), {offer} (the win-back credit, Churned stage only: sending it adds the credit). Each delay counts from the step before; the first from entering the stage." onClose={onClose}>
      <form onSubmit={save}>
        {act.error && <p className="hq-error" role="alert">{act.error}</p>}
        <div className="hq-cond" style={{ gridTemplateColumns: 'minmax(0, 1fr) 200px' }}>
          <input className="hq-input" aria-label="Name" required value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="e.g. Connect your page" />
          <select className="hq-select" aria-label="Stage" value={stage} onChange={(e) => setStage(e.target.value)}>{['captured', 'signed_up', 'page_connected', 'onboarding_complete', 'first_ai_order', 'paid', 'churned'].map((s) => <option key={s} value={s}>{STAGE[s]}</option>)}</select>
        </div>
        <div className="hq-steps-edit">
          {steps.map((s, i) => (
            <div key={i}>
              <label className="hq-field" style={{ margin: 0 }}><span>Wait (hours)</span><input className="hq-input sm" type="number" min="0" value={s.delay_h} onChange={(e) => setS(i, { delay_h: e.target.value })} /></label>
              <label className="hq-field" style={{ margin: 0 }}><span>Channel</span><select className="hq-select sm" value={s.channel} onChange={(e) => setS(i, { channel: e.target.value })}>{Object.entries(CHANNEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
              <div>
                {s.channel === 'email' && <input className="hq-input sm" aria-label="Subject" value={s.subject ?? ''} maxLength={120} onChange={(e) => setS(i, { subject: e.target.value })} placeholder="Subject" style={{ marginBottom: 6 }} />}
                <textarea className="hq-input" aria-label="Message" rows={2} value={s.message} maxLength={1000} onChange={(e) => setS(i, { message: e.target.value })} placeholder={s.channel === 'call' ? 'What to say on the call (optional)' : 'Message'} />
              </div>
              <button type="button" className="hq-btn sm" disabled={steps.length === 1} onClick={() => setSteps((ss) => ss.filter((_, j) => j !== i))}>Remove</button>
            </div>
          ))}
        </div>
        <button type="button" className="hq-btn sm" disabled={steps.length >= 6} onClick={() => setSteps((ss) => [...ss, { delay_h: 48, channel: 'call', subject: '', message: '' }])}>Add step</button>
        <div className="row" style={{ marginTop: 12 }}><button type="button" className="hq-btn" onClick={onClose}>Cancel</button><button className="hq-btn dark" disabled={act.busy}>Save</button></div>
      </form>
    </Dialog>
  );
}

// LD-18
export function Report({ me }) {
  const [month, setMonth] = useState(() => new Date(Date.now() + 6 * 3600000).toISOString().slice(0, 7));
  const q = useApi(`/lead-report?month=${month}`);
  const act = useAction();
  const [campaign, setCampaign] = useState('');
  const [amount, setAmount] = useState('');
  const canSpend = me.permissions?.export_leads === true;
  const addSpend = (e) => { e.preventDefault(); act.run(async () => { await api('/ad-spend', { method: 'POST', body: { month, campaign, amount: Number(amount) } }); setCampaign(''); setAmount(''); toast('Ad spend added'); q.reload(); }); };
  const removeSpend = (id) => act.run(async () => { await api(`/ad-spend/${id}`, { method: 'DELETE' }); q.reload(); });
  return (
    <>
      <div className="hq-filters" style={{ marginBottom: 12 }}>
        <label className="muted" style={{ fontSize: 13 }}>Leads captured in <input className="hq-input sm" type="month" aria-label="Month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} /></label>
      </div>
      <Loaded q={q} rows={6}>{(d) => (
        <>
          <div className="hq-mini">
            <div><span>New leads</span><strong className="num">{d.kpis.newLeads.toLocaleString('en-IN')}</strong><em>captured this month</em></div>
            <div><span>Lead to paid</span><strong className="num">{d.kpis.leadToPaid == null ? '-' : `${d.kpis.leadToPaid}%`}</strong><em>{d.kpis.paid} paid so far</em></div>
            <div><span>Ad spend</span><strong className="num">{taka(d.kpis.spend)}</strong><em>typed in below</em></div>
            <div><span>Cost per lead</span><strong className="num">{taka(d.kpis.costPerLead)}</strong><em>spend ÷ new leads</em></div>
            <div><span>Cost per paying shop</span><strong className="num">{taka(d.kpis.costPerPaid)}</strong><em>spend ÷ paid</em></div>
          </div>
          <section className="hq-card" style={{ marginTop: 20 }}>
            <div className="hq-card-head"><div className="t"><h2>By source and campaign</h2><p>How far this month's leads got, by where they came from.</p></div></div>
            {d.bySource.length === 0 ? <Empty title="No leads this month" /> : (
              <div className="hq-scroll"><div className="hq-table" style={{ '--cols': `minmax(180px, 1.5fr) repeat(${d.stages.length}, 80px) 90px 90px`, '--min': '1000px' }}>
                <div className="hq-tr th" role="row"><span>Source · campaign</span>{d.stages.map((s) => <span key={s} className="r">{STAGE[s]}</span>)}<span className="r">Per lead</span><span className="r">Per paid</span></div>
                {d.bySource.map((r) => (
                  <div className="hq-tr" role="row" key={`${r.source}${r.campaign}`}>
                    <span><strong>{SOURCE[r.source] ?? r.source}</strong>{r.campaign && <span className="muted sub">{r.campaign}</span>}</span>
                    {r.stages.map((n, i) => <span key={i} className="r num">{n}<span className="muted" style={{ fontSize: 11 }}>{i ? ` ${r.leads ? Math.round((n / r.leads) * 100) : 0}%` : ''}</span></span>)}
                    <span className="r num">{taka(r.costPerLead)}</span><span className="r num">{taka(r.costPerPaid)}</span>
                  </div>
                ))}
              </div></div>
            )}
          </section>
          <div className="hq-grid-2" style={{ marginTop: 20 }}>
            <section className="hq-card">
              <div className="hq-card-head"><div className="t"><h2>Time in each stage</h2><p>Median before moving to the next stage.</p></div></div>
              <div className="hq-card-body hq-kv">
                {d.timeInStage.length === 0 ? <p className="muted">Not enough moves yet.</p> : d.timeInStage.map((t) => <div key={t.stage}><span>{STAGE[t.stage]}</span><b>{t.medianH < 48 ? `${t.medianH} h` : `${Math.round(t.medianH / 2.4) / 10} days`} <small className="muted">({t.leads})</small></b></div>)}
              </div>
            </section>
            <section className="hq-card">
              <div className="hq-card-head"><div className="t"><h2>Lost reasons</h2></div></div>
              <div className="hq-card-body hq-kv">
                {d.lost.length === 0 ? <p className="muted">No leads marked lost this month.</p> : d.lost.map((x) => <div key={x.reason}><span>{x.reason}</span><b className="num">{x.n}</b></div>)}
              </div>
            </section>
          </div>
          <div className="hq-grid-2" style={{ marginTop: 20 }}>
            <section className="hq-card">
              <div className="hq-card-head"><div className="t"><h2>Staff results</h2><p>Leads they own from this month, calls they logged this month.</p></div></div>
              {d.perStaff.length === 0 ? <Empty title="No owners or calls yet" /> : (
                <div className="hq-table" style={{ '--cols': 'minmax(120px, 1fr) 70px 70px 70px 70px' }}>
                  <div className="hq-tr th" role="row"><span>Staff</span><span className="r">Leads</span><span className="r">Calls</span><span className="r">Live</span><span className="r">Paid</span></div>
                  {d.perStaff.map((s) => <div className="hq-tr" role="row" key={s.staffId}><strong>{s.name}</strong><span className="r num">{s.leads}</span><span className="r num">{s.calls}</span><span className="r num">{s.live}</span><span className="r num">{s.paid}</span></div>)}
                </div>
              )}
            </section>
            <section className="hq-card">
              <div className="hq-card-head"><div className="t"><h2>Ad spend</h2><p>Typed in per campaign for {month}. Use the utm_campaign name so it lines up.</p></div></div>
              <div className="hq-card-body">
                {act.error && <p className="hq-error" role="alert">{act.error}</p>}
                {d.spend.length === 0 ? <p className="muted" style={{ fontSize: 13 }}>Nothing entered for this month.</p> : (
                  <ul className="hq-tries">{d.spend.map((x) => <li key={x.id}><span>{x.campaign}</span><b className="num">{taka(x.amount)}</b>{canSpend && <button type="button" className="hq-btn sm" onClick={() => removeSpend(x.id)}>Remove</button>}</li>)}</ul>
                )}
                {canSpend && (
                  <form onSubmit={addSpend} style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                    <input className="hq-input sm" aria-label="Campaign" required value={campaign} maxLength={100} onChange={(e) => setCampaign(e.target.value)} placeholder="Campaign, e.g. eid_offer" />
                    <input className="hq-input sm" aria-label="Amount in taka" required type="number" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="৳" style={{ width: 110 }} />
                    <button className="hq-btn sm" disabled={act.busy}>Add</button>
                  </form>
                )}
              </div>
            </section>
          </div>
        </>
      )}</Loaded>
    </>
  );
}
