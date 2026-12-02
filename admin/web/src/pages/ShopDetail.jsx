import { useState } from 'react';
import { api } from '../api.js';
import { ago, initials, taka, when } from '../format.js';
import { Link } from '../router.jsx';
import { Dialog, Empty, Loaded, Pill, toast, useAction, useApi } from '../ui.jsx';
import { Channels, PLAN, STATUS_LABEL, STATUS_TONE, healthTone } from './Shops.jsx';

const TABS = [
  ['overview', 'Overview'], ['channels', 'Channels'], ['billing', 'Billing'], ['ai', 'AI'],
  ['orders', 'Orders', 'Coming in a later phase'], ['team', 'Team'], ['support', 'Support', 'Coming in a later phase'], ['log', 'Admin log'],
];
const GRANT_REASONS = ['Compensation for downtime', 'Goodwill', 'Trial extension', 'Promotion', 'Correction'];
const CREDIT_LIMIT = 1000;
const PLATFORM = { messenger: 'Facebook', instagram: 'Instagram', whatsapp: 'WhatsApp', web: 'Website' };
const day = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', year: 'numeric' }) : '');
const changed = () => window.dispatchEvent(new Event('admin:changed'));
const can = (me, key) => me.permissions[key] === true || me.permissions[key] === 'limit';

function pausedNow(state) {
  const now = Date.now();
  const ai = state?.ai_paused_until && new Date(state.ai_paused_until) > now;
  const br = state?.broadcasts_paused_until && new Date(state.broadcasts_paused_until) > now;
  return ai || br ? { ai, br, until: [state.ai_paused_until, state.broadcasts_paused_until].filter((x) => x && new Date(x) > now).sort()[0] } : null;
}

// SHP-03 to SHP-14: one shop, with the actions staff can take on it.
export default function ShopDetail({ id, me }) {
  const q = useApi(`/shops/${id}`);
  const [tab, setTab] = useState('overview');
  const [dialog, setDialog] = useState(null);
  const done = () => { setDialog(null); q.reload(); changed(); };
  return (
    <Loaded q={q} rows={8}>
      {(d) => {
        const s = d.shop;
        const broken = s.channels.filter((c) => c.broken);
        const paused = pausedNow(s.adminState);
        const suspended = Boolean(s.adminState?.suspended_at);
        return (
          <>
            <Link to="/shops" className="hq-back">← Shops</Link>
            <div className="hq-head">
              <span className="hq-avatar hq-avatar-lg">{initials(s.name)}</span>
              <div className="t">
                <h1 className="hq-shop-name">{s.name}
                  <Pill tone={STATUS_TONE[s.status]}>{STATUS_LABEL[s.status]}</Pill>
                  <Pill tone={healthTone(d.health.score)}>Health {d.health.score}</Pill>
                  {broken.map((c, i) => <Pill key={i} tone="red">{PLATFORM[c.platform] ?? c.platform} broken</Pill>)}
                </h1>
                <p>{[s.category || 'No category', s.city === 'unknown' ? null : s.city, `${PLAN(s.plan)} plan`, `since ${day(s.createdAt)}`, s.brands > 1 ? `${s.brands} brands` : null, `shop ID ${s.id}`].filter(Boolean).join(' · ')}</p>
              </div>
              <div className="actions">
                {me.permissions.impersonate === true && <button type="button" className="hq-btn" onClick={() => setDialog('view')}>View as shop</button>}
                {can(me, 'credit') && <button type="button" className="hq-btn" onClick={() => setDialog('credit')}>Grant credit</button>}
                {can(me, 'pause') && (paused
                  ? <button type="button" className="hq-btn" onClick={() => setDialog('resume')}>Resume</button>
                  : <button type="button" className="hq-btn" disabled={suspended} onClick={() => setDialog('pause')}>Pause AI</button>)}
                {me.permissions.suspend === true && (suspended
                  ? <button type="button" className="hq-btn" onClick={() => setDialog('unsuspend')}>Make active</button>
                  : <button type="button" className="hq-btn danger" onClick={() => setDialog('suspend')}>Suspend...</button>)}
              </div>
            </div>
            {suspended && <div className="hq-banner red" role="status">Suspended {when(s.adminState.suspended_at)}: {s.adminState.suspend_reason}. The AI and broadcasts are off and the shop sees a red banner.</div>}
            {!suspended && paused && <div className="hq-banner" role="status">{paused.ai && paused.br ? 'AI and broadcasts' : paused.ai ? 'AI' : 'Broadcasts'} paused {new Date(paused.until).getUTCFullYear() >= 9999 ? 'until resumed' : `until ${when(paused.until)}`}: {s.adminState.pause_reason}</div>}
            <div className="hq-tabs" role="tablist">
              {TABS.map(([key, label, off]) => (
                <button key={key} type="button" role="tab" aria-selected={tab === key} disabled={Boolean(off)} title={off} onClick={() => setTab(key)}>{label}</button>
              ))}
            </div>
            {tab === 'overview' && <Overview d={d} me={me} onNote={q.reload} />}
            {tab === 'channels' && <ChannelsTab id={id} me={me} />}
            {tab === 'billing' && <BillingTab id={id} me={me} onGrant={() => setDialog('credit')} />}
            {tab === 'ai' && <AiTab id={id} />}
            {tab === 'team' && <TeamTab id={id} />}
            {tab === 'log' && <LogTab id={id} />}
            {dialog === 'credit' && <CreditDialog shop={s} me={me} onClose={() => setDialog(null)} onDone={done} />}
            {dialog === 'view' && <ViewAsDialog shop={s} me={me} onClose={() => setDialog(null)} />}
            {dialog === 'pause' && <PauseDialog shop={s} onClose={() => setDialog(null)} onDone={done} />}
            {['resume', 'suspend', 'unsuspend'].includes(dialog) && <StateDialog kind={dialog} shop={s} onClose={() => setDialog(null)} onDone={done} />}
          </>
        );
      }}
    </Loaded>
  );
}

function Tile({ label, value, sub, tone }) {
  return (
    <div className="hq-tile">
      <span>{label}</span>
      <strong className="num">{value}</strong>
      {sub && <em className={tone}>{sub}</em>}
    </div>
  );
}
const signed = (n, unit = '%') => (n == null ? null : `${n > 0 ? '+' : ''}${n}${unit}`);
const toneOf = (n) => (n == null || n === 0 ? '' : n > 0 ? 'up' : 'down');

function Overview({ d, me, onNote }) {
  const k = d.kpis;
  return (
    <>
      <div className="hq-tiles">
        <Tile label="Conversations · 30d" value={k.conversations.toLocaleString('en-IN')} sub={signed(k.conversationsChange) ?? 'No data before'} tone={toneOf(k.conversationsChange)} />
        <Tile label="Closed by AI alone" value={`${k.closedByAi}%`} sub={signed(k.closedByAiChange, ' pts')} tone={toneOf(k.closedByAiChange)} />
        <Tile label="Orders · 30d" value={k.orders} sub={`${k.ordersByAi} by AI`} />
        <Tile label="GMV · 30d" value={taka(k.gmv)} sub={signed(k.gmvChange)} tone={toneOf(k.gmvChange)} />
        <Tile label="AI + Meta cost" value={taka(k.cost)} sub={k.costPerOrder == null ? 'No orders' : `${taka(k.costPerOrder)} per order`} />
        <Tile label="Margin · 30d" value={k.margin == null ? '-' : `${k.margin}%`} sub={k.margin == null ? 'No AI charges' : k.margin < 50 ? 'below 50% target' : 'on target'} tone={k.margin != null && k.margin < 50 ? 'down' : ''} />
      </div>
      <div className="hq-grid-2">
        <section className="hq-card">
          <div className="hq-card-head"><div className="t">
            <h2>Health score · {d.health.score} of 100</h2>
            <p>Worked out when you open the page</p>
          </div></div>
          <div className="hq-parts">
            {d.health.parts.map((p) => (
              <div key={p.key} className="hq-part">
                <div className="l"><strong>{p.label}</strong><span>{p.detail}</span></div>
                <i className={healthTone((p.points / p.max) * 100)}><b style={{ width: `${(p.points / p.max) * 100}%` }} /></i>
                <span className="num">{p.points}/{p.max}</span>
              </div>
            ))}
          </div>
        </section>
        <div className="hq-stack">
          <section className="hq-card">
            <div className="hq-card-head"><div className="t"><h2>Brands under this account · {d.brands.length}</h2></div></div>
            {d.brands.map((b) => (
              <div key={b.id} className="hq-list-row">
                <span className="hq-avatar n">{initials(b.name)}</span>
                <div className="t"><strong>{b.name}</strong><span className="sub">{b.channels} channel{b.channels === 1 ? '' : 's'} · since {day(b.createdAt)}</span></div>
                {b.broken && <Pill tone="red">Channel broken</Pill>}
              </div>
            ))}
            <div className="hq-foot">Credit and plan are shared across brands.</div>
          </section>
          <section className="hq-card">
            <div className="hq-card-head"><div className="t"><h2>Owner</h2></div></div>
            {d.owner ? (
              <div className="hq-list-row">
                <span className="hq-avatar y">{initials(d.owner.name)}</span>
                <div className="t">
                  <strong>{d.owner.name}</strong>
                  <span className="sub">{[d.owner.phone, d.owner.email].filter(Boolean).join(' · ')}</span>
                  <span className="sub">{d.owner.lastLogin ? `Last login ${ago(d.owner.lastLogin)}` : 'No login yet'}{d.owner.device ? ` · ${d.owner.device}` : ''}{d.owner.city ? ` · ${d.owner.city}` : ''}</span>
                </div>
                {d.owner.phone && (
                  <span className="cell-actions">
                    <a className="hq-btn sm" href={`tel:${d.owner.phone}`}>Call</a>
                    <a className="hq-btn sm" href={`https://wa.me/${d.owner.phone.replace(/\D/g, '')}`} target="_blank" rel="noreferrer">WhatsApp</a>
                  </span>
                )}
              </div>
            ) : <Empty title="No owner account" />}
          </section>
          <Notes shopId={d.shop.id} notes={d.notes} canWrite={me.permissions.view === true} onAdded={onNote} />
        </div>
      </div>
    </>
  );
}

function Notes({ shopId, notes, canWrite, onAdded }) {
  const [text, setText] = useState('');
  const act = useAction();
  const add = (e) => {
    e.preventDefault();
    act.run(async () => {
      await api(`/shops/${shopId}/notes`, { method: 'POST', body: { text } });
      setText('');
      onAdded();
    });
  };
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t"><h2>Staff notes</h2><p>Only HeyQuicky staff see these</p></div></div>
      <div className="hq-card-body hq-notes">
        {notes.length === 0 && <p className="muted" style={{ fontSize: 13 }}>No notes yet.</p>}
        {notes.map((n) => <div key={n.id} className="hq-sticky">{n.text}<span> · {n.by}, {when(n.at)}</span></div>)}
        {canWrite && (
          <form onSubmit={add}>
            {act.error && <div className="hq-error" role="alert">{act.error}</div>}
            <textarea className="hq-textarea" rows={2} placeholder="Add note (staff only)" aria-label="Add note" value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} />
            <button className="hq-btn sm dark" disabled={act.busy || !text.trim()} style={{ marginTop: 8 }}>Save note</button>
          </form>
        )}
      </div>
    </section>
  );
}

function ChannelsTab({ id, me }) {
  const q = useApi(`/shops/${id}/channels`);
  const act = useAction();
  // CH-11: ask the owner to reconnect what broke (once a day per shop).
  const nudge = () => act.run(async () => {
    await api(`/shops/${id}/notify`, { method: 'POST' });
    toast('The owner was asked to reconnect');
  });
  return (
    <Loaded q={q}>
      {(d) => (
        <>
          <section className="hq-card">
            <div className="hq-card-head"><div className="t"><h2>Pages and numbers</h2><p>Across every brand of this shop</p></div>
              {me?.permissions?.pause === true && d.channels.some((c) => c.broken) && <button type="button" className="hq-btn sm dark" disabled={act.busy} onClick={nudge}>Notify shop to reconnect</button>}</div>
            {act.error && <div className="hq-card-body"><p className="hq-error" role="alert" style={{ marginBottom: 0 }}>{act.error}</p></div>}
            {d.channels.length === 0 ? <Empty title="Nothing connected">The shop hasn't connected a page or number yet.</Empty> : (
              <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(200px, 2fr) 110px 110px 90px 140px', '--min': '700px' }}>
                <div className="hq-tr th" role="row"><span>Channel</span><span>Type</span><span>State</span><span>AI</span><span>Connected</span></div>
                {d.channels.map((c) => (
                  <div className="hq-tr" role="row" key={c.id}>
                    <span><strong>{c.name}</strong><span className="sub mono">{c.externalId}</span></span>
                    <span>{PLATFORM[c.platform] ?? c.platform}</span>
                    <span><Pill tone={c.broken ? 'red' : 'green'}>{c.broken ? 'Broken' : 'Working'}</Pill></span>
                    <span>{c.aiOn ? 'On' : 'Off'}</span>
                    <span className="muted">{day(c.connectedAt)}</span>
                  </div>
                ))}
              </div></div>
            )}
          </section>
          <section className="hq-card">
            <div className="hq-card-head"><div className="t"><h2>Connection events</h2><p>The latest 50: tokens, webhooks and reconnects</p></div></div>
            {d.events.length === 0 ? <Empty title="No events yet" /> : d.events.map((e) => (
              <div key={e.id} className="hq-list-row">
                <Pill tone={e.status === 'ok' || e.status === 'connected' ? 'green' : e.status === 'error' || e.status === 'broken' ? 'red' : ''}>{e.status || e.kind}</Pill>
                <div className="t"><strong>{e.event || e.kind}</strong><span className="sub">{[e.externalId, e.errorCode, e.error].filter(Boolean).join(' · ')}</span></div>
                <span className="muted" style={{ fontSize: 12 }}>{when(e.at)}</span>
              </div>
            ))}
          </section>
        </>
      )}
    </Loaded>
  );
}

const LEDGER_LABEL = { ai_reply: 'AI replies', top_up: 'Top-up', trial: 'Trial credit', grant: 'Grant', adjust: 'Removed by staff', refund: 'Refund', plan: 'Plan' };

function BillingTab({ id, me, onGrant }) {
  const q = useApi(`/shops/${id}/billing`);
  return (
    <Loaded q={q}>
      {(d) => (
        <>
          <div className="hq-grid-2">
            <section className="hq-card">
              <div className="hq-card-head"><div className="t"><h2>Credit balance</h2><p>{d.credit.daysLeft == null ? 'No AI use in the last 7 days' : `≈ ${d.credit.daysLeft} days at current use`}</p></div>
                {can(me, 'credit') && <button type="button" className="hq-btn sm" onClick={onGrant}>Grant credit</button>}</div>
              <div className="hq-card-body"><strong className="num hq-big">{taka(d.credit.balance)}</strong><p className="muted" style={{ fontSize: 13 }}>About {taka(d.credit.perMonth)} a month at the last 7 days' rate</p></div>
              {d.pendingGrants.length > 0 && <div className="hq-foot">{d.pendingGrants.map((g) => `${taka(g.amount)} (${g.reason})`).join(', ')} waiting for a second approval in Billing.</div>}
            </section>
            <section className="hq-card">
              <div className="hq-card-head"><div className="t"><h2>Plan</h2><p>{d.plan.period === 'yearly' ? 'Paid yearly' : 'Paid monthly'}</p></div></div>
              <div className="hq-card-body">
                <strong className="num hq-big">{PLAN(d.plan.plan)}</strong>
                <p className="muted" style={{ fontSize: 13 }}>{d.plan.renewsAt ? `Renews ${day(d.plan.renewsAt)}` : 'No renewal date'}{d.plan.request ? ` · asked to move to ${PLAN(d.plan.request.plan)}` : ''}</p>
              </div>
            </section>
          </div>
          <section className="hq-card" style={{ marginTop: 20 }}>
            <div className="hq-card-head"><div className="t"><h2>Credit ledger</h2><p>The latest 100 entries</p></div></div>
            {d.ledger.length === 0 ? <Empty title="No entries yet" /> : (
              <div className="hq-scroll"><div className="hq-table" style={{ '--cols': '140px minmax(180px, 2fr) 110px 110px', '--min': '620px' }}>
                <div className="hq-tr th" role="row"><span>When</span><span>What</span><span>Amount</span><span>Balance</span></div>
                {d.ledger.map((e) => (
                  <div className="hq-tr" role="row" key={e.id}>
                    <span className="muted">{when(e.at)}</span>
                    <span><strong>{LEDGER_LABEL[e.type] ?? e.type}</strong>{(e.note || e.reason || e.ref) && <span className="sub">{e.note || e.reason || e.ref}</span>}</span>
                    <span className="num" style={{ color: e.amount < 0 ? 'var(--red)' : 'var(--green)' }}>{e.amount < 0 ? '-' : '+'}{taka(Math.abs(e.amount))}</span>
                    <span className="num">{e.balance == null ? '' : taka(e.balance)}</span>
                  </div>
                ))}
              </div></div>
            )}
          </section>
          <section className="hq-card">
            <div className="hq-card-head"><div className="t"><h2>Payments</h2><p>Top-ups and plan payments</p></div></div>
            {d.payments.length === 0 ? <Empty title="No payments yet" /> : d.payments.map((p) => (
              <div key={p.id} className="hq-list-row">
                <Pill tone={p.status === 'paid' ? 'green' : p.status === 'failed' ? 'red' : 'yellow'}>{p.status}</Pill>
                <div className="t"><strong className="num">{taka(p.amount)}</strong><span className="sub">{[p.gateway, p.purpose, p.trxId, p.reason].filter(Boolean).join(' · ')}</span></div>
                <span className="muted" style={{ fontSize: 12 }}>{when(p.at)}</span>
              </div>
            ))}
          </section>
        </>
      )}
    </Loaded>
  );
}

function AiTab({ id }) {
  const q = useApi(`/shops/${id}/ai`);
  return (
    <Loaded q={q}>
      {(d) => {
        const o = d.outcomes;
        const margin = d.charged > 0 ? Math.round(((d.charged - d.cost) / d.charged) * 100) : null;
        return (
          <>
            <div className="hq-tiles">
              <Tile label="AI mode" value={d.mode === 'auto' ? 'On' : d.mode === 'practice' ? 'Practice' : 'Off'} sub={`Version ${d.version}`} />
              <Tile label="Replies · 30d" value={d.total.toLocaleString('en-IN')} />
              <Tile label="Handed to a person" value={o.handed_off ?? 0} />
              <Tile label="Failed or blocked" value={(o.failed ?? 0) + (o.blocked ?? 0)} tone={(o.failed ?? 0) + (o.blocked ?? 0) > 0 ? 'down' : ''} sub={(o.failed ?? 0) + (o.blocked ?? 0) > 0 ? 'See below' : null} />
              <Tile label="AI cost · 30d" value={taka(d.cost)} sub={`${taka(d.charged)} charged`} />
              <Tile label="AI margin" value={margin == null ? '-' : `${margin}%`} tone={margin != null && margin < 50 ? 'down' : ''} sub={margin != null && margin < 50 ? 'below 50% target' : null} />
            </div>
            <div className="hq-grid-2">
              <section className="hq-card">
                <div className="hq-card-head"><div className="t"><h2>Questions the AI couldn't answer</h2><p>Open, most asked first</p></div></div>
                {d.unanswered.length === 0 ? <Empty title="None open" /> : d.unanswered.map((u) => (
                  <div key={u.id} className="hq-list-row"><div className="t"><strong>{u.question}</strong><span className="sub">Asked {u.count} time{u.count === 1 ? '' : 's'} · last {when(u.at)}</span></div></div>
                ))}
              </section>
              <div className="hq-stack">
                <section className="hq-card">
                  <div className="hq-card-head"><div className="t"><h2>Recent problems</h2></div></div>
                  {d.problems.length === 0 ? <Empty title="No failed or blocked replies" /> : d.problems.map((p) => (
                    <div key={p.id} className="hq-list-row"><Pill tone="red">{p.outcome}</Pill><div className="t"><strong>{p.error || 'No detail'}</strong><span className="sub">{[p.provider, when(p.at)].filter(Boolean).join(' · ')}</span></div></div>
                  ))}
                </section>
                <section className="hq-card">
                  <div className="hq-card-head"><div className="t"><h2>AI versions</h2></div></div>
                  {d.versions.length === 0 ? <Empty title="No versions yet" /> : d.versions.map((v) => (
                    <div key={v.number} className="hq-list-row"><span className="hq-pill">v{v.number}</span><div className="t"><strong>{v.summary || 'No summary'}</strong><span className="sub">{[v.by, v.source, when(v.at)].filter(Boolean).join(' · ')}</span></div></div>
                  ))}
                </section>
              </div>
            </div>
          </>
        );
      }}
    </Loaded>
  );
}

function TeamTab({ id }) {
  const q = useApi(`/shops/${id}/team`);
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t"><h2>Team</h2><p>Everyone with a login, and where they're signed in</p></div></div>
      <Loaded q={q}>
        {(d) => (d.team.length === 0 ? <Empty title="No team members" /> : d.team.map((u) => (
          <div key={u.id} className="hq-list-row">
            <span className={`hq-avatar ${u.online ? 'g' : 'n'}`}>{initials(u.name)}</span>
            <div className="t">
              <strong>{u.name}</strong> <span className="hq-pill" style={{ textTransform: 'capitalize' }}>{u.role}</span> {!u.active && <Pill tone="red">Removed</Pill>}
              <span className="sub">{[u.phone, u.email].filter(Boolean).join(' · ')}</span>
              <span className="sub">{u.sessions.length ? u.sessions.map((x) => [x.device, x.location, ago(x.lastSeen)].filter(Boolean).join(', ')).join(' · ') : 'Not signed in anywhere'}</span>
            </div>
            <span className="muted" style={{ fontSize: 12 }}>{u.online ? 'Online' : u.lastSeen ? `Seen ${ago(u.lastSeen)}` : ''}</span>
          </div>
        )))}
      </Loaded>
    </section>
  );
}

function LogTab({ id }) {
  const q = useApi(`/shops/${id}/log`);
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t"><h2>Admin log</h2><p>Every staff action on this shop</p></div></div>
      <Loaded q={q}>
        {(d) => (d.actions.length === 0 ? <Empty title="No staff actions yet" /> : d.actions.map((a) => (
          <div key={a.id} className="hq-list-row">
            <div className="t"><strong>{a.staff}</strong> <span className="muted">{a.action.replace(/_/g, ' ')}</span><span className="sub">{a.summary}{a.reason ? ` · ${a.reason}` : ''}</span></div>
            <span className="muted" style={{ fontSize: 12, textAlign: 'right' }}>{when(a.at)}<span className="sub mono">{a.ip}</span></span>
          </div>
        )))}
      </Loaded>
    </section>
  );
}

function CreditDialog({ shop, me, onClose, onDone }) {
  const [mode, setMode] = useState('add');
  const [amount, setAmount] = useState('300');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const act = useAction();
  const n = Math.round(Number(amount) * 100) / 100 || 0;
  const after = mode === 'add' ? shop.credit + n : shop.credit - n;
  const needsSecond = mode === 'add' && me.permissions.credit === 'limit' && n > CREDIT_LIMIT;
  const submit = (e) => {
    e.preventDefault();
    act.run(async () => {
      const r = await api(`/shops/${shop.id}/credit`, { method: 'POST', body: { mode, amount: n, reason, note } });
      toast(r.status === 'pending' ? 'Sent for a second approval' : `${mode === 'add' ? 'Added' : 'Removed'} ${taka(n)}. New balance ${taka(r.balance)}`);
      onDone();
    });
  };
  return (
    <Dialog title={`Grant credit to ${shop.name}`} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="hq-seg" role="radiogroup" aria-label="Add or remove">
          <button type="button" role="radio" aria-checked={mode === 'add'} onClick={() => setMode('add')}>Add credit</button>
          <button type="button" role="radio" aria-checked={mode === 'remove'} onClick={() => setMode('remove')}>Remove credit</button>
        </div>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        <label className="hq-field"><span>Amount (৳)</span><input className="hq-input" type="number" min="1" max="100000" step="0.01" required value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
        <label className="hq-field"><span>Reason (required)</span>
          <select className="hq-select" required value={reason} onChange={(e) => setReason(e.target.value)}>
            <option value="" disabled>Choose a reason</option>
            {GRANT_REASONS.map((r) => <option key={r}>{r}</option>)}
          </select>
        </label>
        <label className="hq-field"><span>Note</span><input className="hq-input" maxLength={300} placeholder="Optional, saved in the audit log" value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <p className={after < 0 ? 'hq-error' : 'hq-note'}>
          {after < 0 ? `The shop has only ${taka(shop.credit)}.` : `New balance ${taka(after)}.`}
          {mode === 'add' && ` Grants over ${taka(CREDIT_LIMIT)} need a second staff member to approve${me.permissions.credit === true ? ', except for Founders' : ''}.`}
        </p>
        <div className="row">
          <button type="button" className="hq-btn" onClick={onClose}>Cancel</button>
          <button className="hq-btn dark" disabled={act.busy || !(n > 0) || after < 0}>{needsSecond ? `Ask to grant ${taka(n)}` : `${mode === 'add' ? 'Grant' : 'Remove'} ${taka(n)}`}</button>
        </div>
      </form>
    </Dialog>
  );
}

function PauseDialog({ shop, onClose, onDone }) {
  const [what, setWhat] = useState('ai');
  const [hours, setHours] = useState('24');
  const [reason, setReason] = useState('');
  const act = useAction();
  const submit = (e) => {
    e.preventDefault();
    act.run(async () => {
      await api(`/shops/${shop.id}/pause`, { method: 'POST', body: { what, hours: hours === 'until' ? null : Number(hours), reason } });
      toast('Paused. The shop sees a yellow banner with your reason.');
      onDone();
    });
  };
  return (
    <Dialog title={`Pause ${shop.name}?`} intro="The shop keeps its dashboard. Replies or broadcasts stop until the time runs out or you resume." onClose={onClose}>
      <form onSubmit={submit}>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        <label className="hq-field"><span>What to pause</span>
          <select className="hq-select" value={what} onChange={(e) => setWhat(e.target.value)}>
            <option value="ai">AI replies</option><option value="broadcasts">Broadcasts</option><option value="both">AI replies and broadcasts</option>
          </select>
        </label>
        <label className="hq-field"><span>For how long</span>
          <select className="hq-select" value={hours} onChange={(e) => setHours(e.target.value)}>
            <option value="1">1 hour</option><option value="6">6 hours</option><option value="24">24 hours</option><option value="72">3 days</option><option value="168">7 days</option><option value="until">Until resumed</option>
          </select>
        </label>
        <label className="hq-field"><span>Reason (the shop sees this)</span><textarea className="hq-textarea" rows={2} required maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <div className="row">
          <button type="button" className="hq-btn" onClick={onClose}>Cancel</button>
          <button className="hq-btn dark" disabled={act.busy || !reason.trim()}>Pause</button>
        </div>
      </form>
    </Dialog>
  );
}

const STATE = {
  resume: { title: 'Resume this shop?', intro: 'The AI and broadcasts work again and the shop is told.', path: 'resume', body: {}, button: 'Resume', need: false, done: 'Resumed. The shop was told.' },
  suspend: { title: 'Suspend this shop?', intro: 'The AI stops replying and broadcasts stop. The shop can still sign in and sees a red banner with your reason. Only Founders can do this.', path: 'status', body: { status: 'suspended' }, button: 'Suspend', need: true, danger: true, done: 'Shop suspended.' },
  unsuspend: { title: 'Make this shop active again?', intro: 'The AI and broadcasts work again and the shop is told.', path: 'status', body: { status: 'active' }, button: 'Make active', need: true, done: 'The shop is active again.' },
};

function StateDialog({ kind, shop, onClose, onDone }) {
  const c = STATE[kind];
  const [reason, setReason] = useState('');
  const act = useAction();
  const submit = (e) => {
    e.preventDefault();
    act.run(async () => {
      await api(`/shops/${shop.id}/${c.path}`, { method: 'POST', body: { ...c.body, reason } });
      toast(c.done);
      onDone();
    });
  };
  return (
    <Dialog title={c.title} intro={`${shop.name}. ${c.intro}`} onClose={onClose}>
      <form onSubmit={submit}>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        <label className="hq-field"><span>{c.need ? 'Reason (required, saved in the audit log)' : 'Note (saved in the audit log)'}</span>
          <textarea className="hq-textarea" rows={2} required={c.need} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <div className="row">
          <button type="button" className="hq-btn" onClick={onClose}>Cancel</button>
          <button className={`hq-btn ${c.danger ? 'danger' : 'dark'}`} disabled={act.busy || (c.need && !reason.trim())}>{c.button}</button>
        </div>
      </form>
    </Dialog>
  );
}

// AC-01: open the shop's dashboard as its owner in a new tab, for 30 minutes. The owner is told.
function ViewAsDialog({ shop, me, onClose }) {
  const act = useAction();
  const [reason, setReason] = useState('');
  const [write, setWrite] = useState(false);
  const canWrite = me.permissions.impersonate_write === true;
  const open = (e) => {
    e.preventDefault();
    // Open the tab first so the browser doesn't block it as a popup.
    const tab = window.open('about:blank', '_blank');
    act.run(async () => {
      try {
        const r = await api(`/shops/${shop.id}/impersonate`, { method: 'POST', body: { reason, write } });
        if (tab) { tab.opener = null; tab.location.href = r.url; } else window.open(r.url, '_blank', 'noopener');
        toast(`Viewing ${shop.name} until ${new Date(r.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. The owner was told.`);
        onClose();
      } catch (err) { tab?.close(); throw err; }
    });
  };
  return (
    <Dialog title={`View ${shop.name} as the shop`} intro="Opens their dashboard as the owner in a new tab for 30 minutes. The owner gets a notification, and it's in the admin log." onClose={onClose}>
      <form onSubmit={open}>
        {act.error && <p className="hq-error" role="alert">{act.error}</p>}
        <label className="hq-field"><span>Why do you need to look?</span><input className="hq-input" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="Owner says the AI isn't replying on Instagram" /></label>
        {canWrite && <label className="hq-check"><input type="checkbox" checked={write} onChange={(e) => setWrite(e.target.checked)} /> Allow changes (founders only). Leave off to look without touching anything.</label>}
        <div className="row">
          <button type="button" className="hq-btn" onClick={onClose}>Cancel</button>
          <button className="hq-btn dark" disabled={act.busy || !reason.trim()}>{write ? 'Open with changes' : 'Open read-only'}</button>
        </div>
      </form>
    </Dialog>
  );
}
