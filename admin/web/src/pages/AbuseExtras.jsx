import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { ago, when } from '../format.js';
import { Link } from '../router.jsx';
import { CopyField, Dialog, Empty, Loaded, Pill, toast, useAction, useApi } from '../ui.jsx';

const LEVEL = { high: ['High', 'red'], medium: ['Medium', 'yellow'], low: ['Low', 'green'] };
const STATE_TONE = { suspended: 'red', 'broadcasts paused': 'yellow', 'AI paused': 'yellow' };
const HANDLED = { dismissed: 'Dismissed', warned: 'Warned', paused: 'Broadcasts paused', ai_paused: 'AI paused', suspended: 'Suspended' };
const KIND = { spam: ['yellow', 'Spam'], duplicate: ['red', 'Duplicate'], restricted: ['orange', 'Restricted item'] };

function Card({ title, intro, right, children, style }) {
  return (
    <section className="hq-card" style={style}>
      <div className="hq-card-head"><div className="t"><h2>{title}</h2>{intro && <p>{intro}</p>}</div>{right}</div>
      {children}
    </section>
  );
}

// A form in a dialog with one text box and a submit button.
function AskDialog({ title, intro, label, button, danger, hours, onClose, send }) {
  const act = useAction();
  const [text, setText] = useState('');
  const [h, setH] = useState('');
  const submit = (e) => { e.preventDefault(); act.run(async () => { await send(text.trim(), h); }); };
  return (
    <Dialog title={title} intro={intro} onClose={onClose}>
      <form onSubmit={submit}>
        {act.error && <p className="hq-error" role="alert">{act.error}</p>}
        <label className="hq-field"><span>{label}</span><textarea className="hq-textarea" rows={3} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} /></label>
        {hours && (
          <label className="hq-field"><span>For how long</span>
            <select className="hq-select" value={h} onChange={(e) => setH(e.target.value)}>
              <option value="">Until someone resumes them</option><option value="24">24 hours</option><option value="72">3 days</option><option value="168">7 days</option>
            </select>
          </label>
        )}
        <div className="row">
          <button type="button" className="hq-btn" onClick={onClose}>Cancel</button>
          <button className={`hq-btn ${danger ? 'danger' : 'dark'}`} disabled={act.busy || !text.trim()}>{button}</button>
        </div>
      </form>
    </Dialog>
  );
}

// AB-01, AB-03 and AB-04
export function Flags({ me }) {
  const [tab, setTab] = useState('open');
  const [rescan, setRescan] = useState(0);
  const q = useApi(`/abuse/flags?status=${tab}${rescan ? `&rescan=1&n=${rescan}` : ''}`);
  const [dialog, setDialog] = useState(null);
  const canAct = Boolean(me.permissions?.pause);
  const canSuspend = me.permissions?.suspend === true;
  const done = (msg) => { setDialog(null); toast(msg); q.reload(); };
  return (
    <Loaded q={q} rows={6}>{(d) => (
      <Card title="Flags" intro={`Broadcast spam: a broadcast 10x the shop's daily normal, or more than 3% failed, blocked or asking to stop. Duplicates: shops sharing an owner phone, owner email or payment TrxID. Restricted items: products or posts with words Meta's Commerce Policy doesn't allow (cure claims, prescription drugs, weapons, adult, tobacco, illegal drugs, alcohol). The scan runs every hour.`}
        right={(
          <div className="actions" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <div className="hq-seg inline" role="radiogroup" aria-label="Which flags">
              <button type="button" role="radio" aria-checked={tab === 'open'} onClick={() => setTab('open')}>Open · {d.counts.spam + d.counts.duplicate + d.counts.restricted}</button>
              <button type="button" role="radio" aria-checked={tab === 'handled'} onClick={() => setTab('handled')}>Handled · {d.counts.handled}</button>
            </div>
            <button type="button" className="hq-btn sm" onClick={() => setRescan((n) => n + 1)}>Scan now</button>
          </div>
        )}>
        {d.flags.length === 0 ? <Empty title={tab === 'open' ? 'Nothing flagged' : 'No handled flags yet'}>{tab === 'open' ? 'Spam, duplicate shops and restricted items show here when the scan finds them.' : ''}</Empty> : (
          <div className="hq-scroll"><div className="hq-table" style={{ '--cols': '100px minmax(260px, 2fr) minmax(180px, 1.2fr) 110px minmax(250px, 1.4fr)', '--min': '980px' }}>
            <div className="hq-tr th" role="row"><span>Type</span><span>Signal</span><span>Shops</span><span>Since</span><span>{tab === 'open' ? 'Actions' : 'Handled'}</span></div>
            {d.flags.map((f) => (
              <div className="hq-tr" role="row" key={f.id}>
                <span><Pill tone={KIND[f.kind]?.[0]}>{KIND[f.kind]?.[1] ?? f.kind}</Pill></span>
                <span>{f.signal}{f.item?.excerpt && <span className="sub bn" lang="bn" style={{ whiteSpace: 'normal' }}>"{f.item.excerpt}"</span>}</span>
                <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  {f.shops.map((s) => <span key={s.id}><Link to={`/shops/${s.id}`} className="hq-link">{s.name}</Link>{s.state !== 'active' && <> <Pill tone={STATE_TONE[s.state]}>{s.state}</Pill></>}</span>)}
                </span>
                <span className="muted">{ago(f.since)}</span>
                {tab === 'open' ? (
                  <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {canAct && <button type="button" className="hq-btn sm" onClick={() => setDialog({ kind: 'dismiss', f })}>Dismiss</button>}
                    {canAct && <button type="button" className="hq-btn sm" onClick={() => setDialog({ kind: 'warn', f })}>Warn</button>}
                    {canAct && f.kind === 'spam' && <button type="button" className="hq-btn sm" onClick={() => setDialog({ kind: 'pause', f })}>Pause broadcasts</button>}
                    {canAct && f.kind === 'restricted' && <button type="button" className="hq-btn sm" onClick={() => setDialog({ kind: 'pauseAi', f })}>Pause AI</button>}
                    {canSuspend && f.kind === 'duplicate' && <button type="button" className="hq-btn sm danger" onClick={() => setDialog({ kind: 'suspend', f })}>Suspend all</button>}
                    {!canAct && <span className="muted">Read only</span>}
                  </span>
                ) : <span className="muted">{HANDLED[f.status]} by {f.handledBy} · {ago(f.handledAt)}{f.note ? <><br />{f.note}</> : null}</span>}
              </div>
            ))}
          </div></div>
        )}
        {dialog?.kind === 'dismiss' && <AskDialog title="Dismiss this flag" intro={dialog.f.signal} label="Why it's fine" button="Dismiss" onClose={() => setDialog(null)}
          send={async (note) => { await api(`/abuse/flags/${dialog.f.id}/dismiss`, { method: 'POST', body: { note } }); done('Dismissed'); }} />}
        {dialog?.kind === 'warn' && <AskDialog title="Warn the shop" intro={`${dialog.f.shops.map((s) => s.name).join(', ')} get this in their notifications.`} label="Warning" button="Send warning" onClose={() => setDialog(null)}
          send={async (message) => { await api(`/abuse/flags/${dialog.f.id}/warn`, { method: 'POST', body: { message } }); done('Warning sent'); }} />}
        {dialog?.kind === 'pause' && <AskDialog title="Pause broadcasts" intro="The shop can't send broadcasts until they're resumed from the shop page." label="Why (the shop sees this)" button="Pause broadcasts" hours onClose={() => setDialog(null)}
          send={async (reason, hours) => { await api(`/abuse/flags/${dialog.f.id}/pause-broadcasts`, { method: 'POST', body: { reason, hours: hours || null } }); done('Broadcasts paused'); }} />}
        {dialog?.kind === 'pauseAi' && <AskDialog title="Pause the AI" intro="The AI stops replying for this shop until it's resumed from the shop page, so it can't sell the item." label="Why (the shop sees this)" button="Pause AI" hours onClose={() => setDialog(null)}
          send={async (reason, hours) => { await api(`/abuse/flags/${dialog.f.id}/pause-ai`, { method: 'POST', body: { reason, hours: hours || null } }); done('AI paused'); }} />}
        {dialog?.kind === 'suspend' && <AskDialog title={`Suspend ${dialog.f.shops.length} shops`} intro={`${dialog.f.shops.map((s) => s.name).join(', ')}. Their AI and broadcasts stop and they see why.`} label="Reason (each shop sees this)" button="Suspend all" danger onClose={() => setDialog(null)}
          send={async (reason) => { await api(`/abuse/flags/${dialog.f.id}/suspend`, { method: 'POST', body: { reason } }); done('Shops suspended'); }} />}
      </Card>
    )}</Loaded>
  );
}

// Meta's messaging limit tier: TIER_1K is 1,000 customers a day; UNLIMITED has no cap.
const tierLabel = (t) => { if (!t) return '-'; const v = String(t).replace(/^TIER_/, ''); return /unlimited/i.test(v) ? 'Unlimited' : `${v} customers a day`; };
// AB-02
export function Restricted() {
  const q = useApi('/abuse/restricted');
  return (
    <Loaded q={q} rows={4}>{(d) => (
      <>
      <Card title="Meta-restricted pages" intro="Pages Meta has blocked or restricted, from its policy webhook.">
        {d.channels.length === 0 ? <Empty title="No restricted pages">Pages show here when Meta restricts one.</Empty> : (
          <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(160px, 1.3fr) minmax(160px, 1.3fr) 100px minmax(200px, 2fr) 110px', '--min': '760px' }}>
            <div className="hq-tr th" role="row"><span>Shop</span><span>Page</span><span>What</span><span>Meta's reason</span><span>Since</span></div>
            {d.channels.map((c) => (
              <div className="hq-tr" role="row" key={c.id}>
                <span><Link to={`/shops/${c.shopId}`} className="hq-link">{c.shop || `Shop ${c.shopId}`}</Link></span>
                <span>{c.name} <span className="muted">· {c.platform}</span></span>
                <span><Pill tone={c.action === 'block' ? 'red' : 'yellow'}>{c.action === 'block' ? 'Blocked' : 'Restricted'}</Pill></span>
                <span className="muted">{c.reason || 'No reason given'}</span>
                <span className="muted">{c.at ? ago(c.at) : '-'}</span>
              </div>
            ))}
          </div></div>
        )}
      </Card>
      <Card title="WhatsApp numbers with low quality" intro="Numbers Meta rates yellow or red from how customers react to their messages. Red numbers get their messaging limit cut or are blocked, so call the shop before that happens. From Meta's quality updates and a check every 6 hours.">
        {d.whatsapp.length === 0 ? <Empty title="All WhatsApp numbers are fine">Numbers show here when Meta rates one yellow or red.</Empty> : (
          <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(160px, 1.3fr) minmax(160px, 1.3fr) 100px 120px 110px 120px', '--min': '780px' }}>
            <div className="hq-tr th" role="row"><span>Shop</span><span>Number</span><span>Quality</span><span>Message limit</span><span>Since</span><span>Last checked</span></div>
            {d.whatsapp.map((c) => (
              <div className="hq-tr" role="row" key={c.id}>
                <span><Link to={`/shops/${c.shopId}`} className="hq-link">{c.shop || `Shop ${c.shopId}`}</Link></span>
                <span>{c.name}</span>
                <span><Pill tone={c.rating === 'RED' ? 'red' : 'yellow'}>{c.rating === 'RED' ? 'Red' : 'Yellow'}</Pill></span>
                <span className="muted">{tierLabel(c.tier)}</span>
                <span className="muted">{c.since ? ago(c.since) : '-'}</span>
                <span className="muted">{c.checkedAt ? ago(c.checkedAt) : '-'}</span>
              </div>
            ))}
          </div></div>
        )}
      </Card>
      </>
    )}</Loaded>
  );
}

// AB-09
export function FraudList({ me }) {
  const [term, setTerm] = useState('');
  const [search, setSearch] = useState('');
  const q = useApi(`/abuse/fraud${search ? `?q=${encodeURIComponent(search)}` : ''}`);
  const [act, setAct] = useState(null);
  const [logging, setLogging] = useState(false);
  const canAct = Boolean(me.permissions?.open_chats);
  return (
    <Loaded q={q} rows={6}>{(d) => (
      <>
        <Card title="Disputes" intro="Customers or shops who say a flag is wrong. Each shows the history and what both sides said."
          right={canAct && <button type="button" className="hq-btn sm dark" onClick={() => setLogging(true)}>Log a dispute</button>}>
          {d.disputes.length === 0 ? <Empty title="No open disputes" /> : d.disputes.map((x) => (
            <div key={x.id} className="hq-card-body hq-dispute">
              <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <strong className="num">{x.shown}</strong>
                <Pill>{x.from === 'customer' ? 'From the customer' : `From ${x.shop || 'a shop'}`}</Pill>
                {x.history?.level && <Pill tone={LEVEL[x.history.level][1]}>{LEVEL[x.history.level][0]}</Pill>}
                <span className="muted">{ago(x.at)}</span>
              </div>
              <p style={{ margin: '6px 0' }}>{x.explanation}</p>
              {x.otherSide && <p className="muted" style={{ margin: '0 0 6px' }}>Other side: {x.otherSide}</p>}
              <p className="muted" style={{ fontSize: 12, margin: 0 }}>{x.history ? `${x.history.shops} shops · ${x.history.delivered} delivered · ${x.history.returned} returned · ${x.history.cancelled} cancelled` : 'No history on the list'}</p>
              {canAct && <button type="button" className="hq-btn sm" style={{ marginTop: 8 }} onClick={() => setAct({ phone: x.phone, shown: x.shown, disputeId: x.id })}>Decide</button>}
            </div>
          ))}
        </Card>
        <Card title="Shared fraud list" style={{ marginTop: 20 }}
          intro="Phones with 2 or more returned or cancelled parcels across 2 or more shops. Shops only see a risk level on the customer, never which shop reported. Every change is logged."
          right={(
            <form className="actions" style={{ display: 'flex', gap: 8 }} onSubmit={(e) => { e.preventDefault(); setSearch(term.trim()); }}>
              <input className="hq-input sm" placeholder="Find a phone" value={term} onChange={(e) => setTerm(e.target.value)} aria-label="Find a phone" />
              <button className="hq-btn sm">Find</button>
            </form>
          )}>
          {d.list.length === 0 ? <Empty title={search ? 'That phone has no history' : 'Nothing on the list'}>Phones show here once several shops have returns from them.</Empty> : (
            <div className="hq-scroll"><div className="hq-table" style={{ '--cols': '130px 60px 80px 80px 80px 100px minmax(150px, 1fr) minmax(180px, 1.5fr) 90px', '--min': '1030px' }}>
              <div className="hq-tr th" role="row"><span>Phone</span><span className="r">Shops</span><span className="r">Delivered</span><span className="r">Returned</span><span className="r">Cancelled</span><span>Level</span><span>Couriers say</span><span>Staff decision</span><span /></div>
              {d.list.map((r) => (
                <div className="hq-tr" role="row" key={r.phone}>
                  <span className="num">{r.shown}</span><span className="r num">{r.shops}</span><span className="r num">{r.delivered}</span><span className="r num">{r.returned}</span><span className="r num">{r.cancelled}</span>
                  <span>{r.level ? <Pill tone={LEVEL[r.level][1]}>{LEVEL[r.level][0]}</Pill> : <span className="muted">Not flagged</span>}</span>
                  <span>{r.courier ? <CourierSays c={r.courier} /> : <span className="muted">-</span>}</span>
                  <span className="muted">{r.decision || r.resetAt ? `${r.decision ? { medium: 'Lowered to medium', removed: 'Removed', suspicious: 'Suspicious' }[r.decision] : 'History reset'}${r.by ? ` by ${r.by}` : ''}${r.note ? `: ${r.note}` : ''}` : '-'}</span>
                  <span>{canAct && <button type="button" className="hq-btn sm" onClick={() => setAct({ phone: r.phone, shown: r.shown })}>Change</button>}</span>
                </div>
              ))}
            </div></div>
          )}
        </Card>
        <Card title="Couriers flag these phones" style={{ marginTop: 20 }}
          intro="Not on the shared list yet, but Steadfast has fraud reports or Pathao rates them a fraud customer. From shops' own courier lookups before shipping; sample data is left out. Shops don't see this as a shared risk level unless you mark the phone suspicious.">
          {(d.courierOnly ?? []).length === 0 ? <Empty title="No courier flags">Phones show here when a shop's Steadfast or Pathao lookup reports fraud.</Empty> : (
            <div className="hq-scroll"><div className="hq-table" style={{ '--cols': '130px minmax(220px, 2fr) 60px 110px 120px 90px', '--min': '760px' }}>
              <div className="hq-tr th" role="row"><span>Phone</span><span>Couriers say</span><span className="r">Shops</span><span>Checked</span><span>Staff decision</span><span /></div>
              {d.courierOnly.map((r) => (
                <div className="hq-tr" role="row" key={r.phone}>
                  <span className="num">{r.shown}</span><span><CourierSays c={r} /></span><span className="r num">{r.shops}</span>
                  <span className="muted">{r.checkedAt ? ago(r.checkedAt) : '-'}</span>
                  <span className="muted">{r.decision ? { medium: 'Lowered to medium', removed: 'Removed', suspicious: 'Suspicious' }[r.decision] ?? '-' : '-'}</span>
                  <span>{canAct && <button type="button" className="hq-btn sm" onClick={() => setAct({ phone: r.phone, shown: r.shown })}>Change</button>}</span>
                </div>
              ))}
            </div></div>
          )}
        </Card>
        {act && <FraudAction act={act} actions={d.actions} onClose={() => setAct(null)} onDone={() => { setAct(null); toast('Saved and logged'); q.reload(); }} />}
        {logging && <DisputeDialog onClose={() => setLogging(false)} onDone={() => { setLogging(false); toast('Dispute logged'); q.reload(); }} />}
      </>
    )}</Loaded>
  );
}

// AB-09: Steadfast fraud reports and Pathao's customer rating, from shops' courier lookups (seller CRM-02).
const PATHAO_RATING = { excellent_customer: 'Excellent', good_customer: 'Good', regular_customer: 'Regular', new_customer: 'New', fraud_customer: 'Fraud customer' };
function CourierSays({ c }) {
  const parts = c.couriers.map((b) => {
    if (b.reports > 0) return [`${b.courier}: ${b.reports} fraud report${b.reports === 1 ? '' : 's'}`, 'red'];
    if (b.rating) return [`${b.courier}: ${PATHAO_RATING[b.rating] ?? b.rating}`, b.rating === 'fraud_customer' ? 'red' : ''];
    return null;
  }).filter(Boolean);
  return <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>{parts.map(([text, tone]) => <Pill key={text} tone={tone}>{text}</Pill>)}</span>;
}

function FraudAction({ act, actions, onClose, onDone }) {
  const run = useAction();
  const [action, setAction] = useState(act.disputeId ? 'keep' : 'medium');
  const [note, setNote] = useState('');
  const save = (e) => { e.preventDefault(); run.run(async () => { await api(`/abuse/fraud/${act.phone}`, { method: 'POST', body: { action, note, disputeId: act.disputeId } }); onDone(); }); };
  return (
    <Dialog title={`${act.shown}`} intro={act.disputeId ? 'Decide the dispute. It closes with your decision.' : 'Change how this phone shows to shops.'} onClose={onClose}>
      <form onSubmit={save}>
        {run.error && <p className="hq-error" role="alert">{run.error}</p>}
        <div className="hq-field"><span>What to do</span>
          <div className="hq-pick" style={{ maxHeight: 'none', margin: 0 }}>{Object.entries(actions).map(([k, label]) => <button key={k} type="button" aria-pressed={action === k} onClick={() => setAction(k)}>{label}</button>)}</div>
        </div>
        <label className="hq-field"><span>Why (goes in the log)</span><textarea className="hq-textarea" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <div className="row"><button type="button" className="hq-btn" onClick={onClose}>Cancel</button><button className="hq-btn dark" disabled={run.busy || !note.trim()}>Save</button></div>
      </form>
    </Dialog>
  );
}

function DisputeDialog({ onClose, onDone }) {
  const run = useAction();
  const [f, setF] = useState({ phone: '', from: 'customer', explanation: '', otherSide: '' });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = (e) => { e.preventDefault(); run.run(async () => { await api('/abuse/fraud-disputes', { method: 'POST', body: f }); onDone(); }); };
  return (
    <Dialog title="Log a dispute" intro="From the message or call where they asked." onClose={onClose}>
      <form onSubmit={save}>
        {run.error && <p className="hq-error" role="alert">{run.error}</p>}
        <label className="hq-field"><span>Phone on the list</span><input className="hq-input" value={f.phone} onChange={set('phone')} placeholder="01XXXXXXXXX" /></label>
        <div className="hq-seg" role="radiogroup" aria-label="Who disputes">
          <button type="button" role="radio" aria-checked={f.from === 'customer'} onClick={() => setF({ ...f, from: 'customer' })}>The customer</button>
          <button type="button" role="radio" aria-checked={f.from === 'shop'} onClick={() => setF({ ...f, from: 'shop' })}>A shop</button>
        </div>
        <label className="hq-field"><span>What they said</span><textarea className="hq-textarea" rows={3} maxLength={1000} value={f.explanation} onChange={set('explanation')} /></label>
        <label className="hq-field"><span>The other side (optional)</span><textarea className="hq-textarea" rows={2} maxLength={1000} value={f.otherSide} onChange={set('otherSide')} placeholder="What the shop that reported the return says" /></label>
        <div className="row"><button type="button" className="hq-btn" onClick={onClose}>Cancel</button><button className="hq-btn dark" disabled={run.busy || !f.phone.trim() || !f.explanation.trim()}>Log dispute</button></div>
      </form>
    </Dialog>
  );
}

// AB-06
export function Exports({ me }) {
  const q = useApi('/abuse/exports');
  const [logging, setLogging] = useState(false);
  const [link, setLink] = useState(null);
  const run = useAction();
  const canAct = Boolean(me.permissions?.open_chats);
  const makeLink = (e) => run.run(async () => { const r = await api(`/abuse/exports/${e.id}/link`, { method: 'POST' }); setLink({ ...r, shop: e.shop }); q.reload(); });
  const cancel = (e) => run.run(async () => { await api(`/abuse/exports/${e.id}/cancel`, { method: 'POST', body: {} }); toast('Cancelled'); q.reload(); });
  const STATUS = { received: ['New', 'red'], ready: ['Link sent', 'blue'], downloaded: ['Downloaded', 'green'] };
  return (
    <Loaded q={q} rows={4}>{(d) => (
      <Card title="Data export requests" style={{ marginTop: 20 }} intro="A shop asks for a copy of its data. Make a link: it downloads a ZIP of orders, customers, products and messages, and stops working after 7 days. Due 30 days after the request."
        right={canAct && <button type="button" className="hq-btn sm dark" onClick={() => setLogging(true)}>Log a request</button>}>
        {run.error && <div className="hq-card-body"><p className="hq-error" role="alert">{run.error}</p></div>}
        {d.exports.length === 0 ? <Empty title="No export requests" /> : (
          <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(160px, 1.4fr) 110px 120px minmax(160px, 1.3fr) 200px', '--min': '780px' }}>
            <div className="hq-tr th" role="row"><span>Shop</span><span>Status</span><span>Due</span><span>Link</span><span /></div>
            {d.exports.map((e) => (
              <div className="hq-tr" role="row" key={e.id}>
                <span><Link to={`/shops/${e.shopId}`} className="hq-link">{e.shop}</Link>{e.note && <><br /><span className="muted">{e.note}</span></>}</span>
                <span><Pill tone={STATUS[e.status][1]}>{STATUS[e.status][0]}</Pill></span>
                <span className={e.overdue ? '' : 'muted'} style={e.overdue ? { color: 'var(--red)', fontWeight: 600 } : undefined}>{e.status === 'received' ? when(e.dueAt) : '-'}</span>
                <span className="muted">{e.expiresAt ? (e.expired ? 'Expired' : `Works until ${when(e.expiresAt)}`) : 'Not made yet'}{e.downloads ? ` · ${e.downloads} download${e.downloads === 1 ? '' : 's'}` : ''}</span>
                <span style={{ display: 'flex', gap: 6 }}>
                  {canAct && <button type="button" className="hq-btn sm" disabled={run.busy} onClick={() => makeLink(e)}>{e.expiresAt ? 'New link' : 'Make link'}</button>}
                  {canAct && <button type="button" className="hq-btn sm" disabled={run.busy} onClick={() => cancel(e)}>Cancel</button>}
                </span>
              </div>
            ))}
          </div></div>
        )}
        {logging && <ExportDialog onClose={() => setLogging(false)} onDone={() => { setLogging(false); toast('Request logged. Due in 30 days.'); q.reload(); }} />}
        {link && (
          <Dialog title={`Data export for ${link.shop}`} intro={`Send this link to the shop owner. It works until ${when(link.expiresAt)}; making a new link stops this one.`} onClose={() => setLink(null)}>
            <CopyField value={link.url} />
            <div className="row" style={{ marginTop: 12 }}><a className="hq-btn" href={`https://wa.me/?text=${encodeURIComponent(`Your HeyQuicky data export: ${link.url}`)}`} target="_blank" rel="noreferrer">Share on WhatsApp</a><button type="button" className="hq-btn dark" onClick={() => setLink(null)}>Done</button></div>
          </Dialog>
        )}
      </Card>
    )}</Loaded>
  );
}

function ExportDialog({ onClose, onDone }) {
  const run = useAction();
  const [shopQ, setShopQ] = useState('');
  const [shops, setShops] = useState([]);
  const [shop, setShop] = useState(null);
  const [source, setSource] = useState('email');
  const [note, setNote] = useState('');
  useEffect(() => {
    if (shopQ.trim().length < 2) { setShops([]); return undefined; }
    const t = setTimeout(() => api(`/shops?q=${encodeURIComponent(shopQ.trim())}&perPage=8`).then((d) => setShops(d.shops)).catch(() => {}), 250);
    return () => clearTimeout(t);
  }, [shopQ]);
  const save = (e) => { e.preventDefault(); run.run(async () => { await api('/abuse/exports', { method: 'POST', body: { shopId: shop?.id, source, note } }); onDone(); }); };
  return (
    <Dialog title="Log a data export request" intro="The 30 days start now." onClose={onClose}>
      <form onSubmit={save}>
        {run.error && <p className="hq-error" role="alert">{run.error}</p>}
        <label className="hq-field"><span>Shop</span><input className="hq-input" value={shopQ} onChange={(e) => { setShopQ(e.target.value); setShop(null); }} placeholder="Shop name, owner or phone" /></label>
        {shops.length > 0 && !shop && <div className="hq-pick">{shops.map((s) => <button key={s.id} type="button" onClick={() => { setShop(s); setShopQ(s.name); setShops([]); }}>{s.name} <span className="muted">· ID {s.id}</span></button>)}</div>}
        <label className="hq-field"><span>How they asked</span>
          <select className="hq-select" value={source} onChange={(e) => setSource(e.target.value)}><option value="email">Email</option><option value="in_app">In the app</option><option value="whatsapp">WhatsApp</option><option value="other">Other</option></select>
        </label>
        <label className="hq-field"><span>Note (optional)</span><input className="hq-input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="Who asked, ticket number" /></label>
        <div className="row"><button type="button" className="hq-btn" onClick={onClose}>Cancel</button><button className="hq-btn dark" disabled={run.busy || !shop}>Log request</button></div>
      </form>
    </Dialog>
  );
}

// AB-07
export function AccessLog() {
  const [staff, setStaff] = useState('');
  const [shop, setShop] = useState('');
  const q = useApi(`/abuse/access?staff=${staff}&shop=${shop}`);
  return (
    <Loaded q={q} rows={6}>{(d) => (
      <Card title="Chat access log" intro="Every time staff open a customer conversation, with the reason they gave, and every View as shop session. Also in the admin audit log."
        right={(
          <div className="actions" style={{ display: 'flex', gap: 8 }}>
            <select className="hq-select sm" value={staff} onChange={(e) => setStaff(e.target.value)} aria-label="Staff"><option value="">Everyone</option>{d.staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
            <input className="hq-input sm" style={{ minWidth: 110 }} value={shop} onChange={(e) => setShop(e.target.value.replace(/\D/g, ''))} placeholder="Shop ID" aria-label="Shop ID" />
          </div>
        )}>
        {d.rows.length === 0 ? <Empty title="No chats opened">Opens from AI quality reviews and View as shop show here.</Empty> : (
          <div className="hq-scroll"><div className="hq-table" style={{ '--cols': '130px minmax(120px, 1fr) minmax(140px, 1.2fr) 140px minmax(200px, 2fr)', '--min': '860px' }}>
            <div className="hq-tr th" role="row"><span>When</span><span>Staff</span><span>Shop</span><span>What</span><span>Reason</span></div>
            {d.rows.map((r) => (
              <div className="hq-tr" role="row" key={r.id}>
                <span className="muted">{when(r.at)}</span><span>{r.staff}</span>
                <span>{r.shopId ? <Link to={`/shops/${r.shopId}`} className="hq-link">{r.shop || `Shop ${r.shopId}`}</Link> : '-'}</span>
                <span>{r.what}{r.conversationId ? <span className="muted"> · chat {r.conversationId}</span> : null}</span>
                <span>{r.reason || '-'}{r.note ? <span className="muted"> · {r.note}</span> : null}</span>
              </div>
            ))}
          </div></div>
        )}
      </Card>
    )}</Loaded>
  );
}
