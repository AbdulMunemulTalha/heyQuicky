import { ago, when } from '../format.js';
import { go } from '../router.jsx';
import { Empty, Loaded, Pill, useApi } from '../ui.jsx';
import { CHANNEL, ImportList } from './Support.jsx';
import { LEAVE_REASON } from './Billing.jsx';
import { PLAN } from './Shops.jsx';

const OUTCOME = { paused: ['Chose pause 1 month', 'yellow'], downgraded: ['Chose a smaller plan', 'blue'], call: ['Asked to talk first', 'blue'], cancelled: ['Cancelled anyway', 'red'] };
const SETUP = { new: 'Waiting', call_booked: 'Call booked', done: 'Done' };

// SUP-03: a shop's help requests and setup calls.
export function SupportTab({ id }) {
  const q = useApi(`/shops/${id}/support`);
  return (
    <Loaded q={q}>{(d) => (
      <>
        <section className="hq-card">
          <div className="hq-card-head"><div className="t"><h2>Help requests</h2><p>{d.tickets.length ? `${d.tickets.filter((t) => t.status === 'open').length} open` : 'None yet'}{d.errors7d ? ` · ${d.errors7d} error${d.errors7d === 1 ? '' : 's'} in the last 7 days` : ''}</p></div></div>
          {d.tickets.length === 0 ? <Empty title="No help requests">When this shop contacts support, the requests show here.</Empty> : d.tickets.map((t) => (
            <button key={t.id} type="button" className="hq-sup-row" onClick={() => go(`/support?ticket=${t.id}`)}>
              <span className="top"><strong>#{t.number} · {t.subject}</strong><Pill tone={t.status === 'solved' ? 'green' : 'blue'}>{t.status === 'solved' ? 'Solved' : 'Open'}</Pill></span>
              <span className="sub">{CHANNEL[t.channel] ?? t.channel} · {t.assignee || 'Unassigned'} · opened {when(t.createdAt)} · last activity {ago(t.lastActivity)}</span>
              {t.preview && <span className="subj muted">{t.preview}</span>}
            </button>
          ))}
        </section>
        {d.imports.length > 0 && (
          <section className="hq-card">
            <div className="hq-card-head"><div className="t"><h2>Catalog imports</h2><p>The last {d.imports.length} CSV or Google Sheet imports</p></div></div>
            <ImportList imports={d.imports} />
          </section>
        )}
        {d.setup.length > 0 && (
          <section className="hq-card">
            <div className="hq-card-head"><div className="t"><h2>Setup calls</h2><p>Before going live</p></div></div>
            {d.setup.map((r) => (
              <div key={r.id} className="hq-list-row">
                <Pill tone={r.status === 'done' ? 'green' : r.status === 'call_booked' ? 'blue' : 'red'}>{SETUP[r.status] ?? r.status}</Pill>
                <div className="t"><strong>{r.source === 'seller' ? 'Seller asked for a call' : 'Offered from the funnel'}</strong><span className="sub">{r.step ? `Stuck at step ${r.step}` : ''}</span></div>
                <span className="muted" style={{ fontSize: 12 }}>{when(r.at)}</span>
              </div>
            ))}
          </section>
        )}
      </>
    )}</Loaded>
  );
}

// SHP-17: what the seller chose in "Change or cancel plan", on the Billing tab.
export function LeaveFlow({ id }) {
  const q = useApi(`/shops/${id}/support`);
  if (q.loading || q.error || !q.data?.leave.length) return null;
  return (
    <section className="hq-card" style={{ marginTop: 20 }}>
      <div className="hq-card-head"><div className="t"><h2>Cancel flow</h2><p>What the seller picked on their Plan page</p></div></div>
      {q.data.leave.map((l, i) => (
        <div key={i} className="hq-list-row">
          <Pill tone={OUTCOME[l.outcome]?.[1]}>{OUTCOME[l.outcome]?.[0] ?? l.outcome}</Pill>
          <div className="t"><strong>{LEAVE_REASON[l.reason] ?? l.reason}</strong><span className="sub">{l.outcome === 'downgraded' ? `${PLAN(l.from)} → ${PLAN(l.to)}` : PLAN(l.from)}{l.note ? ` · "${l.note}"` : ''}</span></div>
          <span className="muted" style={{ fontSize: 12 }}>{when(l.at)}</span>
        </div>
      ))}
    </section>
  );
}
