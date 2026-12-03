import { useState } from 'react';
import { api } from '../api.js';
import { ago, taka, when } from '../format.js';
import { Link } from '../router.jsx';
import { Empty, Loaded, Pill, toast, useAction, useApi } from '../ui.jsx';
import { GATEWAY } from './BillingTabs.jsx';

// BC-08 invoices and BC-09 spend cap hits.
const SENT = { emailed: ['Emailed', 'green'], no_email: ['No email', 'yellow'], failed: ['Email failed', 'red'], pending: ['Not sent yet', ''] };
const HOW = { still_off: ['Still off', 'red'], cap_raised: ['Cap raised', 'green'], cap_removed: ['Cap removed', 'green'], month_reset: ['Month reset', ''] };
const tel = (p) => (p ? `tel:${p}` : null);
const wa = (p) => { const d = String(p ?? '').replace(/\D/g, ''); return d ? `https://wa.me/${d.startsWith('0') ? `88${d}` : d}` : null; };

function offFor(e) {
  const ms = new Date(e.endedAt ?? Date.now()) - new Date(e.startedAt);
  const h = Math.round(ms / 3_600_000);
  if (h < 1) return 'under an hour';
  if (h < 48) return `${h} hour${h === 1 ? '' : 's'}`;
  return `${Math.round(h / 24)} days`;
}

export function InvoiceActions({ inv, onDone }) {
  const act = useAction();
  const resend = () => act.run(async () => {
    await api(`/billing/invoices/${inv.id}/resend`, { method: 'POST' });
    toast(`Invoice ${inv.number} emailed to ${inv.email}`);
    onDone?.();
  });
  const whatsapp = () => act.run(async () => {
    const r = await api(`/billing/invoices/${inv.id}/whatsapp`, { method: 'POST' });
    window.open(r.url, '_blank', 'noopener');
    onDone?.();
  });
  return (
    <span className="cell-actions">
      <a className="hq-btn sm" href={`/admin-api/billing/invoices/${inv.id}/view`} target="_blank" rel="noreferrer" title="Opens the invoice. Print it or save it as PDF.">PDF</a>
      <button type="button" className="hq-btn sm" disabled={act.busy || !inv.email} title={inv.email ? `Email it to ${inv.email}` : 'The owner has no email'} onClick={resend}>Resend</button>
      <button type="button" className="hq-btn sm" disabled={act.busy || !inv.whatsapp} title={inv.whatsapp ? 'Send the link on WhatsApp' : 'The owner has no mobile number'} onClick={whatsapp}>WhatsApp</button>
      {act.error && <span className="sub" role="alert" style={{ color: 'var(--red)' }}>{act.error}</span>}
    </span>
  );
}

export function InvoiceTable({ invoices, showShop = true, onDone }) {
  const cols = showShop ? '130px minmax(150px, 1.3fr) minmax(170px, 1.6fr) 100px minmax(120px, 1fr) 260px' : '130px minmax(170px, 1.6fr) 100px minmax(120px, 1fr) 260px';
  return (
    <div className="hq-scroll">
      <div className="hq-table" style={{ '--cols': cols, '--min': showShop ? '1000px' : '820px' }}>
        <div className="hq-tr th" role="row"><span>Invoice</span>{showShop && <span>Shop</span>}<span>What</span><span>Amount</span><span>Sent</span><span /></div>
        {invoices.map((i) => {
          const [label, tone] = SENT[i.status] ?? [i.status, ''];
          return (
            <div className="hq-tr" role="row" key={i.id}>
              <span><strong className="mono" style={{ fontSize: 12 }}>{i.number}</strong><span className="sub">{when(i.paidAt)}</span></span>
              {showShop && <Link to={`/shops/${i.shopId}`}><strong>{i.shop || `Shop ${i.shopId}`}</strong></Link>}
              <span>{i.item}<span className="sub">{GATEWAY[i.gateway] ?? i.gateway}{i.trxId ? ` · TrxID ${i.trxId}` : ''}</span></span>
              <span className="num">{taka(i.amount)}</span>
              <span><Pill tone={tone}>{label}</Pill><span className="sub" title={i.error || undefined}>{i.status === 'emailed' ? i.email : i.status === 'failed' ? i.error : i.sends ? `Sent ${i.sends}×` : ''}</span></span>
              <InvoiceActions inv={i} onDone={onDone} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function Invoices({ month }) {
  const [status, setStatus] = useState('');
  const q = useApi(`/billing/invoices?month=${month}${status ? `&status=${status}` : ''}`);
  const c = q.data?.counts ?? {};
  return (
    <section className="hq-card">
      <div className="hq-card-head">
        <div className="t">
          <h2>Invoices</h2>
          <p>One for every paid payment, in English and Bangla, with PixHeads' legal details. Emailed to the owner when the payment comes in.</p>
        </div>
        <select className="hq-select sm" aria-label="Sent status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All ({Object.values(c).reduce((s, n) => s + n, 0)})</option>
          <option value="emailed">Emailed ({c.emailed ?? 0})</option>
          <option value="no_email">No email ({c.no_email ?? 0})</option>
          <option value="failed">Email failed ({c.failed ?? 0})</option>
          <option value="pending">Not sent yet ({c.pending ?? 0})</option>
        </select>
      </div>
      <Loaded q={q}>
        {(data) => (data.invoices.length === 0 ? <Empty title="No invoices this month">Invoices are made a minute after a payment is marked paid.</Empty>
          : <InvoiceTable invoices={data.invoices} onDone={q.reload} />)}
      </Loaded>
      <div className="hq-foot">PDF opens the invoice; use Print, then Save as PDF. Payments from before invoices started have one but weren't emailed. Bounces aren't tracked yet: "Emailed" means Resend accepted it.</div>
    </section>
  );
}

function Contacted({ e, onDone }) {
  const act = useAction();
  if (e.contactedAt) return <span className="sub">Contacted {ago(e.contactedAt)}{e.contactedBy ? ` by ${e.contactedBy}` : ''}</span>;
  const mark = () => act.run(async () => {
    await api(`/billing/caps/${e.id}/contacted`, { method: 'POST' });
    toast('Marked as contacted');
    onDone();
  });
  return <button type="button" className="hq-btn sm dark" disabled={act.busy} onClick={mark}>Mark contacted</button>;
}

export function CapTable({ events, showShop = true, onDone }) {
  const cols = showShop ? 'minmax(160px, 1.4fr) 140px 110px 120px 130px minmax(250px, 1.6fr)' : '140px 110px 120px 130px minmax(250px, 1.6fr)';
  return (
    <div className="hq-scroll">
      <div className="hq-table" style={{ '--cols': cols, '--min': showShop ? '980px' : '800px' }}>
        <div className="hq-tr th" role="row">{showShop && <span>Shop</span>}<span>AI stopped</span><span>Cap</span><span>Off for</span><span>How it ended</span><span /></div>
        {events.map((e) => {
          const [label, tone] = HOW[e.how] ?? [e.how, ''];
          return (
            <div className="hq-tr" role="row" key={e.id}>
              {showShop && <Link to={`/shops/${e.shopId}`}><strong>{e.shop || `Shop ${e.shopId}`}</strong>{e.ownerName && <span className="sub">{e.ownerName}</span>}</Link>}
              <span className="muted">{when(e.startedAt)}</span>
              <span className="num">{taka(e.cap)}<span className="sub">spent {taka(e.spent)}</span></span>
              <span>{offFor(e)}{e.open ? <span className="sub">so far</span> : null}</span>
              <span><Pill tone={tone}>{label}</Pill></span>
              <span className="cell-actions">
                {e.open && (
                  <>
                    {tel(e.phone) && <a className="hq-btn sm" href={tel(e.phone)}>Call</a>}
                    {wa(e.phone) && <a className="hq-btn sm" href={wa(e.phone)} target="_blank" rel="noreferrer">WhatsApp</a>}
                    <Contacted e={e} onDone={onDone} />
                  </>
                )}
                {!e.open && e.contactedAt && <span className="sub">Contacted by {e.contactedBy}</span>}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function SpendCaps({ month }) {
  const q = useApi(`/billing/caps?month=${month}`);
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t">
        <h2>Spend caps hit</h2>
        <p>{q.data ? `${q.data.stillOff} shop${q.data.stillOff === 1 ? '' : 's'} with the AI still off. ` : ''}The AI stops when a shop's monthly AI spend reaches the cap the owner set. Still-off shops are listed first, from any month.</p>
      </div></div>
      <Loaded q={q}>
        {(data) => (data.events.length === 0 ? <Empty title="No shop hit its cap this month">When a shop's AI stops at its spend cap, it shows up here.</Empty>
          : <CapTable events={data.events} onDone={q.reload} />)}
      </Loaded>
      <div className="hq-foot">The owner raises or removes the cap in Settings › Billing. It ends by itself when the month turns over.</div>
    </section>
  );
}

// Shop detail › Billing: the shop's invoices and cap hits.
export function ShopInvoicesCaps({ shopId }) {
  const q = useApi(`/shops/${shopId}/invoices-caps`);
  return (
    <Loaded q={q}>
      {(d) => (
        <>
          <section className="hq-card" style={{ marginTop: 20 }}>
            <div className="hq-card-head"><div className="t">
              <h2>AI spend cap</h2>
              <p>{d.cap?.cap ? `Cap ${taka(d.cap.cap)} a month · spent ${taka(d.cap.spent)} so far this month` : `No monthly cap · spent ${taka(d.cap?.spent ?? 0)} so far this month`}</p>
            </div></div>
            {d.caps.length === 0 ? <Empty title="Never hit its cap" /> : <CapTable events={d.caps} showShop={false} onDone={q.reload} />}
          </section>
          <section className="hq-card" style={{ marginTop: 20 }}>
            <div className="hq-card-head"><div className="t"><h2>Invoices</h2><p>Every paid payment, newest first.</p></div></div>
            {d.invoices.length === 0 ? <Empty title="No invoices yet" /> : <InvoiceTable invoices={d.invoices} showShop={false} onDone={q.reload} />}
          </section>
        </>
      )}
    </Loaded>
  );
}
