import mongoose from 'mongoose';

const { Schema } = mongoose;
const Mixed = Schema.Types.Mixed;
const numericId = { type: Number };
const createdAt = { type: Date, default: () => new Date() };
const opts = { versionKey: false };

// Collections for HeyQuicky's own team (the admin console, see ADMIN_PLAN.md section 6).
// Shared here so the seller app and the admin server use one set of models.
export function definePlatformModels(conn) {
  // ACC-02 / ACC-03: staff accounts, never shop users.
  const adminUser = new Schema({
    _id: numericId,
    email: { type: String, required: true, unique: true },
    name: { type: String, default: '' },
    role: { type: String, enum: ['founder', 'billing', 'support', 'analyst'], required: true },
    status: { type: String, enum: ['invited', 'active', 'removed'], default: 'invited' },
    password_hash: { type: String, default: '' },
    // TOTP secret, encrypted with ADMIN_TOTP_KEY. Usable only once totp_enabled is true.
    totp_secret_enc: { type: String, default: '' },
    totp_enabled: { type: Boolean, default: false },
    totp_last_step: { type: Number, default: 0 }, // a code works once
    invite_hash: { type: String, default: '' },
    invite_expires_at: { type: Date, default: null },
    invited_by: { type: Number, default: null },
    last_login_at: { type: Date, default: null },
    last_login_city: { type: String, default: '' },
    created_at: createdAt,
  }, opts);

  // Staff sessions. _id is the SHA-256 of the cookie value, so a database copy holds no live session.
  // stage: 'password' after the password step (10 minutes to enter the code), 'full' after the code.
  const adminSession = new Schema({
    _id: String,
    staff_id: { type: Number, required: true, index: true },
    stage: { type: String, enum: ['password', 'full'], required: true },
    ip: { type: String, default: '' },
    user_agent: { type: String, default: '' },
    created_at: createdAt,
    last_seen_at: { type: Date, default: () => new Date() },
    expires_at: { type: Date, required: true, expires: 0 },
  }, opts);

  // DATA-09 / ACC-04: every staff action. Append-only: no update or delete is possible through this model.
  const adminAction = new Schema({
    _id: numericId,
    staff_id: { type: Number, default: null },
    staff_name: { type: String, default: '' },
    action: { type: String, required: true },
    shop_id: { type: Number, default: null },
    shop_name: { type: String, default: '' },
    target_type: { type: String, default: '' },
    target_id: { type: String, default: '' },
    summary: { type: String, default: '' },
    before: { type: Mixed, default: null },
    after: { type: Mixed, default: null },
    reason: { type: String, default: '' },
    ticket_ref: { type: String, default: '' },
    ip: { type: String, default: '' },
    user_agent: { type: String, default: '' },
    created_at: createdAt,
  }, opts);
  adminAction.index({ created_at: -1 });
  adminAction.index({ staff_id: 1, created_at: -1 });
  adminAction.index({ shop_id: 1, created_at: -1 });
  adminAction.index({ action: 1, created_at: -1 });
  const appendOnly = function appendOnly() { throw new Error('admin_actions is append-only'); };
  for (const op of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace',
    'deleteOne', 'deleteMany', 'findOneAndDelete']) {
    adminAction.pre(op, appendOnly);
  }
  adminAction.pre('save', function onlyNew() { if (!this.isNew) throw new Error('admin_actions is append-only'); });
  adminAction.pre('bulkWrite', appendOnly);

  // ---- Phase 1b: what the seller app records for the admin console (DATA-02 to DATA-10). ----
  const ev = (fields, indexes = []) => {
    const schema = new Schema({ _id: numericId, ...fields, created_at: createdAt }, opts);
    for (const i of indexes) schema.index(i);
    return schema;
  };

  // DATA-03: one row per connection state change or check. The latest row per connection is its status.
  const connectionEvent = ev({
    shop_id: { type: Number, default: null }, brand_id: { type: Number, default: null }, channel_id: { type: Number, default: null },
    kind: { type: String, required: true }, // facebook_page | instagram | whatsapp | courier | payment | integration | webhook
    external_id: { type: String, default: null },
    status: { type: String, enum: ['ok', 'warning', 'broken'], required: true },
    event: { type: String, default: '' }, // connected | disconnected | token_error | send_failed | connect_failed | check
    error_code: { type: String, default: null }, error_message: { type: String, default: null },
    token_type: { type: String, default: null }, // user | system_user | api_key
  }, [{ shop_id: 1, created_at: -1 }, { kind: 1, external_id: 1, created_at: -1 }, { status: 1, created_at: -1 }]);

  // DATA-05a: HeyQuicky's own payments from shops (plan and top-ups). `payments` is the shops' customer payments.
  const platformPayment = new Schema({
    _id: numericId,
    shop_id: { type: Number, required: true },
    gateway: { type: String, required: true }, // bkash | nagad | card | sslcommerz | manual
    purpose: { type: String, enum: ['plan', 'topup'], required: true },
    amount_bdt: { type: Number, required: true },
    status: { type: String, enum: ['pending', 'paid', 'failed', 'refunded', 'rejected'], default: 'pending' },
    trx_id: { type: String, default: null },
    failure_reason: { type: String, default: null },
    raw_callback: { type: Mixed, default: null }, // never card numbers
    credit_entry_id: { type: Number, default: null },
    staff_id: { type: Number, default: null },
    created_at: createdAt,
    updated_at: { type: Date, default: () => new Date() },
  }, opts);
  platformPayment.index({ shop_id: 1, created_at: -1 });
  platformPayment.index({ status: 1, created_at: -1 });
  platformPayment.index({ credit_entry_id: 1 }, { unique: true, partialFilterExpression: { credit_entry_id: { $type: 'number' } } });

  // DATA-05b: one row per plan change.
  const subscription = ev({
    shop_id: { type: Number, required: true },
    old_plan: { type: String, default: null }, new_plan: { type: String, required: true },
    old_period: { type: String, default: null }, new_period: { type: String, default: null },
    mrr_change_bdt: { type: Number, default: null }, // null until plan prices are set
    reason: { type: String, default: '' }, cancel_reason: { type: String, default: null },
    staff_id: { type: Number, default: null }, renews_at: { type: Date, default: null },
    // SHP-17: the seller's own cancel / downgrade flow. source seller | staff; outcome paused | downgraded | call | cancelled.
    source: { type: String, default: 'staff' }, outcome: { type: String, default: null }, note: { type: String, default: '' },
  }, [{ shop_id: 1, created_at: -1 }, { created_at: -1 }]);

  // DATA-06: one row per onboarding step reached (once per step per shop or lead).
  const onboardingEvent = ev({
    shop_id: { type: Number, default: null }, lead_id: { type: String, default: null }, user_id: { type: Number, default: null },
    step: { type: String, required: true }, // '1' to '10', or a milestone: signed_up | page_connected | went_live
  }, [{ shop_id: 1, step: 1 }, { created_at: -1 }]);

  // DATA-08a / b.
  const handoffEvent = ev({
    shop_id: { type: Number, required: true }, conversation_id: { type: Number, required: true },
    reason: { type: String, default: '' }, from_actor: { type: String, default: 'ai' }, to_actor: { type: String, default: 'team' },
    escalation: { type: Boolean, default: false }, back_to_ai_at: { type: Date, default: null },
  }, [{ shop_id: 1, created_at: -1 }, { conversation_id: 1, created_at: -1 }]);
  const teachEvent = ev({
    shop_id: { type: Number, required: true }, ai_version: { type: Number, default: null },
    kind: { type: String, required: true }, // teach | rule | publish | rollback | self_test
    detail: { type: Mixed, default: null }, user_id: { type: Number, default: null }, staff_id: { type: Number, default: null },
  }, [{ shop_id: 1, created_at: -1 }]);

  // DATA-10: lead history (the leads themselves live in `leads`, keyed by a string id).
  const leadStageEvent = new Schema({
    _id: numericId, lead_id: { type: String, required: true }, from_stage: { type: String, default: null }, to_stage: { type: String, required: true },
    meta: { type: Mixed, default: null }, at: { type: Date, default: () => new Date() },
  }, opts);
  leadStageEvent.index({ lead_id: 1, at: 1 });
  leadStageEvent.index({ to_stage: 1, at: -1 });
  const leadActivity = new Schema({
    _id: numericId, lead_id: { type: String, required: true },
    type: { type: String, required: true }, // field_captured | connect_failed | payment_abandoned | note | call | nudge_sent | merged | opted_out
    meta: { type: Mixed, default: null }, staff_id: { type: Number, default: null }, at: { type: Date, default: () => new Date() },
  }, opts);
  leadActivity.index({ lead_id: 1, at: -1 });
  const leadFieldHistory = new Schema({
    _id: numericId, lead_id: { type: String, required: true }, field: { type: String, required: true },
    old_value: { type: String, default: null }, new_value: { type: String, default: null },
    source: { type: String, default: 'capture' }, // capture | profile | settings | onboarding_step_N | staff | signup
    at: { type: Date, default: () => new Date() },
  }, opts);
  leadFieldHistory.index({ lead_id: 1, at: -1 });

  // SHP-11: staff-only notes on a shop. Never shown to the shop.
  const adminNote = ev({
    shop_id: { type: Number, required: true }, staff_id: { type: Number, required: true }, text: { type: String, required: true },
    pinned: { type: Boolean, default: false },
  }, [{ shop_id: 1, created_at: -1 }]);
  // BC-06: a credit grant over the staff member's limit waits for a second person (never the one who asked).
  const grantApproval = ev({
    shop_id: { type: Number, required: true }, amount: { type: Number, required: true }, reason: { type: String, required: true },
    note: { type: String, default: '' }, requested_by: { type: Number, required: true },
    status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
    decided_by: { type: Number, default: null }, decided_at: { type: Date, default: null }, credit_entry_id: { type: Number, default: null },
  }, [{ status: 1, created_at: -1 }, { shop_id: 1, created_at: -1 }]);

  // AL-01 to AL-13: one row per alert. open_key is set while it isn't resolved, so a rule fires once per target.
  const alert = ev({
    rule: { type: String, required: true }, // AL-01 | AL-02 | ...
    target: { type: String, required: true }, // platform | shop:12 | gateway:bkash | broadcast:5 | digest:2026-12-02
    open_key: { type: String, default: null },
    title: { type: String, required: true }, summary: { type: String, default: '' }, detail: { type: String, default: '' },
    severity: { type: String, enum: ['high', 'medium', 'low'], default: 'medium' },
    kind: { type: String, enum: ['now', 'same_day', 'digest'], default: 'now' },
    shop_id: { type: Number, default: null },
    status: { type: String, enum: ['open', 'handling', 'resolved'], default: 'open' },
    handler_id: { type: Number, default: null }, handler_name: { type: String, default: '' },
    snoozed_until: { type: Date, default: null },
    message: { type: String, default: '' }, sent_to: { type: [String], default: [] },
    payload: { type: Mixed, default: null },
    timeline: { type: [Mixed], default: [] },
    last_seen_at: { type: Date, default: () => new Date() },
    resolved_at: { type: Date, default: null }, resolved_by: { type: String, default: '' },
  }, [{ status: 1, created_at: -1 }, { rule: 1, created_at: -1 }]);
  alert.index({ open_key: 1 }, { unique: true, partialFilterExpression: { open_key: { $type: 'string' } } });
  // AB-05: a request to delete a shop's account or one customer's data. Staff log and verify it, a founder
  // approves the run, and the nightly deletion run (2 to 6 AM Dhaka) carries it out.
  const deletionRequest = ev({
    kind: { type: String, enum: ['shop', 'customer'], required: true },
    shop_id: { type: Number, required: true }, shop_name: { type: String, default: '' },
    contact_id: { type: Number, default: null }, contact_name: { type: String, default: '' },
    requester: { type: String, default: '' }, source: { type: String, enum: ['email', 'meta', 'in_app', 'other'], default: 'email' },
    note: { type: String, default: '' },
    status: { type: String, enum: ['received', 'verified', 'scheduled', 'done', 'rejected'], default: 'received' },
    due_at: { type: Date, required: true },
    logged_by: { type: String, default: '' }, verified_by: { type: String, default: '' }, approved_by: { type: String, default: '' },
    run_after: { type: Date, default: null }, done_at: { type: Date, default: null }, reject_reason: { type: String, default: '' },
    result: { type: Mixed, default: null }, error: { type: String, default: '' }, timeline: { type: [Mixed], default: [] },
  }, [{ status: 1, due_at: 1 }, { shop_id: 1 }]);

  // SHP-02: a staff member's saved filters on a list screen, shown as an extra tab.
  const savedView = ev({
    staff_id: { type: Number, required: true }, page: { type: String, required: true }, name: { type: String, required: true },
    filters: { type: Mixed, default: {} },
  }, [{ staff_id: 1, page: 1 }]);

  // BC-08: one invoice per paid HeyQuicky payment. token opens the public invoice page (/i/:token).
  const invoice = ev({
    number: { type: String, required: true }, payment_id: { type: Number, required: true }, shop_id: { type: Number, required: true },
    shop_name: { type: String, default: '' }, owner_name: { type: String, default: '' }, owner_email: { type: String, default: '' }, owner_phone: { type: String, default: '' },
    item: { type: String, required: true }, amount_bdt: { type: Number, required: true }, gateway: { type: String, default: '' }, trx_id: { type: String, default: null },
    paid_at: { type: Date, required: true }, token: { type: String, required: true },
    email_status: { type: String, enum: ['pending', 'emailed', 'no_email', 'failed'], default: 'pending' }, email_error: { type: String, default: '' },
    sends: { type: [Mixed], default: [] }, // { at, via: email | whatsapp, by, ok }
  }, [{ shop_id: 1, created_at: -1 }, { created_at: -1 }]);
  invoice.index({ payment_id: 1 }, { unique: true });
  invoice.index({ token: 1 }, { unique: true });
  invoice.index({ number: 1 }, { unique: true });

  // BC-09: the AI stopped because the shop's monthly spend reached its cap. open_key is set while it lasts.
  const capEvent = ev({
    shop_id: { type: Number, required: true }, cap: { type: Number, required: true }, spent: { type: Number, default: 0 },
    open_key: { type: String, default: null }, ended_at: { type: Date, default: null },
    ended_how: { type: String, enum: [null, 'cap_raised', 'cap_removed', 'month_reset'], default: null },
    contacted_at: { type: Date, default: null }, contacted_by: { type: String, default: '' },
  }, [{ shop_id: 1, created_at: -1 }, { created_at: -1 }]);
  capEvent.index({ open_key: 1 }, { unique: true, partialFilterExpression: { open_key: { $type: 'string' } } });

  // Platform-wide settings set in the admin console, one document per key (AIQ-11 ai_fallback, ST-01 to ST-03 later).
  const platformSetting = new Schema({
    _id: { type: String, required: true }, value: { type: Mixed, default: null },
    updated_by: { type: String, default: '' }, updated_at: { type: Date, default: () => new Date() },
  }, opts);

  // SUP-01 / SUP-03: a shop asking HeyQuicky for help. channel help_bot | call | whatsapp | email | plan_cancel | staff.
  const supportTicket = ev({
    number: { type: Number, required: true }, shop_id: { type: Number, required: true }, user_id: { type: Number, default: null },
    channel: { type: String, required: true }, subject: { type: String, required: true }, phone: { type: String, default: '' }, path: { type: String, default: '' },
    status: { type: String, enum: ['open', 'solved'], default: 'open' }, assignee_id: { type: Number, default: null }, assignee_name: { type: String, default: '' },
    messages: { type: [Mixed], default: [] }, // { from: seller | staff | system, by, text, at, via }
    error_ids: { type: [Number], default: [] }, first_response_at: { type: Date, default: null }, solved_at: { type: Date, default: null },
    last_activity_at: { type: Date, default: () => new Date() },
  }, [{ status: 1, last_activity_at: -1 }, { shop_id: 1, created_at: -1 }, { assignee_id: 1, status: 1 }]);
  supportTicket.index({ number: 1 }, { unique: true });

  // SUP-05: an error a seller hit (a failed request in the seller app), grouped by code and where.
  const errorReport = ev({
    code: { type: String, required: true }, message: { type: String, default: '' }, where: { type: String, default: '' }, method: { type: String, default: '' },
    status: { type: Number, default: 500 }, shop_id: { type: Number, default: null }, user_id: { type: Number, default: null }, detail: { type: Mixed, default: null },
  }, [{ code: 1, where: 1, created_at: -1 }, { shop_id: 1, created_at: -1 }, { created_at: -1 }]);

  // AB-01 / AB-03: a flag raised by the abuse scan. key is unique, so a signal flags once; a new spike or a bigger group is a new key.
  const abuseFlag = ev({
    kind: { type: String, enum: ['spam', 'duplicate', 'restricted'], required: true }, key: { type: String, required: true },
    shop_ids: { type: [Number], default: [] }, signal: { type: String, required: true }, detail: { type: Mixed, default: null },
    since: { type: Date, required: true }, last_seen: { type: Date, default: () => new Date() },
    status: { type: String, enum: ['open', 'dismissed', 'warned', 'paused', 'ai_paused', 'suspended'], default: 'open' },
    handled_by: { type: String, default: '' }, handled_at: { type: Date, default: null }, note: { type: String, default: '' },
  }, [{ status: 1, created_at: -1 }]);
  abuseFlag.index({ key: 1 }, { unique: true });

  // AB-06: a shop's request for a copy of its data. token opens the ZIP at /x/:token until expires_at.
  const dataExport = ev({
    shop_id: { type: Number, required: true }, shop_name: { type: String, default: '' }, source: { type: String, default: 'email' },
    note: { type: String, default: '' }, status: { type: String, enum: ['received', 'ready', 'downloaded', 'cancelled'], default: 'received' },
    due_at: { type: Date, required: true }, token: { type: String, default: null }, expires_at: { type: Date, default: null },
    downloads: { type: Number, default: 0 }, staff_id: { type: Number, default: null }, timeline: { type: [Mixed], default: [] },
  }, [{ status: 1, created_at: -1 }]);
  dataExport.index({ token: 1 }, { unique: true, partialFilterExpression: { token: { $type: 'string' } } });

  // AB-09: staff decisions on the shared fraud list, one row per phone (digits, 01XXXXXXXXX).
  // level: null (as computed) | medium (capped) | removed | suspicious (always high). base_* is the history at a reset.
  const fraudEntry = ev({
    phone: { type: String, required: true }, level: { type: String, default: null },
    base_delivered: { type: Number, default: 0 }, base_returned: { type: Number, default: 0 }, base_cancelled: { type: Number, default: 0 },
    reset_at: { type: Date, default: null }, note: { type: String, default: '' }, staff_name: { type: String, default: '' }, updated_at: { type: Date, default: () => new Date() },
  });
  fraudEntry.index({ phone: 1 }, { unique: true });
  const fraudDispute = ev({
    phone: { type: String, required: true }, from: { type: String, enum: ['customer', 'shop'], required: true }, shop_id: { type: Number, default: null },
    explanation: { type: String, required: true }, other_side: { type: String, default: '' },
    status: { type: String, enum: ['open', 'resolved'], default: 'open' }, decision: { type: String, default: null },
    staff_name: { type: String, default: '' }, resolved_at: { type: Date, default: null },
  }, [{ status: 1, created_at: -1 }, { phone: 1 }]);

  // AB-07: every time staff open a customer conversation (AIQ-12 review and later the Support screen).
  const chatAccess = ev({
    staff_id: { type: Number, required: true }, staff_name: { type: String, default: '' }, shop_id: { type: Number, required: true },
    conversation_id: { type: Number, required: true }, reason: { type: String, required: true }, note: { type: String, default: '' },
    source: { type: String, default: 'ai_review' },
  }, [{ shop_id: 1, created_at: -1 }, { created_at: -1 }, { conversation_id: 1 }]);

  // LD-15 / LD-16: a saved list of leads (all conditions must match) and its Meta Custom Audience.
  const leadSegment = ev({
    name: { type: String, required: true }, conditions: { type: [Mixed], default: [] }, created_by: { type: Number, default: null },
    audience: { type: Mixed, default: null }, // { ad_account, name, id, daily, last_sync_at, sent, invalid, approx, error }
    updated_at: { type: Date, default: () => new Date() },
  }, [{ created_at: -1 }]);
  // LD-17: nudges for leads stuck in a stage. Each step waits delay_h after the one before (the first after entering the stage).
  const leadAutomation = ev({
    name: { type: String, required: true }, stage: { type: String, required: true }, on: { type: Boolean, default: false },
    steps: { type: [Mixed], default: [] }, // [{ delay_h, channel: email | whatsapp | sms | call, subject, message }]
    created_by: { type: Number, default: null }, updated_at: { type: Date, default: () => new Date() },
  }, [{ on: 1 }]);
  // LD-18: ad spend typed in by staff, per campaign per month (Meta's ad spend isn't read yet).
  const adSpend = ev({
    month: { type: String, required: true }, campaign: { type: String, required: true }, amount_bdt: { type: Number, required: true }, staff_id: { type: Number, default: null },
  }, [{ month: 1, campaign: 1 }]);
  // FN-03 / SUP-04: assisted setup requests (from the funnel's stuck list now, the seller's help form later).
  const setupRequest = ev({
    shop_id: { type: Number, required: true }, lead_id: { type: String, default: null }, phone: { type: String, default: '' },
    need: { type: String, default: 'setup' }, step: { type: String, default: '' }, best_time: { type: String, default: '' },
    owner_staff_id: { type: Number, default: null }, status: { type: String, default: 'new' }, // new | call_booked | done
    source: { type: String, default: 'funnel' }, notes: { type: [Mixed], default: [] }, updated_at: { type: Date, default: () => new Date() },
  }, [{ status: 1, created_at: -1 }, { shop_id: 1 }]);

  // FA-01: uses of each seller feature, one row per shop, feature and Dhaka day (counted in memory, flushed every 30 s).
  const featureEvent = new Schema({ shop_id: { type: Number, required: true }, feature: { type: String, required: true }, day: { type: String, required: true }, n: { type: Number, default: 0 }, e: { type: Number, default: 0 } }, { versionKey: false });
  featureEvent.index({ shop_id: 1, feature: 1, day: 1 }, { unique: true });
  featureEvent.index({ day: 1, feature: 1 });

  // AIQ-13: one AI conversation in a week's random review sample, and the staff score.
  const aiReview = new Schema({
    week: { type: String, required: true }, // the Monday (Dhaka) the sample was picked for, YYYY-MM-DD
    conversation_id: { type: Number, required: true },
    shop_id: { type: Number, required: true },
    brand_id: { type: Number, default: null },
    ai_replies: { type: Number, default: 0 },
    score: { type: String, enum: ['good', 'okay', 'wrong', null], default: null },
    note: { type: String, default: '' },
    scored_by: { type: Number, default: null },
    scored_by_name: { type: String, default: '' },
    scored_at: { type: Date, default: null },
    created_at: { type: Date, default: () => new Date() },
  }, { versionKey: false });
  aiReview.index({ week: 1, conversation_id: 1 }, { unique: true });

  // SUP-02: a help video to make, started from help bot questions nobody could answer.
  const helpVideoTask = new Schema({
    title: { type: String, required: true },
    keys: { type: [String], default: [] }, // the grouped questions it covers
    example: { type: String, default: '' },
    asked: { type: Number, default: 0 },
    status: { type: String, enum: ['todo', 'done'], default: 'todo' },
    created_by: { type: Number, default: null },
    created_by_name: { type: String, default: '' },
    done_at: { type: Date, default: null },
    created_at: { type: Date, default: () => new Date() },
  }, { versionKey: false });

  // FN-05: what a visitor did in the Sandbox demo shop (ONB-09). `session` is the sign-up page's lead id, so a
  // later sign-up links to it. kind: start | step (a tour step) | finish (tour done) | leave.
  const demoEvent = new Schema({
    session: { type: String, required: true },
    kind: { type: String, enum: ['start', 'step', 'finish', 'leave'], required: true },
    step: { type: Number, default: null },
    at: { type: Date, default: () => new Date() },
  }, { versionKey: false });
  demoEvent.index({ at: -1 });
  demoEvent.index({ session: 1, at: 1 });

  // ONB-12 / SUP-05: one row per catalog import (CSV or Google Sheet), with the rows that failed and why.
  // shop_id = the main shop (team), brand_id = the page/brand the products went into.
  const importJob = ev({
    shop_id: { type: Number, default: null }, brand_id: { type: Number, default: null }, user_id: { type: Number, default: null },
    source: { type: String, enum: ['csv', 'google_sheet'], required: true },
    source_name: { type: String, default: '' }, // file name or sheet link
    status: { type: String, enum: ['done', 'partly_done', 'failed'], required: true },
    rows_total: { type: Number, default: 0 }, rows_imported: { type: Number, default: 0 }, rows_skipped: { type: Number, default: 0 },
    error: { type: String, default: null }, // why the whole import failed, when it did
    failed_rows: { type: [{ _id: false, row: Number, reason: String }], default: [] }, // first 200
  }, [{ shop_id: 1, created_at: -1 }, { brand_id: 1, created_at: -1 }, { status: 1, created_at: -1 }]);

  // Rollups (admin/server/rollups.js): one row per workspace (brands included) and Dhaka day, rebuilt hourly for
  // today and yesterday and nightly for the last 35 days. _id is "<workspace>:<YYYY-MM-DD>".
  const shopDailyStat = new Schema({
    _id: { type: String },
    workspace_id: { type: Number, required: true },
    day: { type: String, required: true },
    orders: { type: Number, default: 0 },        // every order, cancelled included
    orders_kept: { type: Number, default: 0 },   // not cancelled
    ai_replies: { type: Number, default: 0 },
    ai_cost: { type: Number, default: 0 },       // ৳, every AI reply
    ai_charged: { type: Number, default: 0 },    // credit taken for AI replies (credit ledger)
    meta_fees: { type: Number, default: 0 },
    cash: { type: Number, default: 0 },          // paid platform payments (main shops only)
    updated_at: { type: Date, default: () => new Date() },
  }, { versionKey: false });
  shopDailyStat.index({ day: 1 });
  shopDailyStat.index({ workspace_id: 1, day: 1 });

  // SHP-12: each main shop's health score, one snapshot a day (written in the night run). _id "<shop>:<day>".
  const healthScore = new Schema({
    _id: { type: String },
    shop_id: { type: Number, required: true },
    day: { type: String, required: true },
    score: { type: Number, required: true },
    parts: { type: Schema.Types.Mixed, default: {} }, // { connections: points, ... }
    weakest: { type: String, default: '' },
    created_at: { type: Date, default: () => new Date() },
  }, { versionKey: false });
  healthScore.index({ shop_id: 1, day: -1 });
  healthScore.index({ day: 1 });

  // AC-03: a per-shop feature flag for one seller feature id (see src/dashboard/featureFlags.js).
  const featureFlag = new Schema({
    feature: { type: String, required: true, unique: true },
    mode: { type: String, enum: ['off', 'shops', 'percent', 'types', 'everyone'], default: 'off' },
    shops: { type: [Number], default: [] },
    percent: { type: Number, default: 0 },
    types: { type: [String], default: [] },
    resume_mode: { type: String, default: null }, // the rollout to go back to when the switch is turned on again
    note: { type: String, default: '' },
    updated_by: { type: Number, default: null },
    created_at: { type: Date, default: () => new Date() },
    updated_at: { type: Date, default: () => new Date() },
  }, { versionKey: false });

  const models = {
    adminUsers: conn.model('AdminUser', adminUser, 'admin_users'),
    adminSessions: conn.model('AdminSession', adminSession, 'admin_sessions'),
    adminActions: conn.model('AdminAction', adminAction, 'admin_actions'),
    featureFlags: conn.model('FeatureFlag', featureFlag, 'feature_flags'),
    aiReviews: conn.model('AiReview', aiReview, 'ai_reviews'),
    helpVideoTasks: conn.model('HelpVideoTask', helpVideoTask, 'help_video_tasks'),
    demoEvents: conn.model('DemoEvent', demoEvent, 'demo_events'),
    importJobs: conn.model('ImportJob', importJob, 'import_jobs'),
    shopDailyStats: conn.model('ShopDailyStat', shopDailyStat, 'shop_daily_stats'),
    healthScores: conn.model('HealthScore', healthScore, 'health_scores'),
    connectionEvents: conn.model('ConnectionEvent', connectionEvent, 'connection_events'),
    platformPayments: conn.model('PlatformPayment', platformPayment, 'platform_payments'),
    subscriptions: conn.model('Subscription', subscription, 'subscriptions'),
    onboardingEvents: conn.model('OnboardingEvent', onboardingEvent, 'onboarding_events'),
    handoffEvents: conn.model('HandoffEvent', handoffEvent, 'handoff_events'),
    teachEvents: conn.model('TeachEvent', teachEvent, 'teach_events'),
    leadStageEvents: conn.model('LeadStageEvent', leadStageEvent, 'lead_stage_events'),
    leadActivities: conn.model('LeadActivity', leadActivity, 'lead_activities'),
    leadFieldHistory: conn.model('LeadFieldHistory', leadFieldHistory, 'lead_field_history'),
    adminNotes: conn.model('AdminNote', adminNote, 'admin_notes'),
    grantApprovals: conn.model('GrantApproval', grantApproval, 'grant_approvals'),
    alerts: conn.model('Alert', alert, 'alerts'),
    deletionRequests: conn.model('DeletionRequest', deletionRequest, 'deletion_requests'),
    savedViews: conn.model('SavedView', savedView, 'saved_views'),
    invoices: conn.model('Invoice', invoice, 'invoices'),
    capEvents: conn.model('CapEvent', capEvent, 'cap_events'),
    platformSettings: conn.model('PlatformSetting', platformSetting, 'platform_settings'),
    chatAccess: conn.model('ChatAccess', chatAccess, 'chat_access'),
    abuseFlags: conn.model('AbuseFlag', abuseFlag, 'abuse_flags'),
    supportTickets: conn.model('SupportTicket', supportTicket, 'support_tickets'),
    errorReports: conn.model('ErrorReport', errorReport, 'error_reports'),
    featureEvents: conn.model('FeatureEvent', featureEvent, 'feature_events'),
    dataExports: conn.model('DataExport', dataExport, 'data_exports'),
    fraudEntries: conn.model('FraudEntry', fraudEntry, 'fraud_entries'),
    fraudDisputes: conn.model('FraudDispute', fraudDispute, 'fraud_disputes'),
    leadSegments: conn.model('LeadSegment', leadSegment, 'lead_segments'),
    leadAutomations: conn.model('LeadAutomation', leadAutomation, 'lead_automations'),
    adSpend: conn.model('AdSpend', adSpend, 'ad_spend'),
    setupRequests: conn.model('SetupRequest', setupRequest, 'setup_requests'),
  };
  // Raw driver calls skip Mongoose hooks, so they are closed off too.
  const coll = models.adminActions.collection;
  for (const op of ['updateOne', 'updateMany', 'replaceOne', 'deleteOne', 'deleteMany', 'findOneAndUpdate',
    'findOneAndReplace', 'findOneAndDelete', 'bulkWrite', 'drop']) {
    Object.defineProperty(coll, op, { value: () => Promise.reject(new Error('admin_actions is append-only')), configurable: false });
  }
  return models;
}

// DATA-02: `channel_messages` is a read-only view over the seller's `messages` (no copy of the data).
const hasAttachment = (type) => ({ $in: [type, { $ifNull: ['$attachments.type', []] }] });
const CHANNEL_MESSAGES = [
  { $match: { workspace_id: { $type: 'number' } } },
  { $project: {
    shop_id: '$workspace_id', channel: 1, direction: 1, sender: 1, conversation_id: 1, created_at: 1, meta_category: 1, meta_fee_bdt: 1,
    type: { $switch: { branches: [
      { case: { $eq: ['$kind', 'template'] }, then: 'template' },
      { case: hasAttachment('audio'), then: 'voice' },
      { case: hasAttachment('image'), then: 'photo' },
    ], default: 'text' } },
  } },
];

export async function ensurePlatformViews(conn) {
  const existing = await conn.db.listCollections({ name: 'channel_messages' }, { nameOnly: true }).toArray();
  if (existing.length) return;
  try {
    await conn.db.createCollection('channel_messages', { viewOn: 'messages', pipeline: CHANNEL_MESSAGES });
  } catch (err) {
    if (err.codeName !== 'NamespaceExists') throw err;
  }
}
