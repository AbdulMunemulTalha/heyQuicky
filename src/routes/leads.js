import { Router } from 'express';
import { capture, optOut, LEAD_KEY } from '../leads.js';

const MAX_BODY = 2048;

// A per-key sliding minute window, so the public endpoints can't be flooded.
function perMinute(max) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    const recent = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
    recent.push(now);
    hits.set(key, recent);
    if (hits.size > 10_000) for (const [k, v] of hits) if (now - v.at(-1) >= 60_000) hits.delete(k);
    return recent.length <= max;
  };
}

const tooBig = (req) => Number(req.get('content-length') ?? 0) > MAX_BODY || JSON.stringify(req.body ?? {}).length > MAX_BODY;

// LD-01: public lead endpoints. They always answer 204, so nothing about leads leaks to the page.
export function leadRoutes(db, config = {}, { max = 30 } = {}) {
  const router = Router();
  const byIp = perMinute(max);
  const byKey = perMinute(max);

  router.post('/leads/capture', async (req, res) => {
    res.sendStatus(204);
    const b = req.body ?? {};
    if (tooBig(req) || !byIp(req.ip)) return;
    const leadKey = String(b.lead_key ?? '');
    if (!LEAD_KEY.test(leadKey) || !byKey(leadKey)) return;
    await capture(db, { leadKey, field: b.field, value: b.value, seq: b.seq, ts: b.ts, attribution: b.attribution })
      .catch((err) => console.warn(`lead capture failed: ${err.message}`));
  });

  router.post('/leads/opt-out', async (req, res) => {
    res.sendStatus(204);
    const b = req.body ?? {};
    if (tooBig(req) || !byIp(req.ip)) return;
    await optOut(db, { phone: b.phone, email: b.email, lead: b.lead, token: b.token }, { key: config.tokenKey ?? null })
      .catch((err) => console.warn(`lead opt-out failed: ${err.message}`));
  });

  return router;
}
