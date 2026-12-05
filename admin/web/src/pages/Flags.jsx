import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { when } from '../format.js';
import { Dialog, Empty, Loaded, Pill, toast, useAction, useApi } from '../ui.jsx';

const KIND = { new: ['New', 'green'], improved: ['Improved', 'blue'], fixed: ['Fixed', 'yellow'] };

// AC-06 / UX-04 announcements and AC-03 per-shop feature flags. Feature requests (FA-04) live on Feature adoption.
const VIEWS = [['news', 'Announcements'], ['flags', 'Feature flags']];
const AUDIENCE = { all: 'All shops', plan: 'Some plans', type: 'Some business types', courier: 'Shops with a courier connected' };
const label = (k) => k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

export default function Flags({ me }) {
  const canEdit = me.permissions.flags === true;
  const [view, setView] = useState(() => (new URLSearchParams(window.location.search).get('view') === 'flags' ? 'flags' : 'news'));
  return (
    <>
      <div className="hq-head">
        <div className="t">
          <h1>Announcements & flags</h1>
          <p>What sellers see in What's new, and which shops get a feature before everyone. Feature requests moved to Feature adoption.</p>
        </div>
      </div>
      <div className="hq-seg inline hq-view-tabs" role="radiogroup" aria-label="View">
        {VIEWS.map(([k, t]) => <button key={k} type="button" role="radio" aria-checked={view === k} onClick={() => setView(k)}>{t}</button>)}
      </div>
      {view === 'news' ? (
        <div className="hq-grid-2">
          {canEdit ? <NewAnnouncement /> : null}
          <Published canEdit={canEdit} />
        </div>
      ) : <FeatureFlags canEdit={canEdit} />}
    </>
  );
}

const inputTime = (d) => new Date(+new Date(d) - new Date(d).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

function NewAnnouncement() {
  const blank = { kind: 'new', titleEn: '', titleBn: '', bodyEn: '', bodyBn: '', link: '', bar: false, helpDot: true, audience: { kind: 'all', values: [] }, later: false, publishAt: '' };
  const [f, setF] = useState(blank);
  const opts = useApi('/announcements');
  const act = useAction();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const toggleValue = (v) => setF({ ...f, audience: { ...f.audience, values: f.audience.values.includes(v) ? f.audience.values.filter((x) => x !== v) : [...f.audience.values, v] } });
  const choices = f.audience.kind === 'plan' ? opts.data?.plans ?? [] : f.audience.kind === 'type' ? opts.data?.types ?? [] : [];
  const submit = (e) => {
    e.preventDefault();
    act.run(async () => {
      const body = { ...f, publishAt: f.later && f.publishAt ? new Date(f.publishAt).toISOString() : undefined };
      await api('/announcements', { method: 'POST', body });
      setF(blank);
      toast(f.later ? 'Scheduled. It goes out at the time you set.' : 'Published. Sellers see it in What\'s new.');
      window.dispatchEvent(new Event('admin:announced'));
    });
  };
  const ready = (f.titleEn.trim() || f.titleBn.trim()) && (!choices.length || f.audience.values.length) && (!f.later || f.publishAt);
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t"><h2>New announcement</h2><p>Shown in seller Help, What's new, for the shops you pick.</p></div></div>
      <form className="hq-card-body" onSubmit={submit}>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        <label className="hq-field"><span>Type</span>
          <select className="hq-select" value={f.kind} onChange={set('kind')}>
            <option value="new">New</option><option value="improved">Improved</option><option value="fixed">Fixed</option>
          </select>
        </label>
        <div className="hq-two">
          <label className="hq-field"><span>Title (English)</span><input className="hq-input" maxLength={80} value={f.titleEn} onChange={set('titleEn')} /></label>
          <label className="hq-field"><span>Title (Bangla)</span><input className="hq-input bn" lang="bn" maxLength={80} value={f.titleBn} onChange={set('titleBn')} /></label>
        </div>
        <label className="hq-field"><span>Message (English)</span><textarea className="hq-textarea" maxLength={300} value={f.bodyEn} onChange={set('bodyEn')} /></label>
        <label className="hq-field"><span>Message (Bangla)</span><textarea className="hq-textarea bn" lang="bn" maxLength={300} value={f.bodyBn} onChange={set('bodyBn')} /></label>
        <label className="hq-field"><span>Link inside the app (optional)</span><input className="hq-input" placeholder="/settings/plan" value={f.link} onChange={set('link')} /></label>
        <label className="hq-field"><span>Who sees it</span>
          <select className="hq-select" value={f.audience.kind} onChange={(e) => setF({ ...f, audience: { kind: e.target.value, values: [] } })}>
            {Object.entries(AUDIENCE).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
          </select>
        </label>
        {choices.length > 0 && (
          <div className="hq-pick inline" role="group" aria-label={f.audience.kind === 'plan' ? 'Plans' : 'Business types'} style={{ maxHeight: 'none', marginBottom: 12 }}>
            {choices.map((v) => <button key={v} type="button" aria-pressed={f.audience.values.includes(v)} onClick={() => toggleValue(v)}>{label(v)}</button>)}
          </div>
        )}
        <div className="hq-seg" role="radiogroup" aria-label="When">
          <button type="button" role="radio" aria-checked={!f.later} onClick={() => setF({ ...f, later: false })}>Publish now</button>
          <button type="button" role="radio" aria-checked={f.later} onClick={() => setF({ ...f, later: true, publishAt: f.publishAt || inputTime(Date.now() + 3_600_000) })}>Schedule</button>
        </div>
        {f.later && <label className="hq-field"><span>Goes out at (your time)</span><input className="hq-input" type="datetime-local" value={f.publishAt} min={inputTime(Date.now())} onChange={set('publishAt')} /></label>}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <label className="hq-check"><input type="checkbox" checked={f.helpDot} onChange={set('helpDot')} /> Show a dot on the Help button until they read it</label>
          <label className="hq-check"><input type="checkbox" checked={f.bar} onChange={set('bar')} /> Also show a bar at the top of the dashboard</label>
        </div>
        <button className="hq-btn dark" style={{ display: 'flex', marginTop: 14 }} disabled={act.busy || !ready}>{act.busy ? 'Saving...' : f.later ? 'Schedule' : 'Publish'}</button>
      </form>
    </section>
  );
}

function Published({ canEdit }) {
  const q = useApi('/announcements');
  const [removing, setRemoving] = useState(null);
  useAnnounced(q.reload);
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t"><h2>Published</h2><p>Added here, plus the release notes that ship with the app.</p></div></div>
      <Loaded q={q}>
        {(data) => (data.added.length + data.releases.length === 0 ? <Empty title="Nothing published yet" /> : (
          <div>
            {data.added.map((a) => (
              <div className="hq-list-row" key={`a${a._id}`}>
                <div className="t">
                  <Pill tone={KIND[a.kind]?.[1]}>{KIND[a.kind]?.[0] ?? a.kind}</Pill>{a.bar && <> <Pill tone="orange">Top bar</Pill></>}{a.scheduled && <> <Pill tone="blue">Scheduled</Pill></>}{a.help_dot === false && <> <Pill>No Help dot</Pill></>}
                  <strong style={{ display: 'block', marginTop: 6 }}>{a.title?.en || a.title?.bn}</strong>
                  {a.title?.bn && a.title?.en && <span className="sub bn">{a.title.bn}</span>}
                  <span className="sub">{a.scheduled ? `Goes out ${when(a.date)}` : when(a.date)} · {audienceText(a.audience)} · reaches {a.reach} shop{a.reach === 1 ? '' : 's'}</span>
                  {!a.scheduled && <span className="sub">Seen by {a.seen} shop{a.seen === 1 ? '' : 's'}{a.reach ? ` (${Math.min(100, Math.round((a.seen / a.reach) * 100))}%)` : ''} · clicked by {a.clicked}</span>}
                </div>
                {canEdit && <button type="button" className="hq-btn sm danger" onClick={() => setRemoving(a)}>Remove</button>}
              </div>
            ))}
            {data.releases.slice(0, 6).map((r) => (
              <div className="hq-list-row" key={`r${r.id}`}>
                <div className="t"><Pill>Release note</Pill><strong style={{ display: 'block', marginTop: 6 }}>{r.title}</strong><span className="sub">{r.date}</span></div>
              </div>
            ))}
          </div>
        ))}
      </Loaded>
      {removing && <RemoveAnnouncement a={removing} onClose={() => setRemoving(null)} onDone={() => { setRemoving(null); q.reload(); }} />}
    </section>
  );
}

const audienceText = (au) => (!au || au.kind === 'all' ? 'All shops' : au.kind === 'courier' ? 'Shops with a courier' : `${au.kind === 'plan' ? 'Plan' : 'Type'}: ${au.values.map(label).join(', ')}`);

function useAnnounced(reload) {
  useEffect(() => {
    window.addEventListener('admin:announced', reload);
    return () => window.removeEventListener('admin:announced', reload);
  }, [reload]);
}

function RemoveAnnouncement({ a, onClose, onDone }) {
  const act = useAction();
  const go = () => act.run(async () => { await api(`/announcements/${a._id}`, { method: 'DELETE' }); toast('Removed'); onDone(); });
  return (
    <Dialog title="Remove this announcement?" intro={`"${a.title?.en || a.title?.bn}" disappears from every seller's What's new.`} onClose={onClose}>
      {act.error && <div className="hq-error" role="alert">{act.error}</div>}
      <div className="row"><button type="button" className="hq-btn" onClick={onClose}>Cancel</button><button type="button" className="hq-btn dark" onClick={go} disabled={act.busy}>Remove</button></div>
    </Dialog>
  );
}

// AC-03: per-shop feature flags. A flag limits one seller feature to its rollout; without a flag a feature is on for all.
const MODE = { off: 'Off for everyone', shops: 'Chosen shops', percent: '% of shops', types: 'Business types', everyone: 'Everyone' };

function FeatureFlags({ canEdit }) {
  const q = useApi('/flags');
  const [editing, setEditing] = useState(null);
  const [removing, setRemoving] = useState(null);
  const act = useAction();
  const flip = (f) => act.run(async () => {
    const on = f.mode !== 'off';
    await api(`/flags/${f.feature}`, { method: 'PUT', body: { mode: on ? 'off' : f.resume_mode || 'everyone' } });
    toast(on ? `${f.feature} switched off for every shop` : `${f.feature} switched back on`);
    q.reload();
  });
  return (
    <section className="hq-card">
      <div className="hq-card-head">
        <div className="t"><h2>Feature flags</h2><p>Give a seller feature to some shops first. Shops outside the rollout don't see it, and its calls are refused. Remove a flag to launch it for everyone.</p></div>
        {canEdit && <button type="button" className="hq-btn dark sm" onClick={() => setEditing({})}>New flag</button>}
      </div>
      {act.error && <div className="hq-error" role="alert" style={{ margin: '0 20px 14px' }}>{act.error}</div>}
      <Loaded q={q}>
        {(data) => (data.flags.length === 0 ? <Empty title="No flags">Every seller feature is on for every shop.</Empty> : (
          <div className="hq-scroll">
            <div className="hq-table" style={{ '--cols': 'minmax(220px, 2fr) minmax(180px, 1.6fr) 90px 90px 90px 130px 150px', '--min': '1000px' }}>
              <div className="hq-tr th" role="row"><span>Feature</span><span>Rollout</span><span>Shops</span><span>Uses, 7d</span><span>Errors</span><span>Changed</span><span>{canEdit ? 'On / off' : ''}</span></div>
              {data.flags.map((f) => (
                <div className="hq-tr" role="row" key={f.feature} style={{ padding: '10px 20px' }}>
                  <span><strong>{f.name ?? f.feature}</strong><span className="sub">{f.feature} · {f.module}{f.note ? ` · ${f.note}` : ''}</span></span>
                  <span>{MODE[f.mode]}<span className="sub">{f.mode === 'shops' ? f.shopNames.slice(0, 3).map((s) => s.name).join(', ') + (f.shopNames.length > 3 ? ` +${f.shopNames.length - 3}` : '') : f.mode === 'types' ? f.types.map(label).join(', ') : f.mode === 'percent' ? `${f.percent}%` : ''}</span></span>
                  <span className="num">{f.reach}<span className="sub">of {data.liveShops}</span></span>
                  <span className="num">{f.uses7d}<span className="sub">{f.shops7d} shop{f.shops7d === 1 ? '' : 's'}</span></span>
                  <span className="num">{f.errorRate == null ? <span className="muted">-</span> : <Pill tone={f.errorRate >= 5 ? 'red' : f.errorRate >= 1 ? 'yellow' : 'green'}>{f.errorRate}%</Pill>}</span>
                  <span className="muted" style={{ fontSize: 12.5 }}>{when(f.updated_at)}{f.updatedBy ? <span className="sub">{f.updatedBy}</span> : null}</span>
                  <span className="hq-actions-row">{canEdit && <>
                    <label className="hq-check" style={{ margin: 0 }}><input type="checkbox" checked={f.mode !== 'off'} disabled={act.busy} onChange={() => flip(f)} aria-label={`${f.feature} on`} /></label>
                    <button type="button" className="hq-btn sm" onClick={() => setEditing(f)}>Edit</button>
                    <button type="button" className="hq-btn sm danger" onClick={() => setRemoving(f)} aria-label={`Remove the ${f.feature} flag`}>×</button>
                  </>}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </Loaded>
      {editing && q.data && <FlagDialog flag={editing} data={q.data} onClose={() => setEditing(null)} onDone={() => { setEditing(null); q.reload(); }} />}
      {removing && <RemoveFlag f={removing} onClose={() => setRemoving(null)} onDone={() => { setRemoving(null); q.reload(); }} />}
    </section>
  );
}

function FlagDialog({ flag, data, onClose, onDone }) {
  const isNew = !flag.feature;
  const [f, setF] = useState({ feature: flag.feature ?? '', mode: flag.mode ?? 'shops', shops: flag.shopNames ?? [], percent: flag.percent || 10, types: flag.types ?? [], note: flag.note ?? '' });
  const [find, setFind] = useState('');
  const [shopQ, setShopQ] = useState('');
  const [found, setFound] = useState([]);
  const act = useAction();
  const taken = new Set(data.flags.map((x) => x.feature));
  const features = data.features.filter((x) => !taken.has(x.id) && `${x.id} ${x.name} ${x.module}`.toLowerCase().includes(find.trim().toLowerCase())).slice(0, 8);
  useEffect(() => {
    if (shopQ.trim().length < 2) { setFound([]); return undefined; }
    const t = setTimeout(() => api(`/shops?q=${encodeURIComponent(shopQ.trim())}&perPage=8`).then((d) => setFound(d.shops)).catch(() => {}), 250);
    return () => clearTimeout(t);
  }, [shopQ]);
  const save = (e) => {
    e.preventDefault();
    act.run(async () => {
      await api(`/flags/${f.feature}`, { method: 'PUT', body: { mode: f.mode, shops: f.shops.map((s) => s.id), percent: Number(f.percent), types: f.types, note: f.note } });
      toast(isNew ? `Flag added for ${f.feature}` : `${f.feature} updated`);
      onDone();
    });
  };
  const ready = f.feature && (f.mode !== 'shops' || f.shops.length) && (f.mode !== 'types' || f.types.length) && (f.mode !== 'percent' || (f.percent >= 1 && f.percent <= 99));
  const picked = data.features.find((x) => x.id === f.feature);
  return (
    <Dialog title={isNew ? 'New feature flag' : `Edit ${flag.feature}`} intro="Only the shops in the rollout get this feature. Changes reach sellers within a minute." onClose={onClose} wide>
      <form onSubmit={save}>
        {act.error && <p className="hq-error" role="alert">{act.error}</p>}
        {isNew ? (
          <>
            <label className="hq-field"><span>Seller feature</span><input className="hq-input" value={picked ? `${picked.id} · ${picked.name}` : find} onChange={(e) => { setFind(e.target.value); setF({ ...f, feature: '' }); }} placeholder="Search by name, ID or module" /></label>
            {!f.feature && find.trim() && <div className="hq-pick">{features.map((x) => <button key={x.id} type="button" onClick={() => setF({ ...f, feature: x.id })}>{x.name} <span className="muted">· {x.id} · {x.module} · {x.priority}</span></button>)}</div>}
          </>
        ) : <p className="muted" style={{ marginTop: 0 }}>{flag.name} · {flag.module}</p>}
        <label className="hq-field"><span>Who gets it</span>
          <select className="hq-select" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}>
            {Object.entries(MODE).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
          </select>
        </label>
        {f.mode === 'shops' && (
          <>
            <label className="hq-field"><span>Add a shop</span><input className="hq-input" value={shopQ} onChange={(e) => setShopQ(e.target.value)} placeholder="Shop name, owner or phone" /></label>
            {found.length > 0 && <div className="hq-pick">{found.filter((s) => !f.shops.some((x) => x.id === s.id)).map((s) => <button key={s.id} type="button" onClick={() => { setF({ ...f, shops: [...f.shops, { id: s.id, name: s.name }] }); setShopQ(''); setFound([]); }}>{s.name} <span className="muted">· ID {s.id}</span></button>)}</div>}
            <div className="hq-chips" style={{ margin: '4px 0 12px' }}>{f.shops.map((s) => <span className="hq-chip" key={s.id}>{s.name} <button type="button" className="hq-x" aria-label={`Take out ${s.name}`} onClick={() => setF({ ...f, shops: f.shops.filter((x) => x.id !== s.id) })}>×</button></span>)}</div>
          </>
        )}
        {f.mode === 'percent' && <label className="hq-field"><span>% of shops (the same shops stay in as you raise it)</span><input className="hq-input" type="number" min={1} max={99} value={f.percent} onChange={(e) => setF({ ...f, percent: e.target.value })} /></label>}
        {f.mode === 'types' && (
          <div className="hq-pick inline" role="group" aria-label="Business types" style={{ maxHeight: 'none', marginBottom: 12 }}>
            {data.types.map((t) => <button key={t} type="button" aria-pressed={f.types.includes(t)} onClick={() => setF({ ...f, types: f.types.includes(t) ? f.types.filter((x) => x !== t) : [...f.types, t] })}>{label(t)}</button>)}
          </div>
        )}
        <label className="hq-field"><span>Note (why, what to watch)</span><input className="hq-input" maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
        <div className="row"><button type="button" className="hq-btn" onClick={onClose}>Cancel</button><button type="submit" className="hq-btn dark" disabled={act.busy || !ready}>{isNew ? 'Add flag' : 'Save'}</button></div>
      </form>
    </Dialog>
  );
}

function RemoveFlag({ f, onClose, onDone }) {
  const act = useAction();
  const go = () => act.run(async () => { await api(`/flags/${f.feature}`, { method: 'DELETE' }); toast(`${f.feature} is on for every shop`); onDone(); });
  return (
    <Dialog title={`Remove the ${f.feature} flag?`} intro={`"${f.name}" turns on for every shop within a minute.`} onClose={onClose}>
      {act.error && <div className="hq-error" role="alert">{act.error}</div>}
      <div className="row"><button type="button" className="hq-btn" onClick={onClose}>Cancel</button><button type="button" className="hq-btn dark" onClick={go} disabled={act.busy}>Remove flag</button></div>
    </Dialog>
  );
}
