import { useState } from 'react';
import { taka } from '../format.js';
import { Link } from '../router.jsx';
import { Empty, Loaded, useApi } from '../ui.jsx';

const RANGES = [['7d', '7 days'], ['30d', '30 days'], ['90d', '90 days']];
const CHANNEL = { messenger: 'Messenger', instagram: 'Instagram', whatsapp: 'WhatsApp', other: 'Other' };
const CHANNEL_COLOR = { messenger: 'var(--accent)', instagram: '#F0A36A', whatsapp: '#5BBF7A', other: '#B9B9B0' };
const STATUS_COLOR = { to_confirm: '#F5C842', confirmed: '#7FA8F0', shipped: '#A88BE8', delivered: '#5BBF7A', returned: '#F0A36A', cancelled: '#E5736B' };
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const signed = (n, what) => (n == null ? null : `${n > 0 ? '+' : ''}${n}% ${what}`);
const toneOf = (n) => (n == null || n === 0 ? '' : n > 0 ? 'up' : 'down');
const p = (n) => (n == null ? '-' : `${n}%`);
const secs = (s) => (s == null ? '-' : s < 90 ? `${Math.round(s)}s` : `${Math.round(s / 60)} min`);
const mins = (m) => (m == null ? '-' : m < 90 ? `${Math.round(m)} min` : `${Math.round(m / 60)} h`);
const n = (x) => (x ?? 0).toLocaleString('en-IN');

// Commerce & messaging (CM-01 to CM-13).
export default function Commerce() {
  const [range, setRange] = useState('30d');
  const q = useApi(`/commerce?range=${range}`);
  return (
    <>
      <div className="hq-head">
        <div className="t">
          <h1>Commerce & messaging</h1>
          <p>Orders and chats across every shop, last {range.replace('d', '')} days</p>
        </div>
        <div className="actions">
          <div className="hq-seg inline" role="radiogroup" aria-label="Period">
            {RANGES.map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={range === k} onClick={() => setRange(k)}>{l}</button>)}
          </div>
        </div>
      </div>
      <Loaded q={q} rows={10}>{(d) => <Body d={d} />}</Loaded>
      <Extras range={range} />
    </>
  );
}

function Tile({ label, value, sub, note, tone, children }) {
  return (
    <div className="hq-tile">
      <span>{label}</span>
      <strong className="num">{value}</strong>
      {children}
      {sub && <em>{sub}</em>}
      {note && <em className={tone}>{note}</em>}
    </div>
  );
}

function Card({ title, intro, right, children, style }) {
  return (
    <section className="hq-card" style={style}>
      <div className="hq-card-head"><div className="t"><h2>{title}</h2>{intro && <p>{intro}</p>}</div>{right}</div>
      {children}
    </section>
  );
}

function Body({ d }) {
  const vs = `vs the ${d.days} days before`;
  const g = d.gmv;
  return (
    <>
      <div className="hq-tiles">
        <Tile label="Platform GMV" value={taka(g.value)} sub={g.value ? `AI ${taka(g.byAi)} · team ${taka(g.byTeam)}` : 'No orders yet'} note={signed(g.change, vs)} tone={toneOf(g.change)}>
          {g.value > 0 && <i className="hq-split"><b style={{ width: `${(g.byAi / g.value) * 100}%`, background: 'var(--accent)' }} /><b style={{ width: `${(g.byTeam / g.value) * 100}%`, background: '#F5C842' }} /></i>}
        </Tile>
        <Tile label="Taken by AI alone" value={p(g.aiShare)} sub={`${n(g.aiOrders)} of ${n(g.orders)} orders`} />
        <Tile label="GMV per ৳1 of AI + Meta" value={d.perTaka.value == null ? '-' : `৳${n(d.perTaka.value)}`} sub={`Cost ${taka(d.perTaka.cost)}`}
          note={d.perTaka.prev == null ? null : `৳${n(d.perTaka.prev)} ${vs}`} />
        <Tile label="Cash on delivery" value={p(d.cod.share)} sub={`${n(d.cod.cod)} of ${n(d.cod.orders)} orders, no advance`} />
        <Tile label="Messages" value={n(d.messages.total)} sub={d.messages.channels.map((c) => CHANNEL[c] ?? c).join(' · ') || 'No chats yet'} />
        <Tile label="Handoffs answered in time" value={p(d.replies.withinTarget)} sub={`${n(d.replies.handoffs)} handed to the team`} />
      </div>

      <div className="hq-grid-2" style={{ marginTop: 20 }}>
        <Statuses list={d.statuses} />
        <Sources list={d.sources} />
      </div>
      <div className="hq-grid-2" style={{ marginTop: 20 }}>
        <Cod cod={d.cod} />
        <Replies r={d.replies} />
      </div>
      <Returns r={d.returns} />
      <Messages m={d.messages} />
      <Broadcasts b={d.broadcasts} />
    </>
  );
}

// CM-02
function Statuses({ list }) {
  const total = list.reduce((s, x) => s + x.count, 0);
  return (
    <Card title="Orders by status" intro={`${n(total)} orders placed in this period, where they are now.`}>
      <div className="hq-card-body hq-status-tiles">
        {list.map((s) => (
          <div key={s.key} style={{ '--c': STATUS_COLOR[s.key] }}>
            <span>{s.label}</span>
            <strong className="num">{n(s.count)}</strong>
            <em>{total ? `${Math.round((s.count / total) * 100)}%` : '-'}</em>
          </div>
        ))}
      </div>
    </Card>
  );
}

// CM-03
function Sources({ list }) {
  const top = Math.max(1, ...list.map((s) => s.count));
  return (
    <Card title="Orders by source" intro="Where the order started. Comments are chats that began on a post.">
      {list.length === 0 ? <Empty title="No orders yet">Orders show here once shops start selling.</Empty> : (
        <div className="hq-card-body hq-funnel">
          {list.map((s) => (
            <div key={s.key}>
              <span>{s.label}</span>
              <b className="num">{n(s.count)} <small className="muted">{p(s.share)}</small></b>
              <i><b style={{ width: `${Math.max(1, (s.count / top) * 100)}%` }} /></i>
              <em />
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

// CM-05
function Cod({ cod }) {
  const held = cod.couriers.reduce((s, c) => s + c.held, 0);
  return (
    <Card title="Courier cash" intro={`COD for parcels delivered in the last 90 days. ${taka(held)} still with couriers.`}>
      {cod.couriers.length === 0 ? <Empty title="No delivered courier parcels">Booked parcels show here once they're delivered.</Empty> : (
        <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(120px, 1.4fr) 80px 110px 110px', '--min': '420px' }}>
          <div className="hq-tr th" role="row"><span>Courier</span><span className="r">Parcels</span><span className="r">Paid out</span><span className="r">Still held</span></div>
          {cod.couriers.map((c) => (
            <div className="hq-tr" role="row" key={c.courier}>
              <span style={{ textTransform: 'capitalize' }}>{c.courier}</span>
              <span className="r num">{n(c.parcels)}</span>
              <span className="r num">{taka(c.collected)}</span>
              <span className="r num" style={c.held > 0 ? { color: 'var(--orange)', fontWeight: 600 } : undefined}>{taka(c.held)}</span>
            </div>
          ))}
        </div></div>
      )}
    </Card>
  );
}

// CM-10
function Replies({ r }) {
  return (
    <Card title="Reply speed" intro="New chats in this period. Each shop's reply target comes from its team settings (15 min when not set).">
      <div className="hq-card-body hq-kv">
        <div><span>AI first reply, median</span><b>{secs(r.aiMedianSec)}{r.aiChats ? <small className="muted"> · {n(r.aiChats)} chats</small> : null}</b></div>
        <div><span>Team reply after a handoff, median</span><b>{mins(r.humanMedianMin)}</b></div>
        <div><span>Handoffs to the team</span><b>{n(r.handoffs)}</b></div>
        <div><span>Answered by a person</span><b>{n(r.answered)}</b></div>
        <div><span>Answered within the shop's target</span><b className={r.withinTarget != null && r.withinTarget < 80 ? 'bad' : 'ok'}>{p(r.withinTarget)}</b></div>
      </div>
    </Card>
  );
}

// CM-06
function Returns({ r }) {
  const high = (x) => x != null && x > r.high;
  const rate = (x) => <span className={`r num${high(x) ? ' neg' : ''}`} style={high(x) ? { color: 'var(--red)', fontWeight: 600 } : undefined}>{p(x)}</span>;
  return (
    <div className="hq-grid-2" style={{ marginTop: 20 }}>
      <Card title="Returns and cancellations" intro={`By courier and district. Red is above ${r.high}%.`}>
        {r.couriers.length === 0 && r.districts.length === 0 ? <Empty title="No orders yet" /> : (
          <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(130px, 1.5fr) 70px 90px 90px', '--min': '420px' }}>
            <div className="hq-tr th" role="row"><span>Courier</span><span className="r">Orders</span><span className="r">Returned</span><span className="r">Cancelled</span></div>
            {r.couriers.map((c) => (
              <div className="hq-tr" role="row" key={c.name}><span style={{ textTransform: 'capitalize' }}>{c.name}</span><span className="r num">{n(c.orders)}</span>{rate(c.returnRate)}{rate(c.cancelRate)}</div>
            ))}
            <div className="hq-tr th" role="row"><span>District</span><span className="r">Orders</span><span className="r">Returned</span><span className="r">Cancelled</span></div>
            {r.districts.map((c) => (
              <div className="hq-tr" role="row" key={c.name}><span>{c.name}</span><span className="r num">{n(c.orders)}</span>{rate(c.returnRate)}{rate(c.cancelRate)}</div>
            ))}
          </div></div>
        )}
      </Card>
      <Card title="Top reasons" intro="Cancel reasons on orders and reasons given on return requests.">
        {r.reasons.length === 0 ? <Empty title="No reasons recorded">Reasons show when shops cancel orders or log returns.</Empty> : (
          <div className="hq-card-body hq-kv">
            {r.reasons.map((x) => <div key={x.reason}><span>{x.reason}</span><b className="num">{n(x.n)}</b></div>)}
          </div>
        )}
      </Card>
    </div>
  );
}

// CM-09
function Messages({ m }) {
  const max = Math.max(1, ...m.volume.map((v) => m.channels.reduce((s, c) => s + v[c], 0)));
  const hot = Math.max(1, ...m.heat.flat());
  const step = m.volume.length > 31 ? 7 : m.volume.length > 14 ? 3 : 1;
  return (
    <div className="hq-grid-2" style={{ marginTop: 20 }}>
      <Card title="Messages per day" intro={`${n(m.volume.reduce((s, v) => s + v.conversations, 0))} customer conversations across the days, by channel.`}
        right={<span className="hq-legend">{m.channels.map((c) => <span key={c}><i style={{ background: CHANNEL_COLOR[c] ?? '#B9B9B0' }} />{CHANNEL[c] ?? c}</span>)}</span>}>
        {m.total === 0 ? <Empty title="No messages in this period" /> : (
          <div className="hq-card-body">
            <div className="hq-stack-bars" style={{ '--n': m.volume.length }} role="img" aria-label="Messages per day by channel">
              {m.volume.map((v, i) => (
                <div key={v.day} className="day" title={`${v.day}: ${m.channels.map((c) => `${CHANNEL[c] ?? c} ${v[c]}`).join(', ')}; ${v.conversations} conversations`}>
                  <div className="col">{m.channels.map((c) => <b key={c} style={{ height: `${(v[c] / max) * 100}%`, background: CHANNEL_COLOR[c] ?? '#B9B9B0' }} />)}</div>
                  <span>{i % step === 0 ? Number(v.day.slice(8)) : ''}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </Card>
      <Card title="Busy hours" intro="All messages by weekday and 2-hour block, Dhaka time.">
        <div className="hq-scroll"><div className="hq-heat hq-heat-hours">
          <span className="h" />
          {Array.from({ length: 12 }, (_, i) => <span key={i} className="h">{String(i * 2).padStart(2, '0')}</span>)}
          {m.heat.map((row, w) => [
            <span key={`${w}l`} className="h">{WEEKDAYS[w]}</span>,
            ...row.map((x, h) => <span key={`${w}-${h}`} className="cell" title={`${WEEKDAYS[w]} ${h * 2}:00 to ${h * 2 + 2}:00: ${x} messages`}
              style={{ background: `color-mix(in srgb, var(--accent) ${Math.round((x / hot) * 85)}%, #F4F4F0)`, color: x / hot > 0.55 ? '#fff' : undefined }}>{x || ''}</span>),
          ])}
        </div></div>
      </Card>
    </div>
  );
}

// CM-12
function Broadcasts({ b }) {
  return (
    <Card title="Broadcasts" style={{ marginTop: 20 }} intro="Sent in this period. Replied within 3 days, ordered within 7. Delivered counts sends we have a delivery status for. Opt-outs are replies like stop or লাগবে না; Meta's block counts aren't available to us."
      right={<Link to="/abuse" className="hq-link">Open abuse</Link>}>
      {b.count === 0 ? <Empty title="No broadcasts sent in this period" /> : (
        <>
          <div className="hq-card-body hq-mini" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))' }}>
            <div><span>Broadcasts</span><strong className="num">{n(b.count)}</strong></div>
            <div><span>Sent</span><strong className="num">{n(b.sent)}</strong><em>{n(b.recipients)} picked</em></div>
            <div><span>Delivered</span><strong className="num">{p(b.deliveredPct)}</strong><em>{p(b.failedPct)} failed</em></div>
            <div><span>Replied</span><strong className="num">{p(b.repliedPct)}</strong></div>
            <div><span>Ordered after</span><strong className="num">{p(b.orderedPct)}</strong></div>
            <div><span>Opted out</span><strong className="num" style={b.optOutPct > 2 ? { color: 'var(--red)' } : undefined}>{p(b.optOutPct)}</strong></div>
          </div>
          {b.spam.length > 0 && (
            <div className="hq-card-body hq-kv">
              {b.spam.map((s) => <div key={`${s.shopId}${s.at}`}><span>{s.title}</span><Link to={`/shops/${s.shopId}`} className="hq-link">Open shop</Link></div>)}
            </div>
          )}
        </>
      )}
    </Card>
  );
}

// CM-04, CM-07, CM-11, CM-13
function Extras({ range }) {
  const q = useApi(`/commerce/extras?range=${range}`);
  return <Loaded q={q} rows={6}>{(x) => <ExtrasBody x={x} />}</Loaded>;
}

function Row({ label, value, sub }) {
  return <div className="hq-list-row"><div className="t"><span>{label}</span>{sub && <span className="sub">{sub}</span>}</div><strong className="num">{value}</strong></div>;
}

function ExtrasBody({ x }) {
  const { value: v, risk: r, comments: c, followups: f } = x;
  return (
    <>
      <div className="hq-grid-2" style={{ marginTop: 20 }}>
        <Card title="Order value & upsells" intro={`${n(v.orders)} orders, cancelled ones left out`}>
          <Row label="Average order value" value={v.aov == null ? '-' : taka(v.aov)} sub={v.aiAov == null ? null : `AI orders ${taka(v.aiAov)} · others ${v.otherAov == null ? '-' : taka(v.otherAov)}`} />
          <Row label="Items per order" value={v.itemsPerOrder ?? '-'} />
          <Row label="Upsells accepted" value={p(v.upsell.rate)} sub={`${n(v.upsell.accepted)} of ${n(v.upsell.offers)} AI orders for a product with add-ons also took an add-on`} />
        </Card>
        <Card title="Fraud & COD-risk checks" intro="The return-risk check on every new order, and advances asked because of it or the shop's rules"
          right={<Link to="/abuse?view=fraud" className="hq-btn sm">Fraud list{r.openDisputes ? ` · ${r.openDisputes} disputes` : ''}</Link>}>
          <Row label="Orders checked" value={n(r.checks)} sub={`${n(r.medium)} medium risk`} />
          <Row label="Flagged high risk" value={p(r.highPct)} sub={`${n(r.high)} orders, held for a look`} />
          <Row label="Advances paid" value={p(r.paidPct)} sub={`${n(r.advancesPaid)} of ${n(r.advancesAsked)} asked`} />
          <Row label="Returns avoided (estimate)" value={r.returnsAvoided == null ? '-' : n(r.returnsAvoided)}
            sub={r.returnsAvoided == null ? 'Needs 5 finished high-risk orders without an advance to estimate' : `High-risk orders that paid an advance × the ${r.highReturnRate}% return rate of those that didn't`} />
        </Card>
      </div>
      <div className="hq-grid-2" style={{ marginTop: 20 }}>
        <Card title="Comments to DM" intro={`Facebook and Instagram comments in ${n(c.shops)} shops`}>
          <Row label="Comments" value={n(c.total)} />
          <Row label="Replied to" value={p(c.repliedPct)} sub={`${n(c.replied)} replied, ${n(c.byAi)} by the AI`} />
          <Row label="Moved to a private message" value={p(c.dmPct)} sub={`${n(c.dm)} comments got a DM`} />
        </Card>
        <Card title="Follow-up conversions" intro={`Follow-ups shops sent to customers who didn't order, ${n(f.shops)} shops`}>
          <Row label="Follow-ups sent" value={n(f.sent)} />
          <Row label="Led to an order within 7 days" value={p(f.settled.rate)} sub={`${n(f.settled.ordered)} of ${n(f.settled.sent)} whose 7 days are over or that already ordered`} />
          <Row label="With an offer / without" value={`${p(f.withOffer.rate)} / ${p(f.noOffer.rate)}`} sub={`${n(f.withOffer.sent)} with a discount, ${n(f.noOffer.sent)} without`} />
        </Card>
      </div>
    </>
  );
}
