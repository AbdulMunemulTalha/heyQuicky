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
