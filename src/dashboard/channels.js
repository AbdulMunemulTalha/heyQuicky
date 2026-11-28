import { graphRequest } from '../platforms/meta.js';
import { decryptSecret } from '../secrets.js';

// Disconnecting a channel (Settings → Channels → Disconnect, and the data deletion page's promise):
// its chats, messages, contacts, comments and posts are deleted straight away. Business records (orders,
// bookings, quotes, tickets, leads, offers) stay, unlinked from the deleted chats. Meta stops sending the
// channel's events when no other channel uses the same Page or WhatsApp account.

const tail = (n) => String(n ?? '').replace(/\D/g, '').slice(-10);
// "Wofobe · +880 1647-477967" → the number's last 10 digits.
export const channelNumber = (c) => tail(c.display_number || String(c.name ?? '').split('·').pop());

async function unsubscribe(db, config, channel, fetchImpl) {
  if (config.dryRun || !channel.access_token) return 'skipped';
  const base = `https://graph.facebook.com/${config.meta.graphVersion}`;
  let target = null;
  if (channel.platform === 'whatsapp' && channel.waba_id) {
    const shared = await db.channels.countDocuments({ _id: { $ne: channel._id }, waba_id: channel.waba_id });
    if (!shared) target = channel.waba_id;
  } else if (['messenger', 'instagram'].includes(channel.platform)) {
    const pageId = channel.platform === 'messenger' ? channel.external_id : channel.page_id;
    // Messenger and Instagram share their Page's subscription.
    const shared = pageId ? await db.channels.countDocuments({ _id: { $ne: channel._id }, $or: [{ platform: 'messenger', external_id: pageId }, { page_id: pageId }] }) : 1;
    if (!shared) target = pageId;
  }
  if (!target) return 'shared';
  try {
    await graphRequest(`${base}/${target}/subscribed_apps`, { method: 'DELETE', accessToken: decryptSecret(channel.access_token, config.tokenKey), fetchImpl });
    return 'unsubscribed';
  } catch (err) {
    // The token may already be gone (the person removed the app on Facebook); the channel is removed anyway.
    console.warn(`channel ${channel._id}: could not unsubscribe from Meta — ${err.message}`);
    return 'failed';
  }
}

export async function removeChannel(db, config, channel, { fetchImpl = globalThis.fetch, meta = true } = {}) {
  const meta_ = meta ? await unsubscribe(db, config, channel, fetchImpl) : 'skipped';
  const convIds = (await db.conversations.find({ channel_id: channel._id }, { _id: 1 }).lean()).map((c) => c._id);
  const byConv = { conversation_id: { $in: convIds } };
  const [messages] = await Promise.all([
    db.messages.deleteMany(byConv),
    db.followups.deleteMany(byConv),
    db.aiReplies.deleteMany(byConv),
    ...['orders', 'bookings', 'quotes', 'tickets', 'prospects', 'offers'].map((m) => db[m]?.updateMany(byConv, { $set: { conversation_id: null } })),
  ]);
  const [conversations, contacts, comments, posts] = await Promise.all([
    db.conversations.deleteMany({ channel_id: channel._id }),
    db.contacts.deleteMany({ channel_id: channel._id }),
    db.comments.deleteMany({ channel_id: channel._id }),
    db.posts.deleteMany({ channel_id: channel._id }),
  ]);
  await db.channels.deleteOne({ _id: channel._id });
  return { meta: meta_, conversations: conversations.deletedCount, messages: messages.deletedCount, contacts: contacts.deletedCount, comments: comments.deletedCount, posts: posts.deletedCount };
}

// After a WhatsApp number is connected again under a new ID (Meta gives a re-added number a new one), the old
// entry for the same number is left behind. Remove it if it has no chats; one with chats is kept for its history.
export async function removeStaleWhatsapp(db, config, workspaceId, keepId, displayNumber, opts = {}) {
  const number = tail(displayNumber);
  if (!number) return [];
  const others = await db.channels.find({ workspace_id: workspaceId, platform: 'whatsapp', _id: { $ne: keepId } }).lean();
  const removed = [];
  for (const c of others) {
    if (channelNumber(c) !== number) continue;
    if (await db.conversations.countDocuments({ channel_id: c._id })) continue;
    await removeChannel(db, config, c, { ...opts, meta: false });
    removed.push(c._id);
  }
  return removed;
}
