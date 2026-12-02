import { useState } from 'react';
import { download } from '../api.js';
import { when } from '../format.js';
import { Empty, Loaded, Pill, useApi } from '../ui.jsx';

const TONE = (a) => (/failed|removed|rejected|reset/.test(a) ? 'red' : /login|logout|export/.test(a) ? '' : /topup|plan|credit|refund/.test(a) ? 'green' : 'blue');
const label = (a) => a.replace(/_/g, ' ');

// ACC-04: every staff action, read-only.
export default function Audit({ me }) {
  const [f, setF] = useState({ staff: '', action: '', shop: '', days: '7', page: 1 });
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v !== '' && v !== null)).toString();
  const q = useApi(`/audit?${qs}`);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value, page: 1 });

  return (
    <>
      <div className="hq-head">
        <div className="t">
          <h1>Admin audit log</h1>
          <p>Every action staff take in this console. Nobody can edit or delete these rows.</p>
        </div>
        {me.permissions.staff === true && <div className="actions"><button type="button" className="hq-btn" onClick={() => download(`/audit.csv?${qs}`)}>Export CSV</button></div>}
      </div>
      <section className="hq-card">
        <div className="hq-card-head" style={{ paddingBottom: 14 }}><div className="t"><h2>Actions</h2></div></div>
        <div className="hq-filters">
          <select className="hq-select sm" aria-label="Staff" value={f.staff} onChange={set('staff')}>
            <option value="">All staff</option>
            {q.data?.staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select className="hq-select sm" aria-label="Action" value={f.action} onChange={set('action')}>
            <option value="">All actions</option>
            {q.data?.actions.map((a) => <option key={a} value={a}>{label(a)}</option>)}
          </select>
          <input className="hq-input sm" aria-label="Shop" placeholder="Shop name or ID" value={f.shop} onChange={set('shop')} />
          <select className="hq-select sm" aria-label="Date" value={f.days} onChange={set('days')}>
            <option value="1">Today</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
            <option value="0">All time</option>
          </select>
        </div>
        <Loaded q={q} rows={8}>
          {(data) => (data.rows.length === 0 ? <Empty title="No actions match">Try a wider date range or clear the filters.</Empty> : (
            <>
              <div className="hq-scroll">
                <div className="hq-table" style={{ '--cols': '130px 140px 150px minmax(130px, 1fr) minmax(200px, 2fr) minmax(140px, 1.2fr) 90px', '--min': '1040px' }}>
                  <div className="hq-tr th" role="row"><span>When</span><span>Staff</span><span>Action</span><span>Shop</span><span>Change</span><span>Reason</span><span>IP</span></div>
                  {data.rows.map((r) => (
                    <div className="hq-tr" role="row" key={r.id}>
                      <span className="muted">{when(r.at)}</span>
                      <span>{r.staff || 'Unknown'}</span>
                      <span><Pill tone={TONE(r.action)}>{label(r.action)}</Pill></span>
                      <span>{r.shop || <span className="muted">–</span>}</span>
                      <span>{r.change}</span>
                      <span className="muted">{[r.reason, r.ticket].filter(Boolean).join(' · ') || '–'}</span>
                      <span className="mono">{r.ip || '–'}</span>
                    </div>
                  ))}
                </div>
              </div>
              <div className="hq-pager">
                <span>{(data.page - 1) * data.pageSize + 1}–{Math.min(data.total, data.page * data.pageSize)} of {data.total}</span>
                <span style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="hq-btn sm" disabled={data.page <= 1} onClick={() => setF({ ...f, page: data.page - 1 })}>Previous</button>
                  <button type="button" className="hq-btn sm" disabled={data.page * data.pageSize >= data.total} onClick={() => setF({ ...f, page: data.page + 1 })}>Next</button>
                </span>
              </div>
            </>
          ))}
        </Loaded>
      </section>
    </>
  );
}
