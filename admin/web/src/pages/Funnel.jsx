import { useState } from 'react';
import { api } from '../api.js';
import { ago } from '../format.js';
import { go } from '../router.jsx';
import { Dialog, Empty, Loaded, Pill, toast, useAction, useApi } from '../ui.jsx';

const SOURCES = [['', 'All sources'], ['meta_ad', 'Meta ad'], ['social', 'Facebook / Instagram'], ['referral', 'Referral'], ['search', 'Organic search'], ['direct', 'Direct']];
const OUTCOMES = [['no_answer', 'No answer'], ['interested', 'Interested'], ['call_back', 'Call back'], ['not_interested', 'Not interested']];
const short = { 'Answered signup questions': 'Questions', 'Connected Meta': 'Meta', 'Added products': 'Products', 'Practised in the simulator': 'Practice', 'Went live': 'Live', 'First AI order': 'AI order', 'First payment': 'Paid', 'Signed up': 'Signed up' };
export function hours(h) {
  if (h == null) return '-';
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
  if (h < 48) return `${Math.round(h * 10) / 10} h`;
  return `${Math.round((h / 24) * 10) / 10} days`;
}

// Activation funnel (FN-01 to FN-05).
export default function Funnel({ me }) {
  const [weeks, setWeeks] = useState(8);
  const [source, setSource] = useState('');
  const q = useApi(`/funnel?weeks=${weeks}${source ? `&source=${source}` : ''}`);
  return (
    <>
      <div className="hq-head">
        <div className="t">
          <h1>Activation funnel</h1>
          <p>From sign-up to first payment, by the week shops signed up. Read from what each shop actually did.</p>
        </div>
        <div className="actions">
          <select className="hq-select sm" aria-label="Cohort" value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>
            {[4, 8, 12, 26].map((w) => <option key={w} value={w}>Last {w} weeks</option>)}
          </select>
          <select className="hq-select sm" aria-label="Source" value={source} onChange={(e) => setSource(e.target.value)}>
            {SOURCES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
      </div>
      <Loaded q={q} rows={8}>{(d) => <Body d={d} me={me} reload={q.reload} />}</Loaded>
    </>
  );
}

function Body({ d, me, reload }) {
  const top = d.steps[0]?.count || 1;
  return (
    <>
      <div className="hq-grid-2">
        <section className="hq-card">
          <div className="hq-card-head"><div className="t"><h2>Funnel</h2><p>{d.signups.toLocaleString('en-IN')} shops signed up in the last {d.weeks} weeks. Red when more than 25% drop at a step.</p></div></div>
          {d.signups === 0 ? <Empty title="No sign-ups in this window">Pick a longer window or another source.</Empty> : (
            <div className="hq-card-body hq-funnel">
              {d.steps.map((s, i) => (
                <div key={s.key}>
                  <span>{s.label}</span>
                  <b className="num">{s.count.toLocaleString('en-IN')} <small className="muted">{s.ofSignups}%</small></b>
                  <i><b style={{ width: `${Math.max(1, (s.count / top) * 100)}%` }} /></i>
                  <em className={i && s.dropFromPrev > 25 ? 'neg' : 'muted'}>{i ? `${s.dropFromPrev}% dropped` : ''}</em>
                </div>
              ))}
            </div>
          )}
        </section>
        <section className="hq-card">
          <div className="hq-card-head"><div className="t"><h2>Time between steps</h2><p>Median for shops with both steps done. Orange is slower than the target.</p></div></div>
          <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(160px, 2fr) 90px 80px 70px', '--min': '420px' }}>
            <div className="hq-tr th" role="row"><span>Step</span><span className="r">Median</span><span className="r">Target</span><span className="r">Shops</span></div>
            {d.timing.map((t) => (
              <div className="hq-tr" role="row" key={t.key}>
                <span>{short[t.from] ?? t.from} → {short[t.to] ?? t.to}</span>
                <span className={`r num${t.slow ? ' warn' : ''}`} style={t.slow ? { color: 'var(--orange)', fontWeight: 600 } : undefined}>{hours(t.medianH)}</span>
                <span className="r muted">{hours(t.targetH)}</span>
                <span className="r num muted">{t.shops}</span>
              </div>
            ))}
          </div></div>
        </section>
      </div>

      <section className="hq-card" style={{ marginTop: 20 }}>
        <div className="hq-card-head"><div className="t"><h2>Cohorts</h2><p>Each row is a sign-up week (Monday start). Cells are the share of that week's sign-ups that reached the step.</p></div></div>
        {d.cohorts.length === 0 ? <Empty title="No cohorts yet">Shops show here once they sign up.</Empty> : (
          <div className="hq-scroll"><div className="hq-heat" style={{ '--n': d.steps.length }}>
            <span className="h">Week</span><span className="h r">Sign-ups</span>
            {d.steps.map((s) => <span key={s.key} className="h">{short[s.label] ?? s.label}</span>)}
            {d.cohorts.map((c) => [
              <span key={`${c.week}w`}>{new Date(`${c.week}T00:00:00+06:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span>,
              <span key={`${c.week}n`} className="r num">{c.signups}</span>,
              ...c.cells.map((p, i) => <span key={`${c.week}${i}`} className="cell" style={{ background: `color-mix(in srgb, var(--accent) ${Math.round(p * 0.85)}%, #F4F4F0)`, color: p > 55 ? '#fff' : undefined }}>{p}%</span>),
            ])}
          </div></div>
        )}
      </section>

      <Stuck list={d.stuck} me={me} reload={reload} />
      <Sources />
      <Demo />
    </>
  );
}

// FN-03
function Stuck({ list, me, reload }) {
  const act = useAction();
  const [calling, setCalling] = useState(null);
  const canAct = me.permissions?.view === true;
  const offer = (s) => act.run(async () => {
    const r = await api(`/funnel/shops/${s.shopId}/offer-help`, { method: 'POST', body: { step: s.next } });
    toast('Setup request created and the owner was offered help in the app');
    if (r.whatsapp) window.open(r.whatsapp, '_blank', 'noopener');
    reload();
  });
  const takeAll = () => act.run(async () => {
    const r = await api('/funnel/assign-all', { method: 'POST', body: { shopIds: list.filter((s) => !s.staffOwner).map((s) => s.shopId) } });
    toast(r.assigned ? `${r.assigned} shop${r.assigned === 1 ? '' : 's'} are now yours` : 'Every stuck shop already has an owner');
    reload();
  });
  return (
    <section className="hq-card" style={{ marginTop: 20 }}>
      <div className="hq-card-head">
        <div className="t"><h2>Stuck shops</h2><p>At the same step for more than 48 hours, signed up in the last 90 days. Call them or offer to finish setup together.</p></div>
        {canAct && list.some((s) => !s.staffOwner) && <button type="button" className="hq-btn sm dark" disabled={act.busy} onClick={takeAll}>Assign all to me</button>}
      </div>
      {act.error && <p className="hq-error" role="alert" style={{ margin: '0 20px 12px' }}>{act.error}</p>}
      {list.length === 0 ? <Empty title="Nobody is stuck">Every recent shop moved on within 48 hours.</Empty> : (
        <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(150px, 1.3fr) 110px minmax(150px, 1.3fr) 120px 90px 110px 250px', '--min': '1000px' }}>
          <div className="hq-tr th" role="row"><span>Shop</span><span>Type</span><span>Stuck before</span><span>Phone</span><span>How long</span><span>Staff owner</span><span /></div>
          {list.map((s) => (
            <div className="hq-tr" role="row" key={s.shopId}>
              <span><strong>{s.shop}</strong><span className="muted sub">{s.ownerName || 'No owner name'}</span></span>
              <span className="muted">{s.category || '-'}</span>
              <span>{s.next}<span className="muted sub">Did: {s.reached}</span></span>
              <span className="num">{s.phone || '-'}</span>
              <span className={s.hours > 24 * 7 ? 'neg' : ''}>{hours(s.hours)}</span>
              <span className="muted">{s.staffOwner?.name || 'Nobody'}</span>
              <span className="cell-actions">
                {s.setupRequest && <Pill tone="blue">Setup {s.setupRequest === 'call_booked' ? 'booked' : 'requested'}</Pill>}
                {canAct && s.phone && <button type="button" className="hq-btn sm" onClick={() => setCalling(s)}>Call</button>}
                {canAct && !s.setupRequest && <button type="button" className="hq-btn sm" disabled={act.busy} onClick={() => offer(s)}>Offer setup help</button>}
                <button type="button" className="hq-btn sm" onClick={() => go(`/shops/${s.shopId}`)}>Open</button>
              </span>
            </div>
          ))}
        </div></div>
      )}
      {calling && <CallDialog s={calling} onClose={() => setCalling(null)} onDone={() => { setCalling(null); reload(); }} />}
    </section>
  );
}

function CallDialog({ s, onClose, onDone }) {
  const act = useAction();
  const [outcome, setOutcome] = useState('');
  const [note, setNote] = useState('');
  const tel = s.phone.replace(/[^\d+]/g, '');
  const save = (e) => {
    e.preventDefault();
    act.run(async () => {
      await api(`/funnel/shops/${s.shopId}/call`, { method: 'POST', body: { outcome, note } });
      toast('Call logged');
      onDone();
    });
  };
  return (
    <Dialog title={`Call ${s.ownerName || s.shop}`} intro={`${s.phone} · stuck before ${s.next} for ${hours(s.hours)}. ${s.since ? `Last step ${ago(s.since)}.` : ''}`} onClose={onClose}>
      <form onSubmit={save}>
        {act.error && <p className="hq-error" role="alert">{act.error}</p>}
        <a className="hq-btn dark" href={`tel:${tel}`} style={{ marginBottom: 12, display: 'inline-flex' }}>Call {s.phone}</a>
        <div className="hq-seg inline hq-wrap" role="radiogroup" aria-label="Outcome" style={{ marginBottom: 12 }}>
          {OUTCOMES.map(([k, v]) => <button key={k} type="button" role="radio" aria-checked={outcome === k} onClick={() => setOutcome(k)}>{v}</button>)}
        </div>
        <label className="hq-field"><span>Note (optional)</span><input className="hq-input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="e.g. couldn't find the Facebook page, will try tonight" /></label>
        <div className="row"><button type="button" className="hq-btn" onClick={onClose}>Cancel</button><button className="hq-btn dark" disabled={act.busy || !outcome}>Log call</button></div>
      </form>
    </Dialog>
  );
}

// FN-04: where signups came from and what they answered, with the go-live rate for each.
const pctTxt = (n) => (n == null ? '-' : `${n}%`);
function Sources() {
  const [days, setDays] = useState(90);
  const q = useApi(`/funnel/sources?days=${days}`);
  return (
    <section className="hq-card" style={{ marginTop: 20 }}>
      <div className="hq-card-head">
        <div className="t"><h2>Signup sources & answers</h2><p>Where shops came from and their answers to the sign-up questions, with how many went live and paid. Helps pick ads and who to call.</p></div>
        <select className="hq-select sm" aria-label="Signed up in" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          {[30, 90, 180].map((n) => <option key={n} value={n}>Last {n} days</option>)}
        </select>
      </div>
      <Loaded q={q} rows={5}>{(d) => (d.total.signups === 0 ? <Empty title="No sign-ups in this window">Pick a longer window.</Empty> : (
        <div className="hq-card-body">
          <p className="muted" style={{ marginTop: 0 }}>{d.total.signups} sign-ups · {pctTxt(d.total.livePct)} went live · {pctTxt(d.total.paidPct)} paid</p>
          <div className="hq-grid-2" style={{ gap: 20 }}>
            <RateTable title="By source" rows={d.sources} />
            <RateTable title="By ad campaign (top 10)" rows={d.campaigns.map((c) => ({ ...c, label: c.key }))} head="Campaign" empty="No campaign tags (utm_campaign) on sign-ups yet." />
          </div>
          <div className="hq-grid-3" style={{ gap: 20, marginTop: 20 }}>
            {d.questions.map((qn) => <RateTable key={qn.key} title={qn.label} sub={`${qn.answered} answered, ${qn.skipped} skipped`} rows={qn.answers.filter((a) => a.signups)} share empty="Nobody answered this yet." />)}
          </div>
        </div>
      ))}</Loaded>
    </section>
  );
}

function RateTable({ title, sub, rows, share = false, head = 'Source', empty = 'Nothing yet.' }) {
  const best = Math.max(0, ...rows.map((r) => r.livePct ?? 0));
  return (
    <div>
      <h3 className="hq-mini-h">{title}{sub && <span className="muted"> · {sub}</span>}</h3>
      {rows.length === 0 ? <p className="muted" style={{ fontSize: 13 }}>{empty}</p> : (
        <div className="hq-table hq-table-flat" style={{ '--cols': 'minmax(110px, 1.6fr) 70px 80px 70px', '--min': '0px' }}>
          <div className="hq-tr th" role="row"><span>{share ? 'Answer' : head}</span><span className="r">{share ? 'Share' : 'Sign-ups'}</span><span className="r">Went live</span><span className="r">Paid</span></div>
          {rows.map((r) => (
            <div className="hq-tr" role="row" key={r.key}>
              <span>{r.label}{share && <span className="sub">{r.signups} shops</span>}</span>
              <span className="r num">{share ? pctTxt(r.share) : r.signups}</span>
              <span className={`r num${r.livePct === best && best > 0 && rows.length > 1 ? ' pos' : ''}`}>{pctTxt(r.livePct)}</span>
              <span className="r num">{pctTxt(r.paidPct)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// FN-05: the Sandbox demo shop.
function Demo() {
  const [days, setDays] = useState(30);
  const q = useApi(`/funnel/demo?days=${days}`);
  return (
    <section className="hq-card" style={{ marginTop: 20 }}>
      <div className="hq-card-head">
        <div className="t"><h2>Demo shop</h2><p>Visitors who tried the Sandbox demo shop before signing up, and how they did after.</p></div>
        <select className="hq-select sm" aria-label="Tried in" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          {[30, 90].map((n) => <option key={n} value={n}>Last {n} days</option>)}
        </select>
      </div>
      <Loaded q={q} rows={3}>{(d) => (
        <div className="hq-card-body">
          {!d.on && <div className="hq-lock">The Sandbox demo shop (seller feature ONB-09) is switched off, so nobody can try it. Numbers show here once it&apos;s on (FEATURE_SANDBOX=1).</div>}
          {d.tried === 0 ? <Empty title="Nobody tried the demo yet" /> : (
            <>
              <div className="hq-tiles hq-tiles-4">
                <div className="hq-tile"><span>Tried the demo</span><strong className="num">{d.tried}</strong></div>
                <div className="hq-tile"><span>Signed up after</span><strong className="num">{pctTxt(d.signedUpPct)}</strong><em>{d.signedUp} shops</em></div>
                <div className="hq-tile"><span>Time in the demo</span><strong className="num">{d.medianMin == null ? '-' : `${d.medianMin} min`}</strong><em>median</em></div>
                <div className="hq-tile"><span>Finished the tour</span><strong className="num">{pctTxt(d.finishedPct)}</strong></div>
              </div>
              <p className="muted" style={{ fontSize: 13 }}>Went live: {pctTxt(d.liveDemo)} of demo users who signed up, {pctTxt(d.liveOthers)} of everyone else.{d.dropStep != null ? ` Most who left stopped at tour step ${d.dropStep}.` : ''}</p>
              {d.steps.length > 0 && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>{d.steps.map((s) => <Pill key={s.step}>{s.step ? `Step ${s.step}` : 'Before step 1'}: {s.left} left</Pill>)}</div>}
            </>
          )}
        </div>
      )}</Loaded>
    </section>
  );
}
