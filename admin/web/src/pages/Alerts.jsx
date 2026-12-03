import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { ago, when } from '../format.js';
import { go } from '../router.jsx';
import { Empty, Loaded, Pill, toast, useAction, useApi } from '../ui.jsx';

const FILTERS = [['open', 'Open'], ['new', 'New'], ['handling', 'Handling'], ['resolved', 'Resolved'], ['all', 'All']];
const KIND = { now: 'Now', same_day: 'Same day', digest: 'Digest' };
const SEV = { high: 'red', medium: 'orange', low: undefined };

// AL-13: the alerts inbox.
export default function Alerts({ me }) {
  const [filter, setFilter] = useState('open');
  const q = useApi(`/alerts?status=${filter}`);
  return (
    <>
      <div className="hq-head">
        <div className="t">
          <h1>Alerts</h1>
          <p>What the system flagged, who is on it, and what the team was told.</p>
        </div>
        <div className="actions"><button type="button" className="hq-btn sm" onClick={q.reload}>Refresh</button></div>
      </div>
      <Loaded q={q} rows={8}>{(d) => <Body d={d} me={me} filter={filter} setFilter={setFilter} reload={q.reload} />}</Loaded>
    </>
  );
}

function Body({ d, me, filter, setFilter, reload }) {
  const [pick, setPick] = useState(d.alerts[0]?.id ?? null);
  useEffect(() => { if (!d.alerts.some((a) => a.id === pick)) setPick(d.alerts[0]?.id ?? null); }, [d.alerts, pick]);
  const count = { ...d.counts, all: d.counts.open + d.counts.resolved };
  const a = d.alerts.find((x) => x.id === pick);
  return (
    <>
      <div className="hq-seg inline hq-wrap" role="radiogroup" aria-label="Which alerts" style={{ marginBottom: 16 }}>
        {FILTERS.map(([key, label]) => <button key={key} type="button" role="radio" aria-checked={filter === key} onClick={() => setFilter(key)}>{label} · {count[key] ?? 0}</button>)}
      </div>
      {d.alerts.length === 0 ? <section className="hq-card"><Empty title="No alerts here">When something needs a person, it shows up here and in the team channel.</Empty></section> : (
        <div className="hq-inbox">
          <section className="hq-card hq-inbox-list" aria-label="Alerts">
            {d.alerts.map((x) => (
              <button key={x.id} type="button" className="hq-inbox-row" aria-current={x.id === pick ? 'true' : undefined} onClick={() => setPick(x.id)}>
                <span className={`sev ${x.severity}`} aria-hidden="true" />
                <span className="body">
                  <b>{x.title}</b>
                  <span className="muted">{x.rule} · {x.summary}</span>
                  <span className="tags">
                    <Pill tone={x.status === 'open' ? 'red' : x.status === 'handling' ? 'yellow' : 'green'}>{x.status === 'open' ? 'New' : x.status === 'handling' ? `Handling${x.handler ? ` · ${x.handler}` : ''}` : 'Resolved'}</Pill>
                    <Pill tone={x.kind === 'now' ? 'dark' : undefined}>{KIND[x.kind]}</Pill>
                    {x.snoozedUntil && new Date(x.snoozedUntil) > new Date() && <Pill>Snoozed</Pill>}
                  </span>
                </span>
                <span className="muted when">{ago(x.at)}</span>
              </button>
            ))}
          </section>
          {a && <Detail key={a.id} a={a} me={me} reload={reload} />}
        </div>
      )}
    </>
  );
}

function Countdown({ at }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  const left = Math.max(0, new Date(at) - Date.now());
  return <>{Math.floor(left / 60000)}:{String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}</>;
}

function Detail({ a, me, reload }) {
  const act = useAction();
  const canAct = Boolean(me.permissions?.pause);
  const done = a.status === 'resolved';
  const p = a.payload ?? {};
  const pending = a.rule === 'AL-08' && !done && !p.paused && !p.cancelled && p.auto_pause_at;
  // AL-04: the same once-a-day reconnect reminder as Connection health.
  const notifyShop = () => act.run(async () => {
    await api(`/shops/${a.shopId}/notify`, { method: 'POST' });
    toast('The shop was asked to reconnect');
  });
  const doIt = (path, body, msg) => act.run(async () => {
    await api(`/alerts/${a.id}/${path}`, { method: 'POST', body });
    toast(msg);
    window.dispatchEvent(new Event('admin:changed'));
    reload();
  });
  return (
    <section className="hq-card hq-inbox-detail" aria-label="Alert detail">
      <div className="hq-card-head">
        <div className="t">
          <h2>{a.title}</h2>
          <p>{a.rule} · fired {when(a.at)}{a.lastSeen && !done ? ` · last seen ${ago(a.lastSeen)}` : ''}</p>
        </div>
        <Pill tone={SEV[a.severity]}>{a.severity === 'high' ? 'High' : a.severity === 'medium' ? 'Medium' : 'Low'}</Pill>
      </div>
      <div className="hq-card-body">
        <p style={{ fontSize: 14, marginBottom: 8 }}>{a.summary}</p>
        {a.detail && !(a.rule === 'AL-08' && (p.cancelled || p.paused)) && <p className="muted" style={{ fontSize: 13, marginBottom: 12, whiteSpace: 'pre-line' }}>{a.detail}</p>}
        {pending && <div className="hq-banner red">Broadcasts for this shop pause automatically in <b><Countdown at={p.auto_pause_at} /></b> unless someone stops it.</div>}
        {a.rule === 'AL-08' && p.cancelled && !p.paused && !done && <div className="hq-banner">The automatic pause was stopped. Broadcasts keep running.</div>}
        {a.rule === 'AL-08' && p.paused && <div className="hq-banner">Broadcasts for this shop are paused. Resume them from the shop page.</div>}
        {a.rule === 'AL-03' && p.statusUrl && <p style={{ fontSize: 13, marginBottom: 12 }}><a href={p.statusUrl} target="_blank" rel="noreferrer">Open the Meta status page</a></p>}
        {act.error && <p className="hq-error" role="alert">{act.error}</p>}
        {canAct && !done && (
          <div className="hq-actions-row">
            {a.rule === 'AL-08' && !p.paused && <button type="button" className="hq-btn sm danger" disabled={act.busy} onClick={() => doIt('pause-now', {}, 'Broadcasts paused for 24 hours')}>Pause broadcasts now</button>}
            {pending && <button type="button" className="hq-btn sm" disabled={act.busy} onClick={() => doIt('cancel-pause', {}, 'Automatic pause stopped')}>Stop auto-pause</button>}
            {a.rule === 'AL-04' && a.shopId && <button type="button" className="hq-btn sm danger" disabled={act.busy} onClick={notifyShop}>Notify shop</button>}
            {a.status === 'open' && <button type="button" className="hq-btn sm dark" disabled={act.busy} onClick={() => doIt('handle', {}, "You're handling it")}>I&apos;m handling it</button>}
            <button type="button" className="hq-btn sm primary" disabled={act.busy} onClick={() => doIt('resolve', {}, 'Resolved')}>Resolve</button>
            <button type="button" className="hq-btn sm" disabled={act.busy} onClick={() => doIt('snooze', { hours: 1 }, 'Snoozed for 1 hour')}>Snooze 1h</button>
          </div>
        )}
        {a.shopId && <button type="button" className="hq-btn sm" style={{ marginTop: 10 }} onClick={() => go(`/shops/${a.shopId}`)}>Open shop</button>}

        <h3 className="hq-sub">Timeline</h3>
        <ol className="hq-timeline">
          {(a.timeline ?? []).map((t, i) => <li key={i}><span className="muted">{when(t.at)}</span>{t.text}</li>)}
        </ol>

        <h3 className="hq-sub">What the team got</h3>
        <pre className="hq-msg">{a.message || '-'}</pre>
        <p className="muted" style={{ fontSize: 12 }}>{a.sentTo?.length ? `Sent to ${a.sentTo.join(', ')}` : 'Not sent: no team channel is set up yet, so this shows in the console only.'}</p>
      </div>
    </section>
  );
}
