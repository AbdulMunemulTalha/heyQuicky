// Numbered, run-once data migrations. Each id is recorded in the `migrations` collection,
// so starting the server again never repeats one. Add new ones at the end; never edit old ones.
export const MIGRATIONS = [
  {
    id: '001-order-numbers',
    // Orders get a per-shop number (#1001…) that customers and the team see.
    async up(db) {
      const workspaces = await db.workspaces.find({}, { _id: 1 }).lean();
      for (const w of workspaces) {
        const orders = await db.orders.find({ workspace_id: w._id, number: null }, { _id: 1 }).sort({ _id: 1 }).lean();
        const ws = await db.workspaces.findById(w._id, { order_seq: 1 }).lean();
        let seq = ws.order_seq ?? 1000;
        for (const o of orders) {
          seq += 1;
          await db.orders.updateOne({ _id: o._id }, { $set: { number: seq } });
        }
        await db.workspaces.updateOne({ _id: w._id }, { $set: { order_seq: seq } });
      }
    },
  },
  {
    id: '002-customers-from-contacts',
    // One customer per existing contact, linked from its conversation, so the Customers screen isn't empty.
    async up(db) {
      const contacts = await db.contacts.find({}).lean();
      for (const c of contacts) {
        const exists = await db.customers.exists({ workspace_id: c.workspace_id, contact_ids: c._id });
        if (exists) continue;
        const customer = await db.insert(db.customers, { workspace_id: c.workspace_id, name: c.name ?? '', contact_ids: [c._id] });
        await db.conversations.updateMany({ contact_id: c._id }, { $set: { customer_id: customer.id } });
      }
    },
  },
  {
    id: '003-indexes',
    async up(db) {
      await db.orders.collection.createIndex({ workspace_id: 1, number: -1 });
      await db.messages.collection.createIndex({ text: 'text' }, { default_language: 'none' });
    },
  },
];

// Practice mode is switched off for now (aiMode.js): move shops off it once (reversible, see practice.js).
// When Practice is switched on this does nothing, and it isn't marked done, so it can still run later.
MIGRATIONS.push({
  id: '004-retire-practice',
  async up(db) {
    const { retirePractice } = await import('./practice.js');
    const r = await retirePractice(db, { log: (line) => console.log(line) });
    if (r.skipped) throw Object.assign(new Error(r.skipped), { skip: true });
  },
});

// DATA-02 (admin console): messages from before this got their shop, channel and sender, so history counts.
MIGRATIONS.push({
  id: '005-message-shop-channel',
  async up(db) {
    const convs = await db.conversations.find({}, { workspace_id: 1, channel_id: 1 }).lean();
    const platforms = new Map((await db.channels.find({}, { platform: 1 }).lean()).map((c) => [c._id, c.platform]));
    for (const c of convs) {
      const base = { conversation_id: c._id, workspace_id: null };
      const channel = platforms.get(c.channel_id) ?? null;
      await db.messages.updateMany({ ...base, direction: 'in' }, { $set: { workspace_id: c.workspace_id, channel, sender: 'customer' } });
      await db.messages.updateMany({ ...base, direction: 'out', sent_by_ai: true }, { $set: { workspace_id: c.workspace_id, channel, sender: 'ai' } });
      await db.messages.updateMany({ ...base, direction: 'out' }, { $set: { workspace_id: c.workspace_id, channel, sender: 'human' } });
    }
  },
});

// DATA-05a (admin console): top-ups from before platform_payments existed get their payment row.
MIGRATIONS.push({
  id: '006-platform-payments-from-topups',
  async up(db) {
    const STATUS = { pending: 'pending', approving: 'pending', done: 'paid', rejected: 'rejected' };
    const topups = await db.credit.find({ type: 'top_up' }).lean();
    for (const t of topups) {
      if (await db.platformPayments.exists({ credit_entry_id: t._id })) continue;
      const p = await db.insert(db.platformPayments, { shop_id: t.workspace_id, gateway: t.method || 'manual', purpose: 'topup', amount_bdt: t.amount,
        status: STATUS[t.status] ?? 'pending', trx_id: t.ref || null, credit_entry_id: t._id, created_at: t.created_at, updated_at: t.created_at });
      await db.credit.updateOne({ _id: t._id }, { $set: { reference_type: 'platform_payment', reference_id: p.id } });
    }
  },
});

// DATA-10 / LD-01 (admin console): leads from the old sign-up autosave get a stage, their key and
// their user; leads sharing a phone or email become one (the oldest is kept).
MIGRATIONS.push({
  id: '007-lead-stages',
  async up(db) {
    const leads = await db.leads.find({}).sort({ created_at: 1, _id: 1 }).lean();
    const seen = new Map();
    for (const l of leads) {
      const keys = [l.phone && `p:${l.phone}`, l.email && `e:${l.email}`].filter(Boolean);
      const keepId = keys.map((k) => seen.get(k)).find(Boolean);
      if (keepId) {
        const keep = await db.leads.findById(keepId).lean();
        const set = {};
        for (const col of ['name', 'business_name', 'phone', 'email']) if (!keep[col] && l[col]) set[col] = l[col];
        if (keep.workspace_id == null && l.workspace_id != null) Object.assign(set, { workspace_id: l.workspace_id, converted_at: l.converted_at });
        await db.leads.updateOne({ _id: keepId }, { $set: set, $addToSet: { lead_keys: l._id } });
        await db.leads.deleteOne({ _id: l._id });
        for (const k of keys) seen.set(k, keepId);
        continue;
      }
      for (const k of keys) seen.set(k, l._id);
    }
    for (const l of await db.leads.find({ $or: [{ lead_keys: { $size: 0 } }, { lead_keys: null }, { stage: null }] }).lean()) {
      const owner = l.workspace_id ? await db.users.findOne({ workspace_id: l.workspace_id, role: 'owner' }, { _id: 1 }).lean() : null;
      const stage = l.stage ?? (l.workspace_id ? 'signed_up' : 'captured');
      await db.leads.updateOne({ _id: l._id }, { $set: { stage, stage_changed_at: l.converted_at ?? l.created_at, shop_id: l.workspace_id ?? null,
        user_id: owner?._id ?? null, last_activity_at: l.updated_at ?? l.created_at }, $addToSet: { lead_keys: l._id } });
    }
  },
});

export async function runMigrations(db, { log = () => {} } = {}) {
  const done = new Set((await db.migrations.find({}, { _id: 1 }).lean()).map((m) => m._id));
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    log(`migration ${m.id}`);
    try {
      await m.up(db);
    } catch (err) {
      if (err.skip) continue; // not for now; try again next start
      throw err;
    }
    await db.migrations.create({ _id: m.id });
  }
}
