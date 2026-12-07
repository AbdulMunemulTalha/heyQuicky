# Lead capture and lead stages (LD-01, LD-02, DATA-10)

Built in admin console phase 1b. Onboarding layout, step order, validation and the landing page are unchanged.

## Files touched, and why

New files:

| File | Why |
| --- | --- |
| `src/leads.js` | Lead service: `capture`, `advance`, `signedUp`, `syncContact`, `onboardingStep`, `paymentSucceeded`, `leadActivity`, `contactable`, `optOut`, plus fire-and-forget versions (`lead.*`) for the seller-side hooks. |
| `src/routes/leads.js` | `POST /api/leads/capture` and `POST /api/leads/opt-out`. Public, always 204, 2 KB body limit, 30 a minute per IP and per lead key. |
| `test/lead-capture.test.js` | The tests from the brief, plus migration 007. |
| `LEAD_CAPTURE_PLAN.md` | This file. |

Changed files (one call each unless noted):

| File | Change |
| --- | --- |
| `client/src/components/Onboarding.jsx` | Step 1 only. The type-ahead autosave hook is replaced by `useLeadCapture`: it saves a field on blur (600 ms debounce, per-field sequence number, client timestamp, `keepalive` fetch, `sendBeacon` on `pagehide`). It also reads the attribution (UTM tags, fbclid, `_fbc`/`_fbp`, referrer, language, device) and keeps the lead key in `localStorage` with an in-memory fallback. The form gets one `onBlur` prop, and the privacy note gets an "opt out" link to `/privacy`. |
| `client/src/dashboard/strings/en.js`, `bn.js` | Privacy note text from the brief (`ob.leadNote`, `ob.optOut`, `ob.leadNoteEnd`). |
| `src/db.js` | Additive lead fields (keys, stage, attribution, consent, opt-out, field sequence, paid months) and indexes. `db.transaction` joins an outer transaction instead of opening a second one. |
| `src/dashboard/migrations.js` | `007-lead-stages`: old autosave leads get a stage, their key and their user. Leads sharing a phone or email are merged, keeping the oldest. |
| `src/routes/api.js` | Mounts the lead routes. Signup calls `lead.signedUp` (this replaces the old upsert). The step change calls `lead.onboardingStep`, and the `done` step calls `advance(onboarding_complete)`. The workspace save calls `syncContact` for the shop name. The account save (step 1, signed in) calls `syncContact` (this replaces the old `updateMany`). |
| `src/routes/dashboard/profile.js` | Profile save (UX-11) calls `syncContact`. |
| `src/telemetry.js` | `connectionEvent` calls `advance(page_connected)` on a connect and logs a `connect_failed` activity on a failure. This covers every connect path. |
| `src/ai/agent.js` | After the AI places an order, calls `advance(first_ai_order)`. |
| `src/dashboard/credit.js` | After a top-up is approved, calls `paymentSucceeded`: the first payment sets `paid`, and one in a later month sets `repeat_paid`. |
| `test/dashboard-foundation.test.js` | The migration count goes to 7. |

## Env vars

None new. Signed opt-out links use the existing `TOKEN_ENCRYPTION_KEY` (via `optOutToken`).

## Not hooked yet (the event doesn't exist)

- **`payment_abandoned`:** no job checks payments still pending after 30 minutes yet. `lead.activity(db, who, 'payment_abandoned')` is ready for it.
- **Card payments and plan payments:** these don't exist yet. Only manual bKash/Nagad top-ups call `paymentSucceeded`. Plan changes by staff aren't payments.
- **Staff edits of a lead:** these come with the admin lead screens. They will use `syncContact(..., { source: 'staff', staffId })`.
- **UTM tags from the landing page:** done. A script on / and /bn adds the page's utm_* and fbclid to every `/app?signup=1` link, so they reach `first_attribution` / `last_attribution`.
- **Opt-out form on the privacy page:** done. /privacy#opt-out takes an email or mobile number; `/privacy?lead=<id>&token=<optOutToken>` opts out in one click (for links in our emails).

## Notes

- **Phone and email uniqueness** is enforced by the service inside transactions. Any collision merges the two leads. A database unique index would clash with the existing `email_1` index on the live collection.
- **The old `POST /api/leads` endpoint stays** for browsers still running the old script. New pages use `/api/leads/capture`.
