import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { when } from '../format.js';
import { Dialog, Empty, Loaded, Pill, toast, useAction, useApi } from '../ui.jsx';

const KIND = { new: ['New', 'green'], improved: ['Improved', 'blue'], fixed: ['Fixed', 'yellow'] };
const STATUS = { reviewing: ['Reviewing', ''], planned: ['Planned', 'blue'], in_progress: ['In progress', 'yellow'], done: ['Done', 'green'], not_now: ['Not now', 'red'] };

// AC-06 / UX-04 announcements and UX-05 / FA-04 feature requests. Feature flags (AC-03) arrive in Phase 3.
export default function Flags({ me }) {
  const canEdit = me.permissions.flags === true;
  return (
    <>
      <div className="hq-head">
        <div className="t">
          <h1>Announcements & flags</h1>
          <p>What sellers see in What's new, and the features they ask for.</p>
        </div>
      </div>
      <div className="hq-grid-2">
        {canEdit ? <NewAnnouncement /> : null}
        <Published canEdit={canEdit} />
      </div>
      <div style={{ height: 20 }} />
      <Requests canEdit={canEdit} />
    </>
  );
}

function NewAnnouncement() {
  const blank = { kind: 'new', titleEn: '', titleBn: '', bodyEn: '', bodyBn: '', link: '', bar: false };
  const [f, setF] = useState(blank);
  const act = useAction();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const submit = (e) => {
    e.preventDefault();
    act.run(async () => {
      await api('/announcements', { method: 'POST', body: f });
      setF(blank);
      toast('Published. Sellers see it in What\'s new.');
      window.dispatchEvent(new Event('admin:announced'));
    });
  };
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t"><h2>New announcement</h2><p>Shown in every seller's What's new right away.</p></div></div>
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
        <label className="hq-check"><input type="checkbox" checked={f.bar} onChange={set('bar')} /> Also show a bar at the top of the dashboard</label>
        <button className="hq-btn dark" disabled={act.busy || (!f.titleEn.trim() && !f.titleBn.trim())}>{act.busy ? 'Publishing...' : 'Publish'}</button>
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
                  <Pill tone={KIND[a.kind]?.[1]}>{KIND[a.kind]?.[0] ?? a.kind}</Pill>{a.bar && <> <Pill tone="orange">Top bar</Pill></>}
                  <strong style={{ display: 'block', marginTop: 6 }}>{a.title?.en || a.title?.bn}</strong>
                  {a.title?.bn && a.title?.en && <span className="sub bn">{a.title.bn}</span>}
                  <span className="sub">{when(a.date)}</span>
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

function Requests({ canEdit }) {
  const [status, setStatus] = useState('');
  const q = useApi(`/requests${status ? `?status=${status}` : ''}`);
  const act = useAction();
  const setTo = (r, s) => act.run(async () => { await api(`/requests/${r._id}`, { method: 'PATCH', body: { status: s } }); toast(`Marked ${STATUS[s][0].toLowerCase()}. Shops that asked are told.`); q.reload(); });
  return (
    <section className="hq-card">
      <div className="hq-card-head">
        <div className="t"><h2>Feature requests</h2><p>What sellers asked for, the most wanted first.</p></div>
        <select className="hq-select sm" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All open and closed</option>
          {Object.entries(STATUS).map(([k, [t]]) => <option key={k} value={k}>{t}</option>)}
        </select>
      </div>
      {act.error && <div className="hq-error" role="alert" style={{ margin: '0 20px 14px' }}>{act.error}</div>}
      <Loaded q={q}>
        {(data) => (data.requests.length === 0 ? <Empty title="No requests">Sellers ask from the Help menu in their dashboard.</Empty> : (
          <div className="hq-scroll">
            <div className="hq-table" style={{ '--cols': 'minmax(260px, 2.5fr) 80px minmax(160px, 1.4fr) 130px 170px', '--min': '880px' }}>
              <div className="hq-tr th" role="row"><span>Request</span><span>Votes</span><span>Shops</span><span>Asked</span><span>Status</span></div>
              {data.requests.map((r) => (
                <div className="hq-tr" role="row" key={r._id} style={{ padding: '10px 20px' }}>
                  <span><strong>{r.title}</strong>{r.text && r.text !== r.title && <span className="sub">{r.text.slice(0, 160)}</span>}</span>
                  <span className="num">{r.votes}</span>
                  <span className="muted" style={{ fontSize: 12.5 }}>{r.shops.slice(0, 3).join(', ')}{r.shops.length > 3 ? ` +${r.shops.length - 3}` : ''}</span>
                  <span className="muted">{when(r.created_at)}</span>
                  <span>{canEdit ? (
                    <select className="hq-select sm" style={{ minWidth: 140 }} aria-label={`Status of ${r.title}`} value={r.status} disabled={act.busy} onChange={(e) => setTo(r, e.target.value)}>
                      {Object.entries(STATUS).map(([k, [t]]) => <option key={k} value={k}>{t}</option>)}
                    </select>
                  ) : <Pill tone={STATUS[r.status]?.[1]}>{STATUS[r.status]?.[0] ?? r.status}</Pill>}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </Loaded>
    </section>
  );
}
