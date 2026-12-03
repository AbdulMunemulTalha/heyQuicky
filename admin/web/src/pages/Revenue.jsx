import { useState } from 'react';
import { download } from '../api.js';
import { taka } from '../format.js';
import { Empty, Loaded, useApi } from '../ui.jsx';

const p = (n) => (n == null ? '-' : `${n}%`);
const n = (x) => (x ?? 0).toLocaleString('en-IN');
const monthName = (key, long = false) => new Date(`${key}-01T00:00:00+06:00`).toLocaleDateString('en-GB', { month: long ? 'long' : 'short', year: long ? 'numeric' : '2-digit', timeZone: 'Asia/Dhaka' });
const MOVE = [['new', 'New', 'var(--accent)'], ['expansion', 'Expansion', '#5BBF7A'], ['contraction', 'Contraction', '#F5C842'], ['churned', 'Churned', '#E5736B']];

// Revenue analytics (RV-01 to RV-06).
export default function Revenue({ me }) {
  const [month, setMonth] = useState('');
  const q = useApi(`/revenue${month ? `?month=${month}` : ''}`);
  return (
    <>
      <div className="hq-head">
        <div className="t">
          <h1>Revenue</h1>
          <p>Subscriptions and credit across every shop, last 6 months, Dhaka time</p>
        </div>
        {me.permissions?.refund && <Export />}
      </div>
      <Loaded q={q} rows={10}>{(d) => <Body d={d} month={month} setMonth={setMonth} />}</Loaded>
    </>
  );
}

// RV-06
function Export() {
  const now = new Date(Date.now() + 6 * 3_600_000).toISOString().slice(0, 7);
  const [m, setM] = useState(now);
  return (
    <div className="actions">
      <input type="month" className="hq-input sm" value={m} max={now} onChange={(e) => setM(e.target.value)} aria-label="Month to export" />
      <button type="button" className="hq-btn sm" disabled={!m} onClick={() => download(`/revenue/export.csv?month=${m}`)}>Export payments & refunds</button>
    </div>
  );
}

function Tile({ label, value, sub }) {
  return <div className="hq-tile"><span>{label}</span><strong className="num">{value}</strong>{sub && <em>{sub}</em>}</div>;
}

function Card({ title, intro, right, children, style }) {
  return (
    <section className="hq-card" style={style}>
      <div className="hq-card-head"><div className="t"><h2>{title}</h2>{intro && <p>{intro}</p>}</div>{right}</div>
      {children}
    </section>
  );
}

function Body({ d, month, setMonth }) {
  const cur = d.movements.at(-1);
  return (
    <>
      {!d.pricesSet && <p className="hq-note" style={{ marginBottom: 16 }}>Plan prices aren't set on the server (PLAN_PRICES), so MRR uses each shop's last plan payment: a monthly payment as it is, a yearly one divided by 12.</p>}
      <div className="hq-tiles">
        <Tile label="MRR" value={taka(d.mrr.value)} sub={`ARR ${taka(d.mrr.value * 12)}`} />
        <Tile label="Paying shops" value={n(d.mrr.paying)} sub={`${n(cur.newShops)} new · ${n(cur.churnedShops)} lost this month`} />
        <Tile label="Net new MRR" value={`${d.mrr.net < 0 ? '-' : '+'}${taka(Math.abs(d.mrr.net))}`} sub={`${monthName(cur.month, true)} so far`} />
        <Tile label="Logo churn" value={p(cur.logoChurn)} sub={`Revenue churn ${p(cur.revenueChurn)}`} />
        <Tile label="Revenue per shop" value={d.arpa.value == null ? '-' : taka(d.arpa.value)} sub={`${n(d.arpa.shops)} active shops in ${monthName(d.arpa.month)}`} />
        <Tile label="Free to paid" value={p(d.conversionAll.pct)} sub={d.conversionAll.medianDays == null ? 'No payments yet' : `Median ${Math.round(d.conversionAll.medianDays)} days to pay`} />
      </div>
      <Movements list={d.movements} />
      <div className="hq-grid-2" style={{ marginTop: 20 }}>
        <Churn list={d.movements} churn={d.churn} />
        <Reasons churn={d.churn} />
      </div>
      <Cohorts list={d.cohorts} />
      <Arpa a={d.arpa} month={month} setMonth={setMonth} months={d.months} />
      <Conversion list={d.conversion} />
    </>
  );
}

// RV-01
function Movements({ list }) {
  const up = Math.max(1, ...list.map((m) => m.new + m.expansion));
  const down = Math.max(1, ...list.map((m) => m.contraction + m.churned));
  const scale = Math.max(up, down);
  const any = list.some((m) => m.new || m.expansion || m.contraction || m.churned);
  return (
    <Card title="MRR movements" style={{ marginTop: 20 }} intro="Gains above the line, losses below, net change on top. The last month is so far."
      right={<span className="hq-legend">{MOVE.map(([k, l, c]) => <span key={k}><i style={{ background: c }} />{l}</span>)}</span>}>
      {!any ? <Empty title="No MRR changes yet">Movements show once shops pay for a plan.</Empty> : (
        <div className="hq-card-body">
          <div className="hq-moves" role="img" aria-label="MRR gained and lost per month">
            {list.map((m) => (
              <div key={m.month} className="m" title={MOVE.map(([k, l]) => `${l} ${taka(m[k])}`).join(', ')}>
                <b className={`net ${m.net < 0 ? 'neg' : ''}`}>{m.net < 0 ? '-' : '+'}{taka(Math.abs(m.net))}</b>
                <div className="up">{MOVE.slice(0, 2).map(([k, , c]) => <i key={k} style={{ height: `${(m[k] / scale) * 100}%`, background: c }} />)}</div>
                <div className="down">{MOVE.slice(2).map(([k, , c]) => <i key={k} style={{ height: `${(m[k] / scale) * 100}%`, background: c }} />)}</div>
                <span>{monthName(m.month)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="hq-scroll"><div className="hq-table" style={{ '--cols': '90px repeat(6, minmax(90px, 1fr))', '--min': '700px' }}>
        <div className="hq-tr th" role="row"><span>Month</span><span className="r">Start MRR</span>{MOVE.map(([k, l]) => <span key={k} className="r">{l}</span>)}<span className="r">End MRR</span></div>
        {list.map((m) => (
          <div className="hq-tr" role="row" key={m.month}>
            <span>{monthName(m.month)}</span><span className="r num">{taka(m.startMrr)}</span>
            {MOVE.map(([k]) => <span key={k} className="r num">{m[k] ? `${k === 'contraction' || k === 'churned' ? '-' : '+'}${taka(m[k])}` : '-'}</span>)}
            <span className="r num"><b>{taka(m.endMrr)}</b></span>
          </div>
        ))}
      </div></div>
    </Card>
  );
}

// RV-02
function Churn({ list }) {
  return (
    <Card title="Churn" intro="Logo: paying shops at the start of the month that stopped paying. Revenue: MRR lost to churn and downgrades.">
      <div className="hq-scroll"><div className="hq-table" style={{ '--cols': '64px minmax(56px, 1fr) minmax(44px, 1fr) minmax(70px, 1fr) minmax(76px, 1fr)', '--min': '340px' }}>
        <div className="hq-tr th" role="row"><span>Month</span><span className="r">Paying</span><span className="r">Lost</span><span className="r">Logo</span><span className="r">Revenue</span></div>
        {list.map((m) => (
          <div className="hq-tr" role="row" key={m.month}>
            <span>{monthName(m.month)}</span><span className="r num">{n(m.payingStart)}</span><span className="r num">{n(m.churnedShops)}</span>
            <span className="r num">{p(m.logoChurn)}</span><span className="r num">{p(m.revenueChurn)}</span>
          </div>
        ))}
      </div></div>
    </Card>
  );
}

function Reasons({ churn }) {
  const top = Math.max(1, ...churn.reasons.map((r) => r.n));
  return (
    <Card title="Why shops left" intro={`${n(churn.left)} shops marked churned in these 6 months, with the reason staff or the owner gave.`}>
      {churn.reasons.length === 0 ? <Empty title="No churned shops">Mark a shop churned from its page to record why.</Empty> : (
        <div className="hq-card-body hq-funnel">
          {churn.reasons.map((r) => (
            <div key={r.reason}><span>{r.reason}</span><b className="num">{n(r.n)}</b><i><b style={{ width: `${(r.n / top) * 100}%`, background: '#E5736B' }} /></i><em /></div>
          ))}
        </div>
      )}
    </Card>
  );
}

// RV-03
function Cohorts({ list }) {
  const tone = (x) => (x == null ? undefined : x >= 100
    ? { background: `color-mix(in srgb, #3FA36B ${Math.min(85, 25 + (x - 100))}%, #F4F4F0)`, color: x > 140 ? '#fff' : undefined }
    : { background: `color-mix(in srgb, #E5736B ${Math.min(80, 15 + (100 - x) * 0.7)}%, #F4F4F0)`, color: x < 30 ? '#fff' : undefined });
  return (
    <Card title="Net revenue retention" style={{ marginTop: 20 }} intro="Each row is a sign-up month. Cells are that month's plan and credit money from the cohort as a share of its first month with money in. Green is above 100%.">
      <div className="hq-scroll"><div className="hq-heat" style={{ '--n': 7 }}>
        <span className="h">Signed up</span><span className="h r">Shops</span><span className="h r">First month</span>
        {Array.from({ length: 6 }, (_, i) => <span key={i} className="h">Month {i + 1}</span>)}
        {list.map((c) => [
          <span key={`${c.month}m`}>{monthName(c.month)}</span>,
          <span key={`${c.month}s`} className="r num">{c.shops}</span>,
          <span key={`${c.month}b`} className="r num">{c.base ? taka(c.base) : '-'}</span>,
          ...Array.from({ length: 6 }, (_, i) => {
            const x = c.cells[i];
            return <span key={`${c.month}${i}`} className={x == null ? 'cell muted' : 'cell'} style={tone(x)}>{i >= c.cells.length ? '' : x == null ? '-' : `${x}%`}</span>;
          }),
        ])}
      </div></div>
    </Card>
  );
}

// RV-04
function Arpa({ a, month, setMonth, months }) {
  const table = (title, rows, plan) => (
    <div className="hq-scroll"><div className="hq-table" style={{ '--cols': plan ? 'minmax(110px, 1.3fr) 60px 90px 90px 100px' : 'minmax(110px, 1.3fr) 60px 90px', '--min': plan ? '460px' : '280px' }}>
      <div className="hq-tr th" role="row"><span>{title}</span><span className="r">Shops</span><span className="r">Per shop</span>{plan && <><span className="r">Plan MRR</span><span className="r">Avg credit</span></>}</div>
      {rows.map((r) => (
        <div className="hq-tr" role="row" key={r.key}><span>{r.label.charAt(0).toUpperCase() + r.label.slice(1)}</span><span className="r num">{n(r.shops)}</span><span className="r num">{taka(r.arpa)}</span>
          {plan && <><span className="r num">{taka(r.mrr)}</span><span className="r num">{taka(r.avgCredit)}</span></>}</div>
      ))}
    </div></div>
  );
  return (
    <Card title="Revenue per shop" style={{ marginTop: 20 }} intro={`${taka(a.revenue)} from ${n(a.shops)} active shops in ${monthName(a.month, true)} (paying for a plan or paid anything that month). Avg credit is top-ups per shop.`}
      right={(
        <select className="hq-select sm" value={month || a.month} onChange={(e) => setMonth(e.target.value)} aria-label="Month">
          {[...months].reverse().map((m) => <option key={m} value={m}>{monthName(m, true)}</option>)}
        </select>
      )}>
      {a.shops === 0 ? <Empty title="No paying shops this month" /> : (
        <div className="hq-arpa">
          {table('Plan', a.byPlan, true)}
          {table('Business type', a.byType)}
          {table('City', a.byCity)}
        </div>
      )}
    </Card>
  );
}

// RV-05
function Conversion({ list }) {
  return (
    <Card title="Free to paid" style={{ marginTop: 20 }} intro="By sign-up month: shops that used their starter credit, and shops that made any payment.">
      <div className="hq-scroll"><div className="hq-table" style={{ '--cols': '90px 70px 110px 70px 90px 130px 110px', '--min': '700px' }}>
        <div className="hq-tr th" role="row"><span>Signed up</span><span className="r">Shops</span><span className="r">Used starter</span><span className="r">Paid</span><span className="r">Paid %</span><span className="r">Paid after starter</span><span className="r">Days to pay</span></div>
        {list.map((c) => (
          <div className="hq-tr" role="row" key={c.month}>
            <span>{monthName(c.month)}</span><span className="r num">{n(c.shops)}</span><span className="r num">{n(c.usedStarter)}</span><span className="r num">{n(c.paid)}</span>
            <span className="r num">{p(c.paidPct)}</span><span className="r num">{p(c.paidAfterStarterPct)}</span><span className="r num">{c.medianDays == null ? '-' : `${Math.round(c.medianDays)} days`}</span>
          </div>
        ))}
      </div></div>
    </Card>
  );
}
