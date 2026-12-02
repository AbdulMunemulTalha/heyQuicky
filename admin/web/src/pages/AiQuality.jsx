import { Loaded, Pill, useApi } from '../ui.jsx';

const STATUS = { healthy: ['green', 'Healthy'], degraded: ['yellow', 'Degraded'], down: ['red', 'Down'], quiet: [undefined, 'No traffic'] };
const ms = (n) => (n == null ? '-' : n >= 1000 ? `${(n / 1000).toFixed(1)}s` : `${n}ms`);

// AI quality. P0 is the AI provider card (AIQ-09); the rest of the screen comes later.
export default function AiQuality() {
  const q = useApi('/ai-quality/provider');
  return (
    <>
      <div className="hq-head">
        <div className="t">
          <h1>AI quality</h1>
          <p>Is the AI answering, and how fast. Last hour.</p>
        </div>
        <div className="actions"><button type="button" className="hq-btn sm" onClick={q.reload}>Refresh</button></div>
      </div>
      <Loaded q={q} rows={6}>{(d) => <Provider d={d} />}</Loaded>
    </>
  );
}

function Provider({ d }) {
  const [tone, label] = STATUS[d.status];
  return (
    <div className="hq-grid-2">
      <section className="hq-card">
        <div className="hq-card-head"><div className="t"><h2>AI provider</h2><p>{d.replies.toLocaleString('en-IN')} AI replies in the last hour</p></div><Pill tone={tone}>{label}</Pill></div>
        <div className="hq-card-body">
          <div className="hq-mini four">
            <div><span>Error rate</span><strong className={d.errorRate >= 5 ? 'bad' : d.errorRate >= 2 ? 'warn' : 'good'}>{d.errorRate == null ? '-' : `${d.errorRate}%`}</strong><em>failed replies</em></div>
            <div><span>Timeouts</span><strong className={d.timeouts > 0 ? 'warn' : 'good'}>{d.timeouts}</strong><em>last hour</em></div>
            <div><span>Typical reply</span><strong>{ms(d.p50)}</strong><em>p50</em></div>
            <div><span>Slow replies</span><strong className={d.p95 > 15000 ? 'warn' : undefined}>{ms(d.p95)}</strong><em>p95</em></div>
          </div>
          {d.byProvider.length > 0 && (
            <div className="hq-kv" style={{ marginTop: 14 }}>
              {d.byProvider.map((p) => <div key={p.provider}><span>{p.provider}</span><b>{p.replies} replies · {p.failed} failed</b></div>)}
            </div>
          )}
          {d.recentErrors.length > 0 && (
            <>
              <h3 className="hq-sub">Latest errors</h3>
              <ul className="hq-timeline">{d.recentErrors.map((e, i) => <li key={i}>{e}</li>)}</ul>
            </>
          )}
        </div>
        <div className="hq-foot">Down at 5% errors or more, degraded from 2%. Queue depth is not measured yet.</div>
      </section>
      <section className="hq-card">
        <div className="hq-card-head"><div className="t"><h2>Fallback model</h2><p>Switch replies to a backup provider during an outage.</p></div><Pill>Coming later</Pill></div>
        <div className="hq-card-body">
          <label className="hq-check" style={{ opacity: 0.5 }}><input type="checkbox" disabled /> Use the fallback model</label>
          <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>The switch arrives with the rest of AI quality. Voice notes this hour: {d.voice} · photo searches: {d.photo}.</p>
        </div>
      </section>
    </div>
  );
}
