import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { ago, taka, initials } from '../format.js';
import { Link, go, usePath } from '../router.jsx';
import { Dialog, Empty, Loaded, Pill, toast, useAction, useApi } from '../ui.jsx';
import ShopDetail from './ShopDetail.jsx';

const TABS = [
  ['all', 'All shops'], ['active', 'Active'], ['trial', 'Trial'], ['at-risk', 'At risk'],
  ['losing-money', 'Losing money'], ['ai-off', 'AI off or practice'], ['churned', 'Churned'],
];
export const PLAN = (p) => (p ? `${p[0].toUpperCase()}${p.slice(1)}` : 'Starter');
export const STATUS_TONE = { active: 'green', trial: 'blue', paused: 'yellow', suspended: 'red', churned: '' };
export const STATUS_LABEL = { active: 'Active', trial: 'Trial', paused: 'Paused', suspended: 'Suspended', churned: 'Churned' };
export const healthTone = (n) => (n >= 75 ? 'green' : n >= 50 ? 'yellow' : 'red');
const CH = { messenger: ['F', 'Facebook'], instagram: ['I', 'Instagram'], whatsapp: ['W', 'WhatsApp'], web: ['S', 'Website'] };

export function Channels({ list }) {
  if (!list.length) return <span className="muted">None</span>;
  return (
    <span className="hq-chans">
      {list.map((c, i) => {
        const [letter, name] = CH[c.platform] ?? ['?', c.platform];
        return <span key={i} className={`hq-ch${c.broken ? ' broken' : ''}`} title={`${name}: ${c.name}${c.broken ? ' (broken)' : ''}`}>{letter}</span>;
      })}
    </span>
  );
}

export function Health({ score }) {
  return (
    <span className="hq-health">
      <strong>{score}</strong>
      <i className={healthTone(score)}><b style={{ width: `${score}%` }} /></i>
    </span>
  );
}

// /shops is the directory (SHP-01), /shops/:id is one shop.
export default function Shops({ me }) {
  const id = Number(usePath().split('/')[2]);
  if (id) return <ShopDetail id={id} me={me} />;
  return <Directory me={me} />;
}

const BLANK = { plan: '', type: '', city: '', channel: '', health: '', broken: '', owner: '' };
const sinceText = (d) => (d ? ` · ${ago(d).replace(/ ago$/, '')}` : '');

function Directory({ me }) {
  const [tab, setTab] = useState('all');
  const [view, setView] = useState(null);
  const [saving, setSaving] = useState(false);
  const views = useApi('/views?page=shops');
  const staff = useApi('/staff-list');
  const fromUrl = () => new URLSearchParams(window.location.search).get('q') ?? '';
  const [text, setText] = useState(fromUrl);
  const [q, setQ] = useState(fromUrl);
  // The top bar search lands here as /shops?q=...
  useEffect(() => {
    const on = () => { setText(fromUrl()); setTab('all'); };
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []);
  const [f, setF] = useState(BLANK);
  const [page, setPage] = useState(1);
  useEffect(() => { const t = setTimeout(() => { setQ(text); setPage(1); }, 250); return () => clearTimeout(t); }, [text]);
  const params = new URLSearchParams({ tab, q, ...f, page: String(page), perPage: '25' });
  const res = useApi(`/shops?${params}`);
  const set = (k) => (e) => { setF({ ...f, [k]: e.target.value }); setPage(1); setView(null); };
  const d = res.data;
  // SHP-02: a saved view sets the tab, search and filters at once.
  const openView = (v) => {
    setView(v.id);
    setTab(v.filters.tab || 'all');
    setText(v.filters.q || '');
    setQ(v.filters.q || '');
    setF({ ...BLANK, ...Object.fromEntries(Object.keys(BLANK).map((k) => [k, v.filters[k] ?? ''])) });
    setPage(1);
  };
  const dropView = async (v) => {
    await api(`/views/${v.id}`, { method: 'DELETE' });
    if (view === v.id) setView(null);
    views.reload();
  };
  const filtered = Object.values(f).some(Boolean) || q;

  return (
    <>
      <div className="hq-head">
        <div className="t">
          <h1>Shops</h1>
          <p>{d ? `${d.total} shops · ${d.counts.active} active · health score updates on every load` : 'Every shop on HeyQuicky'}</p>
        </div>
        <div className="actions"><button type="button" className="hq-btn" disabled={!filtered && tab === 'all'} onClick={() => setSaving(true)}>Save view</button></div>
      </div>
      <div className="hq-tabs" role="tablist">
        {TABS.map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={!view && tab === key} onClick={() => { setTab(key); setPage(1); setView(null); }}>
            {label}{d && <span className="hq-count">{d.counts[key]}</span>}
          </button>
        ))}
        {(views.data?.views ?? []).map((v) => (
          <span key={`v${v.id}`} className="hq-view-tab">
            <button type="button" role="tab" aria-selected={view === v.id} onClick={() => openView(v)}>{v.name}</button>
            <button type="button" className="x" aria-label={`Delete view ${v.name}`} title="Delete this view" onClick={() => dropView(v)}>×</button>
          </span>
        ))}
      </div>
      {saving && <SaveView filters={{ tab, q, ...f }} onClose={() => setSaving(false)} onDone={(v) => { setSaving(false); views.reload(); setView(v.id); }} />}
      <section className="hq-card">
        <div className="hq-filters" style={{ paddingTop: 16 }}>
          <input className="hq-input sm" style={{ flex: '1 1 240px' }} type="search" placeholder="Shop, owner, phone, page" aria-label="Search shops" value={text} onChange={(e) => setText(e.target.value)} />
          <select className="hq-select sm" aria-label="Plan" value={f.plan} onChange={set('plan')}>
            <option value="">All plans</option>{d?.filters.plans.map((p) => <option key={p} value={p}>{PLAN(p)}</option>)}
          </select>
          <select className="hq-select sm" aria-label="Type" value={f.type} onChange={set('type')}>
            <option value="">All types</option>{d?.filters.types.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          <select className="hq-select sm" aria-label="City" value={f.city} onChange={set('city')}>
            <option value="">All cities</option>{d?.filters.cities.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          <select className="hq-select sm" aria-label="Channel" value={f.channel} onChange={set('channel')}>
            <option value="">All channels</option>
            <option value="messenger">Facebook</option><option value="instagram">Instagram</option><option value="whatsapp">WhatsApp</option>
          </select>
          <select className="hq-select sm" aria-label="Health" value={f.health} onChange={set('health')}>
            <option value="">Any health</option><option value="low">Under 50</option><option value="mid">50 to 74</option><option value="high">75 and up</option>
          </select>
          <select className="hq-select sm" aria-label="Staff owner" value={f.owner} onChange={set('owner')}>
            <option value="">Any staff owner</option><option value="none">No staff owner</option>
            {staff.data?.staff.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <label className="hq-check"><input type="checkbox" checked={f.broken === '1'} onChange={(e) => { setF({ ...f, broken: e.target.checked ? '1' : '' }); setPage(1); setView(null); }} /> Broken connection</label>
        </div>
        <Loaded q={res} rows={8}>
          {(data) => (data.shops.length === 0 ? <Empty title="No shops here">Try another tab or clear the filters.</Empty> : (
            <div className="hq-scroll">
              <div className="hq-table" style={{ '--cols': 'minmax(240px, 2.2fr) 90px 100px 100px 90px 100px 120px 100px', '--min': '1040px' }}>
                <div className="hq-tr th" role="row"><span>Shop</span><span>Plan</span><span>Credit</span><span>Channels</span><span>Orders 30d</span><span>Margin 30d</span><span>Health</span><span>Status</span></div>
                {data.shops.map((s) => (
                  <div className="hq-tr hq-link-row" role="row" key={s.id} onClick={() => go(`/shops/${s.id}`)}>
                    <span className="hq-person">
                      <span className="hq-avatar">{initials(s.name)}</span>
                      <span style={{ minWidth: 0 }}>
                        <Link to={`/shops/${s.id}`} className="strong">{s.name}</Link>
                        {tab === 'ai-off' && s.aiOff
                          ? <span className="sub" style={{ color: 'var(--red)' }}>{s.aiOff[0].reason}{sinceText(s.aiOff[0].since)}{s.aiOff.length > 1 ? ` · +${s.aiOff.length - 1} more` : ''}</span>
                          : tab === 'at-risk'
                            ? <span className="sub">{s.weakest || 'Health under 50'} · <StaffOwner shop={s} staff={staff.data?.staff ?? []} canSet={me.permissions.view === true} onSet={res.reload} /></span>
                            : <span className="sub">{[s.category || 'No category', s.city === 'unknown' ? null : s.city, s.owner?.name].filter(Boolean).join(' · ')}</span>}
                      </span>
                    </span>
                    <span>{PLAN(s.plan)}</span>
                    <span className="num" style={{ color: s.credit < 100 ? 'var(--red)' : undefined }}>{taka(s.credit)}</span>
                    <span><Channels list={s.channels} /></span>
                    <span className="num">{s.orders30}</span>
                    <span className="num" style={{ color: s.margin30 != null && s.margin30 < 0 ? 'var(--red)' : undefined }}>{s.margin30 == null ? '-' : `${s.margin30}%`}</span>
                    <span><Health score={s.health} /></span>
                    <span><Pill tone={STATUS_TONE[s.status]}>{STATUS_LABEL[s.status]}</Pill></span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </Loaded>
        {d && (
          <div className="hq-pager">
            <span>Showing {d.shops.length} of {d.matching} · F Facebook · I Instagram · W WhatsApp · red = broken</span>
            <span style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="hq-btn sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
              <button type="button" className="hq-btn sm" disabled={page * d.perPage >= d.matching} onClick={() => setPage(page + 1)}>Next</button>
            </span>
          </div>
        )}
      </section>
    </>
  );
}

function SaveView({ filters, onClose, onDone }) {
  const [name, setName] = useState('');
  const act = useAction();
  const submit = (e) => {
    e.preventDefault();
    act.run(async () => {
      const v = await api('/views', { method: 'POST', body: { page: 'shops', name, filters } });
      toast(`Saved "${v.name}"`);
      onDone(v);
    });
  };
  return (
    <Dialog title="Save this view" intro="The tab, search and filters you have now. Only you see your saved views." onClose={onClose}>
      <form onSubmit={submit}>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        <label className="hq-field"><span>Name</span><input className="hq-input" autoFocus maxLength={40} required value={name} onChange={(e) => setName(e.target.value)} placeholder="Dhaka shops at risk" /></label>
        <div className="row">
          <button type="button" className="hq-btn" onClick={onClose}>Cancel</button>
          <button className="hq-btn dark" disabled={act.busy || !name.trim()}>Save view</button>
        </div>
      </form>
    </Dialog>
  );
}

// SHP-13: who looks after an at-risk shop, set inline.
function StaffOwner({ shop, staff, canSet, onSet }) {
  const act = useAction();
  if (!canSet) return <span>{shop.staffOwner ? shop.staffOwner.name : 'No staff owner'}</span>;
  const change = (e) => act.run(async () => {
    await api(`/shops/${shop.id}/owner`, { method: 'POST', body: { staffId: e.target.value || null } });
    onSet();
  });
  return (
    <select className="hq-owner-pick" aria-label={`Staff owner for ${shop.name}`} value={shop.staffOwner?.id ?? ''} disabled={act.busy}
      onClick={(e) => e.stopPropagation()} onChange={change}>
      <option value="">Assign staff owner</option>
      {staff.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
  );
}
