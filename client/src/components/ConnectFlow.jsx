import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import { connectWhatsApp, facebookPopup } from '../connect.js';
import { useSocketEvent } from './common.jsx';
import { makeT } from '../dashboard/lib/i18n.js';

// The "Connect channels" popup: Facebook login (in its own window), picking a Page,
// setting it up, and WhatsApp through Meta's sign-up window. Every step reflects
// what actually happened on the server; nothing advances on a timer alone.

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const compact = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1).replace(/\.0$/, '')}k` : String(n));
const initials = (name) => name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

function Step({ state, title, detail }) {
  return (
    <div className={`cf-step ${state}`}>
      <span className="cf-dot">{state === 'done' ? '✓' : state === 'failed' ? '!' : state === 'skipped' ? '–' : ''}</span>
      <div><b>{title}</b><small>{detail}</small></div>
    </div>
  );
}

function Shell({ t, title, onClose, children }) {
  return (
    <div className="cf-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="cf-modal" role="dialog" aria-modal="true" aria-label={title}>
        <header className="cf-head">
          <span className="brand-mark" aria-hidden="true" />
          <span>{title}</span>
          <button type="button" className="cf-x" onClick={onClose} aria-label={t('cf.close')}>×</button>
        </header>
        <div className="cf-body">{children}</div>
      </div>
    </div>
  );
}

function Bar({ step }) {
  return <div className="cf-bar">{[1, 2, 3].map((i) => <span key={i} className={i <= step ? 'on' : ''} />)}</div>;
}

// `start` = { kind: 'facebook' | 'instagram' | 'whatsapp', mode?, pendingId? }.
export function ConnectFlow({ start, me, onClose, onContinueSetup, onboarding }) {
  const [screen, setScreen] = useState(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(null); // { id, userName, permissions, pages }
  const [steps, setSteps] = useState({});
  const [pageId, setPageId] = useState(null);
  const [opts, setOpts] = useState({ messenger: true, instagram: true });
  const [search, setSearch] = useState('');
  const [result, setResult] = useState(null); // POST result for the chosen page
  const [channels, setChannels] = useState([]);
  const [wa, setWa] = useState({ number: '', mode: 'app', result: null, from: null });
  const popup = useRef(null);
  const connect = me.connect;
  // The popup sits outside the dashboard, so it reads the language the dashboard saved.
  const t = useMemo(() => makeT(localStorage.getItem('quicky:lang') || me.user?.language || 'en'), [start, me.user?.language]);

  const loadChannels = useCallback(() => api('/channels').then(setChannels).catch(() => {}), []);
  useSocketEvent('channels', loadChannels);

  // Opening the popup decides the first screen.
  useEffect(() => {
    if (!start) return;
    setError('');
    setResult(null);
    setPending(null);
    setSearch('');
    loadChannels();
    const local = (me.workspace.phone || '').replace(/^\+?880|^0/, '');
    setWa({ number: local, mode: start.mode ?? 'app', result: null, from: null });
    if (start.pendingId) receive({ id: start.pendingId });
    else if (start.kind === 'whatsapp') setScreen('wa-number');
    else setScreen('start');
  }, [start]); // eslint-disable-line react-hooks/exhaustive-deps

  function close() {
    popup.current?.cancel();
    popup.current = null;
    setScreen(null);
    onClose();
  }

  // ---- Facebook ----

  function openFacebook({ rerequest = false } = {}) {
    setError('');
    popup.current?.cancel();
    const p = facebookPopup({ rerequest });
    popup.current = p;
    if (p.blocked) { setScreen('redirecting'); return; }
    setScreen('fb-wait');
    p.promise.then((r) => {
      if (popup.current !== p) return; // replaced by "Try again"
      popup.current = null;
      if (r.closed) { setScreen('start'); setError(t('cf.fbClosed')); return; }
      receive(r);
    });
  }

  async function receive(r) {
    if (r.error) { setScreen('start'); setError(r.error); return; }
    setScreen('connecting');
    setSteps({ login: 'done', secure: 'active', pages: 'todo' });
    // The server exchanged the login for a secure token before reporting back.
    await wait(350);
    setSteps({ login: 'done', secure: 'done', pages: 'active' });
    try {
      const data = await api(`/connect/facebook/${encodeURIComponent(r.id)}`);
      setSteps({ login: 'done', secure: 'done', pages: 'done' });
      await wait(300);
      setPending({ id: r.id, ...data });
      const first = data.pages.find((p) => !p.messengerConnected) ?? data.pages[0];
      choosePage(first, data.permissions);
      const missing = (data.permissions ?? []).filter((p) => !p.allowed);
      setScreen(missing.length ? 'permissions' : 'pages');
    } catch (err) {
      setSteps({ login: 'done', secure: 'done', pages: 'failed' });
      setError(err.message);
    }
  }

  const allowed = (key) => !pending?.permissions || pending.permissions.find((p) => p.key === key)?.allowed !== false;

  function choosePage(page, permissions = pending?.permissions) {
    if (!page) return;
    setPageId(page.id);
    const igAllowed = !permissions || permissions.find((p) => p.key === 'instagram')?.allowed !== false;
    setOpts({ messenger: true, instagram: Boolean(page.instagram) && igAllowed });
  }

  const page = pending?.pages.find((p) => p.id === pageId) ?? null;
  const shownPages = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (pending?.pages ?? []).filter((p) => !q || p.name.toLowerCase().includes(q) || p.instagram?.username?.toLowerCase().includes(q));
  }, [pending, search]);

  async function connectPage() {
    if (!page || (!opts.messenger && !opts.instagram)) return;
    setError('');
    setScreen('setup');
    setSteps({ subscribe: 'active', instagram: opts.instagram ? 'todo' : 'skipped', history: 'todo' });
    try {
      const body = { messenger: opts.messenger ? [page.id] : [], instagram: opts.instagram && page.instagram ? [page.instagram.id] : [] };
      const r = await api(`/connect/facebook/${encodeURIComponent(pending.id)}`, { method: 'POST', body });
      setResult(r);
      setSteps({
        subscribe: r.steps?.messages ? 'done' : 'failed',
        instagram: !opts.instagram ? 'skipped' : r.steps?.instagram ? 'done' : 'failed',
        history: r.importingIds?.length ? 'active' : 'skipped',
      });
      if (!r.connected.length) setError(r.problems.join(' ') || t('cf.nothing'));
      loadChannels();
    } catch (err) {
      setSteps((s) => ({ ...s, subscribe: 'failed' }));
      setError(err.message);
    }
  }

  // Past chats arrive in the background; the import status on each channel says how far it is.
  const imported = channels.filter((c) => result?.importingIds?.includes(c.id));
  const stillImporting = imported.some((c) => c.importStatus === 'running');
  const importedCount = imported.reduce((n, c) => n + (c.conversationCount ?? 0), 0);
  useEffect(() => {
    if (screen === 'setup' && steps.history === 'active' && imported.length && !stillImporting) {
      setSteps((s) => ({ ...s, history: 'done' }));
    }
  }, [screen, steps.history, imported.length, stillImporting]);
  // Everything finished: show "All set" after a short pause so the last tick is seen.
  useEffect(() => {
    if (screen !== 'setup' || steps.history !== 'done' || steps.subscribe !== 'done') return undefined;
    const t = setTimeout(() => setScreen('done'), 900);
    return () => clearTimeout(t);
  }, [screen, steps.history, steps.subscribe]);

  // ---- WhatsApp ----

  async function startWhatsApp(e) {
    e.preventDefault();
    setError('');
    const digits = wa.number.replace(/\D/g, '').replace(/^880/, '').replace(/^0/, '');
    if (!/^1[3-9]\d{8}$/.test(digits)) { setError(t('cf.badNumber')); return; }
    setScreen('wa-wait');
    try {
      const r = await connectWhatsApp(connect, wa.mode, `0${digits}`);
      if (!r.connected?.length) {
        setScreen('wa-number');
        setError(r.problems?.join(' ') || t('cf.waNot'));
        return;
      }
      setWa((w) => ({ ...w, result: r }));
      setScreen('wa-done');
      loadChannels();
    } catch (err) {
      setScreen('wa-number');
      setError(err.message);
    }
  }

  if (!start || !screen) return null;

  const percent = (() => {
    const list = Object.values(steps).filter((s) => s !== 'skipped');
    return list.length ? Math.round((list.filter((s) => s === 'done').length / list.length) * 100) : 0;
  })();
  const waChannel = channels.find((c) => c.platform === 'whatsapp');
  const fbNotSetUp = !connect?.facebook;
  const waNotSetUp = !connect?.whatsapp;

  // ---- Screens ----

  if (screen === 'start') {
    return (
      <Shell t={t} title={t('cf.title')} onClose={close}>
        <div className="cf-tiles"><span className="t fb">FB</span><span className="t ig">IG</span><span className="t wa">WA</span></div>
        <h2>{t('cf.startH')}</h2>
        <p className="muted">{t('cf.startP')}</p>
        <ul className="cf-checks">
          <li>{t('cf.check1')}</li>
          <li>{t('cf.check2')}</li>
          <li>{t('cf.check3')}</li>
        </ul>
        {error && <p className="cf-error">{error}</p>}
        <button type="button" className="cf-primary fb" disabled={fbNotSetUp} onClick={() => openFacebook()}>{t('cf.continueFb')}</button>
        {fbNotSetUp && <p className="muted small center">{t('cf.fbNotSetUp')}</p>}
        <button type="button" className="cf-link" disabled={waNotSetUp} onClick={() => { setError(''); setScreen('wa-number'); }}>{t('cf.onlyWa')}</button>
        <p className="muted small center">{t('cf.official')}</p>
      </Shell>
    );
  }

  if (screen === 'redirecting') {
    return (
      <Shell t={t} title={t('cf.fbLogin')} onClose={close}>
        <p className="muted">{t('cf.blocked')}</p>
      </Shell>
    );
  }

  if (screen === 'fb-wait') {
    return (
      <Shell t={t} title={t('cf.fbLogin')} onClose={close}>
        <p className="muted center small">{t('cf.fbOpen')}</p>
        <div className="cf-fbframe">
          <div className="cf-fbbar"><i /><i /><i /> facebook.com · login</div>
          <div className="cf-fbcontent">
            <b>{t('cf.inFb')}</b>
            <ol>
              <li>{t('cf.fb1')}</li>
              <li>{t('cf.fb2')}</li>
              <li>{t('cf.fb3')}</li>
            </ol>
            <button type="button" className="ghost" onClick={() => popup.current?.focus()}>{t('cf.showFb')}</button>
          </div>
        </div>
        <p className="cf-waiting"><span className="spin" /> {t('cf.waitFb')}</p>
        <button type="button" className="cf-link" onClick={() => openFacebook()}>{t('cf.retryWindow')}</button>
      </Shell>
    );
  }

  if (screen === 'connecting') {
    return (
      <Shell t={t} title={t('cf.connecting')} onClose={close}>
        <h2>{t('cf.connectingH')}</h2>
        <p className="muted">{t('cf.fewSeconds')}</p>
        <div className="cf-steps">
          <Step state={steps.login} title={t('cf.sLogin')} detail={steps.login === 'done' ? t('cf.done') : t('cf.waitFb')} />
          <Step state={steps.secure} title={t('cf.sSecure')} detail={steps.secure === 'done' ? t('cf.done') : steps.secure === 'active' ? t('cf.working') : t('cf.next')} />
          <Step state={steps.pages} title={t('cf.sPages')} detail={steps.pages === 'done' ? t('cf.done') : steps.pages === 'active' ? t('cf.working') : steps.pages === 'failed' ? t('cf.failed') : t('cf.next')} />
        </div>
        {error && <><p className="cf-error">{error}</p><button type="button" className="cf-primary fb" onClick={() => openFacebook()}>{t('cf.tryAgain')}</button></>}
      </Shell>
    );
  }

  if (screen === 'permissions') {
    const perms = pending.permissions;
    const missingLabels = perms.filter((p) => !p.allowed).map((p) => p.label);
    const canContinue = allowed('pages') && allowed('messages');
    return (
      <Shell t={t} title={t('cf.attention')} onClose={close}>
        <span className="cf-warn-ico" aria-hidden="true">⚠</span>
        <h2>{missingLabels.length === 1 ? t('cf.missingOne') : t('cf.missingMany', { n: missingLabels.length })}</h2>
        <p className="muted">{t('cf.missingWhy', { what: missingLabels.map((l) => t(`cf.perm.${l}`)).join(t('cf.or')) })}</p>
        <div className="cf-perms">
          {perms.map((p) => (
            <div key={p.key}><span>{t(`cf.perm.${p.label}`)}</span><b className={p.allowed ? 'ok' : 'no'}>{p.allowed ? t('cf.allowed') : t('cf.notAllowed')}</b></div>
          ))}
        </div>
        <button type="button" className="cf-primary fb" onClick={() => openFacebook({ rerequest: true })}>{t('cf.allowFb')}</button>
        {canContinue && (
          <button type="button" className="cf-secondary" onClick={() => setScreen('pages')}>
            {t('cf.without', { what: missingLabels.map((l) => t(`cf.perm.${l}`)).join(t('cf.and')) })}
          </button>
        )}
      </Shell>
    );
  }

  if (screen === 'pages') {
    return (
      <Shell t={t} title={t('cf.choose')} onClose={close}>
        <div className="cf-titlerow"><h2>{t('cf.choose')}</h2><span className="cf-badge">{t('cf.granted')}</span></div>
        <p className="muted">
          {pending.userName ? t('cf.loggedAs', { name: pending.userName }) : ''}{pending.pages.length === 1 ? t('cf.foundOne') : t('cf.foundMany', { n: pending.pages.length })}
        </p>
        {pending.pages.length > 4 && (
          <input className="cf-search" type="search" placeholder={t('cf.searchPages')} value={search} onChange={(e) => setSearch(e.target.value)} />
        )}
        <div className="cf-pages" role="radiogroup">
          {shownPages.map((p) => {
            const on = p.id === pageId;
            return (
              <div key={p.id} className={`cf-page${on ? ' on' : ''}`}>
                <label className="cf-page-head">
                  <input type="radio" name="page" checked={on} onChange={() => choosePage(p)} />
                  <span className="cf-avatar">{initials(p.name)}</span>
                  <span className="grow"><b>{p.name}</b>
                    <small>{[p.category, p.followers != null && t('cf.followers', { n: compact(p.followers) })].filter(Boolean).join(' · ') || t('cf.fbPage')}</small></span>
                  {p.instagram ? <span className="cf-ig">Instagram @{p.instagram.username || t('cf.linked')}</span> : <span className="cf-noig">{t('cf.noIg')}</span>}
                </label>
                {on && (
                  <div className="cf-opts">
                    <label><input type="checkbox" checked={opts.messenger} onChange={(e) => setOpts((o) => ({ ...o, messenger: e.target.checked }))} />
                      <span className="badge messenger">Messenger</span> {t('cf.pageMessages')}{p.messengerConnected ? t('cf.reconnectNote') : ''}</label>
                    <label className="disabled"><input type="checkbox" disabled checked={opts.messenger && allowed('comments')} readOnly />
                      <span className="badge comments">{t('cf.perm.Comments')}</span> {t('cf.comments')}{!allowed('comments') && <span className="soon">{t('cf.notAllowedFb')}</span>}</label>
                    {p.instagram && (
                      <label className={allowed('instagram') ? '' : 'disabled'}>
                        <input type="checkbox" disabled={!allowed('instagram')} checked={opts.instagram} onChange={(e) => setOpts((o) => ({ ...o, instagram: e.target.checked }))} />
                        <span className="badge instagram">Instagram</span> {t('cf.igDms', { name: p.instagram.username || t('cf.linkedAccount') })}
                        {!allowed('instagram') && <span className="soon">{t('cf.notAllowedFb')}</span>}
                        {p.instagram.connected ? t('cf.already') : ''}
                      </label>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {!shownPages.length && <p className="muted empty">{t('cf.noMatch', { q: search })}</p>}
        </div>
        {error && <p className="cf-error">{error}</p>}
        <button type="button" className="cf-primary" disabled={!page || (!opts.messenger && !opts.instagram)} onClick={connectPage}>
          {t('cf.connectPage', { name: page?.name ?? t('cf.page') })}
        </button>
        <p className="muted small center">{t('cf.moreBrands')}</p>
      </Shell>
    );
  }

  if (screen === 'setup') {
    const failed = Object.values(steps).includes('failed');
    return (
      <Shell t={t} title={t('cf.settingUp')} onClose={close}>
        <h2>{t('cf.settingUpH', { name: page?.name ?? '' })}</h2>
        <p className="muted">{t('cf.settingUpP')}</p>
        <div className="cf-progress"><div className="cf-track"><span style={{ width: `${percent}%` }} /></div><b>{percent}%</b></div>
        <div className="cf-steps">
          <Step state={steps.subscribe} title={t('cf.sMessages')} detail={steps.subscribe === 'done' ? t('cf.sMessagesOk') : steps.subscribe === 'failed' ? t('cf.refused') : t('cf.subscribing')} />
          {steps.instagram !== 'skipped' && (
            <Step state={steps.instagram} title={t('cf.sIg', { name: page?.instagram?.username ?? '' })}
              detail={steps.instagram === 'done' ? t('cf.done') : steps.instagram === 'failed' ? t('cf.notLinked') : t('cf.next')} />
          )}
          <Step state={steps.history} title={t('cf.sHistory')}
            detail={steps.history === 'done' ? t('cf.broughtIn', { n: importedCount })
              : steps.history === 'active' ? t('cf.soFar', { n: importedCount }) : steps.history === 'skipped' ? t('cf.skipped') : t('cf.next')} />
        </div>
        {error && <p className="cf-error">{error}</p>}
        {failed && !result?.connected?.length
          ? <button type="button" className="cf-primary" onClick={() => setScreen('pages')}>{t('cf.backPages')}</button>
          : <button type="button" className="cf-secondary" disabled={!result} onClick={() => setScreen('done')}>
            {stillImporting ? t('cf.continueWhile') : t('cf.continue')}
          </button>}
        <p className="muted small center">{t('cf.minute')}</p>
      </Shell>
    );
  }

  if (screen === 'done') {
    const fbConnected = result?.connected?.length;
    return (
      <Shell t={t} title={t('cf.allSet')} onClose={close}>
        <span className="cf-badge">{t('cf.connected')}</span>
        <h2>{fbConnected ? t('cf.isConnected', { name: page?.name ?? '' }) : t('cf.yourChannels')}</h2>
        <p className="muted">{t('cf.arrive')}{onboarding ? t('cf.aiOff') : ''}</p>
        <div className="cf-list">
          {result?.steps?.messages && <Step state="done" title="Messenger" detail={t('cf.pageMsgsOf', { name: page?.name ?? '' })} />}
          {opts.instagram && result?.steps?.instagram && <Step state="done" title={`Instagram @${page?.instagram?.username ?? ''}`} detail={t('cf.dms')} />}
          <div className="cf-step-row">
            <Step state={waChannel ? 'done' : 'todo'} title={t('cf.wa')} detail={waChannel ? waChannel.name : t('cf.waOptional')} />
            {!waChannel && <button type="button" className="ghost small-btn" disabled={waNotSetUp} onClick={() => { setError(''); setWa((w) => ({ ...w, from: 'done' })); setScreen('wa-number'); }}>{t('cf.connect')}</button>}
          </div>
          {fbConnected && result?.importingIds?.length > 0 && (
            <Step state={stillImporting ? 'active' : 'done'} title={stillImporting ? t('cf.bringing') : t('cf.brought')}
              detail={stillImporting ? t('cf.soFarBg', { n: importedCount }) : t('cf.convs', { n: importedCount })} />
          )}
        </div>
        {result?.problems?.length > 0 && <p className="cf-error">{result.problems.join(' ')}</p>}
        <button type="button" className="cf-primary" onClick={() => { close(); onContinueSetup?.(); }}>{onboarding ? t('cf.continueSetup') : t('cf.doneBtn')}</button>
        <div className="cf-two">
          <button type="button" className="cf-secondary" disabled={fbNotSetUp} onClick={() => openFacebook()}>{t('cf.anotherPage')}</button>
        </div>
      </Shell>
    );
  }

  if (screen === 'wa-number') {
    return (
      <Shell t={t} title={t('cf.wa')} onClose={close}>
        <div className="cf-wahead"><span className="t wa">WA</span><div><h2>{t('cf.waH')}</h2><p className="muted">{t('cf.waP')}</p></div></div>
        <Bar step={1} />
        <form onSubmit={startWhatsApp} className="cf-form">
          <label className="field">{t('cf.waNumber')}
            <div className="cf-phone"><span>+880</span><input inputMode="tel" autoComplete="tel-national" value={wa.number} placeholder="1712-345678"
              onChange={(e) => setWa((w) => ({ ...w, number: e.target.value }))} required autoFocus /></div>
          </label>
          <div className="cf-choice">
            <label><input type="radio" checked={wa.mode === 'app'} onChange={() => setWa((w) => ({ ...w, mode: 'app' }))} />
              <span><b>{t('cf.onApp')}</b><small>{t('cf.onAppHint')}</small></span></label>
            <label><input type="radio" checked={wa.mode === 'new'} onChange={() => setWa((w) => ({ ...w, mode: 'new' }))} />
              <span><b>{t('cf.newNumber')}</b><small>{t('cf.newNumberHint')}</small></span></label>
          </div>
          <div className="cf-note">
            <p>{t('cf.waNote1')}</p>
            <p>{t('cf.waNote2')}</p>
          </div>
          {error && <p className="cf-error">{error}</p>}
          <button type="submit" className="cf-primary wa" disabled={waNotSetUp}>{t('cf.continueMeta')}</button>
          {waNotSetUp && <p className="muted small center">{t('cf.waNotSetUp')}</p>}
        </form>
      </Shell>
    );
  }

  if (screen === 'wa-wait') {
    const pretty = `+880 ${wa.number.replace(/\D/g, '').replace(/^880|^0/, '').replace(/^(\d{4})(\d+)/, '$1-$2')}`;
    return (
      <Shell t={t} title={t('cf.wa')} onClose={close}>
        <div className="cf-wahead"><span className="t wa">WA</span><div><h2>{t('cf.waH')}</h2><p className="muted">{t('cf.waP')}</p></div></div>
        <Bar step={2} />
        <p>{t('cf.finishFor')} <b>{pretty}</b>:</p>
        <ol className="cf-ol">
          <li>{t('cf.wa1')}</li>
          <li>{wa.mode === 'app' ? t('cf.wa2app') : t('cf.wa2new')}</li>
          <li>{t('cf.wa3')}</li>
        </ol>
        <p className="cf-waiting"><span className="spin" /> {t('cf.waitMeta')}</p>
        <p className="muted small center">{t('cf.closedMistake')}</p>
        <button type="button" className="cf-secondary" onClick={() => setScreen('wa-number')}>{t('cf.cancel')}</button>
      </Shell>
    );
  }

  if (screen === 'wa-done') {
    const r = wa.result;
    return (
      <Shell t={t} title={t('cf.wa')} onClose={close}>
        <div className="cf-wahead"><span className="t wa">WA</span><div><h2>{t('cf.waH')}</h2><p className="muted">{t('cf.waP')}</p></div></div>
        <Bar step={3} />
        <p className="cf-success">✓ {t('cf.waConnected', { number: r.displayNumber || r.connected[0] })}</p>
        <p className="muted">{t('cf.waArrive')}{r.importing ? t('cf.waCopying') : ''}</p>
        {r.pin && <p className="cf-note">{t('cf.pin')} <b>{r.pin}</b>. {t('cf.pinNote')}</p>}
        {r.problems?.filter((p) => !/being copied/.test(p)).length > 0 && <p className="cf-error">{r.problems.filter((p) => !/being copied/.test(p)).join(' ')}</p>}
        <button type="button" className="cf-primary" onClick={() => (wa.from === 'done' ? setScreen('done') : close())}>{t('cf.doneBtn')}</button>
      </Shell>
    );
  }

  return null;
}
