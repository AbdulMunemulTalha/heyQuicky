// AIQ-11: the fallback switch. When the platform setting `ai_fallback` is on, every AI call goes to the
// backup model instead of the main one. The admin console flips it (by hand, Founder only, or
// automatically when the error rate passes the threshold). The setting is re-read every few seconds.

export const FALLBACK_KEY = 'ai_fallback';
export const FALLBACK_DEFAULTS = { on: false, auto: false, since: null, by: '', threshold: 5, windowMin: 5, healthyMin: 15 };

export async function fallbackState(db) {
  const doc = await db.platformSettings.findById(FALLBACK_KEY).lean();
  return { ...FALLBACK_DEFAULTS, ...(doc?.value ?? {}) };
}

export async function setFallback(db, patch, by = '') {
  const value = { ...(await fallbackState(db)), ...patch };
  await db.platformSettings.updateOne({ _id: FALLBACK_KEY }, { $set: { value, updated_by: by, updated_at: new Date() } }, { upsert: true });
  return value;
}

// Wraps the main provider. Reads (name, model, generateJson...) go to whichever provider is live.
export function withFallback(db, main, backup, { refreshMs = 10_000, log = console } = {}) {
  if (!main || !backup) return main;
  let on = false;
  let checked = 0;
  const refresh = () => {
    checked = Date.now();
    fallbackState(db).then((s) => { on = Boolean(s.on); }, (err) => log.warn?.(`fallback setting: ${err.message}`));
  };
  refresh();
  const live = () => {
    if (Date.now() - checked > refreshMs) refresh();
    return on ? backup : main;
  };
  return new Proxy(main, {
    get(_t, prop) {
      const p = live();
      const v = p[prop];
      return typeof v === 'function' ? v.bind(p) : v;
    },
  });
}

// ST-02: the model settings a Founder picks in Platform settings (main model, fallback model, prompt caching) on top
// of the fallback switch. Providers are made once per model and caching choice; both settings are re-read every few seconds.
export function withModelSettings(db, aiConfig, make, { refreshMs = 10_000, log = console } = {}) {
  if (!aiConfig?.apiKey) return null;
  const made = new Map();
  const providerFor = (model, cache) => {
    const key = `${model}|${cache}`;
    if (!made.has(key)) made.set(key, make({ ...aiConfig, model, cache }));
    return made.get(key);
  };
  let state = { on: false, main: '', small: '', fallback: '', cache: true };
  let checked = 0;
  const refresh = () => {
    checked = Date.now();
    Promise.all([fallbackState(db), db.platformSettings.findById('ai_models').lean()]).then(([f, m]) => {
      const v = m?.value ?? {};
      state = { on: Boolean(f.on), main: v.main || '', small: v.small || '', fallback: v.fallback || '', cache: v.cache !== false };
    }, (err) => log.warn?.(`model settings: ${err.message}`));
  };
  refresh();
  const configuredBackup = aiConfig.fallbackModel && aiConfig.fallbackModel !== 'off' ? aiConfig.fallbackModel : '';
  const live = () => {
    if (Date.now() - checked > refreshMs) refresh();
    const main = state.main || aiConfig.model;
    const backup = state.fallback || configuredBackup;
    return providerFor(state.on && backup && backup !== main ? backup : main, state.cache);
  };
  // ST-02: light tasks (shortening a reply, the help bot, copilot answers) use the small model when one is picked.
  // While the fallback switch is on they follow the main path, so a failing provider is avoided there too.
  const small = () => {
    const p = live();
    return state.small && !state.on && state.small !== p.model ? providerFor(state.small, state.cache) : p;
  };
  const base = live();
  return new Proxy(base, {
    get(_t, prop) {
      if (prop === 'small') return small();
      const p = live();
      const v = p[prop];
      return typeof v === 'function' ? v.bind(p) : v;
    },
  });
}
