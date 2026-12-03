import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { ago, taka, when } from '../format.js';
import { Link } from '../router.jsx';
import { Dialog, Empty, Loaded, Pill, toast, useAction, useApi } from '../ui.jsx';

// Billing & credits P0 tabs: BC-01, BC-03, BC-04, BC-05, BC-06 history and the BC-10 tiles.
const changed = () => window.dispatchEvent(new Event('admin:changed'));
export const GATEWAY = { bkash: 'bKash', nagad: 'Nagad', card: 'Card', sslcommerz: 'Card', manual: 'Manual' };
const PAY_TONE = { paid: 'green', pending: 'yellow', failed: 'red', refunded: '', rejected: 'red' };
const LEDGER = { ai_reply: 'AI replies', top_up: 'Top-up', trial: 'Starter credit (free)', grant: 'Grant', adjust: 'Removed by staff', refund: 'Refund', expiry: 'Expired' };
const money = (n) => `৳${Math.abs(Number(n ?? 0)).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

// The last 12 Dhaka months, newest first, as ["2026-11", "November 2026"].
export function months() {
  const d = new Date(Date.now() + 6 * 3_600_000);
  return Array.from({ length: 12 }, (_, i) => {
    const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1));
    return [x.toISOString().slice(0, 7), x.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })];
  });
}

export function Summary({ month, onWaiting }) {
  const q = useApi(`/billing/summary?month=${month}`);
  const { reload } = q;
  useEffect(() => { window.addEventListener('admin:changed', reload); return () => window.removeEventListener('admin:changed', reload); }, [reload]);
  const d = q.data;
  if (!d) return <div className="hq-tiles hq-tiles-5" aria-busy="true">{Array.from({ length: 5 }, (_, i) => <div key={i} className="hq-tile"><span>&nbsp;</span><strong>&nbsp;</strong></div>)}</div>;
  return (
    <div className="hq-tiles hq-tiles-5">
      <div className="hq-tile"><span>Cash collected</span><strong className="num">{taka(d.cash.total)}</strong><em>Plans {taka(d.cash.plans)} · Top-ups {taka(d.cash.topups)}</em></div>
      <div className="hq-tile"><span>Credit liability</span><strong className="num">{taka(d.liability)}</strong><em>Credit sold, not used yet</em></div>
      <button type="button" className={`hq-tile${d.waiting.count ? ' warn' : ''}`} onClick={onWaiting}><span>Failed or pending</span><strong className="num">{d.waiting.count} · {taka(d.waiting.amount)}</strong><em className={d.waiting.count ? 'down' : ''}>{d.waiting.oldest ? `Oldest ${ago(d.waiting.oldest)}` : 'Nothing waiting'}</em></button>
      <div className="hq-tile"><span>Free starter credit</span><strong className="num">{taka(d.starter.amount)}</strong><em>{d.starter.shops} shops{d.starter.paidShare == null ? '' : ` · ${d.starter.paidShare}% went on to pay`}</em></div>
      <div className="hq-tile"><span>Refunds & grants</span><strong className="num">{taka(d.refundsGrants.amount)}</strong><em>{d.refundsGrants.refunds} refunds · {d.refundsGrants.grants} grants</em></div>
    </div>
  );
}

export function Payments({ month, canRefund }) {
  const q = useApi(`/billing/payments?month=${month}`);
  const [refund, setRefund] = useState(null);
  return (
    <section className="hq-card">
      <Loaded q={q}>
        {(data) => (data.payments.length === 0 ? <Empty title="No payments this month" /> : (
          <div className="hq-scroll">
            <div className="hq-table" style={{ '--cols': '140px minmax(150px, 1.3fr) minmax(200px, 2fr) 100px 100px 110px', '--min': '900px' }}>
              <div className="hq-tr th" role="row"><span>When</span><span>Shop</span><span>What</span><span>Amount</span><span>Status</span><span /></div>
              {data.payments.map((p) => (
                <div className="hq-tr" role="row" key={p.id}>
                  <span className="muted">{when(p.at)}</span>
                  <Link to={`/shops/${p.shopId}`}><strong>{p.shop || `Shop ${p.shopId}`}</strong></Link>
                  <span>{p.purpose === 'plan' ? 'Plan' : 'Top-up'} · {GATEWAY[p.gateway] ?? p.gateway}{p.trxId ? ` · TrxID ${p.trxId}` : ''}{p.reason && <span className="sub">{p.reason}</span>}</span>
                  <span className="num" style={{ color: p.status === 'refunded' ? 'var(--red)' : undefined }}>{p.status === 'refunded' ? '-' : ''}{taka(p.amount)}</span>
                  <span><Pill tone={PAY_TONE[p.status]}>{p.status[0].toUpperCase() + p.status.slice(1)}</Pill></span>
                  <span className="cell-actions">{canRefund && p.status === 'paid' && <button type="button" className="hq-btn sm" onClick={() => setRefund(p)}>Refund</button>}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </Loaded>
      <div className="hq-foot">Send the money back in bKash, Nagad or the card gateway first, then record it here. A refunded top-up takes back what is left of its credit.</div>
      {refund && <RefundDialog pay={refund} onClose={() => setRefund(null)} onDone={() => { setRefund(null); q.reload(); changed(); }} />}
    </section>
  );
}

function RefundDialog({ pay, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const act = useAction();
  const submit = (e) => {
    e.preventDefault();
    act.run(async () => {
      const r = await api(`/billing/payments/${pay.id}/refund`, { method: 'POST', body: { reason } });
      toast(r.creditRemoved ? `Refund recorded. ${taka(r.creditRemoved)} credit taken back.` : 'Refund recorded.');
      onDone();
    });
  };
  return (
    <Dialog title={`Record a refund of ${taka(pay.amount)}?`} intro={`${pay.shop}, ${pay.purpose === 'plan' ? 'plan payment' : 'top-up'} by ${GATEWAY[pay.gateway] ?? pay.gateway}${pay.trxId ? `, TrxID ${pay.trxId}` : ''}. This can't be undone here.`} onClose={onClose}>
      <form onSubmit={submit}>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        <label className="hq-field"><span>Reason (saved in the audit log)</span><input className="hq-input" required maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Paid twice, plan overcharge..." /></label>
        <div className="row">
          <button type="button" className="hq-btn" onClick={onClose}>Cancel</button>
          <button className="hq-btn dark" disabled={act.busy || !reason.trim()}>Record refund</button>
        </div>
      </form>
    </Dialog>
  );
}

export function Ledger({ month }) {
  const [page, setPage] = useState(1);
  const [hide, setHide] = useState(true);
  const q = useApi(`/billing/ledger?month=${month}&page=${page}&hideReplies=${hide ? 1 : 0}`);
  return (
    <section className="hq-card">
      <div className="hq-filters" style={{ paddingTop: 14 }}>
        <label className="hq-check"><input type="checkbox" checked={hide} onChange={(e) => { setHide(e.target.checked); setPage(1); }} /> Hide single AI reply charges</label>
      </div>
      <Loaded q={q}>
        {(data) => (data.entries.length === 0 ? <Empty title="No credit changes" /> : (
          <>
            <div className="hq-scroll">
              <div className="hq-table" style={{ '--cols': '140px minmax(150px, 1.3fr) minmax(200px, 2fr) 100px 110px', '--min': '800px' }}>
                <div className="hq-tr th" role="row"><span>When</span><span>Shop</span><span>Reason</span><span>Credit</span><span>Balance after</span></div>
                {data.entries.map((e) => (
                  <div className="hq-tr" role="row" key={e.id}>
                    <span className="muted">{when(e.at)}</span>
                    <Link to={`/shops/${e.shopId}`}><strong>{e.shop || `Shop ${e.shopId}`}</strong></Link>
                    <span>{LEDGER[e.type] ?? e.type}{e.method ? ` (${GATEWAY[e.method] ?? e.method})` : ''}{e.note && <span className="sub">{e.note}</span>}</span>
                    <span className="num" style={{ color: e.amount < 0 ? 'var(--red)' : 'var(--green)' }}>{e.amount < 0 ? '-' : '+'}{money(e.amount)}</span>
                    <span><Pill tone={e.balance <= 0 ? 'red' : e.balance < 100 ? 'yellow' : 'green'}>{e.balance < 0 ? '-' : ''}{money(e.balance)}</Pill></span>
                  </div>
                ))}
              </div>
            </div>
            <div className="hq-pager">
              <span>{data.total} changes · every credit change for every shop</span>
              <span style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="hq-btn sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
                <button type="button" className="hq-btn sm" disabled={page * data.perPage >= data.total} onClick={() => setPage(page + 1)}>Next</button>
              </span>
            </div>
          </>
        ))}
      </Loaded>
    </section>
  );
}

const RISK = { Normal: 'green', Watch: 'yellow', 'Policy needed': 'red' };

export function Liability() {
  const q = useApi('/billing/liability');
  const [open, setOpen] = useState(null);
  return (
    <section className="hq-card">
      <Loaded q={q}>
        {(data) => (
          <div className="hq-scroll">
            <div className="hq-table" style={{ '--cols': 'minmax(130px, 1fr) 100px minmax(160px, 1.5fr) 120px 120px 80px', '--min': '760px' }}>
              <div className="hq-tr th" role="row"><span>Age</span><span>Shops</span><span>Detail</span><span>Unused credit</span><span>Risk</span><span /></div>
              {data.buckets.map((b) => (
                <div key={b.key}>
                  <div className="hq-tr" role="row">
                    <span>{b.label}</span>
                    <strong>{b.count} shop{b.count === 1 ? '' : 's'}</strong>
                    <span className="muted">{b.detail}</span>
                    <span className="num">{taka(b.amount)}</span>
                    <span><Pill tone={RISK[b.risk]}>{b.risk}</Pill></span>
                    <span className="cell-actions">{b.count > 0 && b.key !== 'u30' && <button type="button" className="hq-btn sm" aria-expanded={open === b.key} onClick={() => setOpen(open === b.key ? null : b.key)}>{open === b.key ? 'Hide' : 'List'}</button>}</span>
                  </div>
                  {open === b.key && b.shops.map((s) => (
                    <div className="hq-tr sub-row" role="row" key={s.id}>
                      <span /><Link to={`/shops/${s.id}`}>{s.name}</Link><span className="muted">{s.lastUsed ? `Last used ${when(s.lastUsed)}` : 'Never used'}</span><span className="num">{taka(s.balance)}</span><span /><span />
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        )}
      </Loaded>
      <div className="hq-foot">Unused credit is money you still owe in service. Old balances may need an expiry policy. Age is the time since the shop last spent credit.</div>
    </section>
  );
}

const APPROVAL = { not_needed: ['Not needed', ''], waiting: ['Waiting', 'yellow'], done: ['Done', 'green'], rejected: ['Not approved', 'red'] };
const KIND = { grant: 'Grant', refund: 'Refund', adjust: 'Credit removed' };

// BC-05 / BC-06: refunds and grants, with large grants waiting for a second staff member.
export function RefundsGrants({ month, me }) {
  const q = useApi(`/billing/refunds-grants?month=${month}`);
  const act = useAction();
  const canAct = me.permissions.credit === true || me.permissions.credit === 'limit';
  const decide = (g, decision) => act.run(async () => {
    await api(`/billing/grants/${g.approvalId}/${decision}`, { method: 'POST', body: {} });
    toast(decision === 'approve' ? `${taka(g.amount)} added to ${g.shop}` : 'Grant not approved');
    q.reload();
    changed();
  });
  return (
    <section className="hq-card">
      {act.error && <div className="hq-error" role="alert" style={{ margin: '14px 20px' }}>{act.error}</div>}
      <Loaded q={q}>
        {(data) => (data.rows.length === 0 ? <Empty title="No refunds or grants this month" /> : (
          <div className="hq-scroll">
            <div className="hq-table" style={{ '--cols': '140px minmax(150px, 1.3fr) minmax(200px, 2fr) 100px 150px 170px', '--min': '940px' }}>
              <div className="hq-tr th" role="row"><span>When</span><span>Shop</span><span>Reason · by</span><span>Amount</span><span>Approval</span><span /></div>
              {data.rows.map((g) => {
                const [label, tone] = APPROVAL[g.approval];
                return (
                  <div className="hq-tr" role="row" key={g.id}>
                    <span className="muted">{when(g.at)}</span>
                    <Link to={`/shops/${g.shopId}`}><strong>{g.shop || `Shop ${g.shopId}`}</strong></Link>
                    <span>{KIND[g.kind] ?? g.kind}{g.reason ? ` · ${g.reason}` : ''}{g.by && <span className="sub">by {g.by}</span>}</span>
                    <span className="num" style={{ color: g.amount < 0 ? 'var(--red)' : 'var(--green)' }}>{g.amount < 0 ? '-' : '+'}{taka(Math.abs(g.amount))}</span>
                    <span><Pill tone={tone}>{label}{g.approvedBy ? ` · ${g.approvedBy}` : ''}</Pill></span>
                    <span className="cell-actions">
                      {g.approval === 'waiting' && canAct && (g.requestedById === me.id ? <span className="muted" style={{ fontSize: 12 }}>Needs someone else</span> : (
                        <>
                          <button type="button" className="hq-btn sm dark" disabled={act.busy} onClick={() => decide(g, 'approve')}>Approve</button>
                          <button type="button" className="hq-btn sm" disabled={act.busy} onClick={() => decide(g, 'reject')}>Reject</button>
                        </>
                      ))}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </Loaded>
      <div className="hq-foot">Grants over ৳1,000 by Billing or Support need a second staff member. Every entry is in the admin audit log.</div>
    </section>
  );
}
