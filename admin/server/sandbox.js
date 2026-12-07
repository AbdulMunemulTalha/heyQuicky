// ONB-09 demo shops: throwaway copies of the demo seed (settings.sandbox = true) that visitors try for a few hours
// before signing up. They look like a live shop with chats and orders, so every count, stat, billing list and
// abuse scan in the admin console leaves them out.
export const REAL_SHOP = { 'settings.sandbox': { $ne: true } };

export const demoShopIds = (db) => db.workspaces.distinct('_id', { 'settings.sandbox': true });

// A match fragment that drops rows belonging to demo shops. Spread it into a find or $match.
export async function notDemo(db, field = 'workspace_id') {
  const ids = await demoShopIds(db);
  return ids.length ? { [field]: { $nin: ids } } : {};
}

// Messages don't always carry workspace_id (the demo seed leaves it out), so these also go by conversation.
export async function notDemoMessages(db) {
  const ids = await demoShopIds(db);
  if (!ids.length) return {};
  const convs = await db.conversations.distinct('_id', { workspace_id: { $in: ids } });
  return { workspace_id: { $nin: ids }, conversation_id: { $nin: convs } };
}
