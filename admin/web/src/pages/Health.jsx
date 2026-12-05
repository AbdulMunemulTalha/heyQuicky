import { useState } from 'react';
import { api } from '../api.js';
import { ago, when } from '../format.js';
import { go } from '../router.jsx';
import { Dialog, Empty, Loaded, Pill, toast, useAction, useApi } from '../ui.jsx';

const TABS = [['all', 'All'], ['facebook', 'Facebook'], ['instagram', 'Instagram'], ['whatsapp', 'WhatsApp'], ['couriers', 'Couriers & payments']];

// Connection health (CH-01 to CH-09, CH-11, CH-12).
export default function Health({ me }) {
  const q = useApi('/health');
  return (
    <>
      <div className="hq-head">
        <div className="t">
          <h1>Connection health</h1>
          <p>Every page, number, courier and gateway the AI depends on. Broken ones first.</p>
        </div>
        <div className="actions"><button type="button" className="hq-btn sm" onClick={q.reload}>Refresh</button></div>
      </div>
      <Loaded q={q} rows={10}>{(d) => <Body d={d} me={me} reload={q.reload} />}</Loaded>
    </>
  );
}

function Tile({ label, broken, total, note, unit = 'broken' }) {
  return (
    <div className={`hq-tile${broken > 0 ? ' bad' : ''}`}>
      <span>{label}</span>
      <strong className="num">{broken}{total != null && <small className="muted"> / {total}</small>}</strong>
      <em>{broken > 0 ? note ?? unit : 'All working'}</em>
    </div>
  );
}

function Body({ d, me, reload }) {
  const [tab, setTab] = useState('all');
  const act = useAction();
  const canAct = Boolean(me.permissions?.pause);
  const list = tab === 'all' ? d.problems : d.problems.filter((p) => p.group === tab);
  const count = (k) => (k === 'all' ? d.problems.length : d.problems.filter((p) => p.group === k).length);
  const brokenChannels = d.problems.filter((p) => p.status === 'broken' && p.group !== 'couriers').length;
  const t = d.tiles;

  const notify = (p) => act.run(async () => {
    await api(`/shops/${p.shopId}/notify`, { method: 'POST' });
    toast(`${p.shop} was asked to reconnect`);
  });
  const notifyAll = () => act.run(async () => {
    const r = await api('/health/notify-all', { method: 'POST' });
    toast(r.sent ? `Asked ${r.sent} shop${r.sent === 1 ? '' : 's'} to reconnect` : 'No shops needed a nudge');
    reload();
  });

  return (
    <>
      {d.outage.active && (
        <div className="hq-banner red" role="alert">
          {d.outage.groups.map((g) => `${g.shops} shops hit error ${g.code} (${g.kinds.join(', ')})`).join(' · ')} in the last hour. This looks like a Meta or platform outage, not one shop.{' '}
          <a href={d.outage.statusUrl} target="_blank" rel="noreferrer">Check the Meta status page</a> before contacting shops.
        </div>
      )}
      {d.restricted > 0 && (
        <div className="hq-banner yellow" role="status">
          Meta restricted {d.restricted} page{d.restricted === 1 ? '' : 's'}. They show in Problems as Restricted by Meta; the AI can't send from a blocked page.
        </div>
      )}
      <div className="hq-tiles">
        <Tile label="Facebook pages" broken={t.facebook.broken} total={t.facebook.total} note={t.facebook.topError ? `mostly error ${t.facebook.topError}` : 'need reconnecting'} />
        <Tile label="Instagram" broken={t.instagram.broken} total={t.instagram.total} note={t.instagram.topError ? `mostly error ${t.instagram.topError}` : 'need reconnecting'} />
        <Tile label="WhatsApp numbers" broken={t.whatsapp.broken} total={t.whatsapp.total} note={t.whatsapp.topError ? `mostly error ${t.whatsapp.topError}` : 'need reconnecting'} />
        <Tile label="Couriers" broken={t.couriers.broken} total={t.couriers.total} note={t.couriers.names.join(', ') || 'broken'} />
        <Tile label="Payment gateways" broken={t.payments.failed} note="failed payments in 24h" />
        <Tile label="Store sync & webhooks" broken={t.integrations.storeErrors + t.integrations.capiFailed + t.integrations.hooksFailed}
          note={[t.integrations.storeErrors && `${t.integrations.storeErrors} store sync`, t.integrations.capiFailed && `${t.integrations.capiFailed} Meta events`, t.integrations.hooksFailed && `${t.integrations.hooksFailed} webhooks`].filter(Boolean).join(' · ')} />
      </div>

      <section className="hq-card">
        <div className="hq-card-head">
          <div className="t"><h2>Problems</h2><p>Oldest first within broken, then warnings.</p></div>
          {canAct && brokenChannels > 0 && <button type="button" className="hq-btn sm dark" disabled={act.busy} onClick={notifyAll}>Ask all to reconnect</button>}
        </div>
        <div className="hq-card-body" style={{ paddingBottom: 12 }}>
          <div className="hq-seg inline hq-wrap" role="radiogroup" aria-label="Which connections">
            {TABS.map(([key, label]) => <button key={key} type="button" role="radio" aria-checked={tab === key} onClick={() => setTab(key)}>{label} · {count(key)}</button>)}
          </div>
          {act.error && <p className="hq-error" role="alert" style={{ marginTop: 10 }}>{act.error}</p>}
        </div>
        {list.length === 0 ? <Empty title="Nothing broken here">Every connection in this group is working.</Empty> : (
          <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(150px, 1.2fr) minmax(170px, 1.4fr) 90px 90px minmax(180px, 1.6fr) 90px 120px', '--min': '960px' }}>
            <div className="hq-tr th" role="row"><span>Shop</span><span>Connection</span><span>Status</span><span>Since</span><span>Error</span><span>Token</span><span /></div>
            {list.map((p) => (
              <div className="hq-tr" role="row" key={p.key}>
                <span><strong>{p.shop || '-'}</strong>{p.brand && <span className="muted" style={{ display: 'block', fontSize: 12 }}>{p.brand}</span>}</span>
                <span>{p.connection}</span>
                <span><Pill tone={p.status === 'broken' ? 'red' : 'yellow'}>{p.restricted ? 'Restricted' : p.status === 'broken' ? 'Broken' : 'Warning'}</Pill></span>
                <span className="muted" title={p.since ? when(p.since) : ''}>{p.since ? ago(p.since) : '-'}</span>
                <span className="muted">{p.error || '-'}</span>
                <span className="muted">{p.token || '-'}</span>
                <span className="cell-actions">
                  {canAct && p.canNotify && p.status === 'broken' && p.group !== 'couriers'
                    ? <button type="button" className="hq-btn sm" disabled={act.busy} onClick={() => notify(p)}>Notify shop</button>
                    : p.shopId ? <button type="button" className="hq-btn sm" onClick={() => go(`/shops/${p.shopId}`)}>Open shop</button> : null}
                </span>
              </div>
            ))}
          </div></div>
        )}
      </section>

      <div className="hq-grid-2">
        <section className="hq-card">
          <div className="hq-card-head"><div className="t"><h2>Meta webhook</h2><p>Messages arriving from Facebook, Instagram and WhatsApp.</p></div>
            <Pill tone={d.webhook.lastHour > 0 ? 'green' : d.webhook.perHour24 > 0 ? 'red' : undefined}>{d.webhook.lastHour > 0 ? 'Receiving' : d.webhook.perHour24 > 0 ? 'Silent' : 'Quiet'}</Pill></div>
          <div className="hq-card-body hq-kv">
            <div><span>Messages in the last hour</span><b>{d.webhook.lastHour.toLocaleString('en-IN')}</b></div>
            <div><span>Average per hour, last 24h</span><b>{d.webhook.perHour24.toLocaleString('en-IN')}</b></div>
            <div><span>Last message received</span><b>{d.webhook.lastEventAt ? ago(d.webhook.lastEventAt) : 'never'}</b></div>
            <div><span>Signature failures and delivery delay</span><b className="muted">not measured yet</b></div>
          </div>
        </section>
        <MetaApp canEdit={me.permissions?.settings === true} />
      </div>

      <Couriers />

      <Integrations />
    </>
  );
}

const REVIEW = { '': 'Not recorded', approved: 'Approved', in_review: 'In review', changes_asked: 'Changes asked', rejected: 'Rejected' };
const REVIEW_TONE = { approved: 'green', in_review: 'yellow', changes_asked: 'yellow', rejected: 'red' };
const day = (x) => (x ? new Date(x).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '-');

// CH-07: the Meta app. Permissions come from debug_token on a working Page token; review is recorded by hand.
function MetaApp({ canEdit }) {
  const q = useApi('/health/meta-app');
  const [editing, setEditing] = useState(false);
  const act = useAction();
  const refresh = () => act.run(async () => { await api('/health/meta-app?refresh=1'); q.reload(); });
  return (
    <section className="hq-card">
      <div className="hq-card-head"><div className="t"><h2>Meta app</h2><p>Graph version, permissions and tokens.</p></div>
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="hq-btn sm" disabled={act.busy} onClick={refresh}>Check now</button>
          {canEdit && <button type="button" className="hq-btn sm" onClick={() => setEditing(true)}>Edit</button>}
        </div>
      </div>
      <Loaded q={q} rows={4}>{(m) => (
        <>
          <div className="hq-card-body hq-kv">
            <div><span>Graph API version</span><b>{m.graphVersion || '-'}</b></div>
            <div><span>Version ends</span>
              <b className={m.daysLeft != null && m.daysLeft < 90 ? 'neg' : m.deadline ? '' : 'muted'}>{m.deadline ? `${day(m.deadline)} · ${m.daysLeft} days left` : 'not set'}</b></div>
            <div><span>App review</span><b>{m.review ? <Pill tone={REVIEW_TONE[m.review]}>{REVIEW[m.review]}</Pill> : <span className="muted">not recorded</span>}</b></div>
            <div><span>Permissions</span>
              <b className={m.missing?.length ? 'neg' : ''}>{m.granted ? (m.missing.length ? `Missing ${m.missing.join(', ')}` : `All ${m.required.length} granted`) : <span className="muted">{m.checkError || 'not checked'}</span>}</b></div>
            {m.granted && <div><span>Checked on</span><b>{m.checkedPage} · token {m.tokenExpiresAt ? `expires ${day(m.tokenExpiresAt)}` : 'never expires'}</b></div>}
            {m.dataAccessExpiresAt && <div><span>Data access ends</span><b>{day(m.dataAccessExpiresAt)}</b></div>}
            <div><span>System-user tokens</span><b>{m.tokens.systemShare == null ? '-' : `${m.tokens.systemShare}% (${m.tokens.systemUser} of ${m.tokens.total})`}</b></div>
          </div>
          <div className="hq-foot">{m.note || 'Meta has no API for app review, so record it here. Meta retires each Graph version about two years after release.'}</div>
          {editing && <MetaAppEdit m={m} onClose={() => setEditing(false)} onDone={() => { setEditing(false); q.reload(); }} />}
        </>
      )}</Loaded>
      {act.error && <p className="hq-error" role="alert">{act.error}</p>}
    </section>
  );
}

function MetaAppEdit({ m, onClose, onDone }) {
  const [deadline, setDeadline] = useState(m.deadline ? String(m.deadline).slice(0, 10) : '');
  const [review, setReview] = useState(m.review || '');
  const [note, setNote] = useState(m.note || '');
  const act = useAction();
  const submit = (e) => {
    e.preventDefault();
    act.run(async () => {
      await api('/health/meta-app', { method: 'POST', body: { graphDeadline: deadline || null, review, note } });
      toast('Meta app status saved');
      onDone();
    });
  };
  return (
    <Dialog title="Meta app status" intro="Saved for everyone and written to the audit log." onClose={onClose}>
      <form onSubmit={submit}>
        {act.error && <div className="hq-error" role="alert">{act.error}</div>}
        <label className="hq-field"><span>{m.graphVersion} ends on (from Meta's changelog)</span><input type="date" className="hq-input" value={deadline} onChange={(e) => setDeadline(e.target.value)} /></label>
        <label className="hq-field"><span>App review</span>
          <select className="hq-select" value={review} onChange={(e) => setReview(e.target.value)}>{Object.entries(REVIEW).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
        <label className="hq-field"><span>Note (optional)</span><input className="hq-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. instagram_manage_comments sent for review 2 Dec" /></label>
        <div className="row">
          <button type="button" className="hq-btn" onClick={onClose}>Cancel</button>
          <button className="hq-btn dark" disabled={act.busy}>Save</button>
        </div>
      </form>
    </Dialog>
  );
}

const COURIER = { steadfast: 'Steadfast', pathao: 'Pathao', redx: 'RedX', paperfly: 'Paperfly' };
const KEY = { ok: ['green', 'Working'], failing: ['yellow', 'Failing'], rejected: ['red', 'Key rejected'] };

// CH-08: courier health per shop, last 7 days.
function Couriers() {
  const q = useApi('/health/couriers');
  return (
    <section className="hq-card" style={{ marginTop: 20 }}>
      <div className="hq-card-head"><div className="t"><h2>Courier health</h2><p>Bookings, failures and tracking updates per shop, last 7 days.</p></div></div>
      <Loaded q={q} rows={4}>{(c) => (c.rows.length === 0 ? <Empty title="No couriers connected">Shops connect Steadfast or Pathao in Settings › Couriers.</Empty> : (
        <>
          <div className="hq-card-body">
            <div className="hq-tiles">
              {c.couriers.map((x) => (
                <div key={x.courier} className={`hq-tile${x.rejected ? ' bad' : ''}`}>
                  <span>{COURIER[x.courier] ?? x.courier}</span>
                  <strong className="num">{x.failRate == null ? '-' : `${x.failRate}%`}<small className="muted"> failed</small></strong>
                  <em>{x.bookings} booked · {x.shops} shop{x.shops === 1 ? '' : 's'}{x.rejected ? ` · ${x.rejected} key rejected` : ''}{x.staleTracking ? ` · ${x.staleTracking} tracking stale` : ''}</em>
                </div>
              ))}
            </div>
          </div>
          <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(150px, 1.3fr) 100px 80px 80px 80px 110px minmax(160px, 1.5fr) 110px', '--min': '900px' }}>
            <div className="hq-tr th" role="row"><span>Shop</span><span>Courier</span><span className="r">Booked</span><span className="r">Failed</span><span className="r">Fail %</span><span>Key</span><span>Last tracking update / error</span><span /></div>
            {c.rows.map((r) => (
              <div className="hq-tr" role="row" key={`${r.shopId}${r.courier}`}>
                <strong>{r.shop || `Shop ${r.shopId}`}</strong>
                <span>{COURIER[r.courier] ?? r.courier}{r.autoBook && <span className="muted" style={{ display: 'block', fontSize: 12 }}>auto-book</span>}</span>
                <span className="r num">{r.bookings}</span>
                <span className="r num">{r.failures}</span>
                <span className={`r num${r.failRate >= 20 ? ' neg' : ''}`}>{r.failRate == null ? '-' : `${r.failRate}%`}</span>
                <span><Pill tone={KEY[r.key][0]}>{KEY[r.key][1]}</Pill></span>
                <span className="muted">{r.lastError ? `${r.lastError}${r.lastErrorAt ? ` · ${ago(r.lastErrorAt)}` : ''}` : r.trackingAt ? `Updated ${ago(r.trackingAt)}` : 'No tracking updates yet'}</span>
                <span className="cell-actions"><button type="button" className="hq-btn sm" onClick={() => go(`/shops/${r.shopId}`)}>Open shop</button></span>
              </div>
            ))}
          </div></div>
        </>
      ))}</Loaded>
    </section>
  );
}

// CH-10: every shop's store, Conversions API, webhooks and website widget, worst first.
const SYNC = { failing: ['red', 'Failing'], warning: ['yellow', 'Warning'], ok: ['green', 'OK'] };
function Integrations() {
  const q = useApi('/health/integrations');
  const [show, setShow] = useState('problems');
  return (
    <section className="hq-card" style={{ marginTop: 20 }}>
      <Loaded q={q} rows={5}>{(d) => {
        const rows = show === 'problems' ? d.rows.filter((r) => r.status !== 'ok') : d.rows;
        return (
          <>
            <div className="hq-card-head">
              <div className="t"><h2>Store & integration sync</h2><p>WooCommerce, Shopify, Meta Conversions API, shop webhooks and the website widget. {d.counts.failing} failing, {d.counts.warning} warnings, {d.counts.ok} OK.</p></div>
              <div className="hq-seg inline" role="radiogroup" aria-label="Which">
                <button type="button" role="radio" aria-checked={show === 'problems'} onClick={() => setShow('problems')}>Problems · {d.counts.failing + d.counts.warning}</button>
                <button type="button" role="radio" aria-checked={show === 'all'} onClick={() => setShow('all')}>All · {d.rows.length}</button>
              </div>
            </div>
            {rows.length === 0 ? <Empty title={d.rows.length ? 'No problems' : 'No integrations yet'}>{d.rows.length ? 'Every connected store and integration is working.' : 'Shops show here once they connect a store, the Conversions API or a webhook.'}</Empty> : (
              <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(150px, 1.2fr) minmax(170px, 1.2fr) 100px minmax(240px, 2.2fr) 110px 110px', '--min': '960px' }}>
                <div className="hq-tr th" role="row"><span>Shop</span><span>Integration</span><span>Status</span><span>Detail</span><span>Last sync</span><span /></div>
                {rows.map((r, i) => (
                  <div className="hq-tr" role="row" key={`${r.shopId}${r.kind}${r.target}${i}`}>
                    <strong>{r.shop}</strong>
                    <span>{r.label}<span className="sub">{r.target}</span></span>
                    <span><Pill tone={SYNC[r.status][0]}>{SYNC[r.status][1]}</Pill></span>
                    <span className="muted" style={{ whiteSpace: 'normal' }}>{r.detail}</span>
                    <span className="muted">{r.last ? ago(r.last) : '-'}</span>
                    <span className="cell-actions"><button type="button" className="hq-btn sm" onClick={() => go(`/shops/${r.shopId}`)}>Open shop</button></span>
                  </div>
                ))}
              </div></div>
            )}
          </>
        );
      }}</Loaded>
    </section>
  );
}
