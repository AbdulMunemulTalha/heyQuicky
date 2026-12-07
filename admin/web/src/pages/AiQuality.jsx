import { useState } from 'react';
import { api } from '../api.js';
import { ago, when } from '../format.js';
import { Link } from '../router.jsx';
import { Dialog, Empty, Loaded, Pill, toast, useAction, useApi } from '../ui.jsx';

const STATUS = { healthy: ['green', 'Healthy'], degraded: ['yellow', 'Degraded'], down: ['red', 'Down'], quiet: [undefined, 'No traffic'] };
const ESC = { waiting: ['red', 'Waiting'], taken: ['green', 'Team took over'], calmed: ['', 'Calmed down'] };
const TEACH = { teach: ['blue', 'Teach'], rule: ['', 'Rule'], publish: ['green', 'Publish'], rollback: ['red', 'Rollback'] };
const GUARD = { credit: 'Out of credit', cap: 'Spend cap reached', daily_limit: 'Daily reply limit', window_closed: "Meta's 24h window closed",
  invented_price: 'Made-up price', invented_discount: 'Made-up discount', invented_stock: 'Made-up stock' };
const REASONS = ['Support ticket', 'Weekly review', 'Shop asked', 'Investigating a handoff', 'Investigating an escalation', 'Checking a made-up figure'];
const ms = (n) => (n == null ? '-' : n >= 1000 ? `${(n / 1000).toFixed(1)}s` : `${n}ms`);
const pctText = (n) => (n == null ? '-' : `${n}%`);

// AI quality: AIQ-01 to AIQ-13.
export default function AiQuality({ me }) {
  const [days, setDays] = useState(7);
  const [review, setReview] = useState(null);
  const [scoredAt, setScoredAt] = useState(0);
  const q = useApi(`/ai-quality?days=${days}`);
  const provider = useApi('/ai-quality/provider');
  const canOpen = me?.permissions?.open_chats === true;
  const open = canOpen ? (conversationId, why, sample = null) => setReview({ conversationId, why, sample }) : null;
  return (
    <>
      <div className="hq-head">
        <div className="t">
          <h1>AI quality</h1>
          <p>How well the AI answers, where it hands over, and whether it is up.</p>
        </div>
        <div className="actions">
          <select className="hq-select sm" aria-label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={7}>Last 7 days</option><option value={30}>Last 30 days</option>
          </select>
          <button type="button" className="hq-btn sm" onClick={() => { q.reload(); provider.reload(); }}>Refresh</button>
        </div>
      </div>
      <Loaded q={q} rows={4}>{(d) => <Tiles d={d} />}</Loaded>
      <div className="hq-grid-2">
        <Loaded q={provider} rows={6}>{(d) => <Provider d={d} />}</Loaded>
        <Fallback canSwitch={me?.permissions?.settings === true} />
      </div>
      <Queue canRetry={me?.permissions?.pause === true} />
      <Loaded q={q} rows={8}>{(d) => <Body d={d} days={days} onOpen={open} canTemplate={me?.permissions?.settings === true} />}</Loaded>
      <Extras days={days} />
      <WeeklyReview canScore={canOpen} onOpen={open} refresh={scoredAt} />
      {review && <Review {...review} onClose={() => setReview(null)} onScored={() => { setReview(null); setScoredAt(Date.now()); }} />}
    </>
  );
}

function Tiles({ d }) {
  const r = d.resolution;
  return (
    <div className="hq-tiles hq-tiles-5">
      <div className="hq-tile"><span>AI-only resolution</span><strong className="num">{pctText(r.rate)}</strong>
        <em className={r.change == null ? '' : r.change < 0 ? 'down' : 'up'}>{r.change == null ? `${r.chats} AI chats` : `${r.change > 0 ? '+' : ''}${r.change} pts vs the period before`}</em></div>
      <div className="hq-tile"><span>Handoffs</span><strong className="num">{d.handoffs.total}</strong><em>{d.handoffs.buckets[0] ? `Most: ${d.handoffs.buckets[0].label}` : 'None'}</em></div>
      <div className={`hq-tile${d.escalations.today.some((e) => e.late) ? ' bad' : ''}`}><span>Angry customers</span><strong className="num">{d.escalations.week}</strong><em>this week · {d.escalations.today.length} today</em></div>
      <div className="hq-tile"><span>Guardrail blocks</span><strong className="num">{d.guardrails.total}</strong><em>{d.guardrails.shops[0] ? `Top: ${d.guardrails.shops[0].name}` : 'None'}</em></div>
      <div className="hq-tile"><span>Unanswered questions</span><strong className="num">{d.unanswered.length}</strong><em>groups, across shops</em></div>
    </div>
  );
}

function Provider({ d }) {
  const [tone, label] = STATUS[d.status];
  return (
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
      <div className="hq-foot">Down at 5% errors or more, degraded from 2%.</div>
    </section>
  );
}

// AIQ-11
function Fallback({ canSwitch }) {
  const q = useApi('/ai-quality/fallback');
  const [asking, setAsking] = useState(false);
  const d = q.data;
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t"><h2>Fallback model</h2><p>Send every AI reply to the backup model during an outage.</p></div>
        {d && <Pill tone={d.on ? 'yellow' : 'green'}>{d.on ? (d.auto ? 'On (automatic)' : 'On') : 'Off'}</Pill>}</div>
      <Loaded q={q} rows={3}>
        {(f) => (
          <div className="hq-card-body">
            <div className="hq-kv">
              <div><span>Main model</span><b>{f.main || '-'}</b></div>
              <div><span>Backup model</span><b>{f.backup || 'Not set (AI_FALLBACK_MODEL)'}</b></div>
              <div><span>Answering now</span><b>{f.live || '-'}</b></div>
              {f.since && <div><span>{f.on ? 'Switched on' : 'Last change'}</span><b>{ago(f.since)}{f.by ? ` · ${f.by}` : ''}</b></div>}
            </div>
            {f.share.length > 0 && (
              <div className="hq-meters" style={{ marginTop: 12 }}>
                {f.share.map((m, i) => <div key={m.model}><span>{m.model}</span><b>{m.share}% · {m.replies}</b><i><b className={['a', 'c2', 'y'][i] ?? 'a'} style={{ width: `${m.share}%` }} /></i></div>)}
              </div>
            )}
            <div style={{ marginTop: 14 }}>
              {canSwitch
                ? <button type="button" className={`hq-btn sm${f.on ? '' : ' dark'}`} disabled={!f.on && !f.backup} onClick={() => setAsking(true)}>{f.on ? 'Back to the main model' : 'Switch to the backup model'}</button>
                : <span className="muted" style={{ fontSize: 12 }}>Only a Founder can switch it by hand.</span>}
            </div>
          </div>
        )}
      </Loaded>
      <div className="hq-foot">{d ? `Turns on by itself at ${d.threshold}% errors over ${d.windowMin} min and off after ${d.healthyMin} min healthy. ` : ''}Share is the last 24 hours.</div>
      {asking && d && <FallbackDialog on={!d.on} backup={d.backup} main={d.main} onClose={() => setAsking(false)} onDone={() => { setAsking(false); q.reload(); }} />}
    </section>
  );
}

function FallbackDialog({ on, backup, main, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const act = useAction();
  const submit = (e) => {
    e.preventDefault();
    act.run(async () => {
      await api('/ai-quality/fallback', { method: 'POST', body: { on, reason } });
      toast(on ? `AI replies now go to ${backup}` : `AI replies are back on ${main}`);
      onDone();
    });
  };
  return (
    <Dialog title={on ? 'Switch to the backup model?' : 'Go back to the main model?'} intro={on ? `Every shop's AI replies go to ${backup} within a few seconds. It may cost more per reply. Logged.` : `Every shop's AI replies go back to ${main}. Logged.`} onClose={onClose}>
      <form onSubmit={submit}>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        <label className="hq-field"><span>Why (saved in the audit log)</span><input className="hq-input" autoFocus required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. provider timing out since 14:10" /></label>
        <div className="row">
          <button type="button" className="hq-btn" onClick={onClose}>Cancel</button>
          <button className="hq-btn dark" disabled={act.busy || !reason.trim()}>{on ? 'Switch' : 'Go back'}</button>
        </div>
      </form>
    </Dialog>
  );
}

// AIQ-10
function Queue({ canRetry }) {
  const q = useApi('/ai-quality/queue');
  const act = useAction();
  const retry = (j) => act.run(async () => {
    await api(`/ai-quality/queue/${j.messageId}/retry`, { method: 'POST' });
    toast('Sent to the AI again');
    q.reload();
  });
  const d = q.data;
  const card = (label, x) => (
    <div><span>{label}</span><strong className={x.stuck ? 'bad' : 'good'}>{x.waiting + x.stuck}</strong><em>{x.stuck ? `${x.stuck} stuck · oldest ${x.oldestMin} min` : x.waiting ? `oldest ${x.oldestMin} min` : 'nothing waiting'}</em></div>
  );
  return (
    <section className="hq-card" style={{ marginTop: 20 }}>
      <div className="hq-card-head"><div className="t"><h2>Voice notes and photos waiting</h2><p>Customer voice notes and photos the AI hasn't answered yet, in shops with the AI on.</p></div>
        <button type="button" className="hq-btn sm" onClick={q.reload}>Refresh</button></div>
      <Loaded q={q} rows={3}>
        {(x) => (
          <>
            <div className="hq-card-body"><div className="hq-mini">{card('Voice notes', x.voice)}{card('Photo searches', x.photo)}</div></div>
            {act.error && <div className="hq-error" role="alert" style={{ margin: '0 20px 14px' }}>{act.error}</div>}
            {x.jobs.length > 0 && (
              <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(160px, 1.5fr) 110px 110px 120px 110px', '--min': '640px' }}>
                <div className="hq-tr th" role="row"><span>Shop</span><span>Type</span><span>Waiting</span><span>State</span><span /></div>
                {x.jobs.map((j) => (
                  <div className="hq-tr" role="row" key={j.messageId}>
                    <Link to={`/shops/${j.shopId}`}><strong>{j.shop || `Shop ${j.shopId}`}</strong></Link>
                    <span>{j.type === 'voice' ? 'Voice note' : 'Photo'}</span>
                    <span className="num">{j.ageMin} min</span>
                    <span><Pill tone={j.state === 'waiting' ? '' : 'red'}>{j.state === 'waiting' ? 'Waiting' : j.state === 'failed' ? 'Failed' : 'Stuck'}</Pill></span>
                    <span className="cell-actions">{canRetry && j.state !== 'waiting' && <button type="button" className="hq-btn sm" disabled={act.busy} onClick={() => retry(j)}>Retry</button>}</span>
                  </div>
                ))}
              </div></div>
            )}
          </>
        )}
      </Loaded>
      <div className="hq-foot">{d ? `Stuck after ${d.stuckMin} minutes. ` : ''}Retry (Founder, Support) asks the AI to answer that chat again; a failed voice note is transcribed again.</div>
    </section>
  );
}

function Body({ d, days, onOpen, canTemplate = false }) {
  const [reason, setReason] = useState(null);
  const [toTemplate, setToTemplate] = useState(null);
  const r = d.resolution;
  return (
    <>
      <div className="hq-grid-2">
        <section className="hq-card">
          <div className="hq-card-head"><div className="t"><h2>AI-only resolution by shop</h2><p>{r.resolved} of {r.chats} AI chats needed no person · shops with 5 chats or more</p></div></div>
          {r.worst.length === 0 ? <Empty title="Not enough AI chats yet" /> : (
            <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(150px, 1.6fr) 80px 80px', '--min': '360px' }}>
              <div className="hq-tr th" role="row"><span>Lowest first</span><span>Chats</span><span>AI only</span></div>
              {r.worst.map((s) => (
                <div className="hq-tr" role="row" key={s.id}>
                  <Link to={`/shops/${s.id}`}><strong>{s.name || `Shop ${s.id}`}</strong></Link>
                  <span className="num">{s.chats}</span>
                  <span className="num" style={{ color: s.rate < 50 ? 'var(--red)' : s.rate < 70 ? 'var(--orange)' : 'var(--green)', fontWeight: 700 }}>{pctText(s.rate)}</span>
                </div>
              ))}
            </div></div>
          )}
          <div className="hq-foot">A chat counts as AI only when no person replied and the AI didn't hand it over during the period.</div>
        </section>
        <section className="hq-card">
          <div className="hq-card-head"><div className="t"><h2>Why the AI handed over</h2><p>{d.handoffs.total} handoffs · click a reason for examples</p></div></div>
          <div className="hq-card-body hq-meters">
            {d.handoffs.buckets.length === 0 ? <p className="muted" style={{ fontSize: 13 }}>No handoffs in this period.</p> : d.handoffs.buckets.map((b) => (
              <button type="button" key={b.key} className="hq-meter-btn" onClick={() => setReason(b)} aria-label={`${b.label}: ${b.count} handoffs, show examples`}>
                <span>{b.label}</span><b>{b.count} · {b.share}%</b><i><b className={b.key === 'angry' ? 'y' : 'a'} style={{ width: `${b.share}%` }} /></i>
              </button>
            ))}
          </div>
        </section>
      </div>
      {reason && <HandoffExamples bucket={reason} days={days} onOpen={onOpen} onClose={() => setReason(null)} />}

      <section className="hq-card" style={{ marginTop: 20 }}>
        <div className="hq-card-head"><div className="t"><h2>Angry customers today</h2><p>{d.escalations.week} this week. Waiting longer than the shop's own reply target (Settings, Team, SLA in the seller app; {d.escalations.slaMin} minutes if not set) shows in red.</p></div></div>
        {d.escalations.today.length === 0 ? <Empty title="No angry customers today" /> : (
          <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(150px, 1.2fr) minmax(220px, 2.4fr) 130px 100px 90px', '--min': '820px' }}>
            <div className="hq-tr th" role="row"><span>Shop</span><span>Customer said</span><span>Status</span><span>When</span><span /></div>
            {d.escalations.today.map((e) => {
              const [tone, label] = ESC[e.status];
              return (
                <div className="hq-tr" role="row" key={e.id}>
                  <Link to={`/shops/${e.shopId}`}><strong>{e.shop || `Shop ${e.shopId}`}</strong></Link>
                  <span lang="bn" style={{ whiteSpace: 'normal' }}>{e.message || <span className="muted">(no text)</span>}</span>
                  <span><Pill tone={tone}>{label}</Pill></span>
                  <span className="muted" title={`Reply target ${e.targetMin} min`} style={{ color: e.late ? 'var(--red)' : undefined, fontWeight: e.late ? 700 : undefined }}>{ago(e.at)}</span>
                  <span className="cell-actions">{onOpen && <button type="button" className="hq-btn sm" onClick={() => onOpen(e.conversationId, 'Investigating an escalation')}>Open</button>}</span>
                </div>
              );
            })}
          </div></div>
        )}
      </section>

      <div className="hq-grid-2">
        <section className="hq-card">
          <div className="hq-card-head"><div className="t"><h2>Teach, rules and rollbacks</h2><p>Every shop, newest first. A rollback means a bad answer reached customers.</p></div></div>
          {d.teach.length === 0 ? <Empty title="No changes in this period" /> : (
            <ul className="hq-feed">
              {d.teach.map((t) => {
                const [tone, label] = TEACH[t.kind] ?? ['', t.kind];
                return (
                  <li key={t.id} className={t.kind === 'rollback' ? 'bad' : undefined}>
                    <Pill tone={tone}>{label}</Pill>
                    <span className="what"><Link to={`/shops/${t.shopId}`}><strong>{t.shop || `Shop ${t.shopId}`}</strong></Link>{t.summary ? ` · ${t.summary}` : ''}{t.version ? ` · v${t.version}` : ''}{t.byStaff ? ' · by HeyQuicky' : ''}</span>
                    <span className="muted">{ago(t.at)}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        <section className="hq-card">
          <div className="hq-card-head"><div className="t"><h2>Guardrail blocks</h2><p>Replies the AI was stopped from sending</p></div></div>
          <div className="hq-card-body">
            {d.guardrails.total === 0 ? <p className="muted" style={{ fontSize: 13 }}>No blocks in this period.</p> : (
              <>
                <div className="hq-kv">{d.guardrails.byType.map((g) => <div key={g.type}><span>{GUARD[g.type] ?? g.type}</span><b>{g.count}</b></div>)}</div>
                <h3 className="hq-sub">Top shops</h3>
                <div className="hq-kv">{d.guardrails.shops.map((s) => <div key={s.id}><span><Link to={`/shops/${s.id}`}>{s.name || `Shop ${s.id}`}</Link> <span className="muted">{s.types.map((t) => GUARD[t] ?? t).join(', ')}</span></span><b>{s.count}</b></div>)}</div>
                {d.guardrails.invented?.length > 0 && (
                  <>
                    <h3 className="hq-sub">Latest made-up figures held back</h3>
                    <ul className="hq-list">
                      {d.guardrails.invented.map((x) => (
                        <li key={`${x.conversationId}-${x.at}`}>
                          <span><Link to={`/shops/${x.shopId}`}>{x.name || `Shop ${x.shopId}`}</Link> · {GUARD[x.type] ?? x.type}{x.claim ? <> · <b lang="bn">{x.claim}</b></> : null}<span className="muted"> · {ago(x.at)}</span></span>
                          {onOpen && x.conversationId && <button type="button" className="hq-btn sm" onClick={() => onOpen(x.conversationId, 'Checking a made-up figure')}>Open</button>}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </>
            )}
          </div>
          <div className="hq-foot">Made-up price, discount and stock: the AI's reply stated a figure that isn't in the shop's catalog, delivery charges, coupons or the chat, so it waited as a draft for a person. A spike in one shop usually means its catalog or settings need fixing.</div>
        </section>
      </div>

      <section className="hq-card" style={{ marginTop: 20 }}>
        <div className="hq-card-head"><div className="t"><h2>Questions the AI couldn't answer, across shops</h2><p>Grouped by wording, phone numbers and names taken out. Use them to improve the business-type templates.</p></div></div>
        {d.unanswered.length === 0 ? <Empty title="No open questions" /> : (
          <div className="hq-scroll"><div className="hq-table" style={{ '--cols': `minmax(240px, 3fr) 80px 70px minmax(130px, 1.2fr) 110px${canTemplate ? ' 140px' : ''}`, '--min': canTemplate ? '860px' : '720px' }}>
            <div className="hq-tr th" role="row"><span>Question</span><span>Asked</span><span>Shops</span><span>Business type</span><span>Last asked</span>{canTemplate && <span />}</div>
            {d.unanswered.map((u) => (
              <div className="hq-tr" role="row" key={u.key}>
                <span lang="bn" style={{ whiteSpace: 'normal' }}>{u.question}</span>
                <span className="num">{u.count}</span>
                <span className="num">{u.shops}</span>
                <span className="muted" style={{ textTransform: 'capitalize' }}>{u.types.join(', ').replace(/_/g, ' ')}</span>
                <span className="muted">{ago(u.last)}</span>
                {canTemplate && <span><button type="button" className="hq-btn sm" onClick={() => setToTemplate(u)}>Add to template</button></span>}
              </div>
            ))}
          </div></div>
        )}
        <div className="hq-foot">{canTemplate ? "Add to template gives the answer to shops of that type that start after this; shops already set up don't change." : 'Only the Founder can add answers to the business-type templates.'} Never used to train a model.</div>
        {toTemplate && <AddToTemplate item={toTemplate} types={d.templateTypes} onClose={() => setToTemplate(null)} />}
      </section>
    </>
  );
}

// AIQ-05: one starter answer for a business type's template, from a question the AI couldn't answer.
function AddToTemplate({ item, types, onClose }) {
  const [type, setType] = useState(item.typeKeys?.length === 1 ? item.typeKeys[0] : '');
  const [question, setQuestion] = useState(item.question);
  const [answer, setAnswer] = useState('');
  const act = useAction();
  const save = (e) => {
    e.preventDefault();
    act.run(async () => {
      const r = await api(`/settings/templates/${type}/answers`, { method: 'POST', body: { q: question.trim(), a: answer.trim(), key: item.key } });
      toast(`Added to the ${r.label} template (${r.answers} starter answer${r.answers === 1 ? '' : 's'})`);
      onClose();
    });
  };
  return (
    <Dialog title="Add to template" intro="New shops of this type get the answer in their AI knowledge when they start. Shops already set up don't change. Write the answer as the shop would say it; the seller can edit it later." onClose={onClose}>
      <form onSubmit={save}>
        {act.error && <p className="hq-error" role="alert">{act.error}</p>}
        <label className="hq-field"><span>Business type</span>
          <select className="hq-select" required value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">Pick a type</option>
            {types.map((t) => <option key={t.key} value={t.key}>{t.label}{item.typeKeys?.includes(t.key) ? ' · asked here' : ''}</option>)}
          </select>
        </label>
        <label className="hq-field"><span>Question</span><input className="hq-input" lang="bn" required maxLength={200} value={question} onChange={(e) => setQuestion(e.target.value)} /></label>
        <label className="hq-field"><span>Answer</span><textarea className="hq-input" lang="bn" rows={4} required maxLength={1000} value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="e.g. Delivery inside Dhaka takes 1 to 2 days, outside Dhaka 3 to 5 days." /></label>
        <div className="row"><button type="button" className="hq-btn" onClick={onClose}>Cancel</button><button className="hq-btn dark" disabled={act.busy || !type || !question.trim() || !answer.trim()}>Add</button></div>
      </form>
    </Dialog>
  );
}

function HandoffExamples({ bucket, days, onOpen, onClose }) {
  const q = useApi(`/ai-quality/handoffs?days=${days}&reason=${bucket.key}`);
  return (
    <Dialog wide title={bucket.label} intro={`The latest handoffs for this reason. ${onOpen ? 'Opening a chat asks why and is logged.' : 'Only Founder and Support can open chats.'}`} onClose={onClose}>
      <Loaded q={q} rows={4}>
        {(d) => (d.handoffs.length === 0 ? <Empty title="No examples" /> : (
          <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(130px, 1fr) minmax(220px, 2.4fr) 100px 80px', '--min': '600px' }}>
            <div className="hq-tr th" role="row"><span>Shop</span><span>What the AI said</span><span>When</span><span /></div>
            {d.handoffs.map((h) => (
              <div className="hq-tr" role="row" key={h.id}>
                <strong>{h.shop || `Shop ${h.shopId}`}</strong>
                <span style={{ whiteSpace: 'normal' }}>{h.reason || '(no reason)'}{h.backToAi && <span className="sub">Back to the AI later</span>}</span>
                <span className="muted">{ago(h.at)}</span>
                <span className="cell-actions">{onOpen && <button type="button" className="hq-btn sm" onClick={() => { onClose(); onOpen(h.conversationId, 'Investigating a handoff'); }}>Open</button>}</span>
              </div>
            ))}
          </div></div>
        ))}
      </Loaded>
      <div className="row"><button type="button" className="hq-btn" onClick={onClose}>Close</button></div>
    </Dialog>
  );
}

// AIQ-12: ask why, then show the chat with the trace of each AI reply.
function Review({ conversationId, why, sample = null, onScored, onClose }) {
  const [reason, setReason] = useState(why || REASONS[0]);
  const [wrong, setWrong] = useState(sample?.score === 'wrong');
  const [note, setNote] = useState('');
  const [chat, setChat] = useState(null);
  const act = useAction();
  const submit = (e) => {
    e.preventDefault();
    act.run(async () => setChat(await api(`/ai-quality/conversations/${conversationId}/open`, { method: 'POST', body: { reason, note } })));
  };
  if (!chat) {
    return (
      <Dialog title="Open this conversation?" intro="You'll see the customer's messages and how the AI decided each reply. Why you opened it is saved in the access log and the audit log." onClose={onClose}>
        <form onSubmit={submit}>
          {act.error && <div className="hq-error" role="alert">{act.error}</div>}
          <label className="hq-field"><span>Why</span>
            <select className="hq-select" value={reason} onChange={(e) => setReason(e.target.value)}>{REASONS.map((r) => <option key={r}>{r}</option>)}</select>
          </label>
          <label className="hq-field"><span>Ticket or note (optional)</span><input className="hq-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. ticket #812" /></label>
          <div className="row">
            <button type="button" className="hq-btn" onClick={onClose}>Cancel</button>
            <button className="hq-btn dark" disabled={act.busy}>Open</button>
          </div>
        </form>
      </Dialog>
    );
  }
  const trace = new Map(chat.trace.map((t) => [t.id, t]));
  const unlinked = chat.trace.filter((t) => !chat.messages.some((m) => m.aiReplyId === t.id) && (t.outcome === 'failed' || t.outcome === 'blocked'));
  return (
    <Dialog wide title={`${chat.customer || 'Customer'} · ${chat.shop}`} intro={`${chat.brand && chat.brand !== chat.shop ? `${chat.brand} · ` : ''}${chat.handoff ? `Handed over: ${chat.handoff}` : 'With the AI'} · opened for "${reason}", logged`} onClose={onClose}>
      <div className="hq-chat">
        {chat.messages.map((m) => {
          const t = m.aiReplyId ? trace.get(m.aiReplyId) : null;
          return (
            <div key={m.id} className={`msg ${m.dir} ${m.who}`}>
              <div className="bubble" lang="bn">
                {m.text || m.media.map((a) => (a.transcript ? `Voice: ${a.transcript}` : a.type === 'image' ? '[photo]' : `[${a.type}]`)).join(' ') || '(empty)'}
                <span className="meta">{m.who === 'ai' ? 'AI' : m.who === 'team' ? 'Team' : m.who === 'saved' ? 'Saved reply' : m.who === 'automation' ? 'Automation' : 'Customer'} · {when(m.at)}</span>
              </div>
              {t && <Trace key={`${t.id}-${wrong}`} t={t} open={wrong} />}
            </div>
          );
        })}
        {unlinked.length > 0 && <h3 className="hq-sub">AI attempts that didn't send</h3>}
        {unlinked.map((t) => <Trace key={t.id} t={t} open />)}
      </div>
      {sample && <ScoreBox sample={sample} onScored={onScored} onWrong={setWrong} />}
      <div className="row"><button type="button" className="hq-btn" onClick={onClose}>Close</button></div>
    </Dialog>
  );
}

function Trace({ t, open = false }) {
  const step = (s) => (typeof s === 'string' ? s : s?.text ?? s?.label ?? JSON.stringify(s));
  return (
    <details className="hq-trace" open={open}>
      <summary>Why did the AI say this? · {t.model || 'model'}{t.version ? ` · v${t.version}` : ''} · {ms(t.tookMs)}{t.cost ? ` · ৳${Number(t.cost).toFixed(3)}` : ''}{t.guardrail ? ` · blocked: ${GUARD[t.guardrail] ?? t.guardrail}` : ''}</summary>
      {t.steps.length > 0 && <><b>Steps</b><ol>{t.steps.map((s, i) => <li key={i}>{step(s)}</li>)}</ol></>}
      {t.sources.length > 0 && <><b>Shop data used</b><ul>{t.sources.map((s, i) => <li key={i}>{s.type ? `${s.type}: ` : ''}{s.label ?? step(s)}{s.note ? ` (${s.note})` : ''}</li>)}</ul></>}
      <p className="muted">Outcome {t.outcome || '-'} · tokens in {t.tokens.input ?? 0}, cached {t.tokens.cached ?? 0}, out {t.tokens.output ?? 0}{t.language ? ` · ${t.language}` : ''}{t.error ? ` · error: ${t.error}` : ''}</p>
    </details>
  );
}

// AIQ-07 and AIQ-08: self-test pass rate and the language mix.
const LANG_TONE = { bn: 'var(--accent)', banglish: '#5B8DEF', en: '#7BC67E', other: 'var(--border)' };

function Extras({ days }) {
  const q = useApi(`/ai-quality/extras?days=${days}`);
  return (
    <Loaded q={q} rows={6}>
      {(d) => (
        <div className="hq-grid-2" style={{ marginTop: 20 }}>
          <SelfTest s={d.selftest} />
          <Languages l={d.languages} days={d.days} />
        </div>
      )}
    </Loaded>
  );
}

function SelfTest({ s }) {
  const [open, setOpen] = useState(null);
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t"><h2>Weekly self-test</h2><p>Each shop's AI is asked everything it was taught. {s.testedThisWeek} shops tested this week{s.average != null ? `, ${s.average}% passed on average` : ''}; {s.dropped} got worse than last time.</p></div></div>
      {s.below.length === 0 ? <Empty title={`Every shop is at ${s.bar}% or more`} /> : (
        <div>
          <p className="muted" style={{ margin: '0 20px 8px', fontSize: 12.5 }}>Below {s.bar}%, worst first</p>
          {s.below.slice(0, 12).map((x) => (
            <div key={x.id}>
              <div className="hq-list-row">
                <div className="t"><Link to={`/shops/${x.id}`}><strong>{x.name || `Shop ${x.id}`}</strong></Link><span className="sub">{x.passed} of {x.tested} answers right · {ago(x.at)}</span></div>
                <Pill tone={x.score < 50 ? 'red' : 'yellow'}>{x.score}%</Pill>
                <span className="muted" style={{ fontSize: 12.5, minWidth: 90, textAlign: 'right' }}>{x.change == null ? 'first test' : `${x.change > 0 ? '+' : ''}${x.change} pts`}</span>
                {x.failed.length > 0 && <button type="button" className="hq-btn sm" aria-expanded={open === x.id} onClick={() => setOpen(open === x.id ? null : x.id)}>{open === x.id ? 'Hide' : 'What failed'}</button>}
              </div>
              {open === x.id && (
                <ul className="hq-timeline" style={{ margin: '0 20px 14px' }}>
                  {x.failed.map((f, i) => <li key={i}><span><strong className="bn" lang="bn">{f.question}</strong>{f.newlyBroken && <> <Pill tone="red">Newly broken</Pill></>}<span className="sub bn" lang="bn">Should say: {f.expected}</span>{f.note && <span className="sub">{f.note}</span>}</span></li>)}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function Languages({ l, days }) {
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t"><h2>Language mix</h2><p>{l.total.toLocaleString('en-IN')} AI replies in {l.chats.toLocaleString('en-IN')} chats, last {days} days, by the customer's language</p></div></div>
      {l.total === 0 ? <Empty title="No AI replies yet" /> : (
        <div className="hq-card-body">
          <div className="hq-langbar" role="img" aria-label={l.languages.map((x) => `${x.label} ${x.share}%`).join(', ')}>
            {l.languages.filter((x) => x.share).map((x) => <span key={x.key} style={{ width: `${x.share}%`, background: LANG_TONE[x.key] }} title={`${x.label} ${x.share}%`} />)}
          </div>
          <div className="hq-table hq-table-flat" style={{ '--cols': 'minmax(110px, 1.4fr) 64px 64px 88px', '--min': '0px', marginTop: 12 }}>
            <div className="hq-tr th" role="row"><span>Language</span><span>Share</span><span>Chats</span><span>Handed over</span></div>
            {l.languages.map((x) => (
              <div className="hq-tr" role="row" key={x.key}>
                <span><i className="hq-dot" style={{ background: LANG_TONE[x.key] }} /> {x.label}</span>
                <span className="num">{pctText(x.share)}</span>
                <span className="num">{x.chats.toLocaleString('en-IN')}</span>
                <span className="num">{pctText(x.handoffRate)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

// AIQ-13: this week's 20 random AI conversations for staff to score, and % Good by week.
const SCORE = { good: ['green', 'Good'], okay: ['yellow', 'Okay'], wrong: ['red', 'Wrong'] };

function WeeklyReview({ canScore, onOpen, refresh }) {
  const q = useApi(`/ai-quality/reviews?r=${refresh}`);
  return (
    <section className="hq-card" style={{ marginTop: 20 }}>
      <Loaded q={q} rows={6}>
        {(d) => {
          const scored = d.sample.filter((x) => x.score).length;
          const last = d.history.filter((h) => h.goodPct != null);
          return (
            <>
              <div className="hq-card-head"><div className="t"><h2>Weekly review</h2><p>{d.sample.length} random AI chats picked on Monday {d.week} from shops that allow review. {scored} of {d.sample.length} scored. Open one, read it, then score it.</p></div></div>
              {last.length > 0 && (
                <div className="hq-weeks" aria-label="% Good by week">
                  {last.map((h) => <div key={h.week} title={`${h.week}: ${h.good} good, ${h.okay} okay, ${h.wrong} wrong of ${h.scored} scored`}><i style={{ height: `${Math.max(4, h.goodPct)}%` }} /><span>{h.goodPct}%</span><small>{h.week.slice(5)}</small></div>)}
                </div>
              )}
              {d.sample.length === 0 ? <Empty title="No AI chats to sample this week">Shops that turned off chat review are left out.</Empty> : (
                <div className="hq-table" style={{ '--cols': '40px minmax(180px, 2fr) 90px minmax(160px, 1.5fr) 120px' }}>
                  <div className="hq-tr th" role="row"><span>#</span><span>Shop</span><span>AI replies</span><span>Score</span><span /></div>
                  {d.sample.map((x, i) => (
                    <div className="hq-tr" role="row" key={x.id}>
                      <span className="muted">{i + 1}</span>
                      <span><Link to={`/shops/${x.shopId}`}>{x.shop || `Shop ${x.shopId}`}</Link></span>
                      <span className="num">{x.aiReplies}</span>
                      <span>{x.score ? <><Pill tone={SCORE[x.score][0]}>{SCORE[x.score][1]}</Pill> <span className="muted" style={{ fontSize: 12 }}>{x.scoredBy}</span>{x.note && <span className="sub">{x.note}</span>}</> : <span className="muted">Not scored</span>}</span>
                      <span>{canScore && <button type="button" className="hq-btn sm" onClick={() => onOpen(x.conversationId, 'Weekly review', x)}>{x.score ? 'Open again' : 'Open and score'}</button>}</span>
                    </div>
                  ))}
                </div>
              )}
            </>
          );
        }}
      </Loaded>
    </section>
  );
}

function ScoreBox({ sample, onScored, onWrong }) {
  const [score, setScore] = useState(sample.score);
  const [note, setNote] = useState(sample.note ?? '');
  const act = useAction();
  const pick = (k) => { setScore(k); onWrong(k === 'wrong'); };
  const save = () => act.run(async () => {
    await api(`/ai-quality/reviews/${sample.id}`, { method: 'POST', body: { score, note } });
    toast(`Scored ${SCORE[score][1].toLowerCase()}`);
    onScored();
  });
  return (
    <div className="hq-scorebox">
      <h3 className="hq-sub" style={{ marginTop: 0 }}>How did the AI do?</h3>
      {act.error && <div className="hq-error" role="alert">{act.error}</div>}
      <div className="hq-seg three" role="radiogroup" aria-label="Score">
        {Object.entries(SCORE).map(([k, [, t]]) => <button key={k} type="button" role="radio" aria-checked={score === k} onClick={() => pick(k)}>{t}</button>)}
      </div>
      {score && <label className="hq-field"><span>{score === 'wrong' ? 'What was wrong (the AI\'s reasons are opened above)' : 'Note (optional)'}</span><textarea className="hq-textarea" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></label>}
      <button type="button" className="hq-btn dark" disabled={act.busy || !score || (score === 'wrong' && !note.trim())} onClick={save}>Save score</button>
    </div>
  );
}
