import { useState } from 'react';
import { api } from '../api.js';
import { when } from '../format.js';
import { go } from '../router.jsx';
import { Dialog, Empty, Loaded, Pill, toast, useAction, useApi } from '../ui.jsx';

const taka = (n) => (n == null ? '-' : `৳${Math.round(n).toLocaleString('en-IN')}`);
const PLAN = { starter: 'Starter', growth: 'Growth', pro: 'Pro' };

// LD-19: shops that paid and stopped, on the Churned / lost tab.
export function WinBack({ me }) {
  const q = useApi('/leads/winback');
  const act = useAction();
  const [ask, setAsk] = useState(null);
  const [amount, setAmount] = useState(false);
  const canOffer = me.permissions?.credit === true || me.permissions?.credit === 'limit';
  const canSet = me.permissions?.settings === true;
  return (
    <Loaded q={q} rows={4}>{(d) => (
      <section className="hq-card" style={{ marginBottom: 20 }}>
        <div className="hq-card-head">
          <div className="t"><h2>Win back</h2>
            <p>Shops that paid before and haven&apos;t paid for {d.lapseDays} days, or were marked churned. {d.summary.shops} shops, {taka(d.summary.lostRevenue)} paid in total; {d.summary.offered} got an offer, {d.summary.cameBack} paid again after it.</p></div>
          <div className="actions">
            <span className="muted" style={{ fontSize: 13 }}>Offer: <strong>{taka(d.amount)} AI credit</strong></span>
            {canSet && <button type="button" className="hq-btn sm" onClick={() => setAmount(true)}>Change</button>}
          </div>
        </div>
        <div className="hq-lock" style={{ margin: '0 20px 12px' }}>
          {d.automations.length
            ? `Automation: ${d.automations.map((a) => `"${a.name}" (${a.on ? 'on' : 'off'})`).join(', ')} sends the offer to churned leads; the credit is added once its message goes out.`
            : 'To send offers automatically, add a nudge on the Churned stage whose message has {offer} (Leads › Nudges). The credit is added once that message goes out.'}
          {` One offer per shop every ${d.gapDays} days.`}
        </div>
        {act.error && <p className="hq-error" role="alert" style={{ margin: '0 20px' }}>{act.error}</p>}
        {d.rows.length === 0 ? <Empty title="No churned paying shops">Shops show here when a paying shop stops paying.</Empty> : (
          <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(160px, 1.4fr) minmax(150px, 1.2fr) 110px 100px 140px minmax(160px, 1.2fr) 190px', '--min': '1050px' }}>
            <div className="hq-tr th" role="row"><span>Shop</span><span>Owner</span><span>Last paid</span><span className="r">Paid in total</span><span>Why they left</span><span>Offer</span><span /></div>
            {d.rows.map((r) => (
              <div className="hq-tr" role="row" key={r.shopId}>
                <span><strong>{r.shop}</strong><span className="sub">{PLAN[r.plan] ?? r.plan}{r.markedChurned ? ' · marked churned' : ''}</span></span>
                <span>{r.lead?.name || '-'}<span className="sub">{r.lead?.phone || ''}{r.lead?.dnc ? ' · do not contact' : ''}</span></span>
                <span>{when(r.lastPaid)}<span className="sub">{r.daysSince} days ago</span></span>
                <span className="r num">{taka(r.totalPaid)}<span className="sub">{r.payments} payments</span></span>
                <span className="muted">{r.reason ?? 'Not recorded'}</span>
                <span>{r.offer ? <>{taka(r.offer.amount)} {when(r.offer.at)}{r.offer.cameBack && <> <Pill tone="green">Paid again</Pill></>}<span className="sub">{r.offer.via === 'automation' ? 'by the automation' : r.offer.by}</span></> : <span className="muted">None yet</span>}</span>
                <span className="cell-actions">
                  {canOffer && r.canOffer && <button type="button" className="hq-btn sm dark" disabled={act.busy} onClick={() => setAsk(r)}>Give offer</button>}
                  <button type="button" className="hq-btn sm" onClick={() => go(`/shops/${r.shopId}`)}>Open shop</button>
                </span>
              </div>
            ))}
          </div></div>
        )}
        {ask && (
          <Dialog title={`Give ${ask.shop} the win-back offer`} intro={`Adds ${taka(d.amount)} AI credit to the shop now and tells the seller in their notifications. Logged as a credit grant.`} onClose={() => setAsk(null)}>
            <div className="row"><button type="button" className="hq-btn" onClick={() => setAsk(null)}>Cancel</button>
              <button type="button" className="hq-btn dark" disabled={act.busy} onClick={() => act.run(async () => { await api(`/leads/winback/${ask.shopId}/offer`, { method: 'POST', body: {} }); setAsk(null); toast(`${taka(d.amount)} added to ${ask.shop}`); q.reload(); })}>Give {taka(d.amount)}</button></div>
          </Dialog>
        )}
        {amount && <AmountDialog value={d.amount} onClose={() => setAmount(false)} onDone={() => { setAmount(false); q.reload(); }} />}
      </section>
    )}</Loaded>
  );
}

function AmountDialog({ value, onClose, onDone }) {
  const [v, setV] = useState(String(value));
  const act = useAction();
  return (
    <Dialog title="Win-back offer" intro="The AI credit a churned shop gets, from the list or the automation. Shops that already got an offer keep theirs." onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); act.run(async () => { await api('/leads/winback/amount', { method: 'PUT', body: { credit: Number(v) } }); toast('Offer saved'); onDone(); }); }}>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        <label className="hq-field"><span>AI credit (৳)</span><input className="hq-input num" inputMode="numeric" value={v} onChange={(e) => setV(e.target.value)} /></label>
        <div className="row"><button type="button" className="hq-btn" onClick={onClose}>Cancel</button><button className="hq-btn dark" disabled={act.busy}>Save</button></div>
      </form>
    </Dialog>
  );
}

// LD-20: new leads posted to the sales channel.
export function LeadAlerts({ me }) {
  const q = useApi('/lead-alerts');
  return <Loaded q={q} rows={3}>{(d) => <LeadAlertsBody d={d} canEdit={me.permissions?.export_leads === true} onSaved={q.reload} />}</Loaded>;
}

function LeadAlertsBody({ d, canEdit, onSaved }) {
  const [form, setForm] = useState({ on: d.on, triggers: d.triggers });
  const act = useAction();
  const save = (e) => { e.preventDefault(); act.run(async () => { await api('/lead-alerts', { method: 'PUT', body: form }); toast(form.on ? 'New lead alerts on' : 'New lead alerts off'); onSaved(); }); };
  const channel = d.delivery === 'whatsapp' ? 'the team WhatsApp numbers' : d.delivery === 'both' ? 'Slack and the team WhatsApp numbers' : 'Slack';
  const ready = d.delivery === 'whatsapp' ? d.whatsappReady : d.slackReady || (d.delivery === 'both' && d.whatsappReady);
  return (
    <section className="hq-card" style={{ marginBottom: 20 }}>
      <div className="hq-card-head"><div className="t"><h2>New lead alerts</h2><p>Each new lead posted to {channel} as it happens (within a minute). Where alerts go is set in Platform settings › Alerts.</p></div>
        <Pill tone={d.on ? 'green' : undefined}>{d.on ? 'On' : 'Off'}</Pill></div>
      <form className="hq-card-body" onSubmit={save}>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        {!ready && <div className="hq-lock">{d.delivery === 'whatsapp' ? 'WhatsApp is not set up (ADMIN_ALERT_WA_PHONE_ID, ADMIN_ALERT_WA_TOKEN and ADMIN_ALERT_WA_TEMPLATE on the server), so nothing is posted yet.' : 'Slack is not set up (ADMIN_ALERT_SLACK_WEBHOOK on the server), so nothing is posted yet.'}</div>}
        <label className="hq-check"><input type="checkbox" disabled={!canEdit} checked={form.on} onChange={(e) => setForm({ ...form, on: e.target.checked })} /> <strong>Post new leads</strong></label>
        <div className="hq-checks-row">
          {Object.entries(d.labels).map(([k, label]) => (
            <label className="hq-check" key={k}><input type="checkbox" disabled={!canEdit || !form.on} checked={form.triggers[k]} onChange={(e) => setForm({ ...form, triggers: { ...form.triggers, [k]: e.target.checked } })} /> {label}</label>
          ))}
        </div>
        <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>Example: <code>{d.sample}</code></p>
        {canEdit && <div className="row"><span /><button className="hq-btn dark" disabled={act.busy}>Save</button></div>}
      </form>
    </section>
  );
}
