// The admin console reads only ADMIN_* variables (plus a few shared ones passed in), so it can later run
// as its own container (Option B) without changes.
const clean = (v) => String(v ?? '').trim().replace(/^(['"])(.*)\1$/, '$2').trim();

function parseKey(raw) {
  if (!raw) return null;
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  return key.length === 32 ? key : null;
}

export function loadAdminConfig(env = process.env) {
  const host = clean(env.ADMIN_HOST).toLowerCase().replace(/:\d+$/, '');
  const totpKey = parseKey(clean(env.ADMIN_TOTP_KEY));
  const problems = [];
  if (host && !totpKey) problems.push('ADMIN_TOTP_KEY must be 32 bytes (64 hex characters or base64)');
  return {
    host,
    // Off unless the host and the key are both set. Admin routes then 404 on every host.
    enabled: Boolean(host && totpKey),
    problems,
    totpKey,
    // Cookies are Secure everywhere except plain-http local development and tests.
    secureCookies: env.ADMIN_INSECURE_COOKIES !== '1',
    bootstrapEmail: clean(env.ADMIN_BOOTSTRAP_EMAIL).toLowerCase(),
    jobsEnabled: env.ADMIN_JOBS_ENABLED !== 'false',
    distDir: clean(env.ADMIN_DIST_DIR) || null,
  };
}
