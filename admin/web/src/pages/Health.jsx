import { useState } from 'react';
import { api } from '../api.js';
import { ago, when } from '../format.js';
import { go } from '../router.jsx';
import { Empty, Loaded, Pill, toast, useAction, useApi } from '../ui.jsx';

const TABS = [['all', 'All'], ['facebook', 'Facebook'], ['instagram', 'Instagram'], ['whatsapp', 'WhatsApp'], ['couriers', 'Couriers & payments']];

// Connection health P0 (CH-01 to CH-04, CH-06, CH-09, CH-11).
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
          {d.outage.shops} shops lost a connection in the last hour. This looks like a Meta or platform outage, not one shop. Check the Meta status page before contacting shops.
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
                <span><Pill tone={p.status === 'broken' ? 'red' : 'yellow'}>{p.status === 'broken' ? 'Broken' : 'Warning'}</Pill></span>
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
        <section className="hq-card">
          <div className="hq-card-head"><div className="t"><h2>Meta app</h2></div></div>
          <div className="hq-card-body hq-kv">
            <div><span>Graph API version</span><b>{d.meta.graphVersion || '-'}</b></div>
            <div><span>App review and token expiry</span><b className="muted">not measured yet</b></div>
          </div>
          <div className="hq-foot">Meta retires each Graph version about two years after release. Plan the upgrade early.</div>
        </section>
      </div>

      <section className="hq-card" style={{ marginTop: 20 }}>
        <div className="hq-card-head"><div className="t"><h2>Store sync</h2><p>WooCommerce and Shopify stock sync errors.</p></div></div>
        {d.stores.length === 0 ? <Empty title="No sync errors">Every connected store synced cleanly.</Empty> : (
          <div className="hq-scroll"><div className="hq-table" style={{ '--cols': 'minmax(150px, 1.2fr) 110px minmax(200px, 2fr) 100px 110px', '--min': '700px' }}>
            <div className="hq-tr th" role="row"><span>Shop</span><span>Store</span><span>Error</span><span>Since</span><span /></div>
            {d.stores.map((s) => (
              <div className="hq-tr" role="row" key={`${s.shopId}${s.kind}`}>
                <strong>{s.shop}</strong>
                <span>{s.kind === 'woo' ? 'WooCommerce' : 'Shopify'}</span>
                <span className="muted">{s.error}</span>
                <span className="muted">{s.at ? ago(s.at) : '-'}</span>
                <span className="cell-actions"><button type="button" className="hq-btn sm" onClick={() => go(`/shops/${s.shopId}`)}>Open shop</button></span>
              </div>
            ))}
          </div></div>
        )}
      </section>
    </>
  );
}
