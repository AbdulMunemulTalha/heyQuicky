import { useState } from 'react';
import { api } from '../api.js';
import { ago, taka, when } from '../format.js';
import { go, Link } from '../router.jsx';
import { Dialog, Empty, Loaded, Pill, toast, useAction, useApi } from '../ui.jsx';
import { PLAN } from './Shops.jsx';
import { CreditDialog, ViewAsDialog } from './ShopDetail.jsx';

// Support (SUP-01, SUP-02, SUP-04, SUP-05): help requests from shops, assisted setup calls, the errors sellers hit, catalog imports and help bot gaps.
const VIEWS = [['tickets', 'Help requests'], ['setup', 'Setup calls'], ['errors', 'Errors sellers hit'], ['imports', 'Catalog imports'], ['gaps', 'Help bot gaps']];
export const CHANNEL = { help_bot: 'Help bot', callback: 'Call me back', cancel_flow: 'Cancel flow', staff: 'Staff' };
const SETUP_STATUS = { new: ['New', 'red'], call_booked: ['Call booked', 'blue'], done: ['Done', 'green'] };
const changed = () => window.dispatchEvent(new Event('admin:changed'));
const mins = (m) => (m == null ? '-' : m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`);

export default function Support({ me }) {
  const [view, setView] = useState(() => new URLSearchParams(window.location.search).get('view') || 'tickets');
  return (
    <>
      <div className="hq-head">
        <div className="t">
          <h1>Support</h1>
          <p>Help requests from shops, setup calls before they go live, the errors sellers see, catalog imports that went wrong, and what the help bot couldn't answer.</p>
        </div>
      </div>
      <div className="hq-seg inline hq-view-tabs hq-wrap" role="tablist" aria-label="Support view">
        {VIEWS.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={view === k} onClick={() => setView(k)}>{label}</button>)}
      </div>
      {view === 'tickets' && <Tickets me={me} />}
      {view === 'setup' && <SetupCalls me={me} />}
      {view === 'errors' && <Errors />}
      {view === 'imports' && <Imports />}
      {view === 'gaps' && <HelpGaps me={me} />}
    </>
  );
}

function Tickets({ me }) {
  const [filter, setFilter] = useState('open');
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(() => Number(new URLSearchParams(window.location.search).get('ticket')) || null);
  const list = useApi(`/support/tickets?view=${filter}${search ? `&q=${encodeURIComponent(search)}` : ''}`);
  return (
    <Loaded q={list} rows={6}>{(d) => (
      <>
        <div className="hq-tiles hq-tiles-5">
          <div className={`hq-tile${d.kpis.open > 0 ? ' warn' : ''}`}><span>Open</span><strong className="num">{d.kpis.open}</strong><em>{d.kpis.mine} assigned to you</em></div>
          <div className={`hq-tile${d.kpis.waitingOver1h > 0 ? ' bad' : ''}`}><span>Waiting over 1 hour</span><strong className="num">{d.kpis.waitingOver1h}</strong><em>Seller wrote last</em></div>
          <div className="hq-tile"><span>First response</span><strong className="num">{mins(d.kpis.firstResponseMin)}</strong><em>Median, last 30 days</em></div>
          <div className="hq-tile"><span>Time to resolve</span><strong className="num">{d.kpis.resolveHours == null ? '-' : `${d.kpis.resolveHours} h`}</strong><em>Median, last 30 days</em></div>
          <div className="hq-tile"><span>Showing</span><strong className="num">{d.tickets.length}</strong><em>{filter === 'solved' ? 'Solved' : filter === 'mine' ? 'Mine' : 'Open'}</em></div>
        </div>
        <div className="hq-sup">
          <section className="hq-card hq-sup-list">
            <div className="hq-card-head">
              <div className="hq-seg inline" role="radiogroup" aria-label="Which tickets">
                {[['open', 'Open'], ['mine', 'Mine'], ['solved', 'Solved']].map(([k, label]) => <button key={k} type="button" role="radio" aria-checked={filter === k} onClick={() => setFilter(k)}>{label}</button>)}
              </div>
              <form onSubmit={(e) => { e.preventDefault(); setSearch(q.trim()); }} style={{ flex: 1, minWidth: 140 }}>
                <input className="hq-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Shop, subject or #number" aria-label="Search tickets" style={{ height: 32 }} />
              </form>
            </div>
            {d.tickets.length === 0 ? <Empty title={filter === 'solved' ? 'Nothing solved yet' : 'No open requests'}>Requests arrive from the seller's Help panel, "Call me back" after go-live, and "Talk to us" in the cancel flow.</Empty>
              : d.tickets.map((t) => (
                <button key={t.id} type="button" className={`hq-sup-row${open === t.id ? ' on' : ''}`} onClick={() => setOpen(t.id)} aria-current={open === t.id ? 'true' : undefined}>
                  <span className="top"><strong>{t.shop}</strong>{t.waitingMin != null && <Pill tone={t.waitingMin >= 60 ? 'red' : 'yellow'}>{mins(t.waitingMin)}</Pill>}</span>
                  <span className="subj">#{t.number} · {t.subject}</span>
                  <span className="sub">{CHANNEL[t.channel] ?? t.channel} · {t.assignee || 'Unassigned'} · {ago(t.lastActivity)}{t.errors ? ` · ${t.errors} error${t.errors === 1 ? '' : 's'}` : ''}</span>
                </button>
              ))}
          </section>
          {open ? <TicketDetail key={open} id={open} me={me} onChanged={() => { list.reload(); changed(); }} />
            : <section className="hq-card"><Empty title="Pick a request">The longest waiting are at the top.</Empty></section>}
        </div>
      </>
    )}</Loaded>
  );
}

function TicketDetail({ id, me, onChanged }) {
  const q = useApi(`/support/tickets/${id}`);
  const [text, setText] = useState('');
  const [note, setNote] = useState(false);
  const [dialog, setDialog] = useState(null);
  const [wa, setWa] = useState(null);
  const act = useAction();
  const canWrite = me.permissions.view === true;
  const send = (e) => {
    e.preventDefault();
    act.run(async () => {
      const r = await api(`/support/tickets/${id}/reply`, { method: 'POST', body: { text, note } });
      setText(''); setWa(r.whatsapp);
      toast(note ? 'Note added' : 'Reply sent to the seller\'s Help panel');
      q.reload(); onChanged();
    });
  };
  const doState = (path, msg) => act.run(async () => { await api(`/support/tickets/${id}/${path}`, { method: 'POST', body: {} }); toast(msg); q.reload(); onChanged(); });
  const assignMe = () => act.run(async () => { await api(`/support/tickets/${id}/assign`, { method: 'POST', body: { staffId: me.id } }); toast('Assigned to you'); q.reload(); onChanged(); });
  return (
    <Loaded q={q} rows={8}>{(d) => {
      const t = d.ticket;
      const s = d.shop;
      const broken = s?.channels.filter((c) => c.broken) ?? [];
      const templates = [
        ['Reconnect link', `To reconnect your page, open HeyQuicky › Settings › Channels and press Reconnect: ${d.links.reconnect}`],
        ['Video link', `There's a short guide for this in HeyQuicky: open the ? (Help) button at the top right. ${d.links.videos}`],
      ];
      return (
        <section className="hq-card hq-sup-detail">
          <div className="hq-card-head">
            <div className="t"><h2>#{t.number} · {t.subject}</h2>
              <p><Link to={`/shops/${t.shopId}`}>{t.shop}</Link> · {PLAN(t.plan)} · {CHANNEL[t.channel] ?? t.channel} · opened {when(t.createdAt)}{t.path ? ` on ${t.path}` : ''}</p></div>
            <span className="cell-actions">
              <Pill tone={t.status === 'solved' ? 'green' : 'blue'}>{t.status === 'solved' ? 'Solved' : 'Open'}</Pill>
              {canWrite && t.assigneeId !== me.id && <button type="button" className="hq-btn sm" disabled={act.busy} onClick={assignMe}>Assign to me</button>}
              {canWrite && (t.status === 'open' ? <button type="button" className="hq-btn sm dark" disabled={act.busy} onClick={() => doState('solve', 'Marked solved')}>Mark solved</button>
                : <button type="button" className="hq-btn sm" disabled={act.busy} onClick={() => doState('reopen', 'Reopened')}>Reopen</button>)}
            </span>
          </div>
          {s && (
            <div className="hq-sup-shop">
              <span><b>Owner</b>{s.owner ? `${s.owner.name} · ${s.owner.phone || 'no phone'}` : '-'}</span>
              <span><b>Credit</b>{taka(s.credit)}</span>
              <span><b>Pages</b>{s.channels.length ? s.channels.map((c) => `${c.name || c.platform}${c.broken ? ' (needs reconnect)' : ''}`).join(', ') : 'None connected'}</span>
              <span><b>Status</b>{s.suspended ? 'Suspended' : s.live ? 'Live' : 'Not live yet'}</span>
            </div>
          )}
          {broken.length > 0 && <div className="hq-card-body" style={{ paddingBottom: 0 }}><div className="hq-banner red" style={{ marginBottom: 0 }}>{broken.map((c) => c.name || c.platform).join(', ')} need{broken.length === 1 ? 's' : ''} reconnecting. That is often the problem.</div></div>}
          <div className="hq-sup-thread">
            {t.messages.length === 0 && <p className="muted">No message, the seller asked for a call{t.phone ? ` on ${t.phone}` : ''}.</p>}
            {t.messages.map((m, i) => (
              <div key={i} className={`hq-smsg ${m.from}`}>
                <span className="who">{m.from === 'seller' ? m.by || 'Seller' : m.from === 'note' ? `Note · ${m.by}` : `${m.by} (HeyQuicky)`} · {when(m.at)}</span>
                <p>{m.text}</p>
              </div>
            ))}
          </div>
          {d.errors.length > 0 && (
            <div className="hq-card-body hq-sup-errors">
              <h3>Errors the shop hit before writing</h3>
              {d.errors.map((e) => <div key={e.id} className="sub"><code>{e.code}</code> {e.where} · {e.message || `HTTP ${e.status}`} · {ago(e.at)}</div>)}
            </div>
          )}
          {canWrite && (
            <form className="hq-sup-reply" onSubmit={send}>
              {act.error && <div className="hq-error" role="alert">{act.error}</div>}
              <div className="hq-sup-quick">
                {templates.map(([label, body]) => <button key={label} type="button" className="hq-btn sm" onClick={() => setText((x) => (x ? `${x}\n\n${body}` : body))}>{label}</button>)}
                {(me.permissions.credit === true || me.permissions.credit === 'limit') && s && <button type="button" className="hq-btn sm" onClick={() => setDialog('credit')}>Grant credit</button>}
                {me.permissions.impersonate === true && s && <button type="button" className="hq-btn sm" onClick={() => setDialog('view')}>View as shop</button>}
              </div>
              <textarea className="hq-input" rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder={note ? 'Only staff see notes' : 'Reply to the seller. It shows in their Help panel and bell.'} aria-label="Reply" />
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <label className="hq-check"><input type="checkbox" checked={note} onChange={(e) => setNote(e.target.checked)} /> Internal note</label>
                <button className="hq-btn dark" disabled={act.busy || !text.trim()}>{note ? 'Add note' : 'Send reply'}</button>
              </div>
              {wa && <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>Also send it on WhatsApp: <a href={wa} target="_blank" rel="noreferrer">open WhatsApp with this reply</a></p>}
            </form>
          )}
          {d.others.length > 0 && <div className="hq-foot">Earlier from this shop: {d.others.map((o) => `#${o.number} ${o.subject} (${o.status})`).join(' · ')}</div>}
          {dialog === 'credit' && <CreditDialog shop={s} me={me} onClose={() => setDialog(null)} onDone={() => { setDialog(null); q.reload(); }} />}
          {dialog === 'view' && <ViewAsDialog shop={s} me={me} onClose={() => setDialog(null)} />}
        </section>
      );
    }}</Loaded>
  );
}

// SUP-04: assisted setup calls before a shop goes live.
function SetupCalls({ me }) {
  const [done, setDone] = useState(false);
  const q = useApi(`/support/setup${done ? '?status=done' : ''}`);
  const [booking, setBooking] = useState(null);
  const canWrite = me.permissions.view === true;
  const update = async (r, body, msg) => {
    try { await api(`/support/setup/${r.id}`, { method: 'POST', body }); toast(msg); q.reload(); } catch (err) { toast(err.message); }
  };
  return (
    <Loaded q={q} rows={6}>{(d) => (
      <section className="hq-card">
        <div className="hq-card-head">
          <div className="t"><h2>Setup calls</h2><p>{d.counts.open} waiting, {d.counts.booked} booked. From the seller's "Call me" before going live and from the activation funnel. Oldest first.</p></div>
          <div className="hq-seg inline" role="radiogroup" aria-label="Which calls">
            <button type="button" role="radio" aria-checked={!done} onClick={() => setDone(false)}>To do</button>
            <button type="button" role="radio" aria-checked={done} onClick={() => setDone(true)}>Done</button>
          </div>
        </div>
        {d.requests.length === 0 ? <Empty title={done ? 'None done yet' : 'No setup calls waiting'}>Shops that ask for help before going live show up here.</Empty> : (
          <div className="hq-scroll">
            <div className="hq-table" style={{ '--cols': 'minmax(170px, 1.4fr) minmax(130px, 1fr) 110px minmax(160px, 1.4fr) 110px minmax(220px, 1.6fr)', '--min': '980px' }}>
              <div className="hq-tr th" role="row"><span>Shop</span><span>Phone</span><span>Stuck at</span><span>Notes</span><span>Status</span><span /></div>
              {d.requests.map((r) => (
                <div className="hq-tr" role="row" key={r.id}>
                  <span><Link to={`/shops/${r.shopId}`}><strong>{r.shop}</strong></Link><span className="sub">{r.owner || 'Owner'} · {r.ageHours < 24 ? `${r.ageHours} h` : `${Math.round(r.ageHours / 24)} d`} ago · {r.source === 'seller' ? 'Seller asked' : 'Funnel'}</span></span>
                  <span>{r.phone || '-'}{r.bestTime && <span className="sub">Call at {r.bestTime}</span>}</span>
                  <span className="muted">{r.live ? 'Live now' : r.step ? `Step ${r.step}` : '-'}</span>
                  <span className="sub" style={{ whiteSpace: 'normal' }}>{r.notes.length ? r.notes.at(-1).text : '-'}{r.staff && ` · ${r.staff}`}</span>
                  <span><Pill tone={SETUP_STATUS[r.status]?.[1]}>{SETUP_STATUS[r.status]?.[0] ?? r.status}</Pill></span>
                  <span className="cell-actions">
                    {r.phone && <a className="hq-btn sm" href={`tel:${r.phone}`}>Call</a>}
                    {r.whatsapp && <a className="hq-btn sm" href={r.whatsapp} target="_blank" rel="noreferrer">WhatsApp</a>}
                    {canWrite && r.status !== 'done' && <button type="button" className="hq-btn sm" onClick={() => setBooking(r)}>{r.status === 'call_booked' ? 'Note' : 'Book call'}</button>}
                    {canWrite && r.status !== 'done' && <button type="button" className="hq-btn sm dark" onClick={() => update(r, { status: 'done' }, 'Marked done')}>Done</button>}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
        {booking && <BookDialog r={booking} onClose={() => setBooking(null)} onDone={() => { setBooking(null); q.reload(); }} />}
      </section>
    )}</Loaded>
  );
}

function BookDialog({ r, onClose, onDone }) {
  const [form, setForm] = useState({ bestTime: r.bestTime || '', note: '' });
  const act = useAction();
  const submit = (e) => {
    e.preventDefault();
    act.run(async () => {
      await api(`/support/setup/${r.id}`, { method: 'POST', body: { ...form, status: form.bestTime ? 'call_booked' : undefined, takeIt: true } });
      toast(form.bestTime ? `Call booked with ${r.shop}` : 'Note added');
      onDone();
    });
  };
  return (
    <Dialog title={`Setup call: ${r.shop}`} intro="Booking a time takes the call for you." onClose={onClose}>
      <form onSubmit={submit}>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        <label className="hq-field"><span>When</span><input className="hq-input" value={form.bestTime} onChange={(e) => setForm({ ...form, bestTime: e.target.value })} placeholder="e.g. Tomorrow 4 PM" /></label>
        <label className="hq-field"><span>Note</span><textarea className="hq-input" rows={3} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="What they need, what you tried" /></label>
        <div className="row">
          <button type="button" className="hq-btn" onClick={onClose}>Cancel</button>
          <button className="hq-btn dark" disabled={act.busy || (!form.bestTime && !form.note.trim())}>Save</button>
        </div>
      </form>
    </Dialog>
  );
}

// SUP-05: errors sellers hit, grouped by code and place.
function Errors() {
  const [days, setDays] = useState(7);
  const [source, setSource] = useState('all');
  const [open, setOpen] = useState(null);
  const q = useApi(`/support/errors?days=${days}&source=${source}`);
  return (
    <Loaded q={q} rows={6}>{(d) => (
      <section className="hq-card">
        <div className="hq-card-head">
          <div className="t"><h2>Errors sellers hit</h2><p>{d.total} in the last {days === 1 ? 'day' : `${days} days`}{d.browserCount ? `, ${d.browserCount} of them in the browser` : ''}. Server faults, failed calls to Meta or couriers, and screens that broke in the seller's browser, grouped by code and page.</p></div>
          <div className="hq-seg inline" role="radiogroup" aria-label="Where">
            {[['all', 'All'], ['server', 'Server'], ['browser', 'Browser']].map(([k, label]) => <button key={k} type="button" role="radio" aria-checked={source === k} onClick={() => setSource(k)}>{label}</button>)}
          </div>
          <div className="hq-seg inline" role="radiogroup" aria-label="Period">
            {[1, 7, 30].map((n) => <button key={n} type="button" role="radio" aria-checked={days === n} onClick={() => setDays(n)}>{n === 1 ? '24 h' : `${n} days`}</button>)}
          </div>
        </div>
        {d.groups.length === 0 ? <Empty title="No errors">Nothing went wrong for sellers in this period.</Empty> : (
          <div className="hq-scroll">
            <div className="hq-table" style={{ '--cols': 'minmax(150px, 1fr) minmax(200px, 1.6fr) 80px 110px minmax(160px, 1.3fr) 110px', '--min': '900px' }}>
              <div className="hq-tr th" role="row"><span>Code</span><span>Where</span><span>Count</span><span>Shops</span><span>Which shops</span><span>Last seen</span></div>
              {d.groups.map((g) => (
                <div className="hq-tr" role="row" key={`${g.code}${g.where}`}>
                  <span><code>{g.code}</code><span className="sub">{g.browser ? 'In the browser' : `HTTP ${g.status}`}</span></span>
                  <span><strong>{g.browser ? 'Page' : g.method} {g.where}</strong><span className="sub" title={g.message}>{g.message || '-'}</span>
                    {g.browser && g.stack && <button type="button" className="hq-linkbtn" onClick={() => setOpen(open === `${g.code}${g.where}` ? null : `${g.code}${g.where}`)}>{open === `${g.code}${g.where}` ? 'Hide details' : 'Details'}</button>}
                    {open === `${g.code}${g.where}` && <pre className="hq-trace">{[g.stack, g.release && `Build: ${g.release}`, g.ua && `Browser: ${g.ua}`].filter(Boolean).join('\n\n')}</pre>}</span>
                  <span className="num">{g.count}</span>
                  <span className="num">{g.shopsAffected}</span>
                  <span className="sub" style={{ whiteSpace: 'normal' }}>{g.shops.map((s, i) => <span key={s.id}>{i ? ', ' : ''}<button type="button" className="hq-linkbtn" onClick={() => go(`/shops/${s.id}`)}>{s.name}</button></span>)}{g.shopsAffected > g.shops.length ? ` and ${g.shopsAffected - g.shops.length} more` : ''}</span>
                  <span className="muted">{ago(g.last)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    )}</Loaded>
  );
}

// ONB-12 / SUP-05: catalog imports across shops (CSV and Google Sheet), problems first.
function Imports() {
  const [days, setDays] = useState(7);
  const [show, setShow] = useState('problems');
  const q = useApi(`/support/imports?days=${days}&show=${show}`);
  return (
    <Loaded q={q} rows={6}>{(d) => (
      <section className="hq-card">
        <div className="hq-card-head">
          <div className="t"><h2>Catalog imports</h2><p>{d.counts.failed} failed, {d.counts.partly} partly done, {d.counts.done} done in the last {days === 1 ? 'day' : `${days} days`} · {d.counts.rowsImported} products imported. Open one to see the rows that failed and why.</p></div>
          <div className="hq-seg inline" role="radiogroup" aria-label="Show">
            {[['problems', 'Problems'], ['all', 'All']].map(([k, label]) => <button key={k} type="button" role="radio" aria-checked={show === k} onClick={() => setShow(k)}>{label}</button>)}
          </div>
          <div className="hq-seg inline" role="radiogroup" aria-label="Period">
            {[1, 7, 30].map((n) => <button key={n} type="button" role="radio" aria-checked={days === n} onClick={() => setDays(n)}>{n === 1 ? '24 h' : `${n} days`}</button>)}
          </div>
        </div>
        <ImportList imports={d.imports} showShop empty={show === 'problems' ? 'No failed imports' : 'No imports'} />
      </section>
    )}</Loaded>
  );
}

const IMPORT_STATUS = { done: ['Done', 'green'], partly_done: ['Partly done', 'yellow'], failed: ['Failed', 'red'] };
const IMPORT_SOURCE = { csv: 'CSV', google_sheet: 'Google Sheet' };

// One list of imports, on Support and on the shop's Support tab.
export function ImportList({ imports, showShop = false, empty = 'No imports' }) {
  const [open, setOpen] = useState(null);
  if (!imports.length) return <Empty title={empty}>Imports show here when a shop uploads products from a CSV file or a Google Sheet.</Empty>;
  return (
    <div className="hq-scroll">
      <div className="hq-table" style={{ '--cols': `${showShop ? 'minmax(150px, 1.2fr) ' : ''}minmax(180px, 1.6fr) 110px 150px 110px`, '--min': showShop ? '760px' : '600px' }}>
        <div className="hq-tr th" role="row">{showShop && <span>Shop</span>}<span>File or sheet</span><span>Result</span><span>Rows</span><span>When</span></div>
        {imports.map((j) => {
          const [label, tone] = IMPORT_STATUS[j.status] ?? [j.status, 'gray'];
          const detail = j.error || j.failedRows.length > 0;
          return (
            <div className="hq-tr" role="row" key={j.id}>
              {showShop && <span><Link to={`/shops/${j.shopId}`} className="hq-link">{j.shop}</Link>{j.brand && <span className="sub">{j.brand}</span>}</span>}
              <span><strong title={j.sourceName}>{IMPORT_SOURCE[j.source] ?? j.source}</strong><span className="sub" title={j.sourceName}>{j.sourceName || '-'}</span>
                {detail && <button type="button" className="hq-linkbtn" onClick={() => setOpen(open === j.id ? null : j.id)}>{open === j.id ? 'Hide what failed' : 'What failed'}</button>}
                {open === j.id && (
                  <div className="hq-trace">
                    {j.error && <div><strong>Whole import:</strong> {j.error}</div>}
                    {j.failedRows.map((r) => <div key={r.row}>Row {r.row}: {r.reason}</div>)}
                    {j.skipped > j.failedRows.length && j.failedRows.length > 0 && <div className="muted">and {j.skipped - j.failedRows.length} more rows</div>}
                  </div>
                )}</span>
              <span><Pill tone={tone}>{label}</Pill></span>
              <span className="muted">{j.imported} of {j.total} in{j.skipped ? ` · ${j.skipped} skipped` : ''}</span>
              <span className="muted">{ago(j.at)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// SUP-02: questions the help bot couldn't answer, grouped by wording, and the help videos planned from them.
function HelpGaps({ me }) {
  const [days, setDays] = useState(7);
  const [picked, setPicked] = useState([]);
  const [making, setMaking] = useState(false);
  const q = useApi(`/support/gaps?days=${days}`);
  const act = useAction();
  const canAct = me.permissions.view === true;
  const toggle = (k) => setPicked(picked.includes(k) ? picked.filter((x) => x !== k) : [...picked, k]);
  const setState = (v, state) => act.run(async () => { await api(`/support/videos/${v.id}/${state}`, { method: 'POST' }); toast(state === 'done' ? 'Marked made' : 'Back on the list'); q.reload(); });
  return (
    <Loaded q={q} rows={6}>{(d) => (
      <>
        <section className="hq-card">
          <div className="hq-card-head">
            <div className="t"><h2>Help bot gaps</h2><p>{d.total} questions in the last {days} days that no help article answered, grouped by wording. Tick the ones one video could answer, then Make a video.</p></div>
            <div className="hq-actions-row" style={{ marginTop: 0 }}>
              <div className="hq-seg inline" role="radiogroup" aria-label="Period">
                {[7, 30].map((n) => <button key={n} type="button" role="radio" aria-checked={days === n} onClick={() => { setDays(n); setPicked([]); }}>{n} days</button>)}
              </div>
              {canAct && <button type="button" className="hq-btn dark sm" disabled={!picked.length} onClick={() => setMaking(true)}>Make a video{picked.length ? ` (${picked.length})` : ''}</button>}
            </div>
          </div>
          {act.error && <div className="hq-error" role="alert" style={{ margin: '0 20px 14px' }}>{act.error}</div>}
          {d.gaps.length === 0 ? <Empty title="No gaps">The help bot found an article for every question.</Empty> : (
            <div className="hq-scroll">
              <div className="hq-table" style={{ '--cols': '36px minmax(260px, 3fr) 80px 80px 90px 110px minmax(150px, 1.2fr)', '--min': '880px' }}>
                <div className="hq-tr th" role="row"><span /><span>Question</span><span>Asked</span><span>Shops</span><span>Language</span><span>Last asked</span><span>Video</span></div>
                {d.gaps.map((g) => (
                  <div className="hq-tr" role="row" key={g.key}>
                    <span>{canAct && !g.video && <input type="checkbox" aria-label={`Pick "${g.question}"`} checked={picked.includes(g.key)} onChange={() => toggle(g.key)} />}</span>
                    <span className="bn" lang="bn"><strong>{g.question}</strong></span>
                    <span className="num">{g.count}</span>
                    <span className="num">{g.shops}</span>
                    <span className="muted">{g.langs.map((l) => (l === 'bn' ? 'Bangla' : 'English')).join(', ')}</span>
                    <span className="muted">{ago(g.last)}</span>
                    <span>{g.video ? <Pill tone={g.video.status === 'done' ? 'green' : 'blue'}>{g.video.status === 'done' ? 'Video made' : 'Video planned'}</Pill> : <span className="muted">-</span>}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
        <section className="hq-card" style={{ marginTop: 20 }}>
          <div className="hq-card-head"><div className="t"><h2>Help videos to make</h2><p>Planned from the gaps above. Mark one made once it's in the help articles.</p></div></div>
          {d.videos.length === 0 ? <Empty title="No videos planned" /> : (
            <div>
              {d.videos.map((v) => (
                <div className="hq-list-row" key={v.id}>
                  <div className="t"><strong>{v.title}</strong><span className="sub bn" lang="bn">"{v.example}" · asked {v.asked} times · {v.questions} question{v.questions === 1 ? '' : 's'} · {v.by}, {when(v.at)}</span></div>
                  <Pill tone={v.status === 'done' ? 'green' : 'blue'}>{v.status === 'done' ? 'Made' : 'To make'}</Pill>
                  {canAct && <button type="button" className="hq-btn sm" disabled={act.busy} onClick={() => setState(v, v.status === 'done' ? 'todo' : 'done')}>{v.status === 'done' ? 'Not made yet' : 'Mark made'}</button>}
                </div>
              ))}
            </div>
          )}
        </section>
        {making && <VideoDialog keys={picked} gaps={d.gaps.filter((g) => picked.includes(g.key))} onClose={() => setMaking(false)} onDone={() => { setMaking(false); setPicked([]); q.reload(); }} />}
      </>
    )}</Loaded>
  );
}

function VideoDialog({ keys, gaps, onClose, onDone }) {
  const [title, setTitle] = useState('');
  const act = useAction();
  const save = (e) => {
    e.preventDefault();
    act.run(async () => { await api('/support/gaps/video', { method: 'POST', body: { keys, title } }); toast('Added to Help videos to make'); onDone(); });
  };
  return (
    <Dialog title="Make a help video" intro={`For ${gaps.reduce((t, g) => t + g.count, 0)} questions sellers asked.`} onClose={onClose}>
      <form onSubmit={save}>
        {act.error && <p className="hq-error" role="alert">{act.error}</p>}
        <ul className="hq-timeline" style={{ marginBottom: 14 }}>{gaps.map((g) => <li key={g.key} className="bn" lang="bn">{g.question} <span className="muted">· {g.count}</span></li>)}</ul>
        <label className="hq-field"><span>Video title</span><input className="hq-input" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. How to connect a courier" /></label>
        <div className="row"><button type="button" className="hq-btn" onClick={onClose}>Cancel</button><button type="submit" className="hq-btn dark" disabled={act.busy || !title.trim()}>Add to the list</button></div>
      </form>
    </Dialog>
  );
}
