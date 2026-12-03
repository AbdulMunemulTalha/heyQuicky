import { useEffect, useState } from 'react';
import { taka, initials } from '../format.js';
import { Link, go, usePath } from '../router.jsx';
import { Empty, Loaded, Pill, useApi } from '../ui.jsx';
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
  return <Directory />;
}

function Directory() {
  const [tab, setTab] = useState('all');
  const fromUrl = () => new URLSearchParams(window.location.search).get('q') ?? '';
  const [text, setText] = useState(fromUrl);
  const [q, setQ] = useState(fromUrl);
  // The top bar search lands here as /shops?q=...
  useEffect(() => {
    const on = () => { setText(fromUrl()); setTab('all'); };
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []);
  const [f, setF] = useState({ plan: '', type: '', city: '', channel: '' });
  const [page, setPage] = useState(1);
  useEffect(() => { const t = setTimeout(() => { setQ(text); setPage(1); }, 250); return () => clearTimeout(t); }, [text]);
  const params = new URLSearchParams({ tab, q, ...f, page: String(page), perPage: '25' });
  const res = useApi(`/shops?${params}`);
  const set = (k) => (e) => { setF({ ...f, [k]: e.target.value }); setPage(1); };
  const d = res.data;

  return (
    <>
      <div className="hq-head">
        <div className="t">
          <h1>Shops</h1>
          <p>{d ? `${d.total} shops · ${d.counts.active} active · health score updates on every load` : 'Every shop on HeyQuicky'}</p>
        </div>
      </div>
      <div className="hq-tabs" role="tablist">
        {TABS.map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => { setTab(key); setPage(1); }}>
            {label}{d && <span className="hq-count">{d.counts[key]}</span>}
          </button>
        ))}
      </div>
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
                        <span className="sub">{[s.category || 'No category', s.city === 'unknown' ? null : s.city, s.owner?.name].filter(Boolean).join(' · ')}</span>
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
