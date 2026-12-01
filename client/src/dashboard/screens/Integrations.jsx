import { useCallback, useEffect, useState } from 'react';
import { dash } from '../lib/api.js';
import { useT } from '../lib/i18n.js';
import { navigate, setQuery } from '../lib/router.jsx';
import { Button, ErrorState, Pill, Skeleton, Toggle, toast, Modal } from '../ui/kit.jsx';
import WooDialog from './WooDialog.jsx';
import './catalog.css';
import './integrations.css';

// The cards in the frame. Google Analytics and Google Sheets come later; the rest are built.
const GROUPS = [
  ['ads', [['capi', 'CA', '#1877f2'], ['ga', 'GA', '#e37400']]],
  ['website', [['widget', 'W', '#2b4bff'], ['shoplink', 'SL', '#111']]],
  ['stores', [['woo', 'Wo', '#7f54b3'], ['shopify', 'Sh', '#5e8e3e'], ['sheets', 'GS', '#188038']]],
  ['tools', [['extension', 'Ch', '#333'], ['webhooks', '{ }', '#6d28d9']]],
];
const BUILT = ['capi', 'widget', 'woo', 'shopify', 'shoplink', 'webhooks', 'extension'];
const EVENT_ORDER = ['purchase', 'lead', 'add_to_cart', 'delivered'];

// Phase 2 · Integrations (ANL-09, INT-02), frame "Integrations".
export default function Integrations({ query }) {
  const t = useT();
  const [d, setD] = useState(null);
  const [error, setError] = useState(null);
  const load = useCallback(() => dash('/integrations').then(setD, setError), []);
  useEffect(() => { load(); }, [load]);
  const open = BUILT.includes(query.open) ? query.open : null;
  if (error) return <ErrorState thing={t('in.title')} error={error} onRetry={load} />;
  if (!d) return <Skeleton h={420} r={12} />;
  const state = (k) => {
    if (k === 'capi') return d.capi.connected ? ['green', t('in.connected')] : ['gray', t('in.notConnected')];
    if (k === 'widget') return d.widget.on ? ['green', t('in.live')] : ['gray', t('in.notSetUp')];
    if (k === 'webhooks') return d.webhooks?.endpoints.length || d.webhooks?.keys.length ? ['green', t('in.connected')] : ['gray', t('in.notSetUp')];
    if (k === 'shoplink') return d.shopLink?.products ? ['green', t('in.live')] : ['gray', t('in.notSetUp')];
    if (k === 'woo') return d.woo?.connected ? ['green', t('in.connected')] : ['gray', t('in.notConnected')];
    if (k === 'shopify') return d.shopify?.connected ? ['green', t('in.connected')] : ['gray', t('in.notConnected')];
    if (k === 'extension') return d.extension?.connected ? ['green', t('in.connected')] : ['gray', t('in.notConnected')];
    return ['blue', t('in.comingLater')];
  };
  return (
    <div className={`integrations${open && open !== 'woo' && open !== 'shopify' ? ' with-panel' : ''}`}>
      <div className="in-main">
        <button type="button" className="in-back" onClick={() => navigate('/settings')}>← {t('nav.settings')}</button>
        <header className="page-head"><div><h1>{t('in.title')}</h1><p className="page-sub">{t('in.sub')}</p></div></header>
        {GROUPS.map(([g, cards]) => (
          <section key={g} className="in-group">
            <small className="in-label">{t(`in.g.${g}`)}</small>
            <div className="in-grid">
              {cards.map(([k, chip, colour]) => {
                const [tone, label] = state(k);
                const built = BUILT.includes(k);
                return (
                  <button key={k} type="button" className={`card in-card${open === k ? ' on' : ''}${built ? '' : ' later'}`} disabled={!built} onClick={() => setQuery({ open: open === k ? null : k })}>
                    <span className="in-top"><span className="in-chip" style={{ background: colour }} aria-hidden="true">{chip}</span><Pill tone={tone}>{label}</Pill></span>
                    <strong>{t(`in.c.${k}`)}</strong>
                    <small className="muted">{t(`in.d.${k}`)}</small>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
      {open === 'capi' && <CapiPanel t={t} d={d} onChange={setD} onClose={() => setQuery({ open: null })} />}
      {open === 'widget' && <WidgetPanel t={t} d={d} onChange={setD} onClose={() => setQuery({ open: null })} />}
      {open === 'webhooks' && <WebhooksPanel t={t} d={d} onChange={(w) => setD((x) => ({ ...x, webhooks: w }))} reload={load} onClose={() => setQuery({ open: null })} />}
      {open === 'shoplink' && <ShopLinkPanel t={t} d={d} onClose={() => setQuery({ open: null })} />}
      {open === 'extension' && <ExtensionPanel t={t} reload={load} onClose={() => setQuery({ open: null })} />}
      {(open === 'woo' || open === 'shopify') && <WooDialog key={open} kind={open} t={t} onClose={() => { setQuery({ open: null }); load(); }} onDone={load} />}
    </div>
  );
}

function Panel({ t, title, sub, chip, colour, onClose, children }) {
  return (
    <aside className="in-panel" aria-label={title}>
      <div className="in-phead">
        <span className="in-chip big" style={{ background: colour }} aria-hidden="true">{chip}</span>
        <span className="grow"><strong>{title}</strong><small className="muted">{sub}</small></span>
        <button type="button" className="in-close" onClick={onClose} aria-label={t('common.close')}>×</button>
      </div>
      {children}
    </aside>
  );
}

function CapiPanel({ t, d, onChange, onClose }) {
  const c = d.capi;
  const [f, setF] = useState({ pixelId: c.pixelId, token: '', testCode: c.testCode });
  const [busy, setBusy] = useState(false);
  async function save(body, ok) {
    setBusy(true);
    try { onChange(await dash('/integrations/capi', { method: 'PUT', body })); if (ok) toast(ok, 'green'); setF((x) => ({ ...x, token: '' })); } catch (err) { toast(err.message, 'red'); }
    setBusy(false);
  }
  async function disconnect() {
    // eslint-disable-next-line no-alert
    if (!window.confirm(t('in.capi.disconnectConfirm'))) return;
    try { onChange(await dash('/integrations/capi', { method: 'DELETE' })); setF({ pixelId: '', token: '', testCode: '' }); } catch (err) { toast(err.message, 'red'); }
  }
  return (
    <Panel t={t} title={t('in.c.capi')} sub={t('in.d.capi')} chip="CA" colour="#1877f2" onClose={onClose}>
      {c.connected ? (
        <div className="in-ok">
          <strong>{t('in.capi.connectedPixel', { id: c.pixelId })}</strong>
          <span>{t('in.capi.okSub')}</span>
          {c.testMode && <small>{t('in.capi.testMode')}</small>}
        </div>
      ) : <p className="small muted">{t('in.capi.how')}</p>}
      {d.canEdit && (
        <div className="in-form">
          <label className="field"><span className="field-label">{t('in.capi.pixel')}</span><input className="input" inputMode="numeric" value={f.pixelId} onChange={(e) => setF({ ...f, pixelId: e.target.value.replace(/\D/g, '') })} placeholder="881200451193" /></label>
          <label className="field"><span className="field-label">{t('in.capi.token')}</span><input className="input" type="password" autoComplete="off" value={f.token} onChange={(e) => setF({ ...f, token: e.target.value })} placeholder={c.connected ? t('in.capi.tokenKept') : 'EAAG…'} /></label>
          <label className="field"><span className="field-label">{t('in.capi.testCode')}</span><input className="input" value={f.testCode} onChange={(e) => setF({ ...f, testCode: e.target.value })} placeholder="TEST12345" /><small className="faint">{t('in.capi.testCodeHint')}</small></label>
          <Button variant="primary" busy={busy} disabled={!f.pixelId || (!c.connected && !f.token)} onClick={() => save({ pixelId: f.pixelId, token: f.token, testCode: f.testCode }, t(c.connected ? 'common.saved' : 'in.capi.connectedToast'))}>{t(c.connected ? 'common.save' : 'in.capi.connect')}</Button>
        </div>
      )}
      <section className="in-sec">
        <h3>{t('in.capi.sendWhen')}</h3>
        <ul className="in-events">
          {EVENT_ORDER.map((k) => (
            <li key={k}>
              <span className="grow"><strong>{t(`in.ev.${k}`)}</strong><small className="muted">{t('in.capi.sentAs', { name: c.names[k], n: t.num(c.sent[k] ?? 0) })}</small></span>
              <Toggle checked={c.events[k]} disabled={!d.canEdit || !c.connected} onChange={(v) => save({ events: { [k]: v } })} label={t(`in.ev.${k}`)} />
            </li>
          ))}
        </ul>
      </section>
      {c.connected && (
        <div className="in-stats">
          <div><small className="muted">{t('in.capi.last')}</small><strong>{c.lastAt ? t.ago(c.lastAt) : '-'}</strong></div>
          <div><small className="muted">{t('in.capi.week')}</small><strong>{t.num(Object.values(c.sent).reduce((a, b) => a + b, 0))}</strong></div>
        </div>
      )}
      {c.lastError && <p className="small in-err">{t('in.capi.lastError', { e: c.lastError })}</p>}
      {c.connected && d.canEdit && <Button className="in-danger" onClick={disconnect}>{t('in.disconnect')}</Button>}
    </Panel>
  );
}

function WidgetPanel({ t, d, onChange, onClose }) {
  const w = d.widget;
  const [f, setF] = useState({ colour: w.colour, greeting: w.greeting, position: w.position });
  const [busy, setBusy] = useState(false);
  async function save(body, ok) {
    setBusy(true);
    try { onChange(await dash('/integrations/widget', { method: 'PUT', body })); if (ok) toast(ok, 'green'); } catch (err) { toast(err.message, 'red'); }
    setBusy(false);
  }
  const dirty = f.colour !== w.colour || f.greeting !== w.greeting || f.position !== w.position;
  return (
    <Panel t={t} title={t('in.c.widget')} sub={t('in.d.widget')} chip="W" colour="#2b4bff" onClose={onClose}>
      <div className="in-row">
        <span className="grow"><strong>{t('in.w.onLabel')}</strong><small className="muted">{w.on ? t('in.w.chats', { n: t.num(w.chats7d) }) : t('in.w.offSub')}</small></span>
        <Toggle checked={w.on} disabled={!d.canEdit || busy} onChange={(v) => save({ on: v }, v ? t('in.w.onToast') : t('in.w.offToast'))} label={t('in.w.onLabel')} />
      </div>
      {w.setUp && (
        <>
          <section className="in-sec">
            <h3>{t('in.w.code')}</h3>
            <small className="muted">{t('in.w.codeHint')}</small>
            <code className="in-code">{w.snippet}</code>
            <div className="in-row tight">
              <Button size="sm" onClick={() => { navigator.clipboard?.writeText(w.snippet); toast(t('in.w.copied'), 'green'); }}>{t('in.w.copy')}</Button>
              <a className="btn btn-sm" href={w.previewUrl} target="_blank" rel="noreferrer">{t('in.w.preview')}</a>
            </div>
          </section>
          {d.canEdit && (
            <section className="in-sec">
              <h3>{t('in.w.look')}</h3>
              <label className="field"><span className="field-label">{t('in.w.colour')}</span><input type="color" className="in-colour" value={f.colour} onChange={(e) => setF({ ...f, colour: e.target.value })} /></label>
              <label className="field"><span className="field-label">{t('in.w.greeting')}</span><textarea className="input" rows={2} maxLength={200} value={f.greeting} onChange={(e) => setF({ ...f, greeting: e.target.value })} /></label>
              <label className="field"><span className="field-label">{t('in.w.position')}</span>
                <select className="input" value={f.position} onChange={(e) => setF({ ...f, position: e.target.value })}><option value="right">{t('in.w.right')}</option><option value="left">{t('in.w.left')}</option></select></label>
              <Button variant="primary" busy={busy} disabled={!dirty} onClick={() => save(f, t('common.saved'))}>{t('common.save')}</Button>
            </section>
          )}
          <p className="small muted">{t('in.w.inbox')}</p>
        </>
      )}
    </Panel>
  );
}

// INT-03 · Shop link: one page with every product shown everywhere, leading into the product page checkout.
function ShopLinkPanel({ t, d, onClose }) {
  const l = d.shopLink;
  return (
    <Panel t={t} title={t('in.c.shoplink')} sub={t('in.d.shoplink')} chip="SL" colour="#111" onClose={onClose}>
      <p className="small">{t('sl.how')}</p>
      <input className="input" readOnly value={l.url} aria-label={t('in.c.shoplink')} onFocus={(e) => e.target.select()} />
      <div className="row" style={{ gap: 8, marginTop: 8 }}>
        <Button size="sm" onClick={() => navigator.clipboard?.writeText(l.url).then(() => toast(t('sl.copied'), 'green'))}>{t('sl.copyShort')}</Button>
        <a className="btn btn-default btn-sm" href={l.url} target="_blank" rel="noreferrer">{t('sl.open')}</a>
      </div>
      <p className="small muted" style={{ marginTop: 12 }}>{l.products ? t('sl.count', { n: t.num(l.products) }) : t('sl.none')}</p>
      <p className="small muted">{t('sl.where')}</p>
    </Panel>
  );
}

// HND-05 · Business Suite Chrome extension: download it, connect it with a one-time code, see where it's connected.
function ExtensionPanel({ t, reload, onClose }) {
  const [d, setD] = useState(null);
  const [code, setCode] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => dash('/extension').then(setD, (err) => toast(err.message, 'red')), []);
  useEffect(() => { load(); }, [load]);
  async function getCode() {
    setBusy(true);
    try { setCode(await dash('/extension/code', { method: 'POST' })); } catch (err) { toast(err.message, 'red'); } finally { setBusy(false); }
  }
  async function disconnect(id) {
    try { await dash(`/profile/sessions/${id}`, { method: 'DELETE' }); toast(t('ext.disconnected'), 'green'); load(); reload(); } catch (err) { toast(err.message, 'red'); }
  }
  return (
    <Panel t={t} title={t('in.c.extension')} sub={t('in.d.extension')} chip="Ch" colour="#333" onClose={onClose}>
      <ol className="small ext-steps">
        <li>{t('ext.s1')} <a className="btn btn-default btn-sm" href="/extension/heyquicky-extension.zip" download>{t('ext.download')}</a></li>
        <li>{t('ext.s2')}</li>
        <li>{t('ext.s3')}</li>
        <li>{t('ext.s4')}</li>
      </ol>
      {code ? (
        <div className="ext-code">
          <span className="muted small">{t('ext.codeLabel')}</span>
          <strong aria-live="polite">{code.code.slice(0, 4)}-{code.code.slice(4)}</strong>
          {d?.server && <span className="muted small">{t('ext.server')}: {d.server}</span>}
          <Button size="sm" onClick={() => navigator.clipboard?.writeText(code.code).then(() => toast(t('ext.copied'), 'green'))}>{t('ext.copy')}</Button>
          <span className="muted small">{t('ext.expires')}</span>
        </div>
      ) : <Button variant="primary" busy={busy} onClick={getCode}>{t('ext.getCode')}</Button>}
      <h4 className="ext-h">{t('ext.connectedTitle')}</h4>
      {!d ? <Skeleton h={40} r={8} /> : d.connected.length === 0 ? <p className="small muted">{t('ext.none')}</p> : d.connected.map((s) => (
        <div key={s.id} className="row ext-row"><span className="grow small">{t('ext.browser')} · {t('ext.lastUsed', { when: t.ago(s.lastSeen) })}</span><Button size="sm" onClick={() => disconnect(s.id)}>{t('ext.disconnect')}</Button></div>
      ))}
      <p className="small muted" style={{ marginTop: 12 }}>{t('ext.what')}</p>
    </Panel>
  );
}

// INT-04 · Webhooks & API: send order, message, lead and booking events to the shop's systems, and API keys for theirs.
function WebhooksPanel({ t, d, onChange, reload, onClose }) {
  const w = d.webhooks;
  const [f, setF] = useState({ url: '', events: ['order.created', 'order.status_changed'] });
  const [keyName, setKeyName] = useState('');
  const [shown, setShown] = useState(null); // { kind: 'secret' | 'key', value }
  const [busy, setBusy] = useState('');
  const [log, setLog] = useState(null);
  const can = d.canEdit;
  async function act(name, fn) {
    setBusy(name);
    try { await fn(); } catch (err) { toast(err.message, 'red'); } finally { setBusy(''); }
  }
  const addHook = () => act('add', async () => {
    const r = await dash('/integrations/webhooks', { method: 'POST', body: f });
    setShown({ kind: 'secret', value: r.secret });
    setF({ url: '', events: ['order.created', 'order.status_changed'] });
    await reload();
  });
  const test = (id) => act(`test-${id}`, async () => {
    const r = await dash(`/integrations/webhooks/${id}/test`, { method: 'POST' });
    toast(r.ok ? t('wh.testOk', { code: r.code }) : t('wh.testFail', { error: r.error || r.code }), r.ok ? 'green' : 'red');
    await reload();
  });
  const toggle = (e) => act(`tog-${e.id}`, async () => onChange(await dash(`/integrations/webhooks/${e.id}`, { method: 'PATCH', body: { active: !e.active } })));
  const remove = (e) => act(`del-${e.id}`, async () => { onChange(await dash(`/integrations/webhooks/${e.id}`, { method: 'DELETE' })); toast(t('wh.removed'), 'green'); });
  const showLog = (e) => act(`log-${e.id}`, async () => setLog({ ep: e, items: await dash(`/integrations/webhooks/${e.id}/deliveries`) }));
  const addKey = () => act('key', async () => { const r = await dash('/integrations/api-keys', { method: 'POST', body: { name: keyName } }); setShown({ kind: 'key', value: r.key }); setKeyName(''); await reload(); });
  const revoke = (k) => act(`rev-${k.id}`, async () => { onChange(await dash(`/integrations/api-keys/${k.id}`, { method: 'DELETE' })); toast(t('wh.revoked'), 'green'); });
  return (
    <Panel t={t} title={t('in.c.webhooks')} sub={t('in.d.webhooks')} chip="{ }" colour="#6d28d9" onClose={onClose}>
      {shown && (
        <div className="in-ok wh-once" role="alert">
          <strong>{t(shown.kind === 'secret' ? 'wh.secretOnce' : 'wh.keyOnce')}</strong>
          <code className="wh-code">{shown.value}</code>
          <div className="row" style={{ gap: 8 }}><Button size="sm" onClick={() => { navigator.clipboard?.writeText(shown.value); toast(t('in.w.copied'), 'green'); }}>{t('wh.copy')}</Button><Button size="sm" onClick={() => setShown(null)}>{t('wh.saved')}</Button></div>
        </div>
      )}
      <section className="in-sec">
        <h3>{t('wh.hooks')}</h3>
        <p className="small muted">{t('wh.hooksHow')}</p>
        {w.endpoints.map((e) => (
          <div key={e.id} className="wh-ep">
            <div className="row"><code className="grow wh-url">{e.url}</code><Pill tone={!e.active ? 'gray' : e.last?.status === 'failed' ? 'red' : e.last?.status === 'ok' ? 'green' : 'blue'}>{!e.active ? t('wh.paused') : e.last ? t(`wh.st.${e.last.status}`) : t('wh.noneYet')}</Pill></div>
            <small className="muted">{e.events.map((x) => t(`wh.ev.${x}`)).join(' · ')}</small>
            {e.last?.error && <small className="wh-err">{e.last.error}</small>}
            {can && (
              <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                <Button size="sm" busy={busy === `test-${e.id}`} onClick={() => test(e.id)}>{t('wh.test')}</Button>
                <Button size="sm" busy={busy === `log-${e.id}`} onClick={() => showLog(e)}>{t('wh.log')}</Button>
                <Button size="sm" busy={busy === `tog-${e.id}`} onClick={() => toggle(e)}>{t(e.active ? 'wh.pause' : 'wh.resume')}</Button>
                <Button size="sm" className="in-danger" busy={busy === `del-${e.id}`} onClick={() => remove(e)}>{t('common.delete')}</Button>
              </div>
            )}
          </div>
        ))}
        {can && (
          <div className="in-form">
            <div className="field"><label htmlFor="wh-url">{t('wh.url')}</label><input id="wh-url" value={f.url} onChange={(e) => setF((x) => ({ ...x, url: e.target.value }))} placeholder="https://example.com/heyquicky" inputMode="url" /></div>
            <fieldset className="wh-events"><legend className="small">{t('wh.events')}</legend>
              {w.events.map((ev) => (
                <label key={ev} className="wh-ev"><input type="checkbox" checked={f.events.includes(ev)} onChange={() => setF((x) => ({ ...x, events: x.events.includes(ev) ? x.events.filter((y) => y !== ev) : [...x.events, ev] }))} />{t(`wh.ev.${ev}`)}</label>
              ))}
            </fieldset>
            <Button variant="primary" busy={busy === 'add'} disabled={!f.url.trim() || !f.events.length} onClick={addHook}>{t('wh.add')}</Button>
          </div>
        )}
      </section>
      <section className="in-sec">
        <h3>{t('wh.api')}</h3>
        <p className="small muted">{t('wh.apiHow')}</p>
        <code className="wh-code">{w.apiBase}</code>
        <ul className="wh-keys">
          {w.keys.map((k) => (
            <li key={k.id} className="row"><span className="grow"><strong>{k.name}</strong><small className="muted"> · {k.prefix}… · {k.lastUsedAt ? t('wh.used', { when: t.ago(k.lastUsedAt) }) : t('wh.neverUsed')}</small></span>
              {can && <Button size="sm" className="in-danger" busy={busy === `rev-${k.id}`} onClick={() => revoke(k)}>{t('wh.revoke')}</Button>}</li>
          ))}
        </ul>
        {can && (
          <div className="row" style={{ gap: 8 }}>
            <input value={keyName} onChange={(e) => setKeyName(e.target.value)} placeholder={t('wh.keyName')} aria-label={t('wh.keyName')} className="grow" maxLength={60} />
            <Button busy={busy === 'key'} disabled={!keyName.trim()} onClick={addKey}>{t('wh.newKey')}</Button>
          </div>
        )}
        <details className="wh-docs"><summary className="small">{t('wh.docs')}</summary>
          <pre className="wh-pre">{`GET  ${w.apiBase}/products
GET  ${w.apiBase}/orders?status=pending&limit=50
GET  ${w.apiBase}/orders/1043
POST ${w.apiBase}/orders
Authorization: Bearer hq_live_…

{ "customer": { "name": "Sadia", "phone": "01712345678" },
  "address": "House 7, Road 3, Dhanmondi, Dhaka",
  "zone": "inside_dhaka",
  "items": [{ "sku": "NT-M", "qty": 1 }],
  "external_ref": "your-order-id" }`}</pre>
          <p className="small muted">{t('wh.sigHow')}</p>
        </details>
      </section>
      {log && (
        <Modal title={t('wh.logTitle')} subtitle={log.ep.url} onClose={() => setLog(null)} width={560}>
          {log.items.length ? (
            <table className="wh-log"><thead><tr><th>{t('wh.when')}</th><th>{t('wh.event')}</th><th>{t('wh.result')}</th></tr></thead>
              <tbody>{log.items.map((x) => <tr key={x.id}><td>{t.ago(x.at)}</td><td>{t(`wh.ev.${x.event}`)}</td><td>{x.status === 'ok' ? `✓ ${x.code}` : x.status === 'pending' ? t('wh.retrying', { n: x.attempts }) : `✗ ${x.error || x.code}`}</td></tr>)}</tbody></table>
          ) : <p className="small muted">{t('wh.noneYet')}</p>}
        </Modal>
      )}
    </Panel>
  );
}
