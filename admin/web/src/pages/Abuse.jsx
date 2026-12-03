import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { ago, when } from '../format.js';
import { go } from '../router.jsx';
import { Dialog, Empty, Loaded, Pill, toast, useAction, useApi } from '../ui.jsx';
import { AccessLog, Exports, FraudList, Flags, Restricted } from './AbuseExtras.jsx';

const FILTERS = [['open', 'Open'], ['done', 'Deleted'], ['rejected', 'Rejected'], ['all', 'All']];
const STATUS = { received: ['New', 'red'], verified: ['Verified', 'yellow'], scheduled: ['Approved', 'blue'], done: ['Deleted', 'green'], rejected: ['Rejected', undefined] };
const SOURCE = { email: 'Email', meta: 'Meta', in_app: 'In the app', other: 'Other' };

const VIEWS = [['flags', 'Flags'], ['restricted', 'Meta restricted'], ['fraud', 'Shared fraud list'], ['data', 'Data requests'], ['access', 'Chat access log']];

// Abuse & compliance (AB-01, 02, 03, 05, 06, 07, 09).
export default function Abuse({ me }) {
  const [view, setView] = useState(() => new URLSearchParams(window.location.search).get('view') || 'flags');
  return (
    <>
      <div className="hq-head">
        <div className="t">
          <h1>Abuse & compliance</h1>
          <p>Spam and duplicate shops, Meta restrictions, the shared fraud list, data requests and who opened which chat.</p>
        </div>
      </div>
      <div className="hq-seg inline hq-view-tabs hq-wrap" role="tablist" aria-label="Abuse view">
        {VIEWS.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={view === k} onClick={() => setView(k)}>{label}</button>)}
      </div>
      {view === 'flags' && <Flags me={me} />}
      {view === 'restricted' && <Restricted />}
      {view === 'fraud' && <FraudList me={me} />}
      {view === 'data' && <><Deletions me={me} /><Exports me={me} /></>}
      {view === 'access' && <AccessLog />}
    </>
  );
}

// AB-05: the data deletion queue. We promise to delete within 30 days of the request.
function Deletions({ me }) {
  const [filter, setFilter] = useState('open');
  const [log, setLog] = useState(false);
  const q = useApi(`/deletions?status=${filter}`);
  const canLog = Boolean(me.permissions.open_chats);
  return (
    <>
      <Loaded q={q} rows={6}>{(d) => (
        <section className="hq-card">
          <div className="hq-card-head">
            <div className="t"><h2>Data deletion queue</h2><p>We promise to delete within 30 days. Log the request, check it's really them, then a founder approves. Deletions run at night, 2 to 6 AM. Next run {when(d.nextRun)}.</p></div>
            <div className="actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <div className="hq-seg inline hq-wrap" role="radiogroup" aria-label="Which requests">
                {FILTERS.map(([k, label]) => <button key={k} type="button" role="radio" aria-checked={filter === k} onClick={() => setFilter(k)}>{label}{k === 'open' || k === 'done' || k === 'rejected' ? ` · ${d.counts[k]}` : ''}</button>)}
              </div>
              {canLog && <button type="button" className="hq-btn dark sm" onClick={() => setLog(true)}>Log a request</button>}
            </div>
          </div>
          {d.counts.overdue > 0 && <div className="hq-card-body"><div className="hq-banner red" style={{ marginBottom: 0 }}>{d.counts.overdue} request{d.counts.overdue === 1 ? ' is' : 's are'} past the 30-day promise.</div></div>}
          {d.requests.length === 0 ? <Empty title="No requests here">Requests arrive by email from the data deletion page. Log each one here.</Empty>
            : d.requests.map((r) => <Row key={r.id} r={r} me={me} reload={q.reload} />)}
        </section>
      )}</Loaded>
      {log && <LogDialog onClose={() => setLog(false)} onDone={() => { setLog(false); q.reload(); }} />}
    </>
  );
}

function Row({ r, me, reload }) {
  const [dialog, setDialog] = useState(null);
  const [open, setOpen] = useState(false);
  const [label, tone] = STATUS[r.status];
  const canCheck = Boolean(me.permissions.open_chats);
  const canRun = me.permissions.deletion === true;
  const done = () => { setDialog(null); reload(); };
  return (
    <div className="hq-dq-row">
      <div className="t">
        <b>{r.kind === 'shop' ? `Delete shop: ${r.shopName}` : `Delete customer: ${r.contactName || `contact ${r.contactId}`}`}</b>
        <span className="muted">{r.kind === 'customer' ? `${r.shopName} · ` : ''}Asked by {r.requester} via {SOURCE[r.source]} · logged {ago(r.at)} by {r.loggedBy}</span>
        <span className="tags">
          <Pill tone={tone}>{label}</Pill>
          {r.overdue ? <Pill tone="red">Overdue</Pill> : ['received', 'verified', 'scheduled'].includes(r.status) && <Pill tone={r.daysLeft <= 5 ? 'orange' : undefined}>{r.daysLeft} days left</Pill>}
          {r.status === 'scheduled' && <Pill>Runs {when(r.runAfter)}</Pill>}
          {r.status === 'done' && <Pill>Deleted {when(r.doneAt)}</Pill>}
          {r.error && <Pill tone="red">Last run failed</Pill>}
        </span>
        {open && (
          <ol className="hq-timeline" style={{ marginTop: 8 }}>
            {r.note && <li><span className="muted">Note</span>{r.note}</li>}
            {r.timeline.map((t, i) => <li key={i}><span className="muted">{when(t.at)}</span>{t.text}{t.by ? ` · ${t.by}` : ''}</li>)}
            {r.result && <li><span className="muted">Result</span>{Object.entries(r.result).filter(([, v]) => typeof v === 'number').map(([k, v]) => `${v} ${k}`).join(', ')}</li>}
          </ol>
        )}
      </div>
      <div className="hq-actions-row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="hq-btn sm" onClick={() => setOpen((x) => !x)}>{open ? 'Hide' : 'Details'}</button>
        {r.status !== 'done' && r.kind === 'shop' && <button type="button" className="hq-btn sm" onClick={() => go(`/shops/${r.shopId}`)}>Open shop</button>}
        {canCheck && r.status === 'received' && <button type="button" className="hq-btn sm dark" onClick={() => setDialog('verify')}>Verify</button>}
        {canRun && r.status === 'verified' && <button type="button" className="hq-btn sm danger" onClick={() => setDialog('run')}>Approve deletion</button>}
        {canRun && r.status === 'scheduled' && <button type="button" className="hq-btn sm" onClick={() => setDialog('cancel')}>Cancel run</button>}
        {canCheck && ['received', 'verified', 'scheduled'].includes(r.status) && <button type="button" className="hq-btn sm" onClick={() => setDialog('reject')}>Reject</button>}
      </div>
      {dialog && <ActDialog kind={dialog} r={r} onClose={() => setDialog(null)} onDone={done} />}
    </div>
  );
}

const ACT = {
  verify: { title: 'Verify this request', intro: 'Check it really came from the account owner (their account email, or a reply from the owner phone).', field: 'note', label: 'How did you check?', button: 'Verified', done: 'Marked verified' },
  reject: { title: 'Reject this request', intro: 'The person should be told why, by email.', field: 'reason', label: 'Reason', button: 'Reject', done: 'Rejected' },
  cancel: { title: 'Cancel the deletion run?', intro: 'The request goes back to verified. Nothing is deleted.', button: 'Cancel run', done: 'Run cancelled' },
  run: { title: 'Approve the deletion', field: 'confirm', button: 'Approve deletion', danger: true, done: 'Approved. It runs tonight between 2 and 6 AM.' },
};

function ActDialog({ kind, r, onClose, onDone }) {
  const c = ACT[kind];
  const act = useAction();
  const [value, setValue] = useState('');
  const want = r.kind === 'shop' ? r.shopName : r.contactName || 'DELETE';
  const intro = kind === 'run'
    ? (r.kind === 'shop'
      ? `Everything in ${r.shopName} goes: brands, pages (unsubscribed from Meta), chats, products, orders, team and logins. Payment records and the admin log stay. This can't be undone.`
      : `${r.contactName || 'This customer'}'s chats, messages and comments in ${r.shopName} are deleted. Their orders stay without name, phone or address. This can't be undone.`)
    : c.intro;
  const save = (e) => {
    e.preventDefault();
    act.run(async () => {
      await api(`/deletions/${r.id}/${kind}`, { method: 'POST', body: c.field ? { [c.field]: value } : {} });
      toast(c.done);
      onDone();
    });
  };
  return (
    <Dialog title={c.title} intro={intro} onClose={onClose}>
      <form onSubmit={save}>
        {act.error && <p className="hq-error" role="alert">{act.error}</p>}
        {c.field && (
          <label className="hq-field">
            <span>{kind === 'run' ? <>Type <b>{want}</b> to confirm</> : c.label}</span>
            <input className="hq-input" value={value} maxLength={300} onChange={(e) => setValue(e.target.value)} autoComplete="off" />
          </label>
        )}
        <div className="row">
          <button type="button" className="hq-btn" onClick={onClose}>Back</button>
          <button className={`hq-btn ${c.danger ? 'danger' : 'dark'}`} disabled={act.busy || (c.field && !value.trim()) || (kind === 'run' && value.trim().toLowerCase() !== want.toLowerCase())}>{c.button}</button>
        </div>
      </form>
    </Dialog>
  );
}

function LogDialog({ onClose, onDone }) {
  const act = useAction();
  const [kind, setKind] = useState('shop');
  const [shopQ, setShopQ] = useState('');
  const [shops, setShops] = useState([]);
  const [shop, setShop] = useState(null);
  const [contactQ, setContactQ] = useState('');
  const [contacts, setContacts] = useState([]);
  const [contact, setContact] = useState(null);
  const [requester, setRequester] = useState('');
  const [source, setSource] = useState('email');
  const [note, setNote] = useState('');
  useEffect(() => {
    if (shopQ.trim().length < 2) { setShops([]); return undefined; }
    const t = setTimeout(() => api(`/shops?q=${encodeURIComponent(shopQ.trim())}&perPage=8`).then((d) => setShops(d.shops)).catch(() => {}), 250);
    return () => clearTimeout(t);
  }, [shopQ]);
  useEffect(() => {
    if (!shop || contactQ.trim().length < 2) { setContacts([]); return undefined; }
    const t = setTimeout(() => api(`/deletions/contacts?shop=${shop.id}&q=${encodeURIComponent(contactQ.trim())}`).then((d) => setContacts(d.contacts)).catch(() => {}), 250);
    return () => clearTimeout(t);
  }, [shop, contactQ]);
  const save = (e) => {
    e.preventDefault();
    act.run(async () => {
      await api('/deletions', { method: 'POST', body: { kind, shopId: shop?.id, contactId: contact?.id, requester, source, note } });
      toast('Request logged. Due in 30 days.');
      onDone();
    });
  };
  return (
    <Dialog title="Log a deletion request" intro="From the email or message that asked. The 30 days start now." onClose={onClose}>
      <form onSubmit={save}>
        {act.error && <p className="hq-error" role="alert">{act.error}</p>}
        <div className="hq-seg" role="radiogroup" aria-label="What to delete">
          <button type="button" role="radio" aria-checked={kind === 'shop'} onClick={() => setKind('shop')}>A whole shop</button>
          <button type="button" role="radio" aria-checked={kind === 'customer'} onClick={() => setKind('customer')}>One customer's data</button>
        </div>
        <label className="hq-field"><span>Shop</span><input className="hq-input" value={shopQ} onChange={(e) => { setShopQ(e.target.value); setShop(null); setContact(null); }} placeholder="Shop name, owner or phone" /></label>
        {shops.length > 0 && !shop && <div className="hq-pick">{shops.map((s) => <button key={s.id} type="button" onClick={() => { setShop(s); setShopQ(s.name); setShops([]); }}>{s.name} <span className="muted">· {s.owner?.name ?? s.ownerName ?? `ID ${s.id}`}</span></button>)}</div>}
        {kind === 'customer' && shop && (
          <>
            <label className="hq-field"><span>Customer</span><input className="hq-input" value={contactQ} onChange={(e) => { setContactQ(e.target.value); setContact(null); }} placeholder="Name, or their Messenger / Instagram / WhatsApp ID" /></label>
            {contacts.length > 0 && <div className="hq-pick">{contacts.map((c) => <button key={c.id} type="button" aria-pressed={contact?.id === c.id} onClick={() => setContact(c)}>{c.name} <span className="muted">· {c.channel || c.platform} · {c.externalId}</span></button>)}</div>}
          </>
        )}
        <label className="hq-field"><span>Who asked (email or phone)</span><input className="hq-input" value={requester} maxLength={120} onChange={(e) => setRequester(e.target.value)} /></label>
        <label className="hq-field"><span>How</span>
          <select className="hq-select" value={source} onChange={(e) => setSource(e.target.value)}>{Object.entries(SOURCE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
        <label className="hq-field"><span>Note (optional)</span><input className="hq-input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="Subject line, ticket number" /></label>
        <div className="row">
          <button type="button" className="hq-btn" onClick={onClose}>Cancel</button>
          <button className="hq-btn dark" disabled={act.busy || !shop || !requester.trim() || (kind === 'customer' && !contact)}>Log request</button>
        </div>
      </form>
    </Dialog>
  );
}
