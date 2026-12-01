import { useMemo, useSyncExternalStore } from 'react';
import { makeT } from '../../dashboard/lib/i18n.js';

// UX-01 · Onboarding in Bangla and English. It shares the dashboard's saved language ('quicky:lang'),
// so a shop that picks Bangla here finds the dashboard in Bangla too, and the other way round.
const KEY = 'quicky:lang';
const EVENT = 'quicky:lang';

const read = () => (localStorage.getItem(KEY) === 'bn' ? 'bn' : 'en');
const subscribe = (cb) => {
  window.addEventListener(EVENT, cb);
  window.addEventListener('storage', cb);
  return () => { window.removeEventListener(EVENT, cb); window.removeEventListener('storage', cb); };
};

export function setOnboardingLang(lang) {
  localStorage.setItem(KEY, lang === 'bn' ? 'bn' : 'en');
  window.dispatchEvent(new Event(EVENT));
}

export function useObT() {
  const lang = useSyncExternalStore(subscribe, read, () => 'en');
  return useMemo(() => makeT(lang), [lang]);
}
