# Admin console feature status

Updated after each screen. **Done** = built, wired to real data, permission-checked on the server, logged and tested. **Partial** = what's missing is listed. The full plan is in `ADMIN_PLAN.md`; the feature list is the "Admin features" tab of the admin sheet.

The console runs inside the main server but answers only on `ADMIN_HOST` (`harbor-v4x.heyquicky.com` in production). Code: `admin/server/` (API under `/admin-api`) and `admin/web/` (React app, its own Vite build).

Phase 1a progress: host gate, staff accounts with 2-step login, roles, append-only audit log, shell, Staff & roles, Admin audit log, and the screens that replace the old `ADMIN_TOKEN` endpoints.

Phase 2 plan: every P1 feature, in 9 pieces, one PR at the end. 1 search and shop extras, 2 billing and AI cost extras, 3 AI quality, 4 connection health and alerts, 5 activation funnel and lead tools, 6 commerce and messaging, 7 revenue, 8 abuse and compliance, 9 support and platform settings (with SHP-17, which needs the seller cancel flow and support tickets).

Phase 2 progress: piece 1 done (global search, saved views, staff owner, brands, Orders tab, modules, churn reason, AI off or practice, token re-check, AI rollback).

Phase 1c progress: the P0 screens. Home, Shops and Shop detail, Billing & credits P0 tabs, AI cost & margin P0 parts, the AI provider card, Connection health P0 parts, P0 alerts with an inbox, Leads, the data deletion queue and View as shop. Screens read live data (no hourly rollups yet); that's fine at today's size and noted where it matters.

Phase 1b progress: the data foundation the admin screens read (no new screens). Seller-side hooks are one call each, never block or break the seller action, and switch off with `TELEMETRY_ENABLED=false`. Money changes run in MongoDB transactions.

| ID | Status | Where |
|---|---|---|
| ACC-01 | Done. Answers only on `ADMIN_HOST`; every other host gets a plain 404 for `/admin-api` and never the admin page. Seller routes are 404 on the admin host. `X-Robots-Tag: noindex`, `robots.txt` disallows everything, no link from seller code (tested) | all |
| ACC-02 | Done. Email + password (scrypt, 12 characters or more), then a 6-digit authenticator code (TOTP, each code works once). First login sets up 2-step with a QR code. Sessions are a host-only HttpOnly SameSite=Strict cookie, 12 hours at most, ended by 30 minutes idle. 10 tries per 15 minutes per IP and per email. Invites by email link (once, 7 days); reset signs the person out and sends a new link. The first Founder comes from a one-time invite printed in the server log (`ADMIN_BOOTSTRAP_EMAIL`) | /login, /invite, /staff |
| ACC-03 | Done. The 14 × 4 matrix from the frame is enforced on every API route (`need()`), and the menu and buttons follow it. Tested for every role on every route | /staff |
| ACC-04 | Done. Every staff action, login, failed login and export is written to `admin_actions`, which refuses update, replace and delete at the model and the driver level (tested). Filters, paging, CSV export (Founder), IPs masked | /audit |
| ACC-05 | Not started. Office-IP limit in Caddy, held until before public launch | Caddy |
| BC-02 | Done. Billing › Failed & pending: bKash / Nagad top-ups waiting for a TrxID check (Mark as paid, Reject; Billing and Founder; logged, shop told) and gateway payments that failed in the last 7 days | /billing |
| BC-07 | Done. Billing › Plan requests and Set plan (Billing and Founder): tells the shop and logs before/after; Shop detail › Billing shows the plan and its history | /billing, /shops/:id |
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
| LD-02 | Done. captured, signed_up, page_connected, onboarding_complete, first_ai_order, paid, repeat_paid, forward only; churned / lost from any stage | data, /leads |
| LD (export) | Done. Leads › Export CSV (Founder, logged) replaces the old `/admin/leads.csv` | /leads |

| HOME-01 to HOME-06, HOME-09 | Done. Cash (by gateway, vs the period before), MRR (needs `PLAN_PRICES`), AI + Meta cost with margin and cache hit, shops, activation, GMV for today / 7 / 30 days; broken, at-risk and failed top-up banners; needs attention; connection summary; at-risk shops; AI economics; leads by stage; 14 days of cash vs cost; live activity | / |
| HOME-07, SHP-12 | Done. Health score 0 to 100 with its reasons (connections, orders trend, credit runway, team activity, AI quality, gaps fixed), worked out live when the page opens | /, /shops, /shops/:id |
| SHP-01 | Done. Tabs with counts (all, active, trial, at risk, losing money, AI off, churned), search, filters, health bars, channel badges, paging | /shops |
| SHP-03, SHP-05 to SHP-08 | Done. Shop detail: KPI tiles, health, brands, owner, and the Channels, Billing, AI, Team and Admin log tabs. Orders and Support tabs come later | /shops/:id |
| SHP-11 | Done. Staff-only notes, pinned first, logged | /shops/:id |
| SHP-13 | Done. At-risk tab: weakest reason and a staff owner picker on each row (logged); filter the directory by staff owner. Logging calls comes with Support (piece 9) | /shops |
| SHP-14, AC-02 | Done. Pause AI and / or broadcasts (Founder, Support) for a time or until resumed, Suspend / Make active (Founder), each with a reason; the seller sees a banner and the server blocks the AI and broadcasts; logged before/after | /shops/:id, seller banner |
| BC-01, BC-03, BC-04, BC-10 | Done. Month picker, KPI tiles, Payments with CSV, Credit ledger, Credit liability by age | /billing |
| BC-05 | Done. Refund a payment (Founder, Billing) with a reason: unused top-up credit comes off and it's logged. The money itself goes back through the gateway panel by hand | /billing |
| BC-06 | Done. Grant or remove credit from Shop detail; grants over the staff member's limit wait for a second person (never the one who asked); Refunds & grants history | /shops/:id, /billing |
| AIC-02 to AIC-06 | Done. Tiles, cost per reply by message type, 14-day cache hit rate, margin by shop with a reason, AI cost per order won, traffic by model, WhatsApp Meta fees by category | /ai-cost |
| AIQ-09 | Done. AI provider card for the last hour: status, error rate, timeouts, p50 / p95 reply time, per provider, latest errors. Queue depth isn't measured; the fallback switch (AIQ-11) is shown off until Phase 2 | /ai-quality |
| CH-01 to CH-04, CH-06, CH-09 | Done. Tiles for Facebook, Instagram, WhatsApp, couriers, payment gateways and store sync / webhooks with the most common error code; problems table (shop, brand, connection, since, error, token type) by group, broken first; outage banner at 5 shops in an hour; Meta webhook card from incoming messages; Graph API version; store sync errors. Webhook signature failures, delivery delay, app review and token expiry aren't measured yet and say so | /health |
| CH-11 | Done. Notify shop (Founder, Support) from Connection health or Shop detail › Channels, and Ask all to reconnect: an in-app notice to the owner, once a day per shop, logged | /health, /shops/:id |
| AL-01, AL-02, AL-03, AL-07, AL-08, AL-12 | Done. Checked every minute: webhook quiet 5 min while busy, AI errors 5% in 10 min, 5 shops broken in an hour, 3 failed callbacks in a row per gateway, a broadcast 10× the shop's usual (500+ people) which pauses that shop's broadcasts after 10 minutes unless someone stops it, and the 9:00 daily summary. Each fires once and clears by itself. Sent to Slack when `ADMIN_ALERT_SLACK_WEBHOOK` is set; the WhatsApp group waits for a provider. AL-08 has no block-rate data yet, so it uses size only | /alerts, team channel |
| AL-13 | Partial (basic inbox). Open, New, Handling, Resolved, All; I'm handling it, Resolve with a note, Snooze, Stop auto-pause, Pause broadcasts now (Founder, Support); timeline and the message the team got; the bell counts new alerts. Rule settings come in Phase 2 | /alerts |
| LD-03, LD-05 | Done. Stage tabs with counts for the last 30 days (paid includes repeat, churned and lost share a tab), search, source, stopped-at step and quiet-for filters, paging, opted-out leads hidden and counted | /leads |
| LD-04, LD-06, LD-08, LD-09 | Done. Lead detail: contact, source and landing, consent with its version, stopped-at step, journey with the time each stage was reached, fixes the lead made to their details, tries and drop-offs, payments, linked shop, possible duplicates (merging is LD-12, Phase 2), Call and WhatsApp links | /leads |
| LD-07 | Done. A payment left pending for 15 minutes is logged on the lead once (checked every minute) | /leads |
| LD-10 | Done. Do not contact (Founder, Billing, Support), logged, can't be undone from the console; the lead's own opt-out link from Phase 1b | /leads |
| AB-05 | Done. Data deletion queue: log a request for a whole shop or one customer (Founder, Support), verify with a note, a Founder approves by typing the name, the nightly run between 2 and 6 AM Dhaka deletes it (a shop's channels are unsubscribed from Meta; payment records and the admin log stay; a customer's orders stay without name, phone or address), 30-day countdown and overdue banner, every step logged. The Meta data-deletion callback stays on hold | /abuse |
| AC-01 | Done. View as shop (Founder, Support) with a reason: opens the seller dashboard as the owner in a new tab for 30 minutes, read-only (the server refuses changes) unless a Founder allows changes. The seller sees a staff banner with Exit, the owner gets a notification, it never shows in the owner's logged-in devices, and every view is logged | /shops/:id, seller banner |

| HOME-08 | Done. Top-bar search, ⌘K / Ctrl+K: shops (name or ID), owners and team (name, email, phone with Bangla digits or +880), pages and numbers (name or ID), orders (number or ID, customer phone), payment TrxID, leads. Grouped, 5 each, arrow keys and Enter; phones masked for Analysts. Searches aren't logged | all screens |
| SHP-02 | Done. Filters for plan, type, city, channel, health band, staff owner and broken connection; Save view keeps the tab, search and filters per staff member as an extra tab (12 at most) | /shops |
| SHP-04 | Done. Brands card with channels, 30-day orders and a Channel broken / Quiet 24h pill; clicking a brand shows only that brand on Channels, AI and Orders | /shops/:id |
| SHP-09 | Done. Orders tab: 30-day orders (AI, team, other), GMV, average, return rate with worst districts, cancelled with reasons, risky orders and how many were asked for an advance, couriers (connected or asked), how customers paid | /shops/:id |
| SHP-10 | Done. Modules & setup card: modules on and off, couriers, payment methods and the advance rule. Read-only | /shops/:id |
| SHP-15 | Done. Billing › Churn: Mark as churned with a reason from the fixed list (Founder, Billing; "Other" needs a note), change it or take it off; the shop shows as churned; logged. The seller's own reason slot is ready for SHP-17 | /shops/:id |
| SHP-16 | Done. "AI off or practice" tab with the main reason and how long as the row's second line (suspended, paused by HeyQuicky, turned off by the owner, never switched on, practice, out of credit, disconnected, off on one channel); AI tab card per channel with history. The seller now stamps when the AI mode or a channel switch changes. Off over 24 hours on a paying shop takes the AI quality points | /shops, /shops/:id |
| AC-04 | Done. Re-check on each channel (Founder, Support) asks Meta now; a working token clears the reconnect flag, error 190 sets it, other errors warn; written as a connection event and logged. Off on DRY_RUN servers | /shops/:id |
| AC-05 | Done. Roll back on older AI versions (Founder): needs what the shop asked and where (ticket, email or chat), uses the seller's own rollback, saved as a new version by "HeyQuicky support", the shop is notified, logged | /shops/:id |

Not in the frames, added and flagged in the PR: a Reject button for top-ups, the Plan requests tab, the invite / 2-step setup pages, the data deletion queue (AB-05) and the deletion and View as shop popups, styled after the existing screens. Phase 2 piece 1: the search results list, Save view, the Orders tab, Modules & setup, AI on each channel, and the churn and rollback popups aren't drawn either; they reuse the existing cards, tiles and dialogs.
