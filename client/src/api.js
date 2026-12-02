const TOKEN_KEY = 'quicky_token';
// AC-01: HeyQuicky staff open /app#imp=<token> from the admin console. That session lives in this tab
// only, so it never replaces a login saved in the browser.
const IMP_KEY = 'quicky_imp';
const fromLink = /[#&]imp=([A-Za-z0-9_-]{20,})/.exec(window.location.hash)?.[1];
if (fromLink) {
  sessionStorage.setItem(IMP_KEY, fromLink);
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
}
const viewing = Boolean(sessionStorage.getItem(IMP_KEY));

let token = sessionStorage.getItem(IMP_KEY) || localStorage.getItem(TOKEN_KEY);
let onUnauthorized = () => {};

export const session = {
  get token() { return token; },
  set(value) {
    token = value;
    if (viewing) {
      if (value) sessionStorage.setItem(IMP_KEY, value);
      else sessionStorage.removeItem(IMP_KEY);
    } else if (value) localStorage.setItem(TOKEN_KEY, value);
    else localStorage.removeItem(TOKEN_KEY);
  },
  // Called when the server says the session is no longer valid.
  onUnauthorized(fn) { onUnauthorized = fn; },
};

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401 && token) {
    onUnauthorized();
    throw new Error('Session expired');
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// Downloads a file the API returns (e.g. the orders CSV).
export async function download(path, filename) {
  const res = await fetch(`/api${path}`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error('Download failed');
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
