import { useState } from 'react';
import { ago, taka } from '../format.js';
import { Link, go } from '../router.jsx';
import { Empty, Loaded, Pill, useApi } from '../ui.jsx';
import { healthTone } from './Shops.jsx';

const RANGES = [['today', 'Today'], ['7d', '7 days'], ['30d', '30 days']];
const PLATFORM = { messenger: 'Facebook', instagram: 'Instagram', whatsapp: 'WhatsApp' };
const STAGE = { captured: 'Captured', signed_up: 'Signed up', page_connected: 'Page connected', onboarding_complete: 'Onboarded', first_ai_order: 'First AI order', paid: 'Paid' };
const GATEWAY = { bkash: 'bKash', nagad: 'Nagad', card: 'Card', sslcommerz: 'Card', manual: 'Manual' };
const signed = (n, what) => (n == null ? null : `${n > 0 ? '+' : ''}${n}% ${what}`);

function greeting(name) {
  const h = (new Date().getUTCHours() + 6) % 24;
  return `Good ${h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening'}, ${name.split(' ')[0]}`;
}

// Home (HOME-01 to HOME-09).
export default function Home({ me }) {
  const [range, setRange] = useState('today');
  const q = useApi(`/home?range=${range}`);
  const vs = range === 'today' ? 'vs yesterday' : `vs the ${range === '7d' ? '7' : '30'} days before`;
  const dateLine = new Date().toLocaleDateString('en-GB', { timeZone: 'Asia/Dhaka', weekday: 'long', day: 'numeric', month: 'long' });
  return (
    <>
      <div className="hq-head">
        <div className="t">
          <h1>{greeting(me.name)}</h1>
          <p>{dateLine} · {range === 'today' ? 'today so far, vs yesterday' : `last ${range === '7d' ? '7' : '30'} days`}</p>
        </div>
        <div className="actions">
          <div className="hq-seg inline" role="radiogroup" aria-label="Period">
            {RANGES.map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={range === k} onClick={() => setRange(k)}>{l}</button>)}
          </div>
        </div>
      </div>
      <Loaded q={q} rows={10}>
        {(d) => <Body d={d} vs={vs} />}
      </Loaded>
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
const toneOf = (n) => (n == null || n === 0 ? '' : n > 0 ? 'up' : 'down');

function Body({ d, vs }) {
  const k = d.kpis;
  const gw = Object.entries(k.cash.byGateway);
  const total = gw.reduce((s, [, n]) => s + n, 0);
  const b = d.banners;
  const maxFunnel = Math.max(1, ...d.funnel.map((f) => f.n));
  const maxDay = Math.max(1, ...d.daily.flatMap((x) => [x.cash, x.cost]));
  return (
    <>
      <div className="hq-tiles">
        <Tile label="Cash collected" value={taka(k.cash.value)} sub={gw.length ? gw.map(([g, n]) => `${GATEWAY[g] ?? g} ${Math.round((n / total) * 100)}%`).join(' · ') : 'Nothing yet'} note={signed(k.cash.change, vs)} tone={toneOf(k.cash.change)}>
          {gw.length > 0 && <i className="hq-split">{gw.map(([g, n]) => <b key={g} className={g} style={{ width: `${(n / total) * 100}%` }} />)}</i>}
        </Tile>
        <Tile label="MRR" value={k.mrr.value == null ? '-' : taka(k.mrr.value)} sub={k.mrr.value == null ? 'Set plan prices to see MRR' : `ARR ${taka(k.mrr.value * 12)}`} />
        <Tile label="AI + Meta cost" value={taka(k.cost.value)} sub={k.cost.margin == null ? 'No AI charges' : `Gross margin ${k.cost.margin}%`} note={k.cost.cacheHit == null ? null : `Cache hit ${k.cost.cacheHit}%`} tone="up" />
        <Tile label="Active shops" value={k.shops.active} sub={`${k.shops.trial} trial · ${k.shops.paused} paused`} note={k.shops.newShops ? `+${k.shops.newShops} new` : null} tone="up" />
        <Tile label="Activation" value={k.activation.firstOrders} sub={`${k.activation.signups} signups → ${k.activation.firstOrders} first AI order`} note={k.activation.rate == null ? null : `${k.activation.rate}% activated`} tone="up" />
        <Tile label="Platform GMV" value={taka(k.gmv.value)} sub={k.gmv.byAi == null ? 'No orders yet' : `${k.gmv.byAi}% taken by AI alone`} note={signed(k.gmv.change, vs)} tone={toneOf(k.gmv.change)} />
      </div>

      <div className="hq-banners">
        <button type="button" className={`hq-alert ${b.broken.shops ? 'red' : 'calm'}`} onClick={() => go('/shops')}>
          <strong className="num">{b.broken.shops}</strong>
          <span><b>Shops with a broken connection</b>{Object.entries(b.broken.byPlatform).map(([p, n]) => `${n} ${PLATFORM[p] ?? p}`).join(' · ') || 'All connected'}</span>
        </button>
        <button type="button" className={`hq-alert ${b.atRisk.shops ? 'yellow' : 'calm'}`} onClick={() => go('/shops')}>
          <strong className="num">{b.atRisk.shops}</strong>
          <span><b>At-risk shops</b>Health score under 50</span>
        </button>
        <button type="button" className={`hq-alert ${b.payments.count ? 'orange' : 'calm'}`} onClick={() => go('/billing')}>
          <strong className="num">{b.payments.count}</strong>
          <span><b>Failed top-ups</b>{b.payments.count ? `${taka(b.payments.amount)} stuck · oldest ${ago(b.payments.oldest)}` : 'Nothing stuck'}</span>
        </button>
      </div>

      <div className="hq-grid-home">
        <div className="hq-stack">
          <section className="hq-card">
            <div className="hq-card-head"><div className="t"><h2>Needs attention</h2></div><span className="muted" style={{ fontSize: 12 }}>Worst first</span></div>
            {d.attention.length === 0 ? <Empty title="Nothing needs a person right now" /> : d.attention.map((a, i) => (
              <div key={i} className="hq-list-row">
                <span className="hq-tag"><Pill tone={a.tone}>{a.tag}</Pill></span>
                <div className="t"><strong>{a.title}</strong><span className="sub">{a.detail}</span></div>
                <button type="button" className="hq-btn sm" onClick={() => go(a.action === 'billing' ? '/billing' : a.action === 'leads' ? '/leads' : `/shops/${a.shopId}`)}>
                  {a.action === 'billing' ? 'Resolve' : a.action === 'leads' ? 'Open list' : a.action === 'review' ? 'Review' : 'Open shop'}
                </button>
              </div>
            ))}
          </section>
          <section className="hq-card">
            <div className="hq-card-head"><div className="t"><h2>New leads by stage</h2></div><Link to="/leads" className="hq-link">Open leads</Link></div>
            <div className="hq-card-body hq-funnel">
              {d.funnel.map((f) => (
                <div key={f.stage} className="row">
                  <span>{STAGE[f.stage]}</span>
                  <i>{f.n > 0 && <b className={f.stage} style={{ width: `${Math.max(4, (f.n / maxFunnel) * 100)}%` }}>{f.n}</b>}</i>
                  <em>{f.share == null ? '-' : `${f.share}%`}</em>
                </div>
              ))}
              <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>Right column: share of the stage above. Leads are saved the moment someone types in onboarding step 1.</p>
            </div>
          </section>
          <section className="hq-card">
            <div className="hq-card-head"><div className="t"><h2>Cash in vs AI & Meta cost · last 14 days</h2></div>
              <span className="hq-legend"><i className="a" />Cash in <i className="b" />AI + Meta cost</span></div>
            <div className="hq-card-body">
              <div className="hq-bars" role="img" aria-label="Cash in and AI and Meta cost per day for 14 days">
                {d.daily.map((x) => (
                  <div key={x.day} className="day" title={`${x.day}: ${taka(x.cash)} in, ${taka(x.cost)} cost`}>
                    <div className="pair"><b className="a" style={{ height: `${(x.cash / maxDay) * 100}%` }} /><b className="b" style={{ height: `${(x.cost / maxDay) * 100}%` }} /></div>
                    <span>{Number(x.day.slice(8))}</span>
                  </div>
                ))}
              </div>
            </div>
          </section>
        </div>
        <div className="hq-stack">
          <section className="hq-card">
            <div className="hq-card-head"><div className="t"><h2>Connection health</h2></div></div>
            <div className="hq-card-body hq-kv">
              {d.connections.map((c) => (
                <div key={c.key}><span><i className={`dot ${c.broken ? 'red' : 'green'}`} />{c.label}{c.total != null ? ` (${c.total})` : ''}</span>
                  <b className={c.broken ? 'bad' : 'ok'}>{c.note ?? (c.broken ? `${c.broken} broken` : 'OK')}</b></div>
              ))}
            </div>
          </section>
          <section className="hq-card">
            <div className="hq-card-head"><div className="t"><h2>At-risk shops</h2></div><Link to="/shops" className="hq-link">All {b.atRisk.shops}</Link></div>
            {d.atRisk.length === 0 ? <Empty title="No shop under 50" /> : d.atRisk.map((s) => (
              <Link key={s.id} to={`/shops/${s.id}`} className="hq-list-row">
                <span className={`hq-score ${healthTone(s.health)}`}>{s.health}</span>
                <div className="t"><strong>{s.name}</strong><span className="sub">{s.why}</span></div>
              </Link>
            ))}
          </section>
          <section className="hq-card">
            <div className="hq-card-head"><div className="t"><h2>AI economics</h2></div></div>
            <div className="hq-card-body hq-kv">
              <div><span>AI replies ({d.economics.replies.toLocaleString('en-IN')})</span><b>{taka(d.economics.aiCost)}</b></div>
              <div><span>WhatsApp Meta fees</span><b>{taka(d.economics.metaFees)}</b></div>
              <div><span>Saved-reply answers ({d.economics.savedAnswers.toLocaleString('en-IN')})</span><b className="ok">free</b></div>
              <div><span>Loss-making shops</span><b className={d.economics.lossShops ? 'bad' : ''}>{d.economics.lossShops}</b></div>
              <div><span>Shop GMV per ৳1 of AI</span><b>{d.economics.gmvPerTaka == null ? '-' : taka(d.economics.gmvPerTaka)}</b></div>
            </div>
          </section>
          <section className="hq-card">
            <div className="hq-card-head"><div className="t"><h2>Live activity</h2></div></div>
            {d.activity.length === 0 ? <Empty title="Quiet so far" /> : (
              <div className="hq-card-body hq-feed">
                {d.activity.map((a, i) => <div key={i}><i className={`dot ${a.tone}`} /><span>{a.text}<em>{ago(a.at)}</em></span></div>)}
              </div>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
