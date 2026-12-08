import express, { Router } from 'express';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadAdminConfig } from './config.js';
import { authRoutes, bootstrapFounder, loadStaff, requireStaff } from './auth.js';
import { staffRoutes } from './routes/staff.js';
import { auditRoutes } from './routes/audit.js';
import { portedRoutes } from './routes/ported.js';
import { shopRoutes } from './routes/shops.js';
import { shopExtraRoutes } from './routes/shopExtras.js';
import { billingRoutes } from './routes/billing.js';
import { billingExtraRoutes, closeCapEvents } from './routes/billingExtras.js';
import { issueInvoices } from '../../src/dashboard/invoices.js';
import { aiCostRoutes } from './routes/aiCost.js';
import { aiQualityRoutes, autoFallback } from './routes/aiQuality.js';
import { homeData } from './home.js';
import { alertRoutes } from './routes/alerts.js';
import { healthRoutes } from './routes/health.js';
import { runAlerts, teamChannel } from './alerts.js';
import { leadRoutes, markAbandonedPayments } from './routes/leads.js';
import { leadExtraRoutes, dailyAudienceSync } from './routes/leadExtras.js';
import { funnelRoutes } from './routes/funnel.js';
import { commerceRoutes } from './routes/commerce.js';
import { revenueRoutes } from './routes/revenue.js';
import { abuseRoutes } from './routes/abuse.js';
import { supportRoutes } from './routes/support.js';
import { settingsRoutes } from './routes/settings.js';
import { adoptionRoutes } from './routes/adoption.js';
import { flagRoutes } from './routes/flags.js';
import { aiQualityExtraRoutes, pickSample, weekOf } from './routes/aiQualityExtras.js';
import { supportGapRoutes } from './routes/supportGaps.js';
import { commerceExtraRoutes } from './routes/commerceExtras.js';
import { integrationHealthRoutes } from './routes/integrationHealth.js';
import { leadGrowthRoutes } from './routes/leadsGrowth.js';
import { funnelExtraRoutes } from './routes/funnelExtras.js';
import { settingsExtraRoutes } from './routes/settingsExtras.js';
import { runLeadAlerts } from './leadAlerts.js';
import { markChurnedLeads, automationOffer } from './winback.js';
import { runRetention } from './retention.js';
import { rollupsDue, runRollups } from './rollups.js';
import { loadAlertRules } from './alertRules.js';
import { scanAbuse } from './abuse.js';
import { runNudges } from './nudges.js';
import { deletionRoutes } from './routes/deletions.js';
import { impersonateRoutes } from './routes/impersonate.js';
import { runDeletions } from './deletions.js';
import { need } from './permissions.js';

const DIST = fileURLToPath(new URL('../web/dist', import.meta.url));
const API = '/admin-api';
// First path segments of the console's own pages (admin/web/src/routes.js). Anything else on the admin host is a 404,
// so seller paths such as /api or /app never answer there.
export const PAGES = ['', 'login', 'invite', 'alerts', 'leads', 'shops', 'funnel', 'billing', 'revenue', 'ai-cost', 'ai-quality', 'health',
  'commerce', 'adoption', 'abuse', 'support', 'flags', 'settings', 'staff', 'audit'];

export const hostOf = (req) => String(req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');

// ACC-01: the admin console lives in the same process but answers only on ADMIN_HOST.
// On that host only the admin front end, /admin-api and /healthz are served; on every other host
// /admin-api is a plain 404 and the admin front end is never served.
// Must be installed before every other route.
export function mountAdmin(app, { db, notify = null, adapters = null, env = process.env, config = null, agent = null, fetchImpl = globalThis.fetch, log = console.log } = {}) {
  const cfg = loadAdminConfig(env);
  for (const p of cfg.problems) console.error(`Admin console is off: ${p}`);
  const distDir = cfg.distDir ?? DIST;
  const team = teamChannel(env, fetchImpl);

  const api = Router();
  api.use(express.json({ limit: '100kb' }));
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // Writes need the console's own header and, when the browser sends one, our own Origin.
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (req.get('x-hq-admin') !== '1') return res.status(403).json({ error: 'Missing admin header' });
      const origin = req.get('origin');
      if (origin && origin !== `https://${cfg.host}` && origin !== `http://${req.headers.host}`) return res.status(403).json({ error: 'Wrong origin' });
    }
    next();
  });
  api.use(loadStaff(db));
  api.use(authRoutes(db, cfg));
  api.use(requireStaff);
  api.use(staffRoutes(db, cfg, { adapters }));
  api.use(auditRoutes(db));
  api.use(portedRoutes(db, { notify }));
  api.use(shopRoutes(db, { notify }));
  api.use(shopExtraRoutes(db, { notify, config: config ?? {}, fetchImpl }));
  api.use(billingRoutes(db));
  api.use(billingExtraRoutes(db, { adapters, config: config ?? {} }));
  api.use(aiCostRoutes(db, { config: config ?? {} }));
  api.use(aiQualityRoutes(db, { config: config ?? {}, agent }));
  api.use(alertRoutes(db, { notify }));
  api.use(healthRoutes(db, { notify, graphVersion: config?.meta?.graphVersion || env.META_GRAPH_VERSION || 'v23.0', meta: config?.meta ?? null,
    tokenKey: config?.tokenKey ?? null, dryRun: config?.dryRun ?? true, fetchImpl }));
  // Before leadRoutes, so /leads/winback isn't read as a lead id.
  api.use(leadGrowthRoutes(db, { notify, team }));
  api.use(leadRoutes(db));
  api.use(leadExtraRoutes(db, { adapters, config: config ?? {}, env, fetchImpl }));
  api.use(funnelRoutes(db, { notify }));
  api.use(commerceRoutes(db));
  api.use(revenueRoutes(db, { env }));
  api.use(abuseRoutes(db, { notify, config: config ?? {} }));
  api.use(supportRoutes(db, { notify, config: config ?? {} }));
  api.use(settingsRoutes(db, { config: config ?? {} }));
  api.use(adoptionRoutes(db));
  api.use(flagRoutes(db));
  api.use(aiQualityExtraRoutes(db));
  api.use(supportGapRoutes(db));
  api.use(commerceExtraRoutes(db));
  api.use(integrationHealthRoutes(db));
  api.use(funnelExtraRoutes(db));
  api.use(settingsExtraRoutes(db, { team }));
  api.use(deletionRoutes(db));
  api.use(impersonateRoutes(db, { notify, config: config ?? {} }));
  // HOME-01 to HOME-09.
  api.get('/home', need('view', 'see'), async (req, res) => { res.json(await homeData(db, { range: req.query.range })); });
  api.use((_req, res) => res.status(404).json({ error: 'Not found' }));
  // An admin error answers with an error and is logged; it never takes the seller app down.
  // eslint-disable-next-line no-unused-vars
  api.use((err, req, res, _next) => {
    // A non-number id in the path (/alerts/abc) is just not found.
    if (err.name === 'CastError' && !res.headersSent) return res.status(404).json({ error: 'Not found' });
    console.error(`admin ${req.method} ${req.originalUrl}:`, err);
    if (!res.headersSent) res.status(err.status && err.status < 500 ? err.status : 500).json({ error: err.status && err.status < 500 ? err.message : 'Something went wrong. Try again.' });
  });

  const site = Router();
  site.use((_req, res, next) => {
    res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    next();
  });
  site.get('/robots.txt', (_req, res) => res.type('text/plain').send('User-agent: *\nDisallow: /\n'));
  site.use(API, api);
  site.use(express.static(distDir, { index: false }));
  site.get('/{*rest}', (req, res, next) => {
    if (!PAGES.includes(req.path.split('/')[1] ?? '')) return next();
    if (!existsSync(`${distDir}/index.html`)) return res.status(503).type('text/plain').send('The admin console has not been built yet. Run: npm run build');
    res.set('Cache-Control', 'no-cache').sendFile('index.html', { root: distDir });
  });

  app.use((req, res, next) => {
    const onAdminHost = cfg.enabled && hostOf(req) === cfg.host;
    if (!onAdminHost) {
      if (req.path === API || req.path.startsWith(`${API}/`)) return res.status(404).type('text/plain').send('Not Found');
      return next();
    }
    if (req.path === '/healthz') return next();
    site(req, res, () => res.status(404).type('text/plain').send('Not Found'));
  });

  // Every minute: P0 alerts (AL-01 to AL-12), abandoned payments on leads (LD-07), spend cap events
  // that ended (BC-09), the automatic AI fallback switch (AIQ-11), invoices for new payments (BC-08) and, between 2 and 6 AM
  // Dhaka, approved data deletions (AB-05). Off in tests and when ADMIN_JOBS_ENABLED=0.
  if (cfg.enabled && !env.NODE_TEST_CONTEXT && env.ADMIN_JOBS_ENABLED !== '0') {
    let running = false;
    setInterval(async () => {
      if (running) return;
      running = true;
      try {
        await runAlerts(db, { team, host: cfg.host, notify });
        await markAbandonedPayments(db);
        await closeCapEvents(db);
        await autoFallback(db);
        if (config) await issueInvoices(db, { email: adapters?.email ?? null, config });
        if (config) await runDeletions(db, { config });
        // Lead nudges (LD-17) and daily Meta audience syncs (LD-16).
        await runNudges(db, { email: adapters?.email ?? null, publicUrl: config?.publicUrl ?? '', offer: automationOffer(db, notify) });
        // New lead alerts (LD-20), churned leads (LD-19, hourly) and the nightly retention run (AB-08, from 3 AM Dhaka).
        const r = await loadAlertRules(db);
        await runLeadAlerts(db, { team, delivery: r.delivery, waTo: r.waTo });
        if (new Date().getUTCMinutes() === 13) await markChurnedLeads(db);
        await runRetention(db);
        // Abuse flags (AB-01, AB-03) once an hour.
        if (new Date().getUTCMinutes() === 7) await scanAbuse(db, { force: true });
        // Rollups: daily totals and the health snapshot, once an hour from :05 (the first run fills the last 120 days).
        if (await rollupsDue(db)) await runRollups(db);
        // AIQ-13: the week's random review sample, picked once each Monday (Dhaka).
        if (new Date().getUTCMinutes() === 11) await pickSample(db, weekOf());
        await dailyAudienceSync(db, { token: config?.dryRun ? null : env.META_ADS_TOKEN, graphVersion: config?.meta?.graphVersion, fetchImpl });
      } catch (err) { console.warn('admin jobs:', err.message); } finally { running = false; }
    }, 60_000).unref();
  }

  const ready = cfg.enabled ? bootstrapFounder(db, cfg, { log }).catch((err) => console.warn('admin bootstrap:', err.message)) : Promise.resolve(null);
  return { cfg, ready };
}
