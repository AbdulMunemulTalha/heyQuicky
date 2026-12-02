# Admin console feature status

Updated after each screen. **Done** = built, wired to real data, permission-checked on the server, logged and tested. **Partial** = what's missing is listed. The full plan is in `ADMIN_PLAN.md`; the feature list is the "Admin features" tab of the admin sheet.

The console runs inside the main server but answers only on `ADMIN_HOST` (`harbor-v4x.heyquicky.com` in production). Code: `admin/server/` (API under `/admin-api`) and `admin/web/` (React app, its own Vite build).

Phase 1a progress: host gate, staff accounts with 2-step login, roles, append-only audit log, shell, Staff & roles, Admin audit log, and the screens that replace the old `ADMIN_TOKEN` endpoints.

Phase 1b progress: the data foundation the admin screens read (no new screens). Seller-side hooks are one call each, never block or break the seller action, and switch off with `TELEMETRY_ENABLED=false`. Money changes run in MongoDB transactions.

| ID | Status | Where |
|---|---|---|
| ACC-01 | Done. Answers only on `ADMIN_HOST`; every other host gets a plain 404 for `/admin-api` and never the admin page. Seller routes are 404 on the admin host. `X-Robots-Tag: noindex`, `robots.txt` disallows everything, no link from seller code (tested) | all |
| ACC-02 | Done. Email + password (scrypt, 12 characters or more), then a 6-digit authenticator code (TOTP, each code works once). First login sets up 2-step with a QR code. Sessions are a host-only HttpOnly SameSite=Strict cookie, 12 hours at most, ended by 30 minutes idle. 10 tries per 15 minutes per IP and per email. Invites by email link (once, 7 days); reset signs the person out and sends a new link. The first Founder comes from a one-time invite printed in the server log (`ADMIN_BOOTSTRAP_EMAIL`) | /login, /invite, /staff |
| ACC-03 | Done. The 14 × 4 matrix from the frame is enforced on every API route (`need()`), and the menu and buttons follow it. Tested for every role on every route | /staff |
| ACC-04 | Done. Every staff action, login, failed login and export is written to `admin_actions`, which refuses update, replace and delete at the model and the driver level (tested). Filters, paging, CSV export (Founder), IPs masked | /audit |
| ACC-05 | Not started. Office-IP limit in Caddy, held until before public launch | Caddy |
| BC-02 | Partial. Billing › Failed & pending lists bKash / Nagad top-ups waiting for a TrxID check, with Mark as paid and Reject (Billing and Founder), both logged and the shop notified. The KPI tiles and the other Billing tabs come in Phase 1c | /billing |
| BC-07 | Partial. Billing › Plan requests lists what shops asked for on their Plan page; Set plan (Billing and Founder) changes the plan, tells the shop and logs before/after. Shop detail › Billing comes with Shop detail in Phase 1b | /billing |
| AC-06 | Partial. Announcements: publish in English and Bangla with an optional top bar, list, remove (Founder), logged. Audience, scheduling, the Help-dot option and seen / click stats come in Phase 3 | /flags |
| FA-04 | Partial. Feature requests from sellers, most wanted first, with status changes (Founder); shops that asked are told. Merging two requests works in the API, its button comes in Phase 3. The rest of Feature adoption comes in Phase 3 | /flags |
| DATA-01 | Done. Every AI attempt gets an `ai_replies` row with outcome (sent / handed_off / drafted / failed / blocked), provider, channel, shop, `cost_bdt`, credit charged, language (bn / banglish / en), message type and guardrail; failed and credit-blocked attempts too | data |
| DATA-02 | Done. Messages carry shop, channel and sender (customer / ai / human / automation / saved_reply); the `channel_messages` view reads them without message text. Migration 005 tags old messages | data |
| DATA-03 | Done. `connection_events`: connected, reconnected, connect_failed, token_error, per Page / Instagram / WhatsApp number | data |
| DATA-04 | Done. Every credit row has a reason (starter, grant, reply_usage, topup, refund, expiry, correction), staff, note and reference; top-ups, grants and reply charges are transactional | data |
| DATA-05 | Done. `platform_payments` for HeyQuicky's own top-ups (pending, paid, rejected with reason; migration 006 fills old ones) and a `subscriptions` row for every plan change | data |
| DATA-06 | Done. `onboarding_events`: each step once per shop, plus signed_up, page_connected and went_live | data |
| DATA-08 | Done. `handoff_events` (AI to team, take over, back to AI) and `teach_events` (teach, rule, publish, rollback, self-test) | data |
| DATA-10 | Done. Leads keep every browser key, stage, attribution, consent, opt-out and field history; `lead_stage_events`, `lead_activities`, `lead_field_history`. Migration 007 gives old leads a stage and merges same-phone / same-email ones | data |
| LD-01 | Done. Onboarding step 1 saves each field on blur to `POST /api/leads/capture` (always 204, 2 KB, 30 a minute); typo fixes update the same lead, out-of-order saves are ignored, collisions merge. Privacy note with opt-out link; `POST /api/leads/opt-out`. Details and what isn't hooked yet: `LEAD_CAPTURE_PLAN.md` | onboarding step 1 |
| LD-02 | Done (stage moves). captured, signed_up, page_connected, onboarding_complete, first_ai_order, paid, repeat_paid, forward only; churned / lost from any stage. The Leads screen comes in Phase 1c | data |
| LD (export) | Partial. Leads › Export CSV (Founder, logged) replaces the old `/admin/leads.csv`. The Leads screen comes in Phase 1c | /leads |

Not in the frames, added and flagged in the PR: a Reject button for top-ups, the Plan requests tab, and the invite / 2-step setup pages.
