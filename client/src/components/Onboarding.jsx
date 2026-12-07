import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { PLATFORM_LABEL } from '../format.js';
import { ErrorText, useConnect, useSocketEvent } from './common.jsx';
import { Actions, Chips, Soon, StepHead, Toggle, useSubmit } from './onboarding/parts.jsx';
import { setOnboardingLang, useObT } from './onboarding/lang.js';

// The five onboarding steps. Step 1 is the sign-up form (signed out); the other four are
// saved as the workspace's onboardingStep. Products, courier & payments, team and the practice
// chat were taken out to make sign-up quicker; they live on in onboarding/parkedSteps.jsx.
// UX-01: every word goes through t() (keys "ob.*" in the dashboard's string files), in Bangla or English.
export const STEPS = [
  { key: 'account', label: 'Create your account', min: 1 },
  { key: 'channels', label: 'Connect channels', min: 1 },
  { key: 'business', label: 'Business & delivery', min: 2 },
  { key: 'assistant', label: 'Your AI assistant', min: 1 },
  { key: 'live', label: 'Go live', min: 1 },
];
const KEYS = STEPS.map((s) => s.key);
// Shops that were partway through the longer onboarding resume at the step that now covers theirs.
const LEGACY_STEP = { shop: 'business', products: 'live', payments: 'live', team: 'live', test: 'live' };
// An unknown or missing step starts at connecting channels ('account' = editing the sign-up details).
export const currentStep = (key) => (KEYS.includes(key) ? key : LEGACY_STEP[key] ?? 'channels');
// 0-based position of the shop's current step among all five ("step N of 5" shows N = index + 1).
export const stepIndex = (key) => KEYS.indexOf(currentStep(key));

// ---------- Shared pieces ----------

// Sidebar, step header and the page frame every step shares.
export function OnboardingShell({ current, onGo, onSaveExit, onSignOut, support, children }) {
  const t = useObT();
  const signingUp = current === 'account';
  const index = KEYS.indexOf(current);
  const minutesLeft = STEPS.slice(index).reduce((sum, s) => sum + s.min, 0);
  const total = STEPS.length;
  return (
    <div className="onb" lang={t.lang}>
      <aside className="onb-side">
        <a href="/" className="brand-link brand"><img src="/brand/quicky-color.svg" alt="Quicky" height="36" /></a>
        <div className="onb-progress">
          <div className="row"><span>{t('ob.setup')}</span><span>{t('ob.doneOf', { n: index, total })}</span></div>
          <div className="bar"><span style={{ width: `${(index / total) * 100}%` }} /></div>
        </div>
        <ol className="onb-nav">
          {STEPS.map((s, i) => {
            const state = i < index ? 'done' : i === index ? 'current' : 'todo';
            const label = t(`ob.step.${s.key}`);
            // Finished steps can be opened again to change them.
            const clickable = onGo && !signingUp && i < index;
            return (
              <li key={s.key} className={state}>
                <button type="button" disabled={!clickable} aria-label={`${label}: ${t(`ob.state.${state}`)}`} onClick={() => clickable && onGo(s.key)}>
                  <span className="dot">{state === 'done' ? '✓' : t.digits(i + 1)}</span>
                  <span className="txt"><b>{label}</b><small>{state === 'done' ? t('ob.done') : t('ob.min', { n: s.min })}</small></span>
                </button>
              </li>
            );
          })}
        </ol>
        {support?.email && (
          <div className="onb-help">
            <b>{t('ob.stuck')}</b>
            <span>{t('ob.stuckSub')}</span>
            <a className="btn-ghost" href={`mailto:${support.email}?subject=${encodeURIComponent('Help me set up HeyQuicky')}`}>{t('ob.emailUs')}</a>
          </div>
        )}
        <p className="onb-saved">{t('ob.autosave')}{onSignOut && <> · <button type="button" className="link" onClick={onSignOut}>{t('ob.signOut')}</button></>}</p>
      </aside>
      <main className="onb-main">
        <div className="onb-top">
          <span>{index === total - 1 ? t('ob.lastStep') : t('ob.stepOf', { n: index + 1, total, min: minutesLeft })}</span>
          <span className="onb-top-actions">
            <button type="button" className="ghost small-btn" lang={t.lang === 'bn' ? 'en' : 'bn'} onClick={() => setOnboardingLang(t.lang === 'bn' ? 'en' : 'bn')}>
              {t.lang === 'bn' ? 'English' : 'বাংলা'}
            </button>
            {onSaveExit && <button type="button" className="ghost small-btn" onClick={onSaveExit}>{t('ob.saveExit')}</button>}
          </span>
        </div>
        <div className="onb-body">{children}</div>
      </main>
    </div>
  );
}

// ---------- Step 1: account (signed out) ----------

const SURVEY = [
  ['messages_per_day', ['under_50', '50_200', '200_1000', '1000_plus']],
  ['team_size', ['just_me', '1_2', '3_plus']],
  ['ad_spend', ['none', 'under_20k', '20k_1lakh', '1lakh_plus']],
];

const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DEFAULT_SURVEY = { messages_per_day: '50_200', team_size: 'just_me', ad_spend: 'none' };

// One id per visitor (the lead key), so every save updates the same lead. Falls back to memory
// when storage is blocked.
let memoryLeadId = null;
export function leadId() {
  const make = () => (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');
  try {
    // A setup link from the HeyQuicky team (?lead=...) continues the same lead (admin LD-11, LD-17).
    const linked = new URLSearchParams(window.location.search).get('lead');
    if (linked && /^[A-Za-z0-9_-]{16,64}$/.test(linked)) localStorage.setItem('quicky:lead-id', linked);
    let id = localStorage.getItem('quicky:lead-id');
    if (!id) { id = make(); localStorage.setItem('quicky:lead-id', id); }
    return id;
  } catch {
    memoryLeadId ??= make();
    return memoryLeadId;
  }
}

// Read when the app loads: the sign-up screen clears the query string before step 1 shows.
const ENTRY_QUERY = typeof window === 'undefined' ? '' : window.location.search;

// Where the visitor came from: UTM tags, Facebook click ids, referrer, landing language, device.
function leadAttribution() {
  try {
    const q = new URLSearchParams(ENTRY_QUERY || window.location.search);
    const out = {};
    for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'fbclid']) if (q.get(k)) out[k] = q.get(k);
    for (const [cookie, k] of [['_fbc', 'fbc'], ['_fbp', 'fbp']]) {
      const m = document.cookie.match(new RegExp(`(?:^|; )${cookie}=([^;]*)`));
      if (m) out[k] = decodeURIComponent(m[1]);
    }
    if (document.referrer) out.referrer = document.referrer.slice(0, 300);
    out.lang = /\/bn(\/|$|\?)/.test(document.referrer) || localStorage.getItem('quicky:lang') === 'bn' ? 'bn' : 'en';
    out.device = window.matchMedia('(max-width: 640px)').matches ? 'mobile' : window.matchMedia('(max-width: 1024px)').matches ? 'tablet' : 'desktop';
    return out;
  } catch {
    return {};
  }
}

const LEAD_FIELD = { name: 'name', businessName: 'shop_name', email: 'email', phone: 'phone' };
const BN_DIGIT = /[০-৯]/g;
function leadValue(field, raw) {
  const v = String(raw ?? '').trim();
  if (field === 'phone') {
    let d = v.replace(BN_DIGIT, (c) => String(c.charCodeAt(0) - 0x09E6)).replace(/[\s\-().]/g, '');
    if (d.startsWith('+')) d = d.slice(1);
    if (d.startsWith('880')) d = d.slice(2);
    return /^01[3-9]\d{8}$/.test(d) ? d : '';
  }
  if (field === 'email') return EMAIL_OK.test(v) ? v.toLowerCase() : '';
  return v;
}

// LD-01: saves each sign-up field when the visitor leaves it (never the password), so the team can
// help people who don't finish. Fire-and-forget: a failed save never shows or slows anything.
function useLeadCapture() {
  const state = useRef({ sent: {}, seq: {}, timers: {}, pending: {}, attribution: null });
  const post = useCallback((body, beacon = false) => {
    const json = JSON.stringify(body);
    try {
      if (beacon && navigator.sendBeacon?.('/api/leads/capture', new Blob([json], { type: 'application/json' }))) return;
      fetch('/api/leads/capture', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: json }).catch(() => {});
    } catch { /* never bother the visitor */ }
  }, []);
  useEffect(() => {
    const s = state.current;
    s.attribution = leadAttribution();
    leadId();
    const flush = () => {
      for (const [field, body] of Object.entries(s.pending)) { clearTimeout(s.timers[field]); post(body, true); }
      s.pending = {};
    };
    window.addEventListener('pagehide', flush);
    return () => { window.removeEventListener('pagehide', flush); Object.values(s.timers).forEach(clearTimeout); };
  }, [post]);
  return useCallback((name, raw) => {
    const field = LEAD_FIELD[name];
    if (!field) return;
    const s = state.current;
    const value = leadValue(field, raw);
    if (!value || s.sent[field] === value) return;
    s.sent[field] = value;
    s.seq[field] = (s.seq[field] ?? 0) + 1;
    s.pending[field] = { lead_key: leadId(), field, value, seq: s.seq[field], ts: Date.now(), attribution: s.attribution };
    clearTimeout(s.timers[field]);
    s.timers[field] = setTimeout(() => { const body = s.pending[field]; delete s.pending[field]; if (body) post(body); }, 600);
  }, [post]);
}

// Step 1. Signed out it creates the account; signed in it edits the details given at sign-up.
function AccountForm({ initial, signedIn, onSubmit, onLogin, onDemo, onValues, onField }) {
  const t = useObT();
  const [survey, setSurvey] = useState({ ...DEFAULT_SURVEY, ...(initial?.survey ?? {}) });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const formRef = useRef(null);
  const values = (nextSurvey = survey) => ({ ...Object.fromEntries(new FormData(formRef.current)), survey: nextSurvey });

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await onSubmit(values());
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }
  const pickSurvey = (key, v) => {
    const next = { ...survey, [key]: v };
    setSurvey(next);
    onValues?.(values(next));
  };

  return (
    <div className="onb-split">
      <form ref={formRef} className="onb-card" onSubmit={submit} onInput={() => onValues?.(values())} onBlur={(e) => onField?.(e.target.name, e.target.value)}>
        <div className="grid2">
          <label className="field">{t('ob.name')}<input name="name" required autoComplete="name" maxLength={80} defaultValue={initial?.name} /></label>
          <label className="field">{t('ob.business')}<input name="businessName" required autoComplete="organization" maxLength={100} defaultValue={initial?.businessName} /></label>
          <label className="field">{t('ob.email')}<input name="email" type="email" required autoComplete="email" placeholder="you@shop.com" defaultValue={initial?.email} /></label>
          <label className="field">{t('ob.mobile')}<input name="phone" inputMode="tel" autoComplete="tel" placeholder="01XXX-XXXXXX" defaultValue={initial?.phone} />
            <small className="muted">{t('ob.mobileHint')}</small></label>
          {!signedIn && (
            <label className="field wide">{t('ob.password')}<input name="password" type="password" required minLength={8} autoComplete="new-password" placeholder={t('ob.passwordHint')} /></label>
          )}
        </div>
        {SURVEY.map(([key, options]) => (
          <div className="field" key={key}>
            <span>{t(`ob.sv.${key}`)}</span>
            <Chips options={options.map((o) => [o, t(`ob.sv.${key}.${o}`)])} value={survey[key]} onChange={(v) => pickSurvey(key, v)} />
          </div>
        ))}
        {!signedIn && (
          <p className="muted small">{t('ob.leadNote')} <a href="/privacy#opt-out" target="_blank" rel="noreferrer">{t('ob.optOut')}</a>{t('ob.leadNoteEnd')} {t('ob.agree')} <a href="/terms" target="_blank" rel="noreferrer">{t('ob.terms')}</a> {t('ob.and')} <a href="/privacy" target="_blank" rel="noreferrer">{t('ob.privacy')}</a>{t('ob.agreeEnd')}</p>
        )}
        <ErrorText>{error}</ErrorText>
        <div className="onb-actions">
          {!signedIn && <span className="muted">{t('ob.haveAccount')} <button type="button" className="link" onClick={onLogin}>{t('ob.logIn')}</button></span>}
          <span className="spacer" />
          <button type="submit" className="primary" disabled={busy}>{busy ? t('ob.saving') : signedIn ? t('ob.saveContinue') : t('ob.createAccount')}</button>
        </div>
      </form>
      <aside className="onb-dark">
        <h3>{t('ob.live6')}</h3>
        <ol>
          <li>{t('ob.live6.1')}</li>
          <li>{t('ob.live6.2')}</li>
          <li>{t('ob.live6.3')}</li>
          <li>{t('ob.live6.4')}</li>
        </ol>
        <p>{t('ob.noCard')}</p>
        {onDemo && <p><button type="button" className="link onb-demo-link" onClick={onDemo}>{t('ob.tryDemo')}</button></p>}
      </aside>
    </div>
  );
}

export function SignupStep({ onSubmit, onLogin, onDemo, support }) {
  const t = useObT();
  const captureField = useLeadCapture();
  return (
    <OnboardingShell current="account" support={support}>
      <StepHead title={t('ob.signupTitle')}>{t('ob.signupSub')}</StepHead>
      <AccountForm onLogin={onLogin} onDemo={onDemo} onField={captureField}
        onSubmit={(v) => onSubmit({ ...v, leadId: leadId() }).then(() => localStorage.removeItem('quicky:lead-id'))} />
    </OnboardingShell>
  );
}

// Signed in, back on step 1: the details from sign-up, editable (the password is changed elsewhere).
function AccountStep({ save, setWorkspaceName }) {
  const t = useObT();
  const [initial, setInitial] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api('/account').then(setInitial).catch((err) => setError(err.message)); }, []);
  return (
    <>
      <StepHead title={t('ob.accountTitle')}>{t('ob.accountSub')}</StepHead>
      {initial ? (
        <AccountForm initial={initial} signedIn onSubmit={async (v) => {
          const { name, businessName, email, phone, survey } = v;
          const account = await api('/account', { method: 'PATCH', body: { name, businessName, email, phone, survey } });
          setWorkspaceName(account.businessName);
          await save({}, 'channels');
        }} />
      ) : <ErrorText>{error}</ErrorText>}
    </>
  );
}

// ---------- The wizard (signed in) ----------

function useSetupData() {
  const [channels, setChannels] = useState(null);
  const [team, setTeam] = useState(null);
  const [products, setProducts] = useState(null);
  const reload = useCallback(() => {
    api('/channels').then(setChannels).catch(() => {});
    api('/team').then(setTeam).catch(() => {});
    api('/products').then(setProducts).catch(() => {});
  }, []);
  useEffect(reload, [reload]);
  useSocketEvent('channels', reload);
  return { channels, team, products, reload };
}


export function Onboarding({ me, setWorkspace, onFinish, onSaveExit, onSignOut }) {
  const step = currentStep(me.workspace.onboardingStep);
  const data = useSetupData();
  const { resultVersion } = useConnect();
  const reloadData = data.reload;
  useEffect(() => { if (resultVersion) reloadData(); }, [resultVersion, reloadData]);

  // Saves fields and moves to `next`, so a refresh or the Facebook redirect resumes there.
  const save = useCallback(async (fields, next) => {
    const workspace = await api('/workspace', { method: 'PATCH', body: { ...fields, ...(next ? { onboardingStep: next } : {}) } });
    setWorkspace(workspace);
    window.scrollTo(0, 0);
    return workspace;
  }, [setWorkspace]);
  const go = useCallback((key) => save({}, key).catch((err) => alert(err.message)), [save]);
  const prev = KEYS[KEYS.indexOf(step) - 1];
  const back = prev ? () => go(prev) : null;
  const props = { ws: me.workspace, me, data, save, go, back };

  return (
    <OnboardingShell current={step} onGo={go} onSaveExit={onSaveExit} onSignOut={onSignOut} support={me.support}>
      {step === 'account' && <AccountStep {...props} setWorkspaceName={(name) => setWorkspace({ ...me.workspace, name })} />}
      {step === 'channels' && <ChannelsStep {...props} />}
      {step === 'business' && <BusinessStep {...props} />}
      {step === 'assistant' && <AssistantStep {...props} />}
      {step === 'live' && <LiveStep {...props} onFinish={onFinish} />}
    </OnboardingShell>
  );
}

// ---------- Step 1: channels ----------

// Past chats being brought in from the page (the same states as Settings, in the onboarding's language).
function ImportLine({ c, t }) {
  const n = c.conversationCount ?? 0;
  const s = c.importStatus;
  const text = s === 'running' ? t('ob.imp.running', { n }) : s === 'done' ? t('ob.imp.done', { n }) : s === 'failed' ? t('ob.imp.failed', { e: c.importError ?? '' })
    : s === 'declined' ? t('ob.imp.declined') : n ? t('ob.imp.count', { n }) : '';
  if (!text) return null;
  return <div className="small"><span className={s === 'done' ? 'ok-text' : s === 'failed' ? 'warn' : 'muted'}>{text}</span></div>;
}

function ChannelsStep({ me, data, go, back }) {
  const t = useObT();
  const { result, showResult, open } = useConnect();
  const channels = data.channels ?? [];
  const { facebook, whatsapp } = me.connect;

  async function setAi(c, aiEnabled) {
    try {
      await api(`/channels/${c.id}`, { method: 'PATCH', body: { aiEnabled } });
      data.reload();
    } catch (err) {
      alert(err.message);
    }
  }

  async function manualWhatsApp(e) {
    e.preventDefault();
    try {
      const channel = await api('/channels', { method: 'POST', body: { ...Object.fromEntries(new FormData(e.target)), platform: 'whatsapp' } });
      e.target.reset();
      showResult({ connected: [channel.name] });
    } catch (err) {
      showResult({ problems: [err.message] });
    }
  }

  return (
    <>
      <StepHead title={t('ob.chTitle')}>{t('ob.chSub')}</StepHead>
      <div className="channel-tiles">
        {[
          ['messenger', 'fb', 'f', 'Facebook Page', 'facebook', facebook],
          ['instagram', 'instagram', 'IG', 'Instagram', 'instagram', facebook],
          ['whatsapp', 'wa', 'WA', 'WhatsApp', 'whatsapp', whatsapp],
        ].map(([platform, ico, letter, title, kind, ready]) => {
          const count = channels.filter((c) => c.platform === platform).length;
          return (
            <button type="button" key={platform} className={`channel-tile${count ? ' connected' : ''}`} onClick={() => open(kind)}>
              <span className={`ch-ico ${ico}`}>{letter}</span>
              <b>{title}</b>
              <small>{t(`ob.tile.${platform}`)}</small>
              {count ? <span className="tile-state ok">{t('ob.connected')}{count > 1 ? ` · ${t.digits(count)}` : ''}</span>
                : ready ? <span className="tile-state">{t('ob.connect')} →</span> : <Soon>{t('ob.notOnServer')}</Soon>}
            </button>
          );
        })}
      </div>
      <div className="onb-card">
        <details className="manual-connect">
          <summary className="muted small">{t('ob.manualWa')}</summary>
          <form className="inline-form" onSubmit={manualWhatsApp}>
            <input name="name" placeholder={t('ob.manualName')} required />
            <input name="externalId" placeholder={t('ob.manualId')} required inputMode="numeric" />
            <input name="accessToken" placeholder={t('ob.manualToken')} required />
            <button>{t('ob.connectBtn')}</button>
          </form>
        </details>
      </div>
      {result && <p className="notice rounded">{result}</p>}

      <h3 className="onb-sub">{t('ob.pickAnswer')}</h3>
      <div className="onb-card list">
        {channels.map((c) => (
          <div className="connect-row" key={c.id}>
            <span className={`ch-ico ${c.platform}`}>{c.platform === 'messenger' ? 'FB' : c.platform === 'instagram' ? 'IG' : 'WA'}</span>
            <div className="grow">
              <b>{PLATFORM_LABEL[c.platform]} · {c.name}</b>
              <small>{t(`ob.hint.${c.platform}`)}{c.needsReconnect ? ` · ${t('ob.expired')}` : ''}</small>
              <ImportLine c={c} t={t} />
            </div>
            <button type="button" className={`pill-toggle${c.aiEnabled ? ' on' : ''}`} aria-pressed={c.aiEnabled} onClick={() => setAi(c, !c.aiEnabled)}>
              {c.aiEnabled ? t('ob.aiWill') : t('ob.off')}
            </button>
          </div>
        ))}
        {data.channels && !channels.length && <p className="muted empty">{t('ob.nothingYet')}</p>}
      </div>
      {!channels.length && <p className="muted small right">{t('ob.needOne')}</p>}
      <Actions onBack={back} onNext={() => go('business')} disabled={!channels.length} />
    </>
  );
}

// ---------- Step 2: business & delivery ----------

const CATEGORIES = [
  ['clothing', 'products'], ['cosmetics', 'products'], ['electronics', 'products'],
  ['mobile_accessories', 'products'], ['jewellery', 'products'], ['shoes', 'products'],
  ['grocery', 'products'], ['food', 'products'], ['salon', 'services'],
  ['clinic', 'services'], ['coaching', 'services'], ['other', 'custom'],
];
const OLD_CATEGORY = { fashion: 'clothing', beauty: 'cosmetics', home: 'other', kids: 'other' };
// The order questions for each kind of shop: [field, has a hint]. Labels: ob.fl.<field>, hints: ob.fh.<category>.<field>.
const FIELDS = {
  clothing: [['size', 1], ['colour', 1], ['sizeChart', 1], ['fit', 1]],
  cosmetics: [['shade', 0], ['skinType', 1], ['qty', 0]],
  electronics: [['model', 0], ['colour', 0], ['qty', 0]],
  mobile_accessories: [['phoneModel', 1], ['colour', 0], ['qty', 0]],
  jewellery: [['size', 1], ['finish', 1], ['qty', 0]],
  shoes: [['size', 1], ['colour', 0]],
  grocery: [['weight', 1], ['deliveryTime', 1]],
  food: [['flavour', 0], ['pounds', 0], ['deliveryDate', 0]],
  salon: [['service', 0], ['prefTime', 0], ['branch', 0]],
  clinic: [['doctor', 0], ['prefTime', 0], ['age', 0]],
  coaching: [['course', 0], ['studentClass', 0], ['schedule', 0]],
  other: [['qty', 0], ['variant', 1]],
};
// The questions are saved in the language the shop sets up in; the AI asks them in the customer's language.
const fieldsFor = (category, t) => (FIELDS[category] ?? FIELDS.other).map(([k, hint]) => ({ label: t(`ob.fl.${k}`), hint: hint ? t(`ob.fh.${category}.${k}`) : '', on: true }));

function BusinessStep({ ws, save, go, back }) {
  const t = useObT();
  const initialCategory = OLD_CATEGORY[ws.category] ?? (FIELDS[ws.category] ? ws.category : '');
  const [category, setCategory] = useState(initialCategory);
  const [fields, setFields] = useState(() => (ws.orderFields?.length && initialCategory
    ? ws.orderFields.map((f) => ({ ...f, on: true }))
    : initialCategory ? fieldsFor(initialCategory, t) : []));
  const [custom, setCustom] = useState('');
  const [shop, setShop] = useState({
    address: ws.address, phone: ws.phone, sellsOffline: ws.sellsOffline,
    audience: ws.audience?.length ? ws.audience : [],
    deliveryInsideDhaka: ws.deliveryInsideDhaka, deliveryInsideDays: ws.deliveryInsideDays || '1–2',
    deliveryOutsideDhaka: ws.deliveryOutsideDhaka, deliveryOutsideDays: ws.deliveryOutsideDays || '2–3',
    cashOnDelivery: ws.cashOnDelivery, freeDelivery: Boolean(ws.freeDeliveryOver), freeDeliveryOver: ws.freeDeliveryOver || 3000,
  });
  const set = (key) => (value) => setShop((f) => ({ ...f, [key]: value?.target ? value.target.value : value }));
  const { busy, error, run } = useSubmit();
  const shopRef = useRef(null);

  function pick(c) {
    const first = !category;
    setCategory(c);
    setFields(fieldsFor(c, t));
    // The first pick reveals the shop & delivery questions below: bring them into view.
    if (first) setTimeout(() => shopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  }
  function addCustom(e) {
    e.preventDefault();
    const label = custom.trim();
    if (!label) return;
    setFields((f) => [...f, { label, hint: '', on: true }]);
    setCustom('');
  }
  function submit(e) {
    e.preventDefault();
    const { freeDelivery, ...rest } = shop;
    run(() => save({
      category,
      orderFields: fields.filter((f) => f.on).map(({ label: l, hint }) => ({ label: l, hint })),
      ...rest,
      deliveryInsideDhaka: Number(shop.deliveryInsideDhaka),
      deliveryOutsideDhaka: Number(shop.deliveryOutsideDhaka),
      freeDeliveryOver: freeDelivery ? Number(shop.freeDeliveryOver) : null,
    }, 'assistant'));
  }

  return (
    <form onSubmit={submit}>
      <StepHead title={t('ob.bizTitle')}>{t('ob.bizSub')}</StepHead>
      <div className="onb-split">
        <div className="cat-grid">
          {CATEGORIES.map(([value, kind]) => {
            const name = t(`ob.cat.${value}`);
            return (
              <button type="button" key={value} className={`cat${category === value ? ' on' : ''}`} onClick={() => pick(value)}>
                <span className="cat-ico">{name[0]}</span><b>{name}</b><small>{t(`ob.kind.${kind}`)}</small>
              </button>
            );
          })}
        </div>
        <aside className="onb-card side-panel">
          {category ? (
            <>
              <b>{t('ob.setUpFor', { c: t(`ob.cat.${category}`) })}</b>
              {fields.map((f, i) => (
                <label key={`${f.label}-${i}`} className="field-check">
                  <span><b>{f.label}</b>{f.hint && <small>{f.hint}</small>}</span>
                  <input type="checkbox" checked={f.on} onChange={(e) => setFields((all) => all.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)))} />
                </label>
              ))}
              <div className="add-field">
                <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder={t('ob.addOwn')} maxLength={40}
                  onKeyDown={(e) => { if (e.key === 'Enter') addCustom(e); }} />
                <button type="button" className="ghost" onClick={addCustom}>{t('ob.add')}</button>
              </div>
              <small className="muted">{t('ob.fieldsNote')}</small>
            </>
          ) : <p className="muted">{t('ob.pickCat')}</p>}
        </aside>
      </div>

      {category && (
        <div ref={shopRef} className="reveal">
          <div className="onb-card">
            <b className="card-title">{t('ob.yourShop')}</b>
            <div className="grid2">
              <label className="field">{t('ob.address')}<input value={shop.address} onChange={set('address')} placeholder={t('ob.addressPh')} maxLength={200} /></label>
              <label className="field">{t('ob.supportPhone')}<input value={shop.phone} onChange={set('phone')} inputMode="tel" placeholder="01XXX-XXXXXX" /></label>
            </div>
            <div className="field"><span>{t('ob.whereSell')}</span>
              <Chips options={[[false, t('ob.onlineOnly')], [true, t('ob.onlinePhysical')]]} value={shop.sellsOffline} onChange={set('sellsOffline')} /></div>
            <div className="field"><span>{t('ob.whoSell')}</span>
              <Chips multi options={['women', 'girls', 'men', 'kids', 'everyone'].map((a) => [a, t(`ob.aud.${a}`)])} value={shop.audience} onChange={set('audience')} /></div>
          </div>
          <div className="onb-card">
            <b className="card-title">{t('ob.delivery')}</b>
            <div className="grid2">
              <fieldset className="zone"><legend>{t('ob.inside')}</legend>
                <label className="field">{t('ob.charge')}<input type="number" min="0" step="1" required value={shop.deliveryInsideDhaka} onChange={set('deliveryInsideDhaka')} /></label>
                <label className="field">{t('ob.days')}<input value={shop.deliveryInsideDays} onChange={set('deliveryInsideDays')} maxLength={20} /></label>
              </fieldset>
              <fieldset className="zone"><legend>{t('ob.outside')}</legend>
                <label className="field">{t('ob.charge')}<input type="number" min="0" step="1" required value={shop.deliveryOutsideDhaka} onChange={set('deliveryOutsideDhaka')} /></label>
                <label className="field">{t('ob.days')}<input value={shop.deliveryOutsideDays} onChange={set('deliveryOutsideDays')} maxLength={20} /></label>
              </fieldset>
            </div>
            <Toggle label={t('ob.cod')} checked={shop.cashOnDelivery} onChange={set('cashOnDelivery')} />
            <div className="check-row">
              <span>{t('ob.freeOver')}
                <input className="inline-num" type="number" min="1" step="1" value={shop.freeDeliveryOver} disabled={!shop.freeDelivery} onChange={set('freeDeliveryOver')} aria-label={t('ob.freeAmount')} />{t('ob.freeOverEnd')}</span>
              <input type="checkbox" checked={shop.freeDelivery} onChange={(e) => set('freeDelivery')(e.target.checked)} aria-label={t('ob.freeOffer')} />
            </div>
          </div>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
      <Actions onBack={back} onSkip={() => go('assistant')} busy={busy} disabled={!category} type="submit" />
    </form>
  );
}

// ---------- Step 3: AI assistant ----------

const NAMES = ['Nusrat', 'Sadia', 'Tania', 'Karim', 'Rahim', 'Arif'];
const STYLES = ['banglish', 'bangla', 'english', 'casual'];
const ADDRESS = ['auto', 'apu', 'bhaiya', 'sir_madam', 'bondhu'];
const SALES = ['consultative', 'direct'];
const TITLE = { auto: { lat: 'apu', bn: 'আপু', en: '' }, apu: { lat: 'apu', bn: 'আপু', en: '' }, bhaiya: { lat: 'bhaiya', bn: 'ভাইয়া', en: '' },
  sir_madam: { lat: 'madam', bn: 'ম্যাডাম', en: ' Madam' }, bondhu: { lat: 'bondhu', bn: 'বন্ধু', en: '' } };

// A sample of what the AI writes in the chosen style (the customer's words, not the app's language).
function previewText({ name, style, address, shop, fallback }) {
  const who = name || fallback;
  const t = TITLE[address];
  if (style === 'bangla') return `ওয়ালাইকুম আসসালাম ${t.bn}! আমি ${who}, ${shop}-এর মডারেটর। বলুন, কী খুঁজছেন?`;
  if (style === 'english') return `Walaikum assalam${t.en}! I'm ${who} from ${shop}. What are you looking for today?`;
  if (style === 'casual') return `Hi ${t.lat}! ${who} here from ${shop} 😊 Ki lagbe bolun?`;
  return `Walaikum assalam ${t.lat}! Ami ${who}, ${shop} er moderator. Bolun, ki khujchen?`;
}

function AssistantStep({ ws, save, go, back }) {
  const t = useObT();
  const [name, setName] = useState(ws.aiName || 'Nusrat');
  const [style, setStyle] = useState(ws.aiStyle);
  const [address, setAddress] = useState(ws.aiAddress);
  const [sales, setSales] = useState(ws.aiSales);
  const { busy, error, run } = useSubmit();
  const custom = !NAMES.includes(name);

  return (
    <>
      <StepHead title={t('ob.aiTitle')}>{t('ob.aiSub')}</StepHead>
      <div className="onb-split">
        <div className="onb-card">
          <div className="field"><span>{t('ob.aiName')}</span>
            <Chips options={[...NAMES.map((n) => [n, n]), ['__custom', t('ob.other')]]} value={custom ? '__custom' : name}
              onChange={(v) => setName(v === '__custom' ? '' : v)} />
            {custom && <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('ob.typeName')} maxLength={30} autoFocus />}
          </div>
          <div className="field"><span>{t('ob.howWrites')}</span><Chips options={STYLES.map((s) => [s, t(`ob.style.${s}`)])} value={style} onChange={setStyle} />
            <small className="muted">{t('ob.howWritesHint')}</small></div>
          <div className="field"><span>{t('ob.howAddress')}</span><Chips options={ADDRESS.map((a) => [a, t(`ob.addr.${a}`)])} value={address} onChange={setAddress} />
            <small className="muted">{t('ob.howAddressHint')}</small></div>
          <div className="field"><span>{t('ob.salesStyle')}</span><Chips options={SALES.map((s) => [s, t(`ob.sales.${s}`)])} value={sales} onChange={setSales} /></div>
        </div>
        <aside className="onb-dark preview">
          <small className="eyebrow">{t('ob.preview')}</small>
          <div className="phone">
            <p className="b-out">Assalamu alaikum, ache?</p>
            <p className="b-in">{previewText({ name: name.trim(), style, address, shop: ws.name, fallback: t('ob.yourAssistant') })}</p>
          </div>
          <small>{name.trim() || t('ob.unnamed')} · {style ? t(`ob.style.${style}`) : ''} · {t('ob.addresses', { a: address ? t(`ob.addr.${address}`) : '' })}</small>
          <small className="muted-dark">{t('ob.botTruth')}</small>
        </aside>
      </div>
      <ErrorText>{error}</ErrorText>
      <Actions onBack={back} onSkip={() => go('live')} busy={busy} next={t('ob.looksGood')} disabled={!name.trim()}
        onNext={() => run(() => save({ aiName: name.trim(), aiStyle: style, aiAddress: address, aiSales: sales }, 'products'))} />
    </>
  );
}

// ---------- Step 4: go live ----------

function LiveStep({ ws, me, data, save, back, onFinish }) {
  const t = useObT();
  const { busy, error, run } = useSubmit();
  const channels = data.channels ?? [];
  const aiChannels = channels.filter((c) => c.aiEnabled);
  const products = data.products ?? [];
  const finish = (aiMode) => run(async () => {
    await save({ aiMode }, 'done');
    onFinish();
  });
  const category = OLD_CATEGORY[ws.category] ?? ws.category;
  const summary = [
    ['channels', aiChannels.length ? aiChannels.map((c) => `${PLATFORM_LABEL[c.platform]} · ${c.name}`).join(', ') : t('ob.noneYet')],
    ['assistant', `${ws.aiName || t('ob.unnamed')} · ${ws.aiStyle ? t(`ob.style.${ws.aiStyle}`) : ''}`],
    ['business', FIELDS[category] ? t(`ob.cat.${category}`) : t('ob.notSet')],
    ['delivery', `${t.money(ws.deliveryInsideDhaka ?? 0)} / ${t.money(ws.deliveryOutsideDhaka ?? 0)}${ws.cashOnDelivery ? ` · ${t('ob.codShort')}` : ''}`],
  ];
  return (
    <>
      <StepHead title={t('ob.liveTitle')}>{t('ob.liveSub')}</StepHead>
      <div className="onb-split">
        <div className="onb-card">
          <b className="card-title">{t('ob.isReady', { shop: ws.name })}</b>
          <div className="summary-grid">
            {summary.map(([k, v]) => <div key={k}><small>{t(`ob.sum.${k}`)}</small><b>{v}</b></div>)}
          </div>
          {!products.length && <p className="notice rounded small">{t('ob.addProducts')}</p>}
          <small className="muted">{t('ob.liveNote')}</small>
        </div>
        <aside className="onb-dark">
          <h3>{t('ob.tonight')}</h3>
          <p>{me.ai.available ? t('ob.liveOn') : t('ob.liveNoAi')}</p>
          <button type="button" className="yellow" disabled={busy} onClick={() => finish('auto')}>{t('ob.goLive')}</button>
          {me.features?.practice ? (
            <>
              <button type="button" className="dark-ghost" disabled={busy} onClick={() => finish('suggest')}>{t('ob.stayPractice')}</button>
              <small>{t('ob.practiceNote')}</small>
            </>
          ) : (
            <>
              <button type="button" className="dark-ghost" disabled={busy} onClick={() => finish('off')}>{t('ob.notYet')}</button>
              <small>{t('ob.notYetNote')}</small>
            </>
          )}
        </aside>
      </div>
      <ErrorText>{error}</ErrorText>
      <div className="onb-actions">{back && <button type="button" className="ghost" onClick={back}>{t('ob.back')}</button>}</div>
    </>
  );
}
