import { useMemo, useState } from 'react';
import { api } from '../api.js';
import { ago, when } from '../format.js';
import { Dialog, Empty, Loaded, Pill, toast, useAction, useApi } from '../ui.jsx';

// Feature adoption (FA-01 usage per feature, FA-02 key feature watchlist, FA-03 modules by business type, FA-04 requests).
const PAGE = 25;
const TYPE = { clothing: 'Clothing', cosmetics: 'Cosmetics', electronics: 'Electronics', mobile_accessories: 'Mobile accessories', jewellery: 'Jewellery', shoes: 'Shoes',
  grocery: 'Grocery', food: 'Food', salon: 'Salon', clinic: 'Clinic', coaching: 'Coaching', other: 'Other' };
const MODULE = { courier: 'Courier', catalog: 'Catalog', growth: 'Growth', coupons: 'Coupons', payments: 'Payments', tickets: 'Tickets', bookings: 'Bookings', quotes: 'Quotes', content: 'Content' };
export const REQ_STATUS = { reviewing: ['New', ''], planned: ['Planned', 'blue'], in_progress: ['Building', 'yellow'], done: ['Shipped', 'green'], not_now: ['Not now', 'red'] };
const pts = (n) => (n == null ? '' : `${n > 0 ? '+' : ''}${n} pts`);

export default function Adoption({ me }) {
  const q = useApi('/adoption');
  return (
    <>
      <div className="hq-head">
        <div className="t">
          <h1>Feature adoption</h1>
          <p>Which seller features shops use, which ones keep shops around, and what sellers ask for. Last 30 days.</p>
        </div>
      </div>
      <Loaded q={q} rows={8}>{(d) => <Body d={d} />}</Loaded>
      <Requests canEdit={me.permissions.flags === true} features={q.data?.features ?? []} />
    </>
  );
}

function Body({ d }) {
  const used = d.features.filter((f) => f.shops > 0);
  const least = d.features.filter((f) => f.tracked && f.priority !== 'P2').sort((a, b) => a.pct - b.pct).slice(0, 3);
  return (
    <>
      <div className="hq-tiles hq-tiles-5">
        <div className="hq-tile"><span>Active shops</span><strong className="num">{d.active}</strong><em>Customer messages in 30 days</em></div>
        <div className="hq-tile"><span>Features in use</span><strong className="num">{used.length}</strong><em>of {d.features.length} seller features</em></div>
        <div className="hq-tile"><span>Counted</span><strong className="num">{d.tracked}</strong><em>Features we can see use of</em></div>
        <div className="hq-tile"><span>Least used (P0 / P1)</span><strong style={{ fontSize: 15 }}>{least.map((f) => f.id).join(', ') || '-'}</strong><em>{least.map((f) => `${f.pct}%`).join(' · ')}</em></div>
        <div className="hq-tile"><span>Updated</span><strong style={{ fontSize: 15 }}>{ago(d.at)}</strong><em>Refreshes every 5 minutes</em></div>
      </div>
      <Watchlist d={d} />
      <FeatureTable features={d.features} />
      <Modules d={d} />
    </>
  );
}

// FA-02
function Watchlist({ d }) {
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t"><h2>Key features</h2>
        <p>Features linked to shops staying. Churn compares {d.cohort} shops that had customers 30 to 60 days ago: users vs non-users of each feature then, churned now.</p></div></div>
      <div className="hq-watch">
        {d.watchlist.map((f) => {
          const better = f.churnUsers != null && f.churnNonUsers != null && f.churnUsers < f.churnNonUsers;
          return (
            <div key={f.id} className="hq-watch-item">
              <span className="id">{f.id}</span>
              <strong>{f.name}</strong>
              <span className="big num">{f.pct}%</span>
              <span className="sub">{f.shops} shop{f.shops === 1 ? '' : 's'}{f.trend != null ? ` · ${pts(f.trend)}` : ''}</span>
              <i className="hq-bar"><b style={{ width: `${Math.min(100, f.pct)}%` }} /></i>
              <span className={`sub ${better ? 'good' : ''}`}>{f.churnUsers == null || f.churnNonUsers == null ? 'Not enough shops for churn yet' : `Churn ${f.churnUsers}% users vs ${f.churnNonUsers}% others`}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// FA-01
function FeatureTable({ features }) {
  const modules = useMemo(() => [...new Set(features.map((f) => f.module))], [features]);
  const [mod, setMod] = useState('');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('pct');
  const [page, setPage] = useState(0);
  const rows = features.filter((f) => (!mod || f.module === mod) && (!q || `${f.id} ${f.name}`.toLowerCase().includes(q.toLowerCase())))
    .sort((a, b) => (sort === 'id' ? 0 : sort === 'least' ? (a.tracked === b.tracked ? a.pct - b.pct : a.tracked ? -1 : 1) : b.pct - a.pct || b.usesPerShop - a.usesPerShop));
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const shown = rows.slice(page * PAGE, page * PAGE + PAGE);
  const pick = (m) => { setMod(m); setPage(0); };
  return (
    <section className="hq-card">
      <div className="hq-card-head">
        <div className="t"><h2>Usage per feature</h2><p>All {features.length} seller features: share of active shops that used each in 30 days, uses per shop and the change from the 30 days before.</p></div>
        <div className="actions" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input className="hq-input" style={{ height: 32, width: 180 }} placeholder="Feature or ID" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} aria-label="Find a feature" />
          <select className="hq-select sm" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">
            <option value="pct">Most used first</option><option value="least">Least used first</option><option value="id">Sheet order</option>
          </select>
        </div>
      </div>
      <div className="hq-fchips" role="radiogroup" aria-label="Module">
        <button type="button" role="radio" aria-checked={!mod} onClick={() => pick('')}>All</button>
        {modules.map((m) => <button key={m} type="button" role="radio" aria-checked={mod === m} onClick={() => pick(m)}>{m}</button>)}
      </div>
      {rows.length === 0 ? <Empty title="No features match" /> : (
        <div className="hq-scroll">
          <div className="hq-table" style={{ '--cols': '90px minmax(220px, 2fr) minmax(150px, 1.2fr) 60px minmax(160px, 1.3fr) 110px 100px', '--min': '900px' }}>
            <div className="hq-tr th" role="row"><span>ID</span><span>Feature</span><span>Module</span><span>Pri</span><span>Active shops using</span><span>Uses / shop</span><span>Trend</span></div>
            {shown.map((f) => (
              <div className="hq-tr" role="row" key={f.id}>
                <span className="muted num">{f.id}</span>
                <span><strong>{f.name}</strong>{!f.tracked && <span className="sub">Not counted yet</span>}{f.tracked && f.source === 'data' && <span className="sub">Counted from shop data</span>}</span>
                <span className="muted">{f.module}</span>
                <span><Pill tone={f.priority === 'P0' ? 'red' : f.priority === 'P1' ? 'yellow' : undefined}>{f.priority}</Pill></span>
                <span>{f.tracked ? <span className="hq-pct"><i className="hq-bar"><b style={{ width: `${Math.min(100, f.pct)}%` }} /></i><b className="num">{f.pct}%</b><span className="muted">{f.shops}</span></span> : <span className="muted">-</span>}</span>
                <span className="num">{f.tracked ? f.usesPerShop : '-'}</span>
                <span className="num" style={{ color: f.trend > 0 ? 'var(--green)' : f.trend < 0 ? 'var(--red)' : undefined }}>{f.tracked && f.trend != null ? pts(f.trend) : '-'}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="hq-foot" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span>{rows.length} feature{rows.length === 1 ? '' : 's'} · page {page + 1} of {pages}</span>
        <span className="cell-actions">
          <button type="button" className="hq-btn sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
          <button type="button" className="hq-btn sm" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Next</button>
        </span>
      </div>
    </section>
  );
}

// FA-03
function Modules({ d }) {
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t"><h2>Modules by business type</h2><p>Share of live shops of each type with the module switched on. Use it to tune the starter templates.</p></div></div>
      {d.modules.length === 0 ? <Empty title="No live shops yet" /> : (
        <div className="hq-scroll">
          <div className="hq-modheat" style={{ "--n": d.moduleKeys.length }}>
            <span className="h">Business type</span>{d.moduleKeys.map((k) => <span key={k} className="h">{MODULE[k] ?? k}</span>)}
            {d.modules.map((r) => [
              <span key={r.type} className="t"><strong>{TYPE[r.type] ?? r.type}</strong><em>{r.shops} shop{r.shops === 1 ? '' : 's'}</em></span>,
              ...d.moduleKeys.map((k) => <span key={r.type + k} className="c" style={{ '--a': r.modules[k] / 100 }} title={`${TYPE[r.type] ?? r.type}: ${MODULE[k] ?? k} on in ${r.modules[k]}%`}>{r.modules[k]}%</span>),
            ])}
          </div>
        </div>
      )}
    </section>
  );
}

// FA-04 (moved here from Announcements & flags): requests ranked by votes, linked feature, status, merge.
export function Requests({ canEdit, features }) {
  const [status, setStatus] = useState('');
  const q = useApi(`/requests${status ? `?status=${status}` : ''}`);
  const act = useAction();
  const [merging, setMerging] = useState(null);
  const setTo = (r, s) => act.run(async () => { await api(`/requests/${r._id}`, { method: 'PATCH', body: { status: s } }); toast(`Marked ${REQ_STATUS[s][0].toLowerCase()}. Shops that asked are told.`); q.reload(); });
  const link = (r, featureId) => act.run(async () => { await api(`/requests/${r._id}/feature`, { method: 'POST', body: { featureId } }); toast(featureId ? `Linked to ${featureId}` : 'Link removed'); q.reload(); });
  return (
    <section className="hq-card">
      <div className="hq-card-head">
        <div className="t"><h2>Feature requests</h2><p>What sellers asked for, the most wanted first. A status change shows in the seller's "Your requests" list.</p></div>
        <select className="hq-select sm" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All open and closed</option>
          {Object.entries(REQ_STATUS).map(([k, [t]]) => <option key={k} value={k}>{t}</option>)}
        </select>
      </div>
      {act.error && <div className="hq-error" role="alert" style={{ margin: '0 20px 14px' }}>{act.error}</div>}
      <Loaded q={q}>
        {(data) => (data.requests.length === 0 ? <Empty title="No requests">Sellers ask from the Help menu in their dashboard.</Empty> : (
          <div className="hq-scroll">
            <div className="hq-table" style={{ '--cols': `minmax(240px, 2.4fr) 70px minmax(150px, 1.3fr) minmax(150px, 1.2fr) 110px 150px${canEdit ? ' 80px' : ''}`, '--min': '1000px' }}>
              <div className="hq-tr th" role="row"><span>Request</span><span>Votes</span><span>Shops</span><span>Seller feature</span><span>Asked</span><span>Status</span>{canEdit && <span />}</div>
              {data.requests.map((r) => (
                <div className="hq-tr" role="row" key={r._id} style={{ padding: '10px 20px' }}>
                  <span><strong>{r.title}</strong>{r.text && r.text !== r.title && <span className="sub">{r.text.slice(0, 160)}</span>}</span>
                  <span className="num">{r.votes}</span>
                  <span className="muted" style={{ fontSize: 12.5 }}>{r.shops.slice(0, 3).join(', ')}{r.shops.length > 3 ? ` +${r.shops.length - 3}` : ''}</span>
                  <span>{canEdit ? (
                    <select className="hq-select sm" style={{ maxWidth: 170 }} aria-label={`Seller feature for ${r.title}`} value={r.feature_id ?? ''} disabled={act.busy} onChange={(e) => link(r, e.target.value || null)}>
                      <option value="">None</option>
                      {features.map((f) => <option key={f.id} value={f.id}>{f.id} {f.name}</option>)}
                    </select>
                  ) : <span className="muted">{r.feature_id ?? '-'}</span>}</span>
                  <span className="muted">{when(r.created_at)}</span>
                  <span>{canEdit ? (
                    <select className="hq-select sm" style={{ minWidth: 130 }} aria-label={`Status of ${r.title}`} value={r.status} disabled={act.busy} onChange={(e) => setTo(r, e.target.value)}>
                      {Object.entries(REQ_STATUS).map(([k, [t]]) => <option key={k} value={k}>{t}</option>)}
                    </select>
                  ) : <Pill tone={REQ_STATUS[r.status]?.[1]}>{REQ_STATUS[r.status]?.[0] ?? r.status}</Pill>}</span>
                  {canEdit && <span><button type="button" className="hq-btn sm" onClick={() => setMerging(r)}>Merge</button></span>}
                </div>
              ))}
            </div>
          </div>
        ))}
      </Loaded>
      {merging && <MergeDialog from={merging} list={q.data?.requests ?? []} onClose={() => setMerging(null)} onDone={() => { setMerging(null); q.reload(); }} />}
    </section>
  );
}

function MergeDialog({ from, list, onClose, onDone }) {
  const others = list.filter((r) => r._id !== from._id);
  const [into, setInto] = useState(others[0]?._id ?? '');
  const act = useAction();
  const submit = (e) => {
    e.preventDefault();
    act.run(async () => { await api(`/requests/${from._id}/merge`, { method: 'POST', body: { into: Number(into) } }); toast('Merged. Votes moved to the request you kept.'); onDone(); });
  };
  return (
    <Dialog title={`Merge "${from.title}"`} intro="Its votes move to the request you keep, and it disappears from the list. Logged." onClose={onClose}>
      <form onSubmit={submit}>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        <label className="hq-field"><span>Keep this request</span>
          <select className="hq-select" value={into} onChange={(e) => setInto(e.target.value)}>
            {others.map((r) => <option key={r._id} value={r._id}>{r.title} ({r.votes} vote{r.votes === 1 ? '' : 's'})</option>)}
          </select>
        </label>
        <div className="row">
          <button type="button" className="hq-btn" onClick={onClose}>Cancel</button>
          <button className="hq-btn dark" disabled={act.busy || !into}>Merge</button>
        </div>
      </form>
    </Dialog>
  );
}
