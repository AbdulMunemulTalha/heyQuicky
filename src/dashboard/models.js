import mongoose from 'mongoose';

const { Schema } = mongoose;
const Mixed = Schema.Types.Mixed;
const numericId = { type: Number };
const createdAt = { type: Date, default: () => new Date() };
const opts = { versionKey: false };
const ws = { type: Number, required: true, index: true };

// Collections added for the dashboard (see DASHBOARD_PLAN.md §4). Money is stored in whole taka
// (like the existing orders), times in UTC.
export function defineDashboardModels(conn) {
  const S = (fields, extra = {}) => new Schema({ _id: numericId, workspace_id: ws, ...fields, created_at: createdAt }, { ...opts, ...extra });

  // One person across channels: a Messenger contact, an Instagram contact and a WhatsApp number can all be one customer.
  const customer = S({
    name: { type: String, default: '' },
    phones: { type: [String], default: [] },
    emails: { type: [String], default: [] },
    contact_ids: { type: [Number], default: [] },
    tags: { type: [String], default: [] },
    ai_tags: { type: [String], default: [] }, // added by the AI from chats: Asked for discount, Gift buyer, Wholesale enquiry
    vip: { type: Boolean, default: false },
    ai_off: { type: Boolean, default: false },
    ai_off_reason: { type: String, default: '' },
    blocked: { type: Boolean, default: false },
    address: { type: String, default: '' },
    area: { type: String, default: '' },
    stats: { orders: { type: Number, default: 0 }, delivered: { type: Number, default: 0 }, returned: { type: Number, default: 0 },
      cancelled: { type: Number, default: 0 }, spent: { type: Number, default: 0 } },
    courier_check: { type: Mixed, default: null }, // { delivered, total, rate, couriers, checked_at }
    risk: { type: Mixed, default: null }, // { score, level: low|medium|high, action }
    last_active_at: { type: Date, default: null },
  });
  customer.index({ workspace_id: 1, phones: 1 });
  customer.index({ workspace_id: 1, contact_ids: 1 });
  customer.index({ name: 'text', phones: 'text' });

  // Private notes on a chat or a customer, with @mentions.
  const note = S({
    conversation_id: { type: Number, default: null, index: true },
    customer_id: { type: Number, default: null, index: true },
    order_id: { type: Number, default: null, index: true },
    author_user_id: { type: Number, default: null },
    text: { type: String, required: true },
    mentions: { type: [Number], default: [] },
  });

  // Every change to an order: status moves, notes, change requests, courier and payment events.
  const orderEvent = S({
    order_id: { type: Number, required: true, index: true },
    type: { type: String, required: true },
    from: { type: String, default: null },
    to: { type: String, default: null },
    by: { type: String, default: 'system' }, // ai | user | courier | system | customer
    user_id: { type: Number, default: null },
    text: { type: String, default: '' },
  });

  const consignment = S({
    order_id: { type: Number, required: true, index: true },
    courier: { type: String, required: true },
    consignment_id: { type: String, default: '' },
    tracking_code: { type: String, default: '' },
    status: { type: String, default: 'booked' },
    events: { type: [Mixed], default: [] },
    cod_collected: { type: Number, default: 0 },
    fee: { type: Number, default: 0 },
    payout_id: { type: Number, default: null },
  });

  // ANL-09: each Conversions API event sent to Meta (once per order and kind).
  const capiEvent = S({
    key: { type: String, required: true },
    order_id: { type: Number, default: null },
    status: { type: String, default: 'sent' }, // sent | test | failed
    error: { type: String, default: '' },
  });
  capiEvent.index({ workspace_id: 1, key: 1, order_id: 1 });

  // OMS-05: money a courier paid out for delivered parcels ("Mark received" on Money & follow-up).
  const payout = S({
    courier: { type: String, required: true },
    from: { type: Date, required: true },
    to: { type: Date, required: true },
    parcels: { type: Number, default: 0 },
    collected: { type: Number, default: 0 },
    fees: { type: Number, default: 0 },
    amount: { type: Number, default: 0 },
    received_at: { type: Date, default: () => new Date() },
    by_user_id: { type: Number, default: null },
  });

  // OMS-05: a parcel that came back, an exchange or a damaged item, and what happened to the stock.
  const returnItem = S({
    order_id: { type: Number, required: true, index: true },
    ticket_id: { type: Number, default: null },
    type: { type: String, enum: ['return', 'exchange', 'damaged'], required: true },
    reason: { type: String, default: '' },
    parcel: { type: String, enum: ['coming', 'picked', 'back'], default: 'coming' },
    stock: { type: String, enum: ['waiting', 'restocked', 'cant_sell'], default: 'waiting' },
    loss: { type: Number, default: 0 },
    claim: { type: Mixed, default: null }, // { at, by } when claimed from the courier
    done_at: { type: Date, default: null },
  });

  // A shop's courier account. Keys are encrypted with TOKEN_ENCRYPTION_KEY like channel tokens.
  const courierAccount = S({
    courier: { type: String, required: true },
    credentials: { type: String, default: '' },
    auto_book: { type: Boolean, default: false },
    // CRR-02: the secret part of this courier's tracking webhook address, and when it last posted.
    webhook_token: { type: String, default: null, index: true },
    webhook_last_at: { type: Date, default: null },
    connected: { type: Boolean, default: false },
    pickup: { type: String, default: '' },
  });
  courierAccount.index({ workspace_id: 1, courier: 1 }, { unique: true });

  // bKash / Nagad payments customers say they sent (TrxID or screenshot), waiting for approval.
  const payment = S({
    order_id: { type: Number, default: null },
    booking_id: { type: Number, default: null },
    method: { type: String, required: true },
    amount: { type: Number, required: true },
    expected: { type: Number, default: null },
    trx_id: { type: String, default: '' },
    from_number: { type: String, default: '' },
    screenshot: { type: String, default: '' },
    status: { type: String, enum: ['waiting', 'approved', 'rejected'], default: 'waiting' },
    decided_by: { type: Number, default: null },
    decided_at: { type: Date, default: null },
    reject_reason: { type: String, default: '' },
    source: { type: String, default: 'bill' }, // bill | chat | team | gateway
    gateway: { type: String, default: '' }, // PAY-02: sslcommerz | bkash | nagad when paid online (already checked with the gateway)
  });

  // UX-04: an announcement added by HeyQuicky's team (release notes in code live in announcements.js).
  const announcement = new Schema({
    _id: numericId,
    kind: { type: String, enum: ['new', 'improved', 'fixed'], default: 'new' },
    title: { en: String, bn: String },
    body: { en: String, bn: String },
    link: { type: String, default: '' },
    video: { type: String, default: '' },
    seconds: { type: Number, default: 0 },
    bar: { type: Boolean, default: false },
    date: { type: Date, default: () => new Date(), index: true },
    asked_by: { type: [Number], default: [] }, // shops that asked for it ("You asked for this")
    published: { type: Boolean, default: true },
    // AC-06: who sees it (all shops, some plans, some business types, or shops with a courier connected), whether it
    // lights the dot on Help, and who wrote it. `date` is when it goes out; a future date means scheduled.
    audience: { kind: { type: String, enum: ['all', 'plan', 'type', 'courier'], default: 'all' }, values: { type: [String], default: [] } },
    help_dot: { type: Boolean, default: true },
    created_by: { type: Number, default: null },
    created_at: createdAt,
  }, { versionKey: false });

  // AC-06: a person saw an added announcement (opened What's new, or closed its bar) and maybe clicked it.
  const announcementView = new Schema({
    announcement_id: { type: Number, required: true },
    shop_id: { type: Number, required: true },
    user_id: { type: Number, required: true },
    seen_at: { type: Date, default: () => new Date() },
    clicked_at: { type: Date, default: null },
  }, { versionKey: false });
  announcementView.index({ announcement_id: 1, user_id: 1 }, { unique: true });

  // UX-05: a feature request; shared between shops (voters), workspace_id is the shop that asked first.
  const featureRequest = S({
    created_by: { type: Number, default: null },
    title: { type: String, required: true },
    text: { type: String, default: '' },
    voice: { type: String, default: '' },
    status: { type: String, enum: ['reviewing', 'planned', 'in_progress', 'done', 'not_now'], default: 'reviewing', index: true },
    note: { en: { type: String, default: '' }, bn: { type: String, default: '' } },
    link: { type: String, default: '' },
    voters: { type: [Number], default: [], index: true },
    merged_into: { type: Number, default: null },
    feature_id: { type: String, default: null }, // FA-04: the seller feature it is about, set by staff
    released_at: { type: Date, default: null },
  });

  // HND-05: a one-time code that connects the Chrome extension (expires on its own).
  const extensionCode = new Schema({ _id: String, user_id: { type: Number, required: true }, expires_at: { type: Date, required: true, expires: 0 } }, { versionKey: false });

  // PAY-02: one online-payment link for an order or booking (advance, full payment or booking deposit).
  const checkout = S({
    order_id: { type: Number, default: null, index: true },
    booking_id: { type: Number, default: null, index: true },
    purpose: { type: String, enum: ['advance', 'full', 'deposit'], required: true },
    amount: { type: Number, required: true },
    discount: { type: Number, default: 0 },
    token: { type: String, required: true, unique: true },
    status: { type: String, enum: ['open', 'paid', 'failed', 'expired'], default: 'open' },
    gateway: { type: String, default: '' },
    external_id: { type: String, default: '', index: true },
    attempts: { type: Number, default: 0 },
    trx_id: { type: String, default: '' },
    paid_at: { type: Date, default: null },
    error: { type: String, default: '' },
  });

  // Every AI reply with its cost, so billing can list them and "Why did the AI say this?" can explain them.
  const aiReply = S({
    conversation_id: { type: Number, default: null, index: true },
    message_id: { type: Number, default: null },
    kind: { type: String, default: 'reply' }, // reply | suggest | copilot | test | followup | teach | selftest | voice
    model: { type: String, default: '' },
    input_tokens: { type: Number, default: 0 },
    output_tokens: { type: Number, default: 0 },
    cache_read_tokens: { type: Number, default: 0 },
    cache_write_tokens: { type: Number, default: 0 },
    cost: { type: Number, default: 0 }, // taka charged (real cost × USD_TO_BDT × markup), fractional
    cost_usd: { type: Number, default: 0 }, // what the model call cost HeyQuicky
    saved: { type: Number, default: 0 }, // taka saved by the cache
    summary: { type: String, default: '' },
    customer_name: { type: String, default: '' },
    steps: { type: [Mixed], default: [] },
    sources: { type: [Mixed], default: [] },
    version: { type: Number, default: null },
    rating: { type: String, default: null },
    took_ms: { type: Number, default: null },
    rated_by: { type: Number, default: null },
    // DATA-01 (admin console): one row per AI attempt, including failed and blocked ones.
    shop_id: { type: Number, default: null }, // the team (root workspace) that pays; workspace_id is the brand
    provider: { type: String, default: '' },
    channel: { type: String, default: null }, // messenger | instagram | whatsapp | comment | ...
    cost_bdt: { type: Number, default: 0 }, // what the call cost HeyQuicky in taka (cost_usd x rate, no markup)
    credit_charged: { type: Number, default: 0 }, // taka actually taken from the shop's credit
    outcome: { type: String, default: null }, // sent | handed_off | failed | blocked | drafted
    language: { type: String, default: null }, // bn | banglish | en
    message_type: { type: String, default: null }, // text | voice | photo
    guardrail_hit: { type: Boolean, default: false },
    guardrail_type: { type: String, default: null }, // credit | cap | daily_limit | window_closed | invented_price | invented_discount | invented_stock
    guardrail_detail: { type: String, default: '' }, // AI-10: the figure that looked made up, e.g. "৳1,999"
    error: { type: String, default: null },
  });
  aiReply.index({ workspace_id: 1, created_at: -1 });
  aiReply.index({ shop_id: 1, created_at: -1 });
  aiReply.index({ created_at: -1, outcome: 1 });

  // AI credit: top-ups add, replies subtract. balance_after keeps a running total.
  const creditEntry = S({
    type: { type: String, enum: ['top_up', 'ai_reply', 'refund', 'trial', 'adjust', 'grant', 'expiry'], required: true },
    amount: { type: Number, required: true },
    balance_after: { type: Number, required: true },
    method: { type: String, default: '' },
    ref: { type: String, default: '' },
    status: { type: String, default: 'done' }, // pending while a top-up payment is open
    // DATA-04 (admin console): why the credit changed, what it points at, and who did it.
    reason: { type: String, enum: ['topup', 'reply_usage', 'grant', 'refund', 'starter', 'expiry', 'correction'] },
    reference_type: { type: String, default: null }, // ai_reply | platform_payment | admin_action | ...
    reference_id: { type: Mixed, default: null },
    staff_id: { type: Number, default: null },
    note: { type: String, default: '' },
  });
  const REASON_OF = { top_up: 'topup', ai_reply: 'reply_usage', refund: 'refund', trial: 'starter', adjust: 'correction', grant: 'grant', expiry: 'expiry' };
  creditEntry.pre('validate', function setReason() {
    if (!this.reason) this.reason = REASON_OF[this.type];
  });
  creditEntry.index({ workspace_id: 1, created_at: -1 });
  creditEntry.index({ type: 1, status: 1, created_at: 1 });

  const notification = S({
    user_id: { type: Number, required: true, index: true },
    type: { type: String, required: true }, // order | handoff | escalation | mention | stock | credit | courier | system
    category: { type: String, default: 'system' }, // orders | chats | system (panel tabs)
    title: { type: String, required: true },
    body: { type: String, default: '' },
    link: { type: String, default: '' },
    actions: { type: [Mixed], default: [] },
    read_at: { type: Date, default: null },
    dismissed: { type: Boolean, default: false },
    ref: { type: String, default: '' }, // de-duplicates repeats of the same event
  });
  notification.index({ user_id: 1, created_at: -1 });

  const pushSubscription = S({
    user_id: { type: Number, required: true, index: true },
    endpoint: { type: String, required: true, unique: true },
    keys: { type: Mixed, required: true },
  });

  const audit = S({
    user_id: { type: Number, default: null },
    actor: { type: String, default: '' },
    action: { type: String, required: true },
    target: { type: String, default: '' },
    where: { type: String, default: '' },
  });
  audit.index({ workspace_id: 1, created_at: -1 });

  const passwordReset = new Schema({
    _id: String,
    user_id: { type: Number, required: true },
    code_hash: { type: String, required: true },
    channel: { type: String, default: 'email' },
    attempts: { type: Number, default: 0 },
    verified: { type: Boolean, default: false },
    expires_at: { type: Date, required: true, expires: 0 },
  }, opts);

  // People who showed interest (separate from sign-up leads, which belong to onboarding).
  const prospect = S({
    customer_id: { type: Number, default: null },
    conversation_id: { type: Number, default: null },
    name: { type: String, default: '' },
    phone: { type: String, default: '' },
    channel: { type: String, default: '' },
    product: { type: String, default: '' },
    amount: { type: Number, default: 0 },
    stage: { type: String, enum: ['new', 'contacted', 'call_scheduled', 'won', 'lost'], default: 'new' },
    temp: { type: String, enum: ['hot', 'warm', 'cold'], default: 'warm' },
    times_asked: { type: Number, default: 1 },
    why_stopped: { type: String, default: '' },
    lost_reason: { type: String, default: '' },
    owner_user_id: { type: Number, default: null },
    follow_up_at: { type: Date, default: null },
    callback_at: { type: Date, default: null },
    callback_reminded_at: { type: Date, default: null },
    outcome: { type: String, default: '' },
    order_id: { type: Number, default: null },
    last_seen_at: { type: Date, default: () => new Date() },
    // FUP-05 / FUP-08
    won_at: { type: Date, default: null },
    won_by: { type: String, default: '' }, // ai | page | team
    lost_at: { type: Date, default: null },
    winback_at: { type: Date, default: null },
    winback_by: { type: String, default: '' },
  });

  // Reminders the AI sends to people who went quiet (3 h and 20 h, at most 2, inside Meta's 24 h window).
  const followup = S({
    conversation_id: { type: Number, required: true, index: true },
    temp: { type: String, default: 'warm' },
    step: { type: Number, default: 1 },
    due_at: { type: Date, required: true },
    status: { type: String, enum: ['watching', 'sent', 'replied', 'ordered', 'skipped'], default: 'watching' },
    skip_reason: { type: String, default: '' },
    with_offer: { type: Boolean, default: false },
    sent_at: { type: Date, default: null },
  });

  // FUP-07: an offer one customer received (follow-up discount, a broadcast or review coupon) and until when.
  // code is empty for personal discounts, which are applied to their next order automatically.
  const offer = S({
    customer_id: { type: Number, required: true, index: true },
    conversation_id: { type: Number, default: null },
    source: { type: String, enum: ['followup', 'broadcast', 'review', 'winback'], required: true },
    source_id: { type: Number, default: null },
    code: { type: String, default: '' },
    kind: { type: String, enum: ['percent', 'amount', 'free_delivery'], required: true },
    value: { type: Number, default: 0 },
    min_order: { type: Number, default: 0 },
    ends_at: { type: Date, required: true },
    used_at: { type: Date, default: null },
    order_id: { type: Number, default: null },
  });

  // BKG-01..03: an appointment (fitting, consultation, class). Times in UTC; shown in Dhaka time.
  const booking = S({
    customer_id: { type: Number, default: null, index: true },
    conversation_id: { type: Number, default: null },
    name: { type: String, default: '' },
    phone: { type: String, default: '' },
    service_id: { type: String, required: true },
    service: { type: String, default: '' },
    starts_at: { type: Date, required: true, index: true },
    ends_at: { type: Date, required: true },
    status: { type: String, enum: ['pending', 'confirmed', 'arrived', 'no_show', 'cancelled'], default: 'confirmed' },
    price: { type: Number, default: 0 },
    advance: { type: Mixed, default: null }, // { amount, trx_id, method, verified }
    note: { type: String, default: '' },
    source: { type: String, default: 'team' }, // ai | team
    platform: { type: String, default: '' },
    by_user_id: { type: Number, default: null },
    confirmation_sent_at: { type: Date, default: null },
    reminder_sent_at: { type: Date, default: null },
    reminder_failed: { type: String, default: '' },
  });

  // BKG-04: a price quote for custom work. The AI collects the request in chat; the shop sets the price.
  const quote = S({
    number: { type: Number, required: true },
    customer_id: { type: Number, default: null, index: true },
    conversation_id: { type: Number, default: null },
    name: { type: String, default: '' },
    title: { type: String, required: true },
    details: { type: String, default: '' },
    photos: { type: [String], default: [] },
    price: { type: Number, default: null },
    advance: { type: Number, default: 0 },
    valid_until: { type: Date, default: null },
    status: { type: String, enum: ['waiting', 'sent', 'accepted', 'declined', 'expired'], default: 'waiting' },
    sent_at: { type: Date, default: null },
    answered_at: { type: Date, default: null },
    source: { type: String, default: 'ai' },
  });

  // INT-04: one webhook delivery (queued, tried again on failure).
  const webhookDelivery = S({
    endpoint_id: { type: String, required: true, index: true },
    event: { type: String, required: true },
    event_id: { type: String, default: '' },
    payload: { type: Mixed, default: null },
    status: { type: String, enum: ['pending', 'ok', 'failed'], default: 'pending' },
    attempts: { type: Number, default: 0 },
    next_at: { type: Date, default: null, index: true },
    last_code: { type: Number, default: null },
    last_error: { type: String, default: '' },
    delivered_at: { type: Date, default: null },
  });

  // INT-04: API keys for the shop's own systems. Only a hash is kept; the key is shown once.
  const apiKey = S({
    name: { type: String, required: true },
    prefix: { type: String, required: true },
    hash: { type: String, required: true, unique: true },
    created_by: { type: Number, default: null },
    last_used_at: { type: Date, default: null },
    revoked_at: { type: Date, default: null },
  });

  // TRN-06: one self-test run of every taught answer.
  const selfTestRun = S({
    trigger: { type: String, default: 'manual' }, // weekly | publish | manual
    version: { type: Number, default: null },
    status: { type: String, enum: ['running', 'done'], default: 'running' },
    started_at: { type: Date, default: () => new Date() },
    finished_at: { type: Date, default: null },
    tested: { type: Number, default: 0 },
    passed: { type: Number, default: 0 },
    broke: { type: Number, default: 0 },
    results: { type: [Mixed], default: [] }, // [{ taught_id, question, expected, reply, pass, note, newly_broken, broke_after }]
  });

  // CMT-06: a post written in the Content studio (by the AI or the team), scheduled for the Page / Instagram.
  const contentPost = S({
    product_id: { type: Number, default: null },
    topic: { type: String, default: '' },
    tone: { type: String, default: 'warm' },
    text: { type: String, required: true },
    image: { type: String, default: '' },
    platforms: { type: [String], default: ['facebook'] },
    link_product: { type: Boolean, default: false },
    status: { type: String, enum: ['draft', 'scheduled', 'posting', 'posted', 'ready', 'failed'], default: 'draft' },
    scheduled_at: { type: Date, default: null, index: true },
    posted_at: { type: Date, default: null },
    external: { type: Mixed, default: {} }, // { facebook: post id, instagram: media id }
    error: { type: String, default: '' },
    source: { type: String, default: 'team' }, // ai | team
    created_by: { type: Number, default: null },
  });

  const broadcast = S({
    audience: { type: Mixed, default: {} },
    format: { type: String, default: 'text' },
    content: { type: Mixed, default: {} },
    scheduled_at: { type: Date, default: null },
    status: { type: String, default: 'draft' },
    stats: { type: Mixed, default: { recipients: 0, sent: 0, replied: 0, ordered: 0 } },
    recipients: { type: [Number], default: [] },
    sent_at: { type: Date, default: null },
    created_by: { type: Number, default: null },
  });

  // What the AI knows, written or spoken in plain language.
  const knowledge = S({
    kind: { type: String, default: 'faq' },
    title: { type: String, default: '' },
    text: { type: String, required: true },
    source: { type: String, default: 'owner' },
  });
  const aiRule = S({
    text: { type: String, required: true },
    category: { type: String, default: 'tone' },
    enabled: { type: Boolean, default: true },
    author: { type: String, default: '' },
  });
  const taughtAnswer = S({
    question: { type: String, required: true },
    answer: { type: String, required: true },
    when: { type: [String], default: [] },
    attach: { type: [String], default: [] },
    from_message_id: { type: Number, default: null },
    reason: { type: String, default: '' }, // what was wrong with the AI's reply (Teach popup, TRN-02)
    version: { type: Number, default: null },
  });
  const unanswered = S({
    question: { type: String, required: true },
    key: { type: String, required: true },
    topic: { type: String, default: '' },
    count: { type: Number, default: 1 },
    last_asked_at: { type: Date, default: () => new Date() },
    status: { type: String, enum: ['open', 'ignored', 'taught'], default: 'open' },
  });
  unanswered.index({ workspace_id: 1, key: 1 }, { unique: true });

  // SUP-02: a question the seller help bot couldn't answer from the help articles. workspace_id is the main shop.
  const helpGap = S({
    user_id: { type: Number, default: null },
    question: { type: String, required: true },
    key: { type: String, required: true, index: true },
    lang: { type: String, default: 'en' },
  });
  helpGap.index({ created_at: -1 });
  const aiVersion = S({
    number: { type: Number, required: true },
    summary: { type: String, required: true },
    by_name: { type: String, default: '' },
    source: { type: String, default: '' },
    snapshot: { type: Mixed, default: {} },
    tests: { type: Mixed, default: null },
  });

  const ticket = S({
    number: { type: Number, required: true },
    customer_id: { type: Number, default: null },
    conversation_id: { type: Number, default: null },
    order_id: { type: Number, default: null },
    title: { type: String, required: true },
    type: { type: String, default: 'complaint' },
    act_now: { type: Boolean, default: false },
    reason: { type: String, default: '' },
    owner_user_id: { type: Number, default: null },
    status: { type: String, default: 'open' },
    resolution: { type: String, default: '' },
    resolution_kind: { type: String, default: '' }, // refunded | exchanged | replaced | resent | explained | other
    timeline: { type: [Mixed], default: [] },
    solved_at: { type: Date, default: null },
  });

  const comment = S({
    channel_id: { type: Number, required: true },
    post_id: { type: Number, required: true, index: true },
    external_id: { type: String, required: true },
    parent_external_id: { type: String, default: null },
    author_name: { type: String, default: '' },
    author_external_id: { type: String, default: '' },
    text: { type: String, default: '' },
    status: { type: String, default: 'needs_you' }, // needs_you | ai_replied | replied | hidden
    hidden_reason: { type: String, default: '' },
    public_reply: { type: String, default: '' },
    dm_sent: { type: Boolean, default: false },
    // CMT-03: the private reply's recipient (Messenger PSID / Instagram ID) and time, and the one reminder.
    dm_recipient_id: { type: String, default: '' },
    dm_at: { type: Date, default: null },
    reminded_at: { type: Date, default: null },
    remind_skipped: { type: String, default: '' }, // 'replied' when no reminder was needed
    replied_by: { type: String, default: '' },
    ai_tried_at: { type: Date, default: null }, // the AI looked at it once (CMT-01), so it never answers twice
    ai_reason: { type: String, default: '' }, // why the AI left it for the team
  });
  comment.index({ external_id: 1 }, { unique: true });

  // Size charts the AI sends when someone asks "what size am I?" (CAT-05). The editor comes in Phase 2.
  const sizeChart = S({
    name: { type: String, required: true },
    unit: { type: String, default: 'inch' },
    columns: { type: [String], default: [] },
    rows: { type: [[String]], default: [] },
    how_to: { type: String, default: '' }, // "How to measure", sent with the chart
    image: { type: String, default: '' }, // the shop's own chart picture (/files/…), sent instead of the table
    categories: { type: [String], default: [] }, // products in these categories use this chart
    token: { type: String, default: null }, // public chart page /size/:token
  });

  const post = S({
    channel_id: { type: Number, required: true },
    external_id: { type: String, required: true },
    platform: { type: String, default: 'facebook' },
    caption: { type: String, default: '' },
    image: { type: String, default: '' },
    product_ids: { type: [Number], default: [] },
    match: { type: String, default: 'none' }, // linked | ai_match | none
    suggested_ids: { type: [Number], default: [] }, // products the AI or the caption suggests, waiting for the shop to confirm (CAT-06)
    match_source: { type: String, default: '' }, // caption | ai
    match_confidence: { type: String, default: '' }, // high | medium | low | none
    product_sources: { type: Mixed, default: {} }, // productId → you | ai | caption ("Linked by you" / "Found by AI")
    synced_at: { type: Date, default: null },
    rules: { type: Mixed, default: { hide_spam: true, hide_phones: true, remind_once: false, react_followup: false } },
    comment_count: { type: Number, default: 0 },
    posted_at: { type: Date, default: () => new Date() },
  });
  post.index({ channel_id: 1, external_id: 1 }, { unique: true });

  // Discount codes (ORD-05). The AI and the order form apply them; usage is counted here.
  const coupon = S({
    code: { type: String, required: true },
    type: { type: String, enum: ['percent', 'amount', 'free_delivery'], required: true },
    value: { type: Number, default: 0 },
    min_order: { type: Number, default: 0 },
    max_uses: { type: Number, default: null },
    used: { type: Number, default: 0 },
    starts_at: { type: Date, default: null },
    ends_at: { type: Date, default: null },
    audience: { type: String, default: 'everyone' },
    segment_id: { type: Number, default: null }, // audience "segment": only its members (CRM-04 Give coupon)
    ai_may_mention: { type: Boolean, default: true },
    active: { type: Boolean, default: true },
  });
  coupon.index({ workspace_id: 1, code: 1 }, { unique: true });

  // Tags & segments (CRM-04): manual tags with a colour, and saved customer groups.
  const tag = S({
    name: { type: String, required: true },
    colour: { type: String, default: 'gray' },
  });
  tag.index({ workspace_id: 1, name: 1 }, { unique: true });
  const segment = S({
    name: { type: String, required: true },
    conditions: { type: Mixed, default: [] }, // [{ field, op, value }], all must match
    last_count: { type: Number, default: 0 },
  });

  // Uploaded photos and voice notes (kept in MongoDB, the one store that survives redeploys).
  const file = new Schema({ _id: String, workspace_id: ws, type: String, size: Number, name: String, data: Buffer, created_at: createdAt }, opts);

  return {
    files: conn.model('File', file, 'files'),
    sizeCharts: conn.model('SizeChart', sizeChart, 'size_charts'),
    coupons: conn.model('Coupon', coupon, 'coupons'),
    customers: conn.model('Customer', customer, 'customers'),
    notes: conn.model('Note', note, 'notes'),
    orderEvents: conn.model('OrderEvent', orderEvent, 'order_events'),
    consignments: conn.model('Consignment', consignment, 'consignments'),
    payouts: conn.model('Payout', payout, 'payouts'),
    capiEvents: conn.model('CapiEvent', capiEvent, 'capi_events'),
    returns: conn.model('Return', returnItem, 'returns'),
    courierAccounts: conn.model('CourierAccount', courierAccount, 'courier_accounts'),
    payments: conn.model('Payment', payment, 'payments'),
    checkouts: conn.model('Checkout', checkout, 'checkouts'),
    extensionCodes: conn.model('ExtensionCode', extensionCode, 'extension_codes'),
    announcements: conn.model('Announcement', announcement, 'announcements'),
    announcementViews: conn.model('AnnouncementView', announcementView, 'announcement_views'),
    featureRequests: conn.model('FeatureRequest', featureRequest, 'feature_requests'),
    aiReplies: conn.model('AiReply', aiReply, 'ai_replies'),
    credit: conn.model('CreditEntry', creditEntry, 'credit_ledger'),
    notifications: conn.model('Notification', notification, 'notifications'),
    pushSubscriptions: conn.model('PushSubscription', pushSubscription, 'push_subscriptions'),
    audit: conn.model('Audit', audit, 'audit_log'),
    passwordResets: conn.model('PasswordReset', passwordReset, 'password_resets'),
    prospects: conn.model('Prospect', prospect, 'prospects'),
    followups: conn.model('Followup', followup, 'followups'),
    broadcasts: conn.model('Broadcast', broadcast, 'broadcasts'),
    offers: conn.model('Offer', offer, 'offers'),
    contentPosts: conn.model('ContentPost', contentPost, 'content_posts'),
    selfTestRuns: conn.model('SelfTestRun', selfTestRun, 'selftest_runs'),
    helpGaps: conn.model('HelpGap', helpGap, 'help_gaps'),
    webhookDeliveries: conn.model('WebhookDelivery', webhookDelivery, 'webhook_deliveries'),
    apiKeys: conn.model('ApiKey', apiKey, 'api_keys'),
    bookings: conn.model('Booking', booking, 'bookings'),
    quotes: conn.model('Quote', quote, 'quotes'),
    knowledge: conn.model('Knowledge', knowledge, 'knowledge'),
    aiRules: conn.model('AiRule', aiRule, 'ai_rules'),
    taughtAnswers: conn.model('TaughtAnswer', taughtAnswer, 'taught_answers'),
    unanswered: conn.model('Unanswered', unanswered, 'unanswered'),
    aiVersions: conn.model('AiVersion', aiVersion, 'ai_versions'),
    tags: conn.model('Tag', tag, 'tags'),
    segments: conn.model('Segment', segment, 'segments'),
    tickets: conn.model('Ticket', ticket, 'tickets'),
    comments: conn.model('Comment', comment, 'comments'),
    posts: conn.model('Post', post, 'posts'),
    migrations: conn.model('Migration', new Schema({ _id: String, ran_at: createdAt }, opts), 'migrations'),
  };
}
