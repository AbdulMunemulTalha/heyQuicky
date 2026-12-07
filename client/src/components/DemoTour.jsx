import { useEffect, useRef, useState } from 'react';
import { session } from '../api.js';
import { navigate } from '../dashboard/lib/router.jsx';
import { useObT } from './onboarding/lang.js';
import { leadId } from './Onboarding.jsx';
import './demo-tour.css';

// ONB-09 · The Sandbox demo shop's banner and 4-step tour. Each step opens a screen of the demo shop.
// What the visitor did goes to /api/demo-events (FN-05), keyed by the same lead id the sign-up form uses,
// so the admin funnel can tell whether demo visitors went on to sign up.
const STEPS = [
  { path: '/inbox', key: 'inbox' },
  { path: '/orders', key: 'orders' },
  { path: '/catalog', key: 'catalog' },
  { path: '/', key: 'home' },
];

function report(kind, step) {
  const body = JSON.stringify({ session: leadId(), kind, ...(step ? { step } : {}) });
  try {
    // A page being closed can't wait for fetch; sendBeacon still delivers.
    if (kind === 'leave' && navigator.sendBeacon?.('/api/demo-events', new Blob([body], { type: 'application/json' }))) return;
  } catch { /* fall back to fetch */ }
  fetch('/api/demo-events', { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true }).catch(() => {});
}

export function createShopFromDemo() {
  session.set(null);
  window.location.assign('/app?signup=1');
}

export function DemoTour({ workspaceId }) {
  const t = useObT();
  const doneKey = `quicky:demo-tour:${workspaceId}`;
  const [step, setStep] = useState(() => (sessionStorage.getItem(doneKey) ? null : 0));
  const ended = useRef(Boolean(sessionStorage.getItem(doneKey)));

  // start once per demo shop; leave if the tab closes before the tour ends.
  useEffect(() => {
    const startedKey = `quicky:demo-started:${workspaceId}`;
    if (!sessionStorage.getItem(startedKey)) { sessionStorage.setItem(startedKey, '1'); report('start'); }
    const onHide = () => { if (!ended.current) { ended.current = true; report('leave'); } };
    window.addEventListener('pagehide', onHide);
    return () => window.removeEventListener('pagehide', onHide);
  }, [workspaceId]);

  useEffect(() => {
    if (step === null) return;
    navigate(STEPS[step].path);
    report('step', step + 1);
  }, [step]);

  const end = (kind) => {
    if (!ended.current) { ended.current = true; report(kind); }
    sessionStorage.setItem(doneKey, '1');
    setStep(null);
  };
  const last = step === STEPS.length - 1;

  return (
    <>
      <div className={`demo-banner${step !== null ? ' under-tour' : ''}`} role="status">
        <span><strong>{t('demo.banner')}</strong> <span className="demo-sub">{t('demo.bannerSub')}</span></span>
        {step === null && <button type="button" className="demo-link" onClick={() => setStep(0)}>{t('demo.showTour')}</button>}
        <button type="button" className="demo-cta" onClick={() => { end('finish'); createShopFromDemo(); }}>{t('demo.create')}</button>
      </div>
      {step !== null && (
        <section className="demo-tour" aria-label={t('demo.tourLabel')} aria-live="polite">
          <header>
            <small>{t('demo.stepOf', { n: step + 1, total: STEPS.length })}</small>
            <button type="button" className="demo-x" aria-label={t('demo.close')} onClick={() => end('leave')}>×</button>
          </header>
          <h2>{t(`demo.${STEPS[step].key}.title`)}</h2>
          <p>{t(`demo.${STEPS[step].key}.body`)}</p>
          <footer>
            {step > 0 && <button type="button" className="demo-link" onClick={() => setStep(step - 1)}>{t('demo.back')}</button>}
            {last ? (
              <>
                <button type="button" className="demo-link" onClick={() => end('finish')}>{t('demo.explore')}</button>
                <button type="button" className="demo-cta" onClick={() => { end('finish'); createShopFromDemo(); }}>{t('demo.create')}</button>
              </>
            ) : (
              <button type="button" className="demo-cta" onClick={() => setStep(step + 1)}>{t('demo.next')}</button>
            )}
          </footer>
        </section>
      )}
    </>
  );
}
