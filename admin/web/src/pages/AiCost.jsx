import { useState } from 'react';
import { taka } from '../format.js';
import { go } from '../router.jsx';
import { Empty, Loaded, useApi } from '../ui.jsx';

const exact = (n, d = 2) => (n == null ? '-' : `৳${Number(n).toFixed(d)}`);
const META = { service: 'Service replies (in 24h window)', utility: 'Utility (order & delivery updates)', marketing: 'Marketing (broadcasts)', authentication: 'Authentication' };
const FILTERS = [['losing', 'Losing money'], ['low', 'Under 25%'], ['all', 'All']];

// AI cost & margin (AIC-02 to AIC-09).
export default function AiCost() {
  const [days, setDays] = useState(30);
  const q = useApi(`/ai-cost?days=${days}`);
  return (
    <>
      <div className="hq-head">
        <div className="t">
          <h1>AI cost & margin</h1>
          <p>What every reply costs us, and which shops pay for themselves.</p>
        </div>
        <div className="actions">
          <select className="hq-select sm" aria-label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option>
          </select>
        </div>
      </div>
      <Loaded q={q} rows={10}>{(d) => <Body d={d} />}</Loaded>
    </>
  );
}

function Body({ d }) {
  const k = d.kpis;
  const [filter, setFilter] = useState('losing');
  const losing = d.shops.filter((s) => s.margin != null && s.margin < 0);
  const low = d.shops.filter((s) => s.margin != null && s.margin < 25);
  const list = filter === 'losing' ? losing : filter === 'low' ? low : d.shops;
  const count = { losing: losing.length, low: low.length, all: d.shops.length };
  const hits = d.cacheDays.filter((x) => x.hit != null);
  const avgHit = hits.length ? hits.reduce((s, x) => s + x.hit, 0) / hits.length : null;
  const dip = hits.length ? hits.reduce((m, x) => (x.hit < m.hit ? x : m)) : null;
  return (
    <>
      <div className="hq-tiles">
        <div className="hq-tile"><span>AI cost</span><strong className="num">{taka(k.aiCost)}</strong><em>{k.replies.toLocaleString('en-IN')} replies</em></div>
        <div className="hq-tile"><span>WhatsApp Meta fees</span><strong className="num">{taka(k.metaFees)}</strong><em>{k.metaMessages.toLocaleString('en-IN')} messages</em></div>
        <div className="hq-tile"><span>Gross margin</span><strong className="num">{k.margin == null ? '-' : `${k.margin}%`}</strong><em className={k.margin != null && k.margin < k.target ? 'down' : 'up'}>target {k.target}%+</em></div>
        <div className="hq-tile"><span>Avg cost per reply</span><strong className="num">{exact(k.avgPerReply, 3)}</strong>{k.avgChange != null && <em className={k.avgChange > 0 ? 'down' : 'up'}>{k.avgChange > 0 ? '+' : ''}{k.avgChange}% vs the period before</em>}</div>
        <div className="hq-tile"><span>Cache hit rate</span><strong className="num">{k.cacheHit == null ? '-' : `${k.cacheHit}%`}</strong><em className="up">saved {taka(k.cacheSaved)}</em></div>
        <div className={`hq-tile${k.losingShops ? ' bad' : ''}`}><span>Shops losing money</span><strong className="num">{k.losingShops}</strong><em>cost &gt; paid</em></div>
      </div>

      <div className="hq-grid-2">
        <section className="hq-card">
          <div className="hq-card-head"><div className="t"><h2>Cost per reply by message type</h2></div></div>
          <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(130px, 1.6fr) 64px 72px 84px 60px', '--min': '460px' }}>
            <div className="hq-tr th" role="row"><span>Type</span><span>Replies</span><span>Our cost</span><span>Charged</span><span>Margin</span></div>
            {d.byType.map((t) => (
              <div className="hq-tr" role="row" key={t.key}>
                <strong>{t.label}</strong>
                <span className="num">{t.replies.toLocaleString('en-IN')}{t.unit ? ` ${t.unit}` : ''}</span>
                <span className="num">{t.cost === 0 ? '৳0' : exact(t.cost, 3)}</span>
                <span className="num">{t.charged === 0 ? '৳0' : exact(t.charged, 3)}</span>
                <span className="num" title={t.moneySaved != null ? `About ${exact(t.moneySaved)} saved at the average cost per reply` : undefined} style={{ color: typeof t.margin === 'string' ? 'var(--green)' : t.margin == null ? undefined : t.margin < 50 ? 'var(--orange)' : 'var(--green)' }}>{t.moneySaved != null ? `+${exact(t.moneySaved)}` : typeof t.margin === 'string' ? t.margin : t.margin == null ? '-' : `${t.margin}%`}</span>
              </div>
            ))}
          </div></div>
          <div className="hq-foot">{d.moneySaved ? `Saved replies and spam filtering saved about ${exact(d.moneySaved)} (count × ${exact(k.avgPerReply, 3)} average per reply). ` : ''}Price credit so each type stays above 60% margin.</div>
        </section>
        <section className="hq-card">
          <div className="hq-card-head"><div className="t"><h2>Prompt cache hit rate · 14 days</h2></div></div>
          <div className="hq-card-body">
            <div className="hq-bars single" role="img" aria-label="Cache hit rate per day for 14 days">
              {d.cacheDays.map((x) => (
                <div key={x.day} className="day" title={`${x.day}: ${x.hit == null ? 'no replies' : `${x.hit}%`}`}>
                  <div className="pair"><b className={x.hit != null && avgHit != null && x.hit < avgHit - 15 ? 'c' : 'a'} style={{ height: `${x.hit ?? 0}%` }} /></div>
                  <span>{Number(x.day.slice(8))}</span>
                </div>
              ))}
            </div>
            {dip && avgHit != null && dip.hit < avgHit - 15 && <p className="hq-banner" style={{ marginTop: 12, marginBottom: 0 }}>Dip to {dip.hit}% on {dip.day.slice(8)}/{dip.day.slice(5, 7)}. Check what changed in the prompt that day.</p>}
          </div>
        </section>
      </div>

      <section className="hq-card" style={{ marginTop: 20 }}>
        <div className="hq-card-head"><div className="t"><h2>Margin by shop · worst first</h2></div>
          <div className="hq-seg inline" role="radiogroup" aria-label="Which shops">
            {FILTERS.map(([key, label]) => <button key={key} type="button" role="radio" aria-checked={filter === key} onClick={() => setFilter(key)}>{label} · {count[key]}</button>)}
          </div>
        </div>
        {list.length === 0 ? <Empty title="No shops here" /> : (
          <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(160px, 1.5fr) 90px 90px 90px 80px minmax(170px, 1.6fr) 110px', '--min': '900px' }}>
            <div className="hq-tr th" role="row"><span>Shop</span><span>Paid</span><span>AI cost</span><span>Meta fees</span><span>Margin</span><span>Why</span><span /></div>
            {list.map((s) => (
              <div className="hq-tr" role="row" key={s.id}>
                <strong>{s.name}</strong>
                <span className="num">{taka(s.paid)}</span>
                <span className="num">{taka(s.aiCost)}</span>
                <span className="num">{taka(s.metaFees)}</span>
                <span className="num" style={{ color: s.margin < 0 ? 'var(--red)' : s.margin < 25 ? 'var(--orange)' : 'var(--green)', fontWeight: 700 }}>{s.margin == null ? '-' : `${s.margin}%`}</span>
                <span className="muted">{s.why}</span>
                <span className="cell-actions"><button type="button" className="hq-btn sm" onClick={() => go(`/shops/${s.id}`)}>{s.status === 'suspended' ? 'Suspended' : 'Open shop'}</button></span>
              </div>
            ))}
          </div></div>
        )}
      </section>

      <section className="hq-card">
        <div className="hq-card-head"><div className="t"><h2>AI cost per order won</h2></div>
          <span className="muted" style={{ fontSize: 12 }}>All shops: <b>{exact(d.perOrder.all)}</b> per AI order · {d.perOrder.orders} orders
            {d.perOrder.change != null && <> · <b style={{ color: d.perOrder.change > 0 ? 'var(--red)' : 'var(--green)' }}>{d.perOrder.change > 0 ? '+' : ''}{d.perOrder.change}%</b> vs the period before ({exact(d.perOrder.prev)})</>}</span></div>
        <div className="hq-card-body">
          {d.perOrder.orders === 0 ? <p className="muted" style={{ fontSize: 13 }}>No AI orders in this period yet.</p> : (
            <div className="hq-mini">
              {d.perOrder.categories.map((c) => <div key={c.category}><span>{c.category}</span><strong className={c.perOrder > d.perOrder.flag ? 'bad' : c.perOrder > 1 ? 'warn' : 'good'}>{exact(c.perOrder)}</strong><em>{c.orders} orders · avg {taka(c.avgOrder)}</em></div>)}
              {d.perOrder.worst && <div><span>Worst shop</span><strong className="bad">{exact(d.perOrder.worst.perOrder)}</strong><em>{d.perOrder.worst.name}</em></div>}
            </div>
          )}
          <p className="muted" style={{ fontSize: 12, marginTop: 10 }}>AI cost for all chats that led to an order, divided by orders the AI took. Shops above {exact(d.perOrder.flag, 0)} per order usually have long chats with no order.</p>
        </div>
        {d.perOrder.over.length > 0 && (
          <div className="hq-scroll" style={{ borderTop: '1px solid var(--border)' }}><div className="hq-table" style={{ '--cols': 'minmax(160px, 1.6fr) minmax(110px, 1fr) 90px 110px 110px', '--min': '620px' }}>
            <div className="hq-tr th" role="row"><span>Above {exact(d.perOrder.flag, 0)} per order</span><span>Type</span><span>Orders</span><span>Per order</span><span /></div>
            {d.perOrder.over.map((s) => (
              <div className="hq-tr" role="row" key={s.id}>
                <strong>{s.name}</strong>
                <span className="muted">{s.category}</span>
                <span className="num">{s.orders}</span>
                <span className="num" style={{ color: 'var(--red)', fontWeight: 700 }}>{exact(s.perOrder)}</span>
                <span className="cell-actions"><button type="button" className="hq-btn sm" onClick={() => go(`/shops/${s.id}`)}>Open shop</button></span>
              </div>
            ))}
          </div></div>
        )}
      </section>

      <div className="hq-grid-2">
        <section className="hq-card">
          <div className="hq-card-head"><div className="t"><h2>Traffic by provider and model</h2><p>Share of replies · share of cost</p></div></div>
          <div className="hq-card-body hq-meters">
            {d.models.length === 0 ? <p className="muted" style={{ fontSize: 13 }}>No AI replies in this period.</p> : d.models.map((m, i) => (
              <div key={`${m.provider}/${m.model}`}><span>{m.model}<small className="muted" style={{ display: 'block', fontSize: 11.5 }}>{m.role} · {m.provider}</small></span><b>{m.share}% · {m.costShare}% · {taka(m.cost)}</b><i><b className={['a', 'c2', 'y'][i] ?? 'a'} style={{ width: `${m.share}%` }} /></i></div>
            ))}
          </div>
          <div className="hq-foot">No small routing or fallback model is in use yet; one would show here with its own share.</div>
        </section>
        <section className="hq-card">
          <div className="hq-card-head"><div className="t"><h2>WhatsApp Meta fees by category</h2></div></div>
          <div className="hq-card-body hq-kv">
            {d.meta.map((m) => <div key={m.category}><span>{META[m.category]}</span><b>{m.messages.toLocaleString('en-IN')} · {taka(m.fee)}</b></div>)}
          </div>
          <div className="hq-foot">Service replies are charged per message since 1 Oct 2026.</div>
        </section>
      </div>
    </>
  );
}
