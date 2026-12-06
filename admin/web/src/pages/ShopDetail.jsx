import { useState } from 'react';
import { api } from '../api.js';
import { ago, initials, taka, when } from '../format.js';
import { Link } from '../router.jsx';
import { Dialog, Empty, Loaded, Pill, toast, useAction, useApi } from '../ui.jsx';
import { Channels, PLAN, STATUS_LABEL, STATUS_TONE, healthTone } from './Shops.jsx';
import { ShopInvoicesCaps } from './BillingExtras.jsx';
import { SupportTab, LeaveFlow } from './ShopSupport.jsx';

const TABS = [
  ['overview', 'Overview'], ['channels', 'Channels'], ['billing', 'Billing'], ['ai', 'AI'],
  ['orders', 'Orders'], ['team', 'Team'], ['support', 'Support'], ['log', 'Admin log'],
];
const GRANT_REASONS = ['Compensation for downtime', 'Goodwill', 'Trial extension', 'Promotion', 'Correction'];
const CREDIT_LIMIT = 1000;
const PLATFORM = { messenger: 'Facebook', instagram: 'Instagram', whatsapp: 'WhatsApp', web: 'Website' };
const day = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', year: 'numeric' }) : '');
const changed = () => window.dispatchEvent(new Event('admin:changed'));
const can = (me, key) => me.permissions[key] === true || me.permissions[key] === 'limit';
const withBrand = (path, brand) => (brand ? `${path}?brand=${brand}` : path);
const MODULE_LABEL = { inbox: 'Inbox', orders: 'Orders', analytics: 'Analytics', courier: 'Courier', catalog: 'Catalog', growth: 'Growth', coupons: 'Coupons',
  payments: 'Payments', tickets: 'Tickets', bookings: 'Bookings', quotes: 'Quotes', content: 'Content studio' };
const COURIER_LABEL = { steadfast: 'Steadfast', pathao: 'Pathao', redx: 'RedX', paperfly: 'Paperfly', ecourier: 'eCourier', carrybee: 'CarryBee' };
const PAY_LABEL = { cod: 'Cash on delivery', bkash: 'bKash', nagad: 'Nagad', rocket: 'Rocket', bank: 'Bank', gateway: 'Card / gateway', paid: 'Paid in full', none: 'Not set' };
const for_ = (d) => (d ? ago(d).replace(/ ago$/, '') : '');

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
  const [brand, setBrand] = useState(null);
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
            {brand && (
              <div className="hq-banner" role="status">
                Showing {d.brands.find((b) => b.id === brand)?.name ?? 'one brand'} only on Channels, AI and Orders.{' '}
                <button type="button" className="hq-linkbtn" onClick={() => setBrand(null)}>Show all brands</button>
              </div>
            )}
            <div className="hq-tabs" role="tablist">
              {TABS.map(([key, label, off]) => (
                <button key={key} type="button" role="tab" aria-selected={tab === key} disabled={Boolean(off)} title={off} onClick={() => setTab(key)}>{label}</button>
              ))}
            </div>
            {tab === 'overview' && <Overview d={d} me={me} onNote={q.reload} onBrand={d.brands.length > 1 ? (b) => { setBrand(b); setTab('channels'); } : null} />}
            {tab === 'channels' && <ChannelsTab key={brand ?? 'all'} id={id} me={me} brand={brand} />}
            {tab === 'billing' && <BillingTab id={id} me={me} onGrant={() => setDialog('credit')} onChanged={done} />}
            {tab === 'ai' && <AiTab key={brand ?? 'all'} id={id} me={me} brand={brand} brands={d.brands} />}
            {tab === 'orders' && <OrdersTab key={brand ?? 'all'} id={id} brand={brand} />}
            {tab === 'team' && <TeamTab id={id} />}
            {tab === 'support' && <SupportTab id={id} />}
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

function Overview({ d, me, onNote, onBrand }) {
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
          <HealthTrend points={d.healthTrend ?? []} />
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
            {d.brands.map((b) => {
              const body = (
                <>
                  <span className="hq-avatar n">{initials(b.name)}</span>
                  <div className="t"><strong>{b.name}</strong><span className="sub">{b.channels} channel{b.channels === 1 ? '' : 's'} · {b.orders30} order{b.orders30 === 1 ? '' : 's'} in 30 days · since {day(b.createdAt)}</span></div>
                  {b.broken ? <Pill tone="red">Channel broken</Pill> : b.quiet ? <Pill tone="yellow">Quiet 24h</Pill> : null}
                </>
              );
              return onBrand
                ? <button key={b.id} type="button" className="hq-list-row hq-row-btn" title={`Show only ${b.name} on Channels, AI and Orders`} onClick={() => onBrand(b.id)}>{body}</button>
                : <div key={b.id} className="hq-list-row">{body}</div>;
            })}
            <div className="hq-foot">Credit and plan are shared across brands.{onBrand ? ' Click a brand to see only its channels, AI and orders.' : ''}</div>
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
      <Setup setup={d.setup} />
      <ShopFlags id={d.shop.id} canEdit={me.permissions.flags === true} />
    </>
  );
}

// AC-03: the feature flags and whether each is on for this shop. Founder can put the shop in or take it out of a
// chosen-shops flag; other rollouts are changed on the Flags page.
function ShopFlags({ id, canEdit }) {
  const q = useApi(`/shops/${id}/flags`);
  const act = useAction();
  if (!q.data?.flags?.length) return null;
  const set = (f, on) => act.run(async () => {
    await api(`/shops/${id}/flags/${f.feature}`, { method: 'POST', body: { on } });
    toast(`${f.feature} ${on ? 'on' : 'off'} for this shop`);
    q.reload();
  });
  return (
    <section className="hq-card" style={{ marginTop: 20 }}>
      <div className="hq-card-head"><div className="t"><h2>Feature flags</h2><p>Seller features HeyQuicky is rolling out, and whether this shop has them.</p></div><Link className="hq-btn sm" to="/flags?view=flags">All flags</Link></div>
      {act.error && <div className="hq-error" role="alert" style={{ margin: '0 20px 14px' }}>{act.error}</div>}
      <div>
        {q.data.flags.map((f) => (
          <div className="hq-list-row" key={f.feature}>
            <div className="t"><strong>{f.name ?? f.feature}</strong><span className="sub">{f.feature} · {f.rollout}</span></div>
            <Pill tone={f.on ? 'green' : ''}>{f.on ? 'On' : 'Off'}</Pill>
            {canEdit && ['off', 'shops'].includes(f.mode) && <button type="button" className="hq-btn sm" disabled={act.busy} onClick={() => set(f, !f.on)}>{f.on ? 'Take out' : 'Give this shop'}</button>}
          </div>
        ))}
      </div>
    </section>
  );
}

// SHP-10: modules, couriers and payment methods. Read-only; modules for a shop are switched with feature flags.
function Setup({ setup }) {
  if (!setup) return null;
  return (
    <section className="hq-card" style={{ marginTop: 20 }}>
      <div className="hq-card-head"><div className="t"><h2>Modules & setup</h2><p>What the shop has turned on. Read-only here.</p></div></div>
      <div className="hq-card-body hq-setup">
        <div>
          <h3>Modules</h3>
          <div className="hq-chips">{setup.modules.map((m) => <span key={m.key} className={`hq-chip${m.on ? ' on' : ''}`}>{MODULE_LABEL[m.key] ?? m.key}{m.on ? '' : ' (off)'}</span>)}</div>
        </div>
        <div>
          <h3>Couriers</h3>
          {setup.couriers.length === 0 ? <p className="muted">None connected</p> : (
            <div className="hq-chips">{setup.couriers.map((c) => <span key={c.courier} className={`hq-chip${c.connected ? ' on' : ' warn'}`}>{COURIER_LABEL[c.courier] ?? c.courier}{c.connected ? (c.autoBook ? ' · auto-book' : '') : ' · not connected'}</span>)}</div>
          )}
        </div>
        <div>
          <h3>Payment methods</h3>
          <div className="hq-chips">{setup.payments.map((m) => <span key={m.key} className={`hq-chip${m.on ? ' on' : ''}`}>{m.label}{m.on ? '' : ' (off)'}</span>)}</div>
          <p className="muted" style={{ marginTop: 8 }}>{setup.advance.highRisk ? `Asks risky customers for a ${taka(setup.advance.amount)} advance` : 'Does not ask risky customers for an advance'}</p>
        </div>
      </div>
    </section>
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

function ChannelsTab({ id, me, brand }) {
  const q = useApi(withBrand(`/shops/${id}/channels`, brand));
  const act = useAction();
  const [checking, setChecking] = useState(null);
  // AC-04: ask Meta now whether the token works.
  const recheck = (c) => act.run(async () => {
    setChecking(c.id);
    try {
      const r = await api(`/shops/${id}/channels/${c.id}/recheck`, { method: 'POST' });
      toast(r.status === 'ok' ? `${c.name}: the token works` : r.status === 'skipped' ? r.message : `${c.name}: ${r.message}`);
      q.reload();
    } finally { setChecking(null); }
  });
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
              <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(200px, 2fr) 110px 110px 90px 120px 100px', '--min': '800px' }}>
                <div className="hq-tr th" role="row"><span>Channel</span><span>Type</span><span>State</span><span>AI</span><span>Connected</span><span /></div>
                {d.channels.map((c) => (
                  <div className="hq-tr" role="row" key={c.id}>
                    <span><strong>{c.name}</strong><span className="sub mono">{c.externalId}</span></span>
                    <span>{PLATFORM[c.platform] ?? c.platform}</span>
                    <span><Pill tone={c.broken ? 'red' : 'green'}>{c.broken ? 'Broken' : 'Working'}</Pill></span>
                    <span>{c.aiOn ? 'On' : 'Off'}</span>
                    <span className="muted">{day(c.connectedAt)}</span>
                    <span>{me?.permissions?.pause === true && <button type="button" className="hq-btn sm" disabled={act.busy} onClick={() => recheck(c)}>{checking === c.id ? 'Checking...' : 'Re-check'}</button>}</span>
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

function BillingTab({ id, me, onGrant, onChanged }) {
  const q = useApi(`/shops/${id}/billing`);
  const [churn, setChurn] = useState(null);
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
                <p className="muted" style={{ fontSize: 13 }}>{d.plan.renewsAt ? `Renews ${day(d.plan.renewsAt)}` : 'No renewal date'}{d.plan.request ? ` · ${d.plan.request.kind === 'paused' ? 'asked to pause 1 month' : d.plan.request.kind === 'cancelled' ? 'asked to cancel' : `asked to move to ${PLAN(d.plan.request.plan)}`}` : ''}</p>
              </div>
            </section>
          </div>
          <section className="hq-card" style={{ marginTop: 20 }}>
            <div className="hq-card-head"><div className="t"><h2>Churn</h2><p>{d.churn.at ? `Marked churned ${when(d.churn.at)}${d.churn.by ? ` by ${d.churn.by}` : ''}` : 'Why a shop left, for Revenue › Why shops left'}</p></div>
              {me.permissions.plan === true && (d.churn.at
                ? <span className="cell-actions"><button type="button" className="hq-btn sm" onClick={() => setChurn('edit')}>Change reason</button><button type="button" className="hq-btn sm" onClick={() => setChurn('undo')}>Not churned</button></span>
                : <button type="button" className="hq-btn sm" onClick={() => setChurn('edit')}>Mark as churned...</button>)}</div>
            <div className="hq-card-body">
              {d.churn.at ? <p style={{ margin: 0, fontSize: 13.5 }}><strong>{d.churn.reason}</strong>{d.churn.note ? `: ${d.churn.note}` : ''}</p> : <p className="muted" style={{ margin: 0, fontSize: 13 }}>Not churned. A shop with no customer messages for 30 days also shows as churned in the list.</p>}
              {d.churn.sellerReason && <p className="muted" style={{ margin: '8px 0 0', fontSize: 13 }}>The seller said: {d.churn.sellerReason}</p>}
            </div>
          </section>
          <LeaveFlow id={id} />
          {churn && <ChurnDialog id={id} mode={churn} current={d.churn} onClose={() => setChurn(null)} onDone={() => { setChurn(null); q.reload(); onChanged?.(); }} />}
          <ShopInvoicesCaps shopId={id} />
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

function AiTab({ id, me, brand, brands }) {
  const q = useApi(withBrand(`/shops/${id}/ai`, brand));
  const state = useApi(withBrand(`/shops/${id}/ai-state`, brand));
  const [roll, setRoll] = useState(null);
  const canRoll = me.permissions.impersonate_write === true;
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
            <AiState q={state} />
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
                  {d.versions.length === 0 ? <Empty title="No versions yet" /> : d.versions.map((v) => {
                    const live = d.versions.find((x) => x.brandId === v.brandId)?.number === v.number;
                    const brandName = brands.length > 1 ? brands.find((b) => b.id === v.brandId)?.name : null;
                    return (
                      <div key={`${v.brandId}-${v.number}`} className="hq-list-row">
                        <span className="hq-pill">v{v.number}</span>
                        <div className="t"><strong>{v.summary || 'No summary'}</strong><span className="sub">{[brandName, v.by, v.source, when(v.at)].filter(Boolean).join(' · ')}</span></div>
                        {live ? <Pill tone="green">Live</Pill> : canRoll && <button type="button" className="hq-btn sm" onClick={() => setRoll(v)}>Roll back</button>}
                      </div>
                    );
                  })}
                  <div className="hq-foot">Only roll back when the shop asks. They see it in Training › Versions.</div>
                </section>
              </div>
            </div>
            {roll && <RollbackDialog id={id} version={roll} onClose={() => setRoll(null)} onDone={() => { setRoll(null); q.reload(); state.reload(); }} />}
          </>
        );
      }}
    </Loaded>
  );
}

const AI_STATE = { live: ['green', 'Live'], off: ['yellow', 'Off'], broken: ['red', 'Broken'] };

// SHP-16: is the AI answering on each channel, and if not, why and since when.
function AiState({ q }) {
  const d = q.data;
  if (!d) return null;
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t"><h2>AI on each channel</h2>
        <p>{d.shopWide ? `${d.shopWide.reason}${d.shopWide.since ? ` for ${for_(d.shopWide.since)}` : ''}` : 'Where the AI answers customers right now'}</p></div></div>
      {d.channels.length === 0 ? <Empty title="Nothing connected" /> : (
        <div className="hq-ai-cards">
          {d.channels.map((c) => {
            const [tone, label] = AI_STATE[c.state];
            return (
              <div key={c.id} className={`hq-ai-card ${tone}`}>
                <div className="top"><strong>{PLATFORM[c.platform] ?? c.platform}</strong><Pill tone={tone}>{label}</Pill></div>
                <span className="name">{c.name}{c.brand ? ` · ${c.brand}` : ''}</span>
                {c.reason && <span className="why">{c.reason}{c.since ? ` · ${for_(c.since)}` : ''}</span>}
              </div>
            );
          })}
        </div>
      )}
      {d.paying && d.channels.some((c) => c.state !== 'live') && <div className="hq-foot">A paying shop with the AI off for over a day loses its AI quality points in the health score.</div>}
      {d.history.length > 0 && (
        <div className="hq-card-body" style={{ paddingTop: 0 }}>
          <h3 className="hq-mini-title">Staff changes</h3>
          {d.history.map((h, i) => <p key={i} className="muted" style={{ margin: '4px 0', fontSize: 12.5 }}>{when(h.at)} · {h.staff}: {h.summary}{h.reason ? ` (${h.reason})` : ''}</p>)}
        </div>
      )}
    </section>
  );
}

// SHP-09: orders, returns, couriers and payments over the last 30 days.
function OrdersTab({ id, brand }) {
  const q = useApi(withBrand(`/shops/${id}/orders`, brand));
  return (
    <Loaded q={q}>
      {(d) => (
        <>
          <div className="hq-tiles">
            <Tile label="Orders · 30d" value={d.orders} sub={`${d.byAi} by AI · ${d.byTeam} by team${d.other ? ` · ${d.other} other` : ''}`} />
            <Tile label="GMV · 30d" value={taka(d.gmv)} />
            <Tile label="Average order" value={d.average == null ? '-' : taka(d.average)} />
            <Tile label="Return rate" value={d.returnRate == null ? '-' : `${d.returnRate}%`} sub={d.finished ? `of ${d.finished} delivered or returned` : 'Nothing delivered yet'} tone={d.returnRate > 15 ? 'down' : ''} />
            <Tile label="Cancelled" value={d.cancelled} />
            <Tile label="Risky orders" value={d.risky} sub={d.risky ? `${d.riskyAskedAdvance} asked for an advance` : null} tone={d.risky && d.riskyAskedAdvance < d.risky ? 'down' : ''} />
          </div>
          <div className="hq-grid-2">
            <section className="hq-card">
              <div className="hq-card-head"><div className="t"><h2>Worst districts for returns</h2><p>Delivered or returned in 30 days</p></div></div>
              {d.worstDistricts.length === 0 ? <Empty title="No returns">Nothing came back in the last 30 days.</Empty> : d.worstDistricts.map((x) => (
                <div key={x.district} className="hq-list-row"><div className="t"><strong>{x.district}</strong><span className="sub">{x.returned} of {x.finished} came back</span></div><span className="num" style={{ color: 'var(--red)' }}>{x.rate}%</span></div>
              ))}
            </section>
            <div className="hq-stack">
              <section className="hq-card">
                <div className="hq-card-head"><div className="t"><h2>Couriers</h2></div></div>
                {d.couriers.length === 0 ? <Empty title="No courier connected" /> : d.couriers.map((c) => (
                  <div key={c.courier} className="hq-list-row">
                    <div className="t"><strong>{COURIER_LABEL[c.courier] ?? c.courier}</strong><span className="sub">{[c.autoBook ? 'Books automatically' : 'Books by hand', c.lastWebhook ? `tracking update ${ago(c.lastWebhook)}` : 'no tracking updates yet'].join(' · ')}</span></div>
                    <Pill tone={c.connected ? 'green' : 'yellow'}>{c.connected ? 'Connected' : 'Asked, not connected'}</Pill>
                  </div>
                ))}
                {d.byCourier.some((c) => c.key !== 'none') && <div className="hq-foot">Booked: {d.byCourier.filter((c) => c.key !== 'none').map((c) => `${COURIER_LABEL[c.key] ?? c.key} ${c.n}`).join(' · ')}</div>}
              </section>
              <section className="hq-card">
                <div className="hq-card-head"><div className="t"><h2>How customers paid</h2></div></div>
                {d.byPayment.length === 0 ? <Empty title="No orders" /> : (
                  <div className="hq-card-body">{d.byPayment.map((p) => <Bar key={p.key} label={PAY_LABEL[p.key] ?? p.key} n={p.n} of={d.orders} />)}</div>
                )}
              </section>
              {d.cancelReasons.length > 0 && (
                <section className="hq-card">
                  <div className="hq-card-head"><div className="t"><h2>Why orders were cancelled</h2></div></div>
                  <div className="hq-card-body">{d.cancelReasons.map((c) => <Bar key={c.reason} label={c.reason} n={c.n} of={d.cancelled} />)}</div>
                </section>
              )}
            </div>
          </div>
          <p className="muted" style={{ fontSize: 12 }}>A read-only summary of the shop's own order data. "Other" is orders from the product page or website.</p>
        </>
      )}
    </Loaded>
  );
}

function Bar({ label, n, of }) {
  const pct = of ? Math.round((n / of) * 100) : 0;
  return (
    <div className="hq-bar-row">
      <span>{label}</span>
      <i><b style={{ width: `${pct}%` }} /></i>
      <span className="num">{n} · {pct}%</span>
    </div>
  );
}

const CHURN_REASONS = ['Ran out of credit', 'Page broke', 'Business closed', 'Moved to a competitor', 'Too expensive', 'AI mistakes', 'Other'];

// SHP-15: record why a shop left, or take the churn mark off.
function ChurnDialog({ id, mode, current, onClose, onDone }) {
  const [reason, setReason] = useState(current.reason ?? '');
  const [note, setNote] = useState(mode === 'edit' ? current.note ?? '' : '');
  const act = useAction();
  const submit = (e) => {
    e.preventDefault();
    act.run(async () => {
      await api(`/shops/${id}/churn`, { method: 'POST', body: mode === 'undo' ? { undo: true, note } : { reason, note } });
      toast(mode === 'undo' ? 'No longer marked as churned' : 'Churn reason saved');
      onDone();
    });
  };
  if (mode === 'undo') {
    return (
      <Dialog title="Take the churn mark off?" intro="Use this when the shop came back or was marked by mistake." onClose={onClose}>
        <form onSubmit={submit}>
          {act.error && <div className="hq-error" role="alert">{act.error}</div>}
          <label className="hq-field"><span>Note (saved in the audit log)</span><input className="hq-input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <div className="row"><button type="button" className="hq-btn" onClick={onClose}>Cancel</button><button className="hq-btn dark" disabled={act.busy}>Not churned</button></div>
        </form>
      </Dialog>
    );
  }
  return (
    <Dialog title={current.at ? 'Change the churn reason' : 'Mark this shop as churned'} intro="The reason feeds Revenue › Why shops left. The shop isn't told." onClose={onClose}>
      <form onSubmit={submit}>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        <label className="hq-field"><span>Reason</span>
          <select className="hq-select" required value={reason} onChange={(e) => setReason(e.target.value)}>
            <option value="" disabled>Choose a reason</option>{CHURN_REASONS.map((r) => <option key={r}>{r}</option>)}
          </select>
        </label>
        <label className="hq-field"><span>{reason === 'Other' ? 'What happened (required)' : 'Note'}</span><textarea className="hq-textarea" rows={2} maxLength={500} required={reason === 'Other'} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <div className="row"><button type="button" className="hq-btn" onClick={onClose}>Cancel</button><button className="hq-btn dark" disabled={act.busy || !reason || (reason === 'Other' && !note.trim())}>Save</button></div>
      </form>
    </Dialog>
  );
}

// AC-05: roll a brand's AI back to an earlier version, only when the shop asks.
function RollbackDialog({ id, version, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const [ticket, setTicket] = useState('');
  const act = useAction();
  const submit = (e) => {
    e.preventDefault();
    act.run(async () => {
      const r = await api(`/shops/${id}/ai/rollback`, { method: 'POST', body: { brandId: version.brandId, number: version.number, reason, ticket } });
      toast(`Rolled back to v${r.restored}, saved as v${r.version}. The shop was told.`);
      onDone();
    });
  };
  return (
    <Dialog title={`Roll the AI back to v${version.number}?`} intro={`"${version.summary || 'No summary'}". The shop's knowledge, taught answers, rules and persona go back to how they were in that version. It's saved as a new version, so it can be undone the same way.`} onClose={onClose}>
      <form onSubmit={submit}>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        <label className="hq-field"><span>What the shop asked for (they see this)</span><textarea className="hq-textarea" rows={2} required maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Owner asked to undo yesterday's price rules" /></label>
        <label className="hq-field"><span>Ticket, email or chat where they asked</span><input className="hq-input" required maxLength={120} value={ticket} onChange={(e) => setTicket(e.target.value)} placeholder="WhatsApp, 3 Dec 10:40" /></label>
        <div className="row"><button type="button" className="hq-btn" onClick={onClose}>Cancel</button><button className="hq-btn dark" disabled={act.busy || !reason.trim() || !ticket.trim()}>Roll back</button></div>
      </form>
    </Dialog>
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

export function CreditDialog({ shop, me, onClose, onDone }) {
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
export function ViewAsDialog({ shop, me, onClose }) {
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

// SHP-12: the daily health snapshots for the last 30 days as a small line, 0 to 100, with the 50 at-risk line.
function HealthTrend({ points }) {
  if (points.length < 2) return <p className="hq-trend-empty muted">The 30-day trend fills in from one snapshot a day.</p>;
  const w = 300;
  const h = 56;
  const x = (i) => (i / (points.length - 1)) * w;
  const y = (v) => h - (v / 100) * h;
  const first = points[0];
  const last = points[points.length - 1];
  const low = points.reduce((m, p) => (p.score < m.score ? p : m), first);
  return (
    <div className="hq-trend">
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={`Health over ${points.length} days: ${first.score} on ${first.day}, ${last.score} on ${last.day}, lowest ${low.score}`}>
        <line x1="0" x2={w} y1={y(50)} y2={y(50)} className="floor" />
        <polyline points={points.map((p, i) => `${x(i)},${y(p.score)}`).join(' ')} />
      </svg>
      <div className="hq-trend-legend"><span>{points.length} days: {first.score} → {last.score} · dashed line: at risk under 50</span><span>Lowest {low.score}{low.weakest ? ` · ${low.weakest}` : ''}</span></div>
    </div>
  );
}
