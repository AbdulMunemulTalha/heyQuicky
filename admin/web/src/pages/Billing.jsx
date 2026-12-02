import { useState } from 'react';
import { api } from '../api.js';
import { taka, when } from '../format.js';
import { Link } from '../router.jsx';
import { Dialog, Empty, Loaded, Pill, toast, useAction, useApi } from '../ui.jsx';

const TABS = [
  ['payments', 'Payments', false],
  ['failed', 'Failed & pending', true],
  ['plans', 'Plan requests', true],
  ['ledger', 'Credit ledger', false],
  ['liability', 'Credit liability', false],
  ['refunds', 'Refunds & grants', true],
  ['invoices', 'Invoices', false],
  ['caps', 'Spend caps hit', false],
];
const PLAN = (p) => (p ? `${p[0].toUpperCase()}${p.slice(1)}` : 'Starter');
const changed = () => window.dispatchEvent(new Event('admin:changed'));

// BC-02 (manual top-ups) and BC-07 (plan changes). The other tabs arrive in Phase 1c.
export default function Billing({ me }) {
  const [tab, setTab] = useState('failed');
  return (
    <>
      <div className="hq-head">
        <div className="t">
          <h1>Billing & credits</h1>
          <p>Payments waiting for a check, and plan changes shops asked for.</p>
        </div>
      </div>
      <div className="hq-tabs" role="tablist">
        {TABS.map(([key, text, on]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} disabled={!on} title={on ? undefined : 'Coming in a later phase'} onClick={() => setTab(key)}>{text}</button>
        ))}
      </div>
      {tab === 'failed' && <Topups canAct={me.permissions.refund === true} />}
      {tab === 'plans' && <PlanRequests canAct={me.permissions.plan === true} />}
      {tab === 'refunds' && <Grants me={me} />}
    </>
  );
}

function Topups({ canAct }) {
  const q = useApi('/billing/failed');
  const [dialog, setDialog] = useState(null);
  const act = useAction();
  const approve = (t) => act.run(async () => {
    await api(`/billing/topups/${t.id}/approve`, { method: 'POST', body: { reason: 'TrxID checked' } });
    toast(`${taka(t.amount)} added to ${t.shop || `shop ${t.shopId}`}`);
    q.reload();
    changed();
  });
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t">
        <h2>bKash and Nagad top-ups to check</h2>
        <p>Find the TrxID in the merchant app. Mark as paid adds the credit and tells the shop.</p>
      </div></div>
      {act.error && <div className="hq-error" role="alert" style={{ margin: '0 20px 14px' }}>{act.error}</div>}
      <Loaded q={q}>
        {(data) => (data.topups.length === 0 ? <Empty title="Nothing waiting">New bKash and Nagad top-ups show up here.</Empty> : (
          <div className="hq-scroll">
            <div className="hq-table" style={{ '--cols': 'minmax(160px, 1.6fr) 100px 100px minmax(130px, 1.2fr) 130px minmax(150px, 1.3fr) 210px', '--min': '1060px' }}>
              <div className="hq-tr th" role="row"><span>Shop</span><span>Amount</span><span>Method</span><span>TrxID</span><span>Sent</span><span>Problem</span><span /></div>
              {data.topups.map((t) => (
                <div className="hq-tr" role="row" key={t.id}>
                  <span><strong>{t.shop || 'Unnamed shop'}</strong><span className="sub">Shop {t.shopId}</span></span>
                  <span className="num">{taka(t.amount)}</span>
                  <span style={{ textTransform: 'capitalize' }}>{t.gateway}</span>
                  <span className="mono" style={{ fontSize: 12, color: 'var(--ink)' }}>{t.trxId}</span>
                  <span className="muted">{when(t.at)}</span>
                  <span><Pill tone="yellow">{t.problem}</Pill></span>
                  <span className="cell-actions">
                    {canAct ? (
                      <>
                        <button type="button" className="hq-btn sm dark" disabled={act.busy} onClick={() => approve(t)}>Mark as paid</button>
                        <button type="button" className="hq-btn sm" disabled={act.busy} onClick={() => setDialog(t)}>Reject</button>
                      </>
                    ) : <span className="muted" style={{ fontSize: 12 }}>Billing or Founder</span>}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </Loaded>
      <div className="hq-foot">Card top-ups through the payment gateway are credited automatically and don't appear here.</div>
      {dialog && <RejectDialog topup={dialog} onClose={() => setDialog(null)} onDone={() => { setDialog(null); q.reload(); changed(); }} />}
    </section>
  );
}

function RejectDialog({ topup, onClose, onDone }) {
  const [reason, setReason] = useState('Payment not found');
  const act = useAction();
  const submit = (e) => {
    e.preventDefault();
    act.run(async () => {
      await api(`/billing/topups/${topup.id}/reject`, { method: 'POST', body: { reason } });
      toast('Top-up rejected. The shop was told.');
      onDone();
    });
  };
  return (
    <Dialog title="Reject this top-up?" intro={`${taka(topup.amount)} by ${topup.gateway}, TrxID ${topup.trxId}. The shop gets a message asking them to check the TrxID and send it again.`} onClose={onClose}>
      <form onSubmit={submit}>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        <label className="hq-field"><span>Reason (saved in the audit log)</span><input className="hq-input" required value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <div className="row">
          <button type="button" className="hq-btn" onClick={onClose}>Cancel</button>
          <button className="hq-btn dark" disabled={act.busy}>Reject</button>
        </div>
      </form>
    </Dialog>
  );
}

function PlanRequests({ canAct }) {
  const q = useApi('/billing/plan-requests');
  const [dialog, setDialog] = useState(null);
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t">
        <h2>Plan change requests</h2>
        <p>Shops asked for these on their Plan page. Set the plan once they've paid.</p>
      </div></div>
      <Loaded q={q}>
        {(data) => (data.requests.length === 0 ? <Empty title="No requests">When a shop asks to change plan, it shows up here.</Empty> : (
          <div className="hq-scroll">
            <div className="hq-table" style={{ '--cols': 'minmax(180px, 1.6fr) 110px minmax(160px, 1.3fr) minmax(150px, 1.2fr) 130px', '--min': '820px' }}>
              <div className="hq-tr th" role="row"><span>Shop</span><span>Now</span><span>Wants</span><span>Asked</span><span /></div>
              {data.requests.map((r) => (
                <div className="hq-tr" role="row" key={r.shopId}>
                  <span><strong>{r.shop || 'Unnamed shop'}</strong><span className="sub">Shop {r.shopId}</span></span>
                  <span><Pill>{PLAN(r.plan)}</Pill></span>
                  <span><Pill tone="blue">{PLAN(r.request.plan)}</Pill> <span className="muted">{r.request.period ?? 'monthly'}</span></span>
                  <span className="muted">{when(r.request.at)}{r.request.by ? ` · ${r.request.by}` : ''}</span>
                  <span className="cell-actions">{canAct && <button type="button" className="hq-btn sm dark" onClick={() => setDialog(r)}>Set plan</button>}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </Loaded>
      {dialog && <PlanDialog req={dialog} onClose={() => setDialog(null)} onDone={() => { setDialog(null); q.reload(); changed(); }} />}
    </section>
  );
}

function PlanDialog({ req, onClose, onDone }) {
  const [form, setForm] = useState({ plan: req.request.plan ?? 'growth', period: req.request.period === 'yearly' ? 'yearly' : 'monthly', reason: '' });
  const act = useAction();
  const submit = (e) => {
    e.preventDefault();
    act.run(async () => {
      const r = await api(`/shops/${req.shopId}/plan`, { method: 'POST', body: form });
      toast(`${req.shop} is on ${PLAN(r.plan)} now`);
      onDone();
    });
  };
  return (
    <Dialog title={`Set plan for ${req.shop}`} intro="The shop is told straight away. The change is saved in the audit log." onClose={onClose}>
      <form onSubmit={submit}>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        <div className="hq-two">
          <label className="hq-field"><span>Plan</span>
            <select className="hq-select" value={form.plan} onChange={(e) => setForm({ ...form, plan: e.target.value })}>
              {['starter', 'growth', 'pro'].map((p) => <option key={p} value={p}>{PLAN(p)}</option>)}
            </select>
          </label>
          <label className="hq-field"><span>Billed</span>
            <select className="hq-select" value={form.period} onChange={(e) => setForm({ ...form, period: e.target.value })}>
              <option value="monthly">Monthly</option>
              <option value="yearly">Yearly</option>
            </select>
          </label>
        </div>
        <label className="hq-field"><span>Reason or payment reference</span><input className="hq-input" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="e.g. bKash TrxID 9K3..." /></label>
        <div className="row">
          <button type="button" className="hq-btn" onClick={onClose}>Cancel</button>
          <button className="hq-btn dark" disabled={act.busy}>Set plan</button>
        </div>
      </form>
    </Dialog>
  );
}

// BC-06: credit grants over the ৳1,000 limit wait here for a second staff member.
function Grants({ me }) {
  const q = useApi('/billing/grants');
  const act = useAction();
  const canAct = me.permissions.credit === true || me.permissions.credit === 'limit';
  const decide = (g, decision) => act.run(async () => {
    await api(`/billing/grants/${g.id}/${decision}`, { method: 'POST', body: {} });
    toast(decision === 'approve' ? `${taka(g.amount)} added to ${g.shop}` : 'Grant not approved');
    q.reload();
    changed();
  });
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t">
        <h2>Credit grants waiting for approval</h2>
        <p>Grants over ৳1,000 by Billing or Support need a second staff member. You can't approve your own.</p>
      </div></div>
      {act.error && <div className="hq-error" role="alert" style={{ margin: '0 20px 14px' }}>{act.error}</div>}
      <Loaded q={q}>
        {(data) => (data.grants.length === 0 ? <Empty title="Nothing waiting">Large grants show up here until someone approves them.</Empty> : (
          <div className="hq-scroll">
            <div className="hq-table" style={{ '--cols': 'minmax(160px, 1.5fr) 100px minmax(160px, 1.5fr) 130px 130px 200px', '--min': '960px' }}>
              <div className="hq-tr th" role="row"><span>Shop</span><span>Amount</span><span>Reason</span><span>Asked by</span><span>When</span><span /></div>
              {data.grants.map((g) => (
                <div className="hq-tr" role="row" key={g.id}>
                  <span><Link to={`/shops/${g.shopId}`}><strong>{g.shop || `Shop ${g.shopId}`}</strong></Link><span className="sub">Balance {taka(g.balance)}</span></span>
                  <span className="num">{taka(g.amount)}</span>
                  <span>{g.reason}{g.note && <span className="sub">{g.note}</span>}</span>
                  <span>{g.requestedBy}</span>
                  <span className="muted">{when(g.at)}</span>
                  <span className="cell-actions">
                    {!canAct ? <span className="muted" style={{ fontSize: 12 }}>Billing, Support or Founder</span>
                      : g.requestedById === me.id ? <span className="muted" style={{ fontSize: 12 }}>Needs someone else</span> : (
                        <>
                          <button type="button" className="hq-btn sm dark" disabled={act.busy} onClick={() => decide(g, 'approve')}>Approve</button>
                          <button type="button" className="hq-btn sm" disabled={act.busy} onClick={() => decide(g, 'reject')}>Reject</button>
                        </>
                      )}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </Loaded>
    </section>
  );
}
