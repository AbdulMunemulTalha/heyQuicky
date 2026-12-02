// Calls to /admin-api. The session is an HttpOnly cookie; writes carry the console's own header.
export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/admin-api${path}`, {
    method,
    credentials: 'same-origin',
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(method !== 'GET' ? { 'x-hq-admin': '1' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new Event('admin:signed-out'));
    throw new ApiError(res.status, data.error || 'Something went wrong. Try again.');
  }
  return data;
}

// A file download (CSV) from a GET route; the cookie goes with it.
export function download(path) {
  const a = document.createElement('a');
  a.href = `/admin-api${path}`;
  document.body.append(a);
  a.click();
  a.remove();
}
