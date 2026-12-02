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

  const models = {
    adminUsers: conn.model('AdminUser', adminUser, 'admin_users'),
    adminSessions: conn.model('AdminSession', adminSession, 'admin_sessions'),
    adminActions: conn.model('AdminAction', adminAction, 'admin_actions'),
  };
  // Raw driver calls skip Mongoose hooks, so they are closed off too.
  const coll = models.adminActions.collection;
  for (const op of ['updateOne', 'updateMany', 'replaceOne', 'deleteOne', 'deleteMany', 'findOneAndUpdate',
    'findOneAndReplace', 'findOneAndDelete', 'bulkWrite', 'drop']) {
    Object.defineProperty(coll, op, { value: () => Promise.reject(new Error('admin_actions is append-only')), configurable: false });
  }
  return models;
}
