# Admin console feature status

Updated after each screen. **Done** = built, wired to real data, permission-checked on the server, logged and tested. **Partial** = what's missing is listed. The full plan is in `ADMIN_PLAN.md`; the feature list is the "Admin features" tab of the admin sheet.

The console runs inside the main server but answers only on `ADMIN_HOST` (`harbor-v4x.heyquicky.com` in production). Code: `admin/server/` (API under `/admin-api`) and `admin/web/` (React app, its own Vite build).

Phase 1a progress: host gate, staff accounts with 2-step login, roles, append-only audit log, shell, Staff & roles, Admin audit log, and the screens that replace the old `ADMIN_TOKEN` endpoints.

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
| LD (export) | Partial. Leads › Export CSV (Founder, logged) replaces the old `/admin/leads.csv`. The Leads screen comes in Phase 1c | /leads |

Not in the frames, added and flagged in the PR: a Reject button for top-ups, the Plan requests tab, and the invite / 2-step setup pages.
