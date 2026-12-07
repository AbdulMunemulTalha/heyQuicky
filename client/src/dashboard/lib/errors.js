import { session } from '../../api.js';

// UX-12 / SUP-05: errors that happen only in the seller's browser (a screen that crashed, a script error, a promise
// nobody caught) are sent to the server, so they show in the admin console's "Errors sellers hit" next to the server
// ones. Each distinct error is sent once a minute at most, and at most 20 per page load, so a loop can't flood it.

const MAX_PER_LOAD = 20;
const SAME_GAP_MS = 60_000;
const sent = new Map();
let count = 0;

// Noise the seller can't see and we can't fix: browser extensions, cross-origin script errors with no detail,
// and the harmless ResizeObserver warning.
const IGNORE = [/ResizeObserver loop/i, /^Script error\.?$/i, /chrome-extension:|moz-extension:|safari-extension:/i, /^cancelled$/i, /AbortError/i];

export const isChunkError = (err) => /dynamically imported module|Importing a module script failed|Loading chunk|Failed to fetch dynamically/i.test(String(err?.message ?? err ?? ''));

export function reportError(kind, err, extra = {}) {
  try {
    if (!session.token || count >= MAX_PER_LOAD) return;
    const message = String(err?.message ?? err ?? '').slice(0, 300) || 'Unknown error';
    const stack = String(err?.stack ?? '').slice(0, 2000);
    if (IGNORE.some((re) => re.test(message) || re.test(stack))) return;
    // Errors the server already returned (ApiError has a status) are recorded on the server side.
    if (err?.status != null && kind === 'rejection') return;
    const path = window.location.pathname;
    const key = `${kind}|${message}|${path}`;
    const last = sent.get(key);
    if (last && Date.now() - last < SAME_GAP_MS) return;
    sent.set(key, Date.now());
    count += 1;
    const body = JSON.stringify({ kind: isChunkError(err) ? 'chunk' : kind, message, stack, path, component: String(extra.component ?? '').slice(0, 1000), release: document.querySelector('script[type="module"][src*="/assets/"]')?.getAttribute('src') ?? '' });
    fetch('/api/dash/client-errors', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json', authorization: `Bearer ${session.token}` }, body }).catch(() => {});
  } catch { /* reporting must never break the app */ }
}

let installed = false;
export function installErrorCapture() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('error', (e) => {
    // A failed <img> or <script> load also fires here, without an error object; only real script errors count.
    if (!e.error && !e.message) return;
    reportError('error', e.error ?? e.message);
  });
  window.addEventListener('unhandledrejection', (e) => reportError('rejection', e.reason));
}
