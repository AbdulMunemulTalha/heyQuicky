import { useEffect, useState } from 'react';
import { dash } from '../lib/api.js';
import { Button, Modal, Skeleton, Toggle, toast } from '../ui/kit.jsx';

// ONB-12 / INT-01 · Import products from WooCommerce or Shopify, sync them again, keep stock in step
// automatically and send approved orders to the store.
const FIELDS = {
  woo: [['url', 'https://myshop.com', 'url'], ['key', 'ck_…', 'text'], ['secret', 'cs_…', 'password']],
  shopify: [['url', 'mystore.myshopify.com', 'url'], ['token', 'shpat_…', 'password']],
};

export default function WooDialog({ t, onClose, onDone, kind = 'woo' }) {
  const p = kind === 'shopify' ? 'shp' : 'woo';
  const blank = Object.fromEntries(FIELDS[kind].map(([k]) => [k, '']));
  const [s, setS] = useState(null);
  const [f, setF] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { dash(`/catalog/${kind}`).then(setS, (err) => setError(err.message)); }, [kind]);

  const summary = (last) => t(last.more ? 'woo.resultMore' : 'woo.result', { a: t.num(last.added), u: t.num(last.updated), s: t.num(last.skipped) });
  async function run(path, body) {
    setBusy(true);
    setError('');
    try {
      const r = await dash(path, { method: 'POST', body });
      setS(r);
      toast(summary(r.last), 'green');
      onDone?.();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  async function disconnect() {
    setBusy(true);
    try { setS(await dash(`/catalog/${kind}`, { method: 'DELETE' })); setF(blank); onDone?.(); } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  async function flip(field, value) {
    setError('');
    try { setS(await dash(`/catalog/store/${kind}`, { method: 'PATCH', body: { [field]: value } })); } catch (err) { setError(err.message); }
  }
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const filled = FIELDS[kind].every(([k]) => f[k].trim());

  const connected = s?.connected;
  return (
    <Modal title={t(`${p}.title`)} subtitle={t(`${p}.sub`)} onClose={busy ? undefined : onClose} width={540}
      footer={!s ? null : connected
        ? <><Button onClick={disconnect} disabled={busy}>{t('woo.disconnect')}</Button><Button variant="primary" busy={busy} onClick={() => run(`/catalog/${kind}/sync`)}>{t('woo.sync')}</Button></>
        : <><Button onClick={onClose} disabled={busy}>{t('common.cancel')}</Button><Button variant="primary" busy={busy} disabled={!filled} onClick={() => run(`/catalog/${kind}`, f)}>{t('woo.connect')}</Button></>}>
      {!s && !error ? <Skeleton h={160} r={10} /> : connected ? (
        <div className="woo-state">
          <p><strong>{s.url}</strong></p>
          <p className="small muted">{t(`${p}.keyEnd`, { k: s.keyEnd })}</p>
          {s.lastSync && <p className="small">{t('woo.lastSync', { when: t.ago(s.lastSync) })}{s.last ? ` · ${summary(s.last)}` : ''}</p>}
          <p className="small muted">{t('woo.syncHow')}</p>
          <div className="store-switch">
            <div><strong className="small">{t('store.autoStock')}</strong><p className="small muted">{t('store.autoStockHint')}</p>
              {s.autoStock && s.stockAt && !s.stockError && <p className="small muted">{t('store.stockAt', { when: t.ago(s.stockAt) })}</p>}
              {s.autoStock && s.stockError && <p className="small" role="alert" style={{ color: 'var(--red-text, #b42318)' }}>{s.stockError}</p>}
            </div>
            <Toggle checked={s.autoStock} onChange={(v) => flip('autoStock', v)} label={t('store.autoStock')} />
          </div>
          <div className="store-switch">
            <div><strong className="small">{t('store.pushOrders')}</strong><p className="small muted">{t(`${p}.pushHint`)}</p></div>
            <Toggle checked={s.pushOrders} onChange={(v) => flip('pushOrders', v)} label={t('store.pushOrders')} />
          </div>
        </div>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); if (filled) run(`/catalog/${kind}`, f); }}>
          <ol className="small woo-steps">
            <li>{t(`${p}.step1`)}</li>
            <li>{t(`${p}.step2`)}</li>
            <li>{t(`${p}.step3`)}</li>
          </ol>
          {FIELDS[kind].map(([k, ph, type]) => (
            <label key={k} className="field"><span>{t(`${p}.${k}`)}</span>
              <input className={`input${k === 'url' ? '' : ' mono'}`} type={type === 'password' ? 'password' : 'text'} value={f[k]} onChange={set(k)} placeholder={ph}
                autoComplete={k === 'url' ? 'url' : 'off'} inputMode={k === 'url' ? 'url' : undefined} spellCheck={false} disabled={busy} />
            </label>
          ))}
          <p className="small muted">{t(`${p}.safe`)}</p>
          <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
        </form>
      )}
      {busy && <p className="small" role="status">{t('woo.working')}</p>}
      {error && <p className="small" role="alert" style={{ color: 'var(--red-text, #b42318)' }}>{error}</p>}
    </Modal>
  );
}
