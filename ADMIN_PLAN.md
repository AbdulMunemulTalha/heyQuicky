# HeyQuicky admin console: build plan

Status: plan only, waiting for your OK. No code written yet.
Branch: `admin-console` (from `main` at `679ccee`). Each phase ends with a pull request into `main`.

Sources read:
- Build prompt `admin-console-build-prompt.md`, `admin-console-start-here.md`, `lead-capture-prompt.md` (in your Downloads; not in the repo yet, see "Housekeeping").
- Admin feature sheet `U1tHqH2WGGsoyA9v3H9UoX`: tab "Admin features" (172 rows now, see the note below) and tab "Seller → Admin data" (41 rows).
- Seller feature sheet `TVEWCmxzyNvjFy3z4LtqNQ` (163 rows).
- Design board `MFMeRZeTVKKbFZLzVAebgL`, page "Admin console": 25 prototypes in P0 / P1 / P2 sections. The `.dc.html` source files can't be opened from here (the docs connector refuses this artifact and frames load in a sandboxed iframe). So, as with the seller dashboard, looks come from the rendered frames in present mode, reopened and zoomed while each screen is built. Exact hex values, sizes and fonts come from section 3 of the prompt.
- Live policy pages: to read before Phase 1 code that touches privacy (deletion, exports, consent).

Sheet notes:
- The sheet had 171 feature rows (the prompt says 172). I added row **ACC-05 "Office IP limit in Caddy (before public launch)"** as you asked, status Not started, so it now has 172.
- **ACC-01** still says `admin.heyquicky.com`. The prompt says `harbor-v4x.heyquicky.com` and never a guessable name. I follow the prompt. Fix the sheet text when convenient (I can do it if you want).

---

## 1. What exists today (repo and VPS, checked 2026-12-02)

| Item | Finding |
|---|---|
| Repo | `AbdulMunemulTalha/heyQuicky`, default branch `main` |
| Stack | Node 22, Express 5, Mongoose 8 (strict schemas, numeric `_id` from `counters` via `db.insert`), React 19 + Vite 7, socket.io, web-push. No router library, no form library, no CSS framework: plain React + CSS files. Tests: `node --test` + `mongodb-memory-server-core`, about 330 tests in `test/` |
| Seller front end | `client/` (Vite root, `base: '/app/'`), built to `client/dist`, served by Express at `/app` |
| Server entry | `src/server.js` → `src/app.js` (`createApp`) |
| Background work | `setInterval` loops in `src/server.js` and some modules (callbacks, snooze, comments, store sync, reviews). No job queue |
| Live deploy | Docker project `/docker/quicky`: `quicky-app-1` (node:22-alpine, downloads the `main` tarball, `npm ci`, `npm run build`, runs) and `quicky-mongo-1`. `QUICKY_BRANCH: main` confirmed in the live compose file. The repo copy `deploy/hostinger/docker-compose.yml` still says `claude/bd-ecom-messaging-saas-73p1up`; I'll correct it to `main` in Phase 1a |
| MongoDB | 7.0.45, **standalone, not a replica set** (`NoReplicationEnabled`). No auth (URI `mongodb://mongo:27017/quicky`, private network only) |
| Web server | Shared Caddy `bwg-portal-caddy-1`, file `/opt/bwg-portal/Caddyfile`. `heyquicky.com { reverse_proxy quicky-app:3000 }`, `www` redirects. Upstream for the admin block: `quicky-app:3000` (confirmed) |
| Backups | `/root/quicky-backups/quicky-YYYYMMDD-HHMMSS.archive.gz` (last: today 15:59) |
| CI | None (`.github/` doesn't exist) |
| `.env` | `.env` git-ignored, `.env.example` committed. Correct already |
| Today's admin | `src/routes/admin.js` behind one shared `ADMIN_TOKEN` (HTTP Basic): announcements, feature requests, top-up approve/reject, plan requests, set plan; `/admin/leads.csv` in `src/app.js`. All on `heyquicky.com`, no screens |

---

## 2. How it runs (Option A, host routing)

### Folder layout
```
admin/
  server/
    index.js            mountAdmin(app, { db, config, notify }) : the one export
    hostGate.js         host check, 404s, noindex, robots.txt
    auth/               staff login, TOTP (RFC 6238 on node:crypto), sessions, rate limit
    permissions.js      role x permission matrix from the Staff & roles frame
    audit.js            insert-only writer for admin_actions
    routes/             one file per screen: home, shops, billing, aiCost, health, leads, ...
    services/           healthScore, margin, alerts engine, rollups, search
    jobs/               scheduler (concurrency 1, 2-6 AM window for heavy jobs)
    adapters/           whatsappAlert, slack, metaGraph, resend : each with a fake mode
  web/
    vite.config.js      root admin/web, base '/', outDir admin/web/dist
    index.html
    src/                main.jsx, App.jsx, shell/, screens/, ui/, admin.css (tokens scoped to .hq-admin)
src/
  platformModels.js     NEW shared models (connection_events, subscriptions, platform_payments,
                        admin_*, alerts, rollups ...), registered with one line in src/db.js
  telemetry.js          NEW fire-and-forget hook writers used by the seller code
  leadService.js        NEW per lead-capture-prompt.md
shared/                 small helpers both front ends need (phone normaliser, taka format), only if needed
```
The seller code imports nothing from `admin/` except one `mountAdmin(app, ...)` call. The admin web app imports nothing from `client/`.

### Host routing (in `mountAdmin`, installed first in `createApp`)
- `ADMIN_HOST` env (blank in `.env.example`). Host compared case-insensitively, port stripped. If `ADMIN_HOST` is blank, admin is off everywhere.
- Request to `ADMIN_HOST`: serves `admin/web/dist` (fallback to its `index.html`), `/admin-api/*`, `/robots.txt` (`Disallow: /`) and `/healthz`. Everything else 404. Every response gets `X-Robots-Tag: noindex, nofollow`.
- Any other host: `/admin-api/*` returns a plain 404 and the admin build is never served; then the seller app runs exactly as today.
- The existing `/admin/*` token routes are admin routes on `heyquicky.com`, which the prompt forbids. Phase 1a ports them to `/admin-api` and removes `src/routes/admin.js`, the `/admin/leads.csv` route and `ADMIN_TOKEN` (listed under seller-side changes).

### Sessions and secrets
- Cookie `hq_admin_sid`: host-only (no `Domain`), `Secure`, `HttpOnly`, `SameSite=Strict`, path `/`. Stored hashed in `admin_sessions`. Expires 12 h, or 30 min idle.
- Seller cookie ignored on the admin host; `hq_admin_sid` ignored on the seller host.
- New env: `ADMIN_HOST`, `ADMIN_SESSION_SECRET`, `ADMIN_TOTP_KEY` (encrypts TOTP secrets, AES-256-GCM), `ADMIN_JOBS_ENABLED`, `ADMIN_ALERT_WHATSAPP_*`, `ADMIN_ALERT_SLACK_WEBHOOK`, `ADMIN_BOOTSTRAP_EMAIL` (first Founder invite). Seller code never reads them.

### Error isolation
- Admin router has its own error handler: logs, returns JSON error, never throws to the process.
- Every admin query: `maxTimeMS` (default 5 s), pagination, indexes. Pages read rollups, not raw collections.
- Jobs: one in-process serial queue, concurrency 1. Heavy jobs (nightly rollups, cohorts, exports, deletions) only 2-6 AM Asia/Dhaka. `ADMIN_JOBS_ENABLED=false` stops all of them without a deploy.

### Build and deploy
- `package.json` `build`: seller build, then `vite build --config admin/web/vite.config.js`, joined with `&&` so a failed admin build fails the deploy loudly. Seller build unchanged. Expected extra time under 30 s; I'll measure and report it.
- `Dockerfile` (used by the root compose file) copies `admin/` too. The Hostinger compose needs no change (it runs `npm run build`).
- No new container, no new deploy file. Deploy order per phase: you merge the PR → `mongodump` to `/root/quicky-backups/` → `docker restart quicky-app-1` → check `https://heyquicky.com` and `https://harbor-v4x.heyquicky.com` → first time only, the Caddy entry below.

### Caddy entry (first deploy only; I give you the commands, you run them or OK me to)
```
cp /opt/bwg-portal/Caddyfile /opt/bwg-portal/Caddyfile.bak-$(date +%F)
cat >> /opt/bwg-portal/Caddyfile <<'EOF'

# HeyQuicky admin console
harbor-v4x.heyquicky.com {
	reverse_proxy quicky-app:3000
	header X-Robots-Tag "noindex, nofollow"
}
EOF
docker exec bwg-portal-caddy-1 caddy validate --config /etc/caddy/Caddyfile
docker exec bwg-portal-caddy-1 caddy reload --config /etc/caddy/Caddyfile
# Undo: copy the .bak file back, then the same reload.
```
(The Caddyfile path inside the container gets checked before use.) Office-IP limit: held until before the public launch (sheet row ACC-05).

### CI (GitHub Actions, tests only, no deploys)
`.github/workflows/test.yml` on pull requests: admin tests when `admin/**`, `src/platformModels.js`, `src/db.js`, `src/dashboard/models.js` or `src/dashboard/migrations.js` change; seller tests when anything outside `admin/` changes. Node 22, `npm ci`, `npm test` (MongoDB comes from mongodb-memory-server).

---

## 3. MongoDB: transactions and the append-only audit log

**Transactions.** MongoDB is standalone, so multi-document transactions don't work. Two options; **your call**:
- **A (recommended): single-node replica set.** Add `--replSet rs0` to the mongo command in `/docker/quicky/docker-compose.yml`, run `rs.initiate()` once, and add `?replicaSet=rs0` to `MONGODB_URI`. About a minute of MongoDB restart; data stays. Backup first. Only with your OK, at a quiet hour.
- **B: no transactions.** Lead merges, grants with ledger rows and refunds use ordered, idempotent writes with guard fields (a `pending` marker, then the ledger row, then clear the marker; a repair job finishes half-done ones). Safe but more code.
Phase 1a doesn't need it; Phase 1b (lead merges, grants) does. **Decided: A.** `db.transaction()` uses a transaction when the server is a replica set and runs the steps in order on a plain server (local dev); tests run on a one-node replica set.

**Append-only `admin_actions`.** MongoDB runs without auth today, so a separate MongoDB user with an insert + find role only takes effect once auth is on, and turning auth on means credentials for every connection. Proposal now: enforce in code (the model has Mongoose pre-hooks that throw on every update, replace and delete; `admin/server/audit.js` exposes only `record()` and `find()`; a test proves updates and deletes are rejected). Later, with your OK: enable MongoDB auth with an app user that has no update/remove on `admin_actions`.

---

## 4. Seller audit

### Already captured (reuse, add fields)
| Prompt name | What exists | Gap |
|---|---|---|
| `ai_replies` (DATA-01) | `ai_replies`: workspace, conversation, message, kind, model, input/output/cache_read/cache_write tokens, `cost` (taka charged incl. markup), `cost_usd`, `took_ms`, steps, sources, version | add provider, channel, brand, `cost_bdt` (raw `cost_usd × rate`), outcome, language, message_type, guardrail_hit/type; log failed/blocked attempts too |
| `credit_ledger` (DATA-04) | `credit_ledger` (`db.credit`): type top_up / ai_reply / refund / trial / adjust, amount, balance_after, method, ref, status | add reasons (grant, starter, expiry, correction), staff_id, note. Usage is one row per reply; admin groups per hour |
| `payments` (DATA-05a) | `payments` holds the **shop's customer** payments. HeyQuicky's own top-ups live in `credit_ledger` (`top_up`, pending → staff approval) | new **`platform_payments`** for HeyQuicky's own plan and top-up payments (`payments` is taken) |
| `subscriptions` (DATA-05b) | `workspaces.plan`, `plan_renews_at`, `settings.plan_period`, `settings.plan_request` | new `subscriptions` history collection |
| `leads` (DATA-10) | `leads` keyed by a random visitor id (`_id` String): name, business_name, email, phone, survey, workspace_id, converted_at | full lead capture not done (no blur saves, attribution, stages, history, consent, opt-out). Extend additively (keep `_id`, add `lead_keys`, stage, ...) |
| announcements (UX-04) | `announcements` + `RELEASES` in code; What's new and bar in the seller app | add audience, schedule, help-dot flag, views/clicks |
| feature requests (UX-05) | `feature_requests` with voters and status reviewing / planned / in_progress / done / not_now; seller "Your requests" | map to admin labels (New, Planned, Building, Shipped, Not now); no data change |
| seller audit log (TEAM-06) | `audit_log` (shop team actions) | stays separate from `admin_actions` |
| segments | `segments` = seller customer segments | admin lead segments go in **`admin_segments`** |
| tickets | `tickets` = the shop's own customer tickets | HeyQuicky support goes in **`support_tickets`** |
| teach / versions (TRN) | `taught_answers`, `ai_rules`, `ai_versions`, `selftest_runs`, `unanswered` | add `teach_events` writes |
| help / "Stuck? We'll call you" | `src/routes/dashboard/help.js` emails the team | also create `support_tickets` / `setup_requests` rows |
| token errors | `INVALID_TOKEN = 190` in `src/platforms/meta.js` | no `connection_events` yet |

### Missing (new collections, written by hooks)
`channel_messages` (DATA-02; or an aggregation view over `messages` if its fields suffice, decided in 1b), `connection_events`, `platform_payments`, `subscriptions`, `onboarding_events`, `feature_events`, `handoff_events`, `teach_events`, `lead_stage_events`, `lead_activities`, `lead_field_history`, plus the admin-only collections in section 6.

### Hook points (one call each, through `src/telemetry.js`, fire-and-forget, errors caught)
| Hook | File / function (exact line fixed when built) |
|---|---|
| AI reply fields | `src/ai/metering.js` (record), `src/ai/agent.js` (meter row) |
| Message in/out | `src/inbox.js` |
| Connection events | `src/platforms/meta.js` (Graph errors), `src/routes/webhooks.js` (receipt), `src/routes/connect.js` (connect ok / failed) |
| Credit, payments, plan changes | `src/dashboard/credit.js`, `src/routes/dashboard/plan.js`, `src/dashboard/gateway.js` |
| Onboarding steps | onboarding step endpoint in `src/routes/api.js` / `src/routes/dashboard/index.js` |
| Lead capture + stages | step 1 in `client/src/components/Onboarding.jsx`; `advance()` at signup (`src/auth.js` / `src/routes/api.js`), connect (`src/routes/connect.js`), go-live (`src/dashboard/aiMode.js`), first AI order (`src/dashboard/aiOrder.js`), payment (`src/dashboard/credit.js`); `syncContact()` in profile / settings save handlers |
| Handoff | `src/ai/agent.js` handoff path, inbox takeover route |
| Teach | `src/dashboard/training.js` |
| Feature events | one `track(featureId)` per key seller route (Phase 3, sampled) |
| Banners (announcements, flags, pause, suspend, impersonation) | `client/src/dashboard/SystemBanners.jsx` + server guard in the dashboard router |
| Plan cancel flow (SHP-17) | seller Plan screen + `src/routes/dashboard/plan.js` |
| Delete / export my data | `client/src/dashboard/screens/Profile.jsx` + one route |

### Frozen (do not modify, except the lead-capture change)
Landing: `public/index.html`, `public/bn.html`, `public/brand/`, favicons. Onboarding: `client/src/components/Onboarding.jsx`, `client/src/components/onboarding/*`, `client/src/components/ConnectFlow.jsx`, `client/src/components/Auth.jsx`, and their strings. The one allowed change: step 1 lead capture (blur saves, hidden lead key, privacy note).

### Seller-side changes (complete list, per phase)
- 1a: `src/app.js` (one `mountAdmin` call; remove `/admin/leads.csv` and the `adminRoutes` mount), delete `src/routes/admin.js`, `src/config.js` (drop `adminToken`), `.env.example`, `package.json` (build script), `Dockerfile`, `deploy/hostinger/docker-compose.yml` (branch → `main`), `src/db.js` (one line registering `platformModels`).
- 1b: `src/telemetry.js`, `src/leads.js` and `src/routes/leads.js` (new), the hook files above, onboarding step 1, profile/settings save handlers. The full list for lead capture is in `LEAD_CAPTURE_PLAN.md`.
- 1c: banners and server guards for pause / suspend / impersonation (`SystemBanners.jsx`, dashboard router guard, `src/auth.js` for the read-only impersonation session).
- 2: plan cancel flow, delete/export rows on Profile, help/setup ticket hooks.
- 3: `isFeatureEnabled()` checks, announcement audience/views, feature events.
After each phase: `git diff --stat main...admin-console` checked against this list.

---

## 5. Conflicts and gaps to flag now
1. **ACC-01 host name** (sheet says `admin.`, prompt says `harbor-v4x`). Following the prompt.
2. **Meta data-deletion callback**: the prompt (section 6.10, AB-05) says build it; the seller sheet INT-05 says "On hold". Proposal: build the `deletion_requests` queue and the seller "Delete my account" row, and keep the Meta callback on hold until you say so.
3. **Lead capture vs frozen onboarding**: onboarding changed today (UX-01). The step 1 change is the allowed exception, but another session may edit seller files in parallel. I'll keep the diff to the named lines and merge `main` in before each PR.
4. **Delete/export rows** (AB-05/06) and **Authority requests** list aren't in the designs; styled after existing rows and flagged.
5. **Charts**: plain React + CSS divs, no chart library.

---

## 6. Data model

New shared collections (`src/platformModels.js`, numeric ids via `db.insert` unless noted):
| Collection | Key fields | Indexes |
|---|---|---|
| `admin_users` | email, name, role, password_hash (scrypt, like sellers), totp_secret_enc, totp_enabled, status (invited/active/removed), invited_by, last_login_at | email unique |
| `admin_sessions` | `_id` = sha256(token), staff_id, ip, ua, last_seen_at, expires_at | TTL on expires_at |
| `admin_actions` | staff_id, action, shop_id, target_type, target_id, before, after, reason, ticket_ref, ip, user_agent, created_at | created_at; (staff_id, created_at); (shop_id, created_at); action |
| `admin_notes` | shop_id, staff_id, text, pinned | (shop_id, created_at) |
| `connection_events` | shop_id, brand_id, kind, external_id, status, error_code, error_message, token_type | (shop_id, kind, external_id, created_at); (status, created_at); (error_code, created_at) |
| `platform_payments` | shop_id, gateway, purpose, amount_bdt, status, trx_id, failure_reason, raw_callback (no card data) | created_at; (status, created_at); trx_id; shop_id |
| `subscriptions` | shop_id, old_plan, new_plan, mrr_change_bdt, reason, cancel_reason, cancel_note, outcome, staff_id | (shop_id, created_at); created_at |
| `onboarding_events` | shop_id, lead_id, step | (shop_id, step); lead_id; created_at |
| `feature_events` | shop_id, user_id, feature_id, properties | (feature_id, created_at); shop_id |
| `handoff_events` | shop_id, conversation_id, reason, from_actor, to_actor, back_to_ai_at, escalation | created_at; shop_id |
| `teach_events` | shop_id, ai_version, kind, detail, user_id, staff_id | created_at; shop_id |
| `lead_stage_events`, `lead_activities`, `lead_field_history` | as in lead-capture-prompt.md | (lead_id, at) |
| `alerts`, `alert_rules` | rule_id, target, status, owner, payload, timestamps, snoozed_until | unique partial (rule_id, target) while not resolved |
| `grant_approvals` | pending grants over the limit | status |
| `platform_settings` | version, effective_from, values, staff_id | effective_from |
| `health_scores` | shop_id, day, score, parts, main_reason | (day, score); (shop_id, day) unique |
| `shop_daily_stats`, `platform_hourly_stats`, `cohort_stats` | rollups written with `$merge` | by key |
| `deletion_requests`, `authority_requests` | Phase 1c | |
| `admin_segments`, `automations`, `automation_runs`, `meta_audience_syncs`, `saved_views`, `support_tickets`, `setup_requests`, `app_errors`, `fraud_disputes`, `export_requests`, `invoices` | Phase 2 | |
| `announcement_views`, `feature_flags`, `feature_flag_shops`, `ai_reviews` | Phase 3 | |

Added fields on existing collections (additive only): `ai_replies` (see audit), `credit_ledger` (staff_id, note, reasons), `leads` (lead_keys, stage, attribution, consent, owner, tags, ...), `workspaces` (status, status_reason, ai_paused, broadcasts_paused, suspended, churn_reason, staff_owner_id), `announcements` (audience, publish_at, help_dot).

Setup: idempotent scripts in the style of `src/dashboard/migrations.js` (which already runs named migrations on start), so collections and indexes are created when the app starts.

Rollups: hourly `shop_daily_stats` and `platform_hourly_stats`; hourly health score; nightly (2-6 AM) cohorts, NRR and the `health_scores` snapshot.

---

## 7. Routes, APIs and roles

Front-end routes (admin host): `/login`, `/`, `/alerts`, `/leads` (+ `/leads/segments`, `/leads/automations`, `/leads/report`), `/shops`, `/shops/:id/:tab?`, `/funnel`, `/billing/:tab?`, `/revenue`, `/ai-cost`, `/ai-quality`, `/health`, `/commerce`, `/adoption`, `/abuse`, `/support`, `/flags`, `/settings`, `/staff`, `/audit`. A small history-based router written in-app (the seller app has no router library either).

API (all under `/admin-api`, every route checks a permission):
| Area | Endpoints | Permission |
|---|---|---|
| Auth | `POST /auth/login`, `POST /auth/totp`, `POST /auth/totp/setup`, `POST /auth/logout`, `GET /auth/me`, `POST /auth/invite/accept` | public / self |
| Home | `GET /home?range=`, `GET /search?q=` | view dashboard |
| Shops | `GET /shops`, `GET /shops/:id`, `GET /shops/:id/{channels,billing,ai,orders,team,support,log}`, `POST /shops/:id/notes`, `POST /shops/:id/status`, `POST /shops/:id/pause`, `POST /shops/:id/impersonate`, `POST /shops/:id/channels/:cid/recheck`, `POST /shops/:id/channels/:cid/notify` | view / manage shops / impersonate |
| Billing | `GET /billing/{payments,failed,ledger,liability,grants,invoices,caps}`, `POST /billing/payments/:id/{mark-paid,refund,resend}`, `POST /shops/:id/grants`, `POST /grants/:id/approve`, `POST /shops/:id/plan`, top-up approve/reject (ported) | billing |
| AI | `GET /ai-cost`, `GET /ai-quality`, `POST /ai/fallback` | view / founder |
| Health | `GET /health`, `POST /health/notify-all` | view / support |
| Leads | `GET /leads`, `GET /leads/:id`, `POST /leads/:id/{assign,call,note,tag,lost,dnc,merge}`, `GET /leads.csv` | leads |
| Alerts | `GET /alerts`, `POST /alerts/:id/{handle,resolve,snooze}` | view / support |
| System | `GET/POST /staff`, `PATCH /staff/:id`, `GET /audit`, `GET /audit.csv`, `GET/POST /settings`, `GET/POST /announcements`, `GET/PATCH /requests` | founder / audit |

The exact 14 permissions and their Founder / Billing / Support / Analyst values get copied from the Staff & roles frame in 1a, with a test for every role × action.

---

## 8. Feature map (172 rows)

Phase: 1a, 1b, 1c = Phase 1 (P0); 2 = P1; 3 = P2.

| ID | Pri | Phase | Route | API | Collections | Job |
|---|---|---|---|---|---|---|
| HOME-01 | P0 | 1c | `/` | GET /home | `platform_payments` | hourly rollup |
| HOME-02 | P0 | 1c | `/` | GET /home | `subscriptions`, `ai_replies`, `channel_messages`, `credit_ledger` | hourly rollup |
| HOME-03 | P0 | 1c | `/` | GET /home | `workspaces` | - |
| HOME-04 | P0 | 1c | `/` | GET /home | `onboarding_events`, `leads`, `orders` | hourly rollup |
| HOME-05 | P0 | 1c | `/` | GET /home | `orders` | hourly rollup |
| HOME-06 | P0 | 1c | `/` | GET /home | `connection_events` | - |
| HOME-07 | P0 | 1c | `/` | GET /home | `health_scores` | hourly health |
| HOME-08 | P1 | 2 | top bar | GET /search | `workspaces`, `users`, `channels`, `orders`, `platform_payments`, `leads` | - |
| HOME-09 | P0 | 1c | `/` | GET /home | `lead_stage_events` | - |
| SHP-01 | P0 | 1c | `/shops` | GET /shops | `workspaces`, `shop_daily_stats`, `health_scores`, `connection_events` | - |
| SHP-02 | P1 | 2 | `/shops` | GET /shops, POST /views | `saved_views` | - |
| SHP-03 | P0 | 1c | `/shops/:id` | GET /shops/:id | `shop_daily_stats`, `users`, `admin_notes` | - |
| SHP-04 | P1 | 2 | `/shops/:id` | GET /shops/:id | `workspaces` (brands) | - |
| SHP-05 | P0 | 1c | `/shops/:id/team` | GET .../team | `users`, `sessions` | - |
| SHP-06 | P0 | 1c | `/shops/:id/channels` | GET .../channels | `channels`, `connection_events` | - |
| SHP-07 | P0 | 1c | `/shops/:id/billing` | GET .../billing | `credit_ledger`, `platform_payments`, `workspaces` | - |
| SHP-08 | P0 | 1c | `/shops/:id/ai` | GET .../ai | `ai_replies`, `ai_versions`, `unanswered` | - |
| SHP-09 | P1 | 2 | `/shops/:id/orders` | GET .../orders | `orders`, `courier_accounts` | - |
| SHP-10 | P1 | 2 | `/shops/:id` | GET /shops/:id | `workspaces.settings` | - |
| SHP-11 | P0 | 1c | `/shops/:id` | POST .../notes | `admin_notes`, `admin_actions` | - |
| SHP-12 | P0 | 1c | `/shops`, `/shops/:id` | GET /shops | `health_scores`, `platform_settings` | hourly + nightly snapshot |
| SHP-13 | P0 | 1c | `/shops?tab=at-risk` | GET /shops, POST .../owner | `health_scores`, `workspaces` | - |
| SHP-14 | P0 | 1c | `/shops/:id` | POST .../status | `workspaces`, `admin_actions` | daily churn check |
| SHP-15 | P1 | 2 | `/shops/:id/billing` | POST .../churn | `workspaces`, `subscriptions` | - |
| SHP-16 | P1 | 2 | `/shops?tab=ai-off`, `/shops/:id/ai` | GET /shops | `workspaces`, `channels` | hourly |
| SHP-17 | P1 | 2 | seller Plan + `/shops/:id/billing` | seller cancel route | `subscriptions`, `support_tickets` | - |
| BC-01 | P0 | 1c | `/billing/payments` | GET /billing/payments | `platform_payments` | - |
| BC-02 | P0 | 1c | `/billing/failed` | GET /billing/failed, POST mark-paid / resend | `platform_payments`, `credit_ledger` | - |
| BC-03 | P0 | 1c | `/billing/ledger` | GET /billing/ledger | `credit_ledger` | - |
| BC-04 | P0 | 1c | `/billing/liability` | GET /billing/liability | `workspaces`, `credit_ledger` | - |
| BC-05 | P0 | 1c | `/billing/payments` | POST .../refund | `platform_payments`, `credit_ledger`, `admin_actions` | - |
| BC-06 | P0 | 1c | `/shops/:id` popup, `/billing/grants` | POST /shops/:id/grants, POST /grants/:id/approve | `credit_ledger`, `grant_approvals`, `admin_actions` | - |
| BC-07 | P0 | 1c | `/shops/:id/billing` | POST /shops/:id/plan | `subscriptions`, `workspaces`, `admin_actions` | - |
| BC-08 | P1 | 2 | `/billing/invoices` | GET/POST invoices | `invoices` | invoice email |
| BC-09 | P1 | 2 | `/billing/caps` | GET /billing/caps | cap events | - |
| BC-10 | P0 | 1c | `/billing` | GET /billing | `credit_ledger`, `cohort_stats` | nightly |
| AIC-01 | P0 | 1b | `/ai-cost` (raw log, Founder) | GET /ai-cost/log | `ai_replies` | - |
| AIC-02 | P0 | 1c | `/ai-cost` | GET /ai-cost | `ai_replies` | hourly rollup |
| AIC-03 | P0 | 1c | `/ai-cost`, `/shops/:id/ai` | GET /ai-cost | `shop_daily_stats` | hourly rollup |
| AIC-04 | P0 | 1c | `/ai-cost` | GET /ai-cost | `shop_daily_stats` | - |
| AIC-05 | P0 | 1c | `/ai-cost` | GET /ai-cost | `ai_replies` | hourly rollup |
| AIC-06 | P0 | 1c | `/ai-cost` | GET /ai-cost | `channel_messages`, `platform_settings` | hourly rollup |
| AIC-07 | P1 | 2 | `/ai-cost` | GET /ai-cost | `ai_replies` (saved), `messages` (spam) | - |
| AIC-08 | P1 | 2 | `/ai-cost` | GET /ai-cost | `ai_replies`, `orders` | nightly |
| AIC-09 | P1 | 2 | `/ai-cost` | GET /ai-cost | `ai_replies` | - |
| AIQ-01 | P1 | 2 | `/ai-quality` | GET /ai-quality | `handoff_events`, `conversations` | hourly |
| AIQ-02 | P1 | 2 | `/ai-quality` | GET /ai-quality | `handoff_events` | - |
| AIQ-03 | P1 | 2 | `/ai-quality` | GET /ai-quality | `handoff_events` | - |
| AIQ-04 | P1 | 2 | `/ai-quality` | GET /ai-quality | `teach_events` | - |
| AIQ-05 | P1 | 2 | `/ai-quality` | GET /ai-quality, POST template | `unanswered` (grouped, anonymised) | nightly grouping |
| AIQ-06 | P1 | 2 | `/ai-quality` | GET /ai-quality | `ai_replies` | - |
| AIQ-07 | P2 | 3 | `/ai-quality` | GET /ai-quality | `selftest_runs` | - |
| AIQ-08 | P2 | 3 | `/ai-quality` | GET /ai-quality | `ai_replies` | - |
| AIQ-09 | P0 | 1c | `/ai-quality` (P0 card) | GET /ai-quality/provider | `ai_replies` | every minute |
| AIQ-10 | P1 | 2 | `/ai-quality` | GET /ai-quality/queues | in-process queues | - |
| AIQ-11 | P1 | 2 | `/ai-quality`, `/settings` | POST /ai/fallback | `platform_settings`, `admin_actions` | every minute |
| AIQ-12 | P1 | 2 | `/ai-quality` | GET /conversations/:id (reason required) | `ai_replies`, `messages`, `admin_actions` | - |
| AIQ-13 | P2 | 3 | `/ai-quality` | GET/POST review | `ai_reviews` | weekly Monday |
| CH-01 | P0 | 1c | `/health` | GET /health | `connection_events` | - |
| CH-02 | P0 | 1c | `/health` | GET /health | `connection_events` | token check every 30 min |
| CH-03 | P0 | 1c | `/health` | GET /health | `connection_events` | with CH-02 |
| CH-04 | P0 | 1c | `/health` | GET /health | `connection_events` | WhatsApp webhook + check |
| CH-05 | P1 | 2 | `/health`, `/abuse` | webhook | `connection_events` | - |
| CH-06 | P0 | 1c | `/health` | GET /health | `platform_hourly_stats` | every minute |
| CH-07 | P1 | 2 | `/health` | GET /health/meta-app | Graph API, `platform_settings` | daily |
| CH-08 | P1 | 2 | `/health` | GET /health | `connection_events`, `consignments` | hourly |
| CH-09 | P0 | 1c | `/health` | GET /health | `platform_payments`, `payments` | - |
| CH-10 | P2 | 3 | `/health` | GET /health | store sync, CAPI, webhook delivery records | - |
| CH-11 | P0 | 1c | `/health`, `/shops/:id/channels` | POST .../notify, POST /health/notify-all | `notifications`, `admin_actions` | - |
| CH-12 | P1 | 2 | `/health` | GET /health | `connection_events` | every minute |
| FN-01 | P1 | 2 | `/funnel` | GET /funnel | `onboarding_events`, `cohort_stats` | nightly |
| FN-02 | P1 | 2 | `/funnel` | GET /funnel | `onboarding_events` | nightly |
| FN-03 | P1 | 2 | `/funnel` | GET /funnel, POST offer-help | `onboarding_events`, `setup_requests` | hourly |
| FN-04 | P2 | 3 | `/funnel` | GET /funnel | `leads`, signup survey | - |
| FN-05 | P2 | 3 | `/funnel` | GET /funnel | demo events | - |
| LD-01 | P0 | 1b | onboarding step 1 | POST /api/leads/capture | `leads`, `lead_activities`, `lead_field_history` | - |
| LD-02 | P0 | 1b | `/leads` | leadService.advance | `leads`, `lead_stage_events` | - |
| LD-03 | P0 | 1c | `/leads` | GET /leads | `leads` | - |
| LD-04 | P0 | 1c | `/leads` | GET /leads/:id | `lead_stage_events` | - |
| LD-05 | P0 | 1c | `/leads` | GET /leads | `leads`, `onboarding_events` | - |
| LD-06 | P0 | 1b+1c | `/leads` | GET /leads/:id | `lead_activities` | - |
| LD-07 | P0 | 1b+1c | `/leads` | GET /leads/:id | `lead_activities`, `platform_payments` | every 5 min |
| LD-08 | P0 | 1b+1c | `/leads` | GET /leads/:id | `leads` | - |
| LD-09 | P0 | 1b+1c | `/leads`, `/shops/:id` | GET /leads/:id | `leads` | - |
| LD-10 | P0 | 1b+1c | `/leads` | POST /leads/:id/dnc, POST /api/leads/opt-out | `leads`, `lead_activities` | - |
| LD-11 | P1 | 2 | `/leads` | GET /leads/:id | `leads` | - |
| LD-12 | P1 | 2 | `/leads` | POST /leads/:id/merge | `leads` + events | - |
| LD-13 | P1 | 2 | `/leads` | POST assign / call | `lead_activities` | - |
| LD-14 | P1 | 2 | `/leads` | POST note / tag | `lead_activities` | - |
| LD-15 | P1 | 2 | `/leads/segments` | CRUD /segments | `admin_segments` | - |
| LD-16 | P1 | 2 | `/leads/segments` | GET /segments/:id.csv, POST sync | `meta_audience_syncs` | daily sync |
| LD-17 | P1 | 2 | `/leads/automations` | CRUD /automations | `automations`, `automation_runs` | every minute |
| LD-18 | P1 | 2 | `/leads/report` | GET /leads/report | `lead_stage_events`, `lead_activities` | nightly |
| LD-19 | P2 | 3 | `/leads?stage=churned` | GET /leads | `leads`, `subscriptions` | - |
| LD-20 | P2 | 3 | `/leads/automations` | settings | `platform_settings` | on event |
| LD-21 | P2 | 3 | `/leads` | POST /leads/:id/lost | `leads`, `lead_activities` | - |
| CM-01 | P1 | 2 | `/commerce` | GET /commerce | `shop_daily_stats` | hourly |
| CM-02 | P1 | 2 | `/commerce` | GET /commerce | `orders` | hourly |
| CM-03 | P1 | 2 | `/commerce` | GET /commerce | `orders` | hourly |
| CM-04 | P2 | 3 | `/commerce` | GET /commerce | `orders` | nightly |
| CM-05 | P1 | 2 | `/commerce` | GET /commerce | `payouts`, `consignments` | nightly |
| CM-06 | P1 | 2 | `/commerce` | GET /commerce | `orders`, `returns` | nightly |
| CM-07 | P2 | 3 | `/commerce` | GET /commerce | order risk checks | nightly |
| CM-08 | P1 | 2 | `/commerce`, `/` | GET /commerce | `shop_daily_stats` | - |
| CM-09 | P1 | 2 | `/commerce` | GET /commerce | `channel_messages` | hourly |
| CM-10 | P1 | 2 | `/commerce` | GET /commerce | `messages`, `conversations` | nightly |
| CM-11 | P2 | 3 | `/commerce` | GET /commerce | `comments` | nightly |
| CM-12 | P1 | 2 | `/commerce` | GET /commerce | `broadcasts` | nightly |
| CM-13 | P2 | 3 | `/commerce` | GET /commerce | `followups`, `orders` | nightly |
| RV-01 | P1 | 2 | `/revenue` | GET /revenue | `subscriptions` | nightly |
| RV-02 | P1 | 2 | `/revenue` | GET /revenue | `subscriptions`, `workspaces` | nightly |
| RV-03 | P1 | 2 | `/revenue` | GET /revenue | `cohort_stats` | nightly |
| RV-04 | P1 | 2 | `/revenue` | GET /revenue | `platform_payments` | nightly |
| RV-05 | P1 | 2 | `/revenue` | GET /revenue | `platform_payments`, `credit_ledger` | nightly |
| RV-06 | P1 | 2 | `/revenue` | GET /revenue.csv | `platform_payments`, `admin_actions` | - |
| AB-01 | P1 | 2 | `/abuse` | GET /abuse | `broadcasts`, `channel_messages` | hourly |
| AB-02 | P1 | 2 | `/abuse` | GET /abuse | `connection_events` | - |
| AB-03 | P1 | 2 | `/abuse` | GET /abuse, POST suspend | `workspaces`, `users`, `platform_payments` | nightly |
| AB-04 | P2 | 3 | `/abuse` | GET /abuse | `products`, `posts` | nightly |
| AB-05 | P0 | 1c | `/abuse` | GET /deletions, POST run | `deletion_requests`, `admin_actions` | deletion run (2-6 AM) |
| AB-06 | P1 | 2 | `/abuse` | GET /exports | `export_requests` | export build |
| AB-07 | P1 | 2 | `/abuse` | GET /access-log | `admin_actions` | - |
| AB-08 | P2 | 3 | `/settings` | POST /settings | `platform_settings` | nightly retention |
| AB-09 | P1 | 2 | `/abuse` | GET/POST disputes | `fraud_disputes`, `admin_actions` | - |
| SUP-01 | P1 | 2 | `/support` | GET/POST /tickets | `support_tickets` | - |
| SUP-02 | P2 | 3 | `/support` | GET /support/gaps | help bot gaps | weekly |
| SUP-03 | P1 | 2 | `/shops/:id/support` | GET .../support | `support_tickets` | - |
| SUP-04 | P1 | 2 | `/support` | GET/POST /setup-requests | `setup_requests` | - |
| SUP-05 | P1 | 2 | `/support` | GET /app-errors | `app_errors` | - |
| FA-01 | P2 | 3 | `/adoption` | GET /adoption | `feature_events` | nightly |
| FA-02 | P2 | 3 | `/adoption` | GET /adoption | `feature_events` | nightly |
| FA-03 | P2 | 3 | `/adoption` | GET /adoption | `workspaces.settings` | nightly |
| FA-04 | P2 | 1a* | `/adoption` | GET/PATCH /requests | `feature_requests` | - |
| AC-01 | P0 | 1c | `/shops/:id` popup | POST /shops/:id/impersonate | `admin_sessions`, `sessions`, `admin_actions`, `notifications` | session expiry |
| AC-02 | P0 | 1c | `/shops/:id` | POST .../pause, .../status | `workspaces`, `admin_actions` | end-time job |
| AC-03 | P2 | 3 | `/flags`, `/shops/:id` | CRUD /flags | `feature_flags`, `feature_flag_shops` | - |
| AC-04 | P1 | 2 | `/shops/:id/channels` | POST .../recheck | `connection_events` | - |
| AC-05 | P1 | 2 | `/shops/:id/ai` | POST .../ai/rollback | `ai_versions`, `admin_actions` | - |
| AC-06 | P2 | 1a* | `/flags` | GET/POST /announcements | `announcements`, `announcement_views` | publish job |
| ST-01 | P1 | 2 | `/settings` | POST /settings | `platform_settings` | - |
| ST-02 | P1 | 2 | `/settings` | POST /settings | `platform_settings` | - |
| ST-03 | P1 | 2 | `/settings` | POST /settings | `platform_settings` | - |
| ST-04 | P2 | 3 | `/settings` | POST /settings | `platform_settings`, `alert_rules` | - |
| ST-05 | P2 | 3 | `/settings` | POST /settings/templates | `platform_settings` | - |
| AL-01 | P0 | 1c | `/alerts` + team channel | - | `alerts` | every minute |
| AL-02 | P0 | 1c | `/alerts` + team channel | - | `alerts`, `ai_replies` | every minute |
| AL-03 | P0 | 1c | `/alerts` + team channel | - | `alerts`, `connection_events` | every minute |
| AL-04 | P1 | 2 | `/alerts` | - | `alerts` | every minute |
| AL-05 | P1 | 2 | `/alerts` | - | `alerts` | 9 AM digest |
| AL-06 | P1 | 2 | `/alerts` | - | `alerts` | every minute |
| AL-07 | P0 | 1c | `/alerts` + team channel | - | `alerts`, `platform_payments` | every minute |
| AL-08 | P0 | 1c | `/alerts` + team channel | POST /alerts/:id/cancel-pause | `alerts`, `broadcasts` | every minute + 10-min auto-pause |
| AL-09 | P1 | 2 | `/alerts` | - | `alerts` | on webhook |
| AL-10 | P1 | 2 | `/alerts` | - | `alerts` | 9 AM digest |
| AL-11 | P1 | 2 | `/alerts` | - | `alerts` | every minute |
| AL-12 | P0 | 1c | team channel | - | rollups | daily 9:00 Dhaka |
| AL-13 | P1 | 1c* | `/alerts` | GET/POST /alerts | `alerts` | - |
| ACC-01 | P0 | 1a | all | host gate | - | - |
| ACC-02 | P0 | 1a | `/login` | /auth/* | `admin_users`, `admin_sessions`, `admin_actions` | - |
| ACC-03 | P0 | 1a | `/staff` | /staff | `admin_users` | - |
| ACC-04 | P0 | 1a | `/audit` | GET /audit, /audit.csv | `admin_actions` | - |
| ACC-05 | P0 | before launch | Caddy | - | - | - |
| DATA-01 | P0 | 1b | - | - | `ai_replies` | - |
| DATA-02 | P0 | 1b | - | - | `channel_messages` (or view over `messages`) | - |
| DATA-03 | P0 | 1b | - | - | `connection_events` | - |
| DATA-04 | P0 | 1b | - | - | `credit_ledger` | - |
| DATA-05 | P0 | 1b | - | - | `platform_payments`, `subscriptions` | - |
| DATA-06 | P0 | 1b | - | - | `onboarding_events` | - |
| DATA-07 | P1 | 3 | - | - | `feature_events` | - |
| DATA-08 | P0 | 1b | - | - | `handoff_events`, `teach_events` | - |
| DATA-09 | P0 | 1a | - | - | `admin_actions` | - |
| DATA-10 | P0 | 1b | - | - | `leads`, `lead_stage_events`, `lead_activities`, `lead_field_history` | - |

`*` = pulled earlier than its priority: announcements and feature requests replace today's `ADMIN_TOKEN` endpoints, and the P0 alerts need an inbox to show in (AL-13). Only the minimum is pulled forward; the rest stays in its phase.

---

## 9. Background jobs (`admin/server/jobs`, all off with `ADMIN_JOBS_ENABLED=false`)
| Job | When |
|---|---|
| Alert rules + dedupe (AL-01/02/03/07/08 in Phase 1, the rest in 2) | every minute |
| AI provider health (AIQ-09) | every minute |
| Token checks (CH-02/03/04) | every 30 min, staggered |
| Hourly rollups + health score | hourly at :05 |
| Abandoned payments (LD-07) | every 5 min |
| Daily summary (AL-12), digests (AL-05, AL-10) | 9:00 Asia/Dhaka |
| Cohorts, NRR, `health_scores` snapshot, churn status check | nightly 2:00-6:00 Asia/Dhaka |
| Deletion runs, exports | queued, 2:00-6:00 Asia/Dhaka |
| Automations, Meta audience sync, invoice emails | Phase 2 |

---

## 10. Phases

Phase 1 split into three pull requests, so each can go live safely on its own:

- **Phase 1a: console foundation (deployable on its own).** Host gate on `ADMIN_HOST`, robots/noindex, staff accounts, email + password + TOTP login with QR setup, sessions, rate limit, roles and permission matrix, append-only audit log, sidebar and top bar shell, Staff & roles, Admin audit log. Plus the parts that replace today's token endpoints, in their final design: top-up approvals and plan requests (Billing › Failed & pending, Shop detail › Billing), announcements, feature requests, leads CSV. Then remove `ADMIN_TOKEN` and the old routes. First deploy + Caddy entry here. Your Founder account comes from a one-time invite link shown in the server log; you set the password and 2FA yourself.
- **Phase 1b: data foundation + seller hooks + lead capture.** DATA-01 to DATA-06, DATA-08, DATA-10, LD-01, LD-02 stage moves. Behind a `TELEMETRY_ENABLED` flag.
- **Phase 1c: the P0 screens.** Home, Shops, Shop detail (overview, channels, billing, AI, team, notes, view as shop, grant credit, pause/suspend), Billing & credits P0 tabs, AI cost & margin P0 parts, AIQ-09, Connection health P0 parts, P0 alerts + basic alerts inbox, Leads stage tabs, list and detail P0 parts, data deletion queue (AB-05). Seller banners for pause, suspend and impersonation.
- **Phase 2: every P1 feature** (phase 2 rows in section 8).
- **Phase 3: every P2 feature** (phase 3 rows).

Within a phase: one screen end to end (UI + API + data + permissions + tests), then compare with its frame at 1440 and 390 px, update `ADMIN_FEATURE_STATUS.md` and the sheet's Status column.

---

## 11. Decisions I need from you
1. **OK to start Phase 1a** as described (and the 1a / 1b / 1c split).
2. **Transactions:** A (single-node replica set, recommended) or B (no transactions). Needed before 1b.
3. **Audit log:** OK to enforce append-only in code now and turn on MongoDB auth later?
4. **Your Founder login email.**
5. **TOTP QR code:** OK to add the small `qrcode` npm package (draws the setup QR as SVG on the server, no network)? Otherwise staff type the setup key by hand.
6. **Meta data-deletion callback** (prompt says build, seller sheet INT-05 says on hold): keep on hold?
7. **Alert channel** for AL-01/02/03/07/08/12: a WhatsApp group (provider and number) and/or a Slack webhook. Until then alerts show only in the console. You add the secrets to `.env` yourself.
8. **Placeholders** (later is fine): plan prices and credit price per reply type, top-up packs, AI models (main / small / fallback), SMS provider, Meta ad account (Phase 2), credit-grant approval limit (default ৳1,000; off while you're solo?), data retention periods if different from the privacy policy.

## Housekeeping (proposed, not done)
- Put `admin-console-build-prompt.md` and `lead-capture-prompt.md` in `claude-code/` in the repo, as the start-here file suggests, so later sessions can read them.
- Correct `deploy/hostinger/docker-compose.yml` to `QUICKY_BRANCH: main` (matches the live server).
