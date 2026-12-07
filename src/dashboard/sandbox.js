import { randomBytes } from 'node:crypto';
import { InboxError } from '../inbox.js';
import { sandboxOn } from './aiMode.js';
import { seedNokshi, wipe } from './demoSeed.js';

// ONB-09 · Sandbox demo shop. A visitor who hasn't signed up gets their own throwaway copy of Nokshi Threads
// (the demo seed, with settings.sandbox = true) and is signed in to it for a few hours. The channels have no
// tokens and the couriers no keys, so nothing reaches Meta or a courier; anything that would reach a real person,
// cost AI credit or touch real accounts is refused below. Sandbox shops are wiped after SANDBOX_HOURS.

export const SANDBOX_HOURS = 6;
export const isSandbox = (workspace) => Boolean(workspace?.settings?.sandbox);

export async function startSandbox(db, { lead = null } = {}) {
  if (!sandboxOn()) throw new InboxError(404, 'The demo shop is switched off');
  const email = `demo-${randomBytes(9).toString('base64url').toLowerCase()}@demo.heyquicky.com`;
  const { workspaceId, ownerId } = await seedNokshi(db, { sandbox: true, email, password: randomBytes(24).toString('base64url') });
  await db.workspaces.updateOne({ _id: workspaceId }, { $set: { 'settings.sandbox_lead': lead, 'settings.sandbox_expires_at': new Date(Date.now() + SANDBOX_HOURS * 3_600_000) } });
  return { workspaceId, ownerId };
}

// Wipes sandbox shops past their time (run every 30 minutes from server.js).
export async function cleanupSandboxes(db, { now = new Date() } = {}) {
  const old = await db.workspaces.find({ 'settings.sandbox': true, 'settings.sandbox_expires_at': { $lt: now } }, { _id: 1 }).lean();
  for (const ws of old) await wipe(db, ws._id);
  return old.length;
}

// Writes a demo visitor may not make: connecting accounts, inviting people, money, sharing data, and anything that
// calls the AI (it costs credit and the demo shows the AI's work through the seeded chats instead).
const BLOCKED = [
  /^\/settings\/(channels|team|billing|plan|couriers|payments)(\/|$)/,
  /^\/(payments\/gateway|money\/payouts|integrations|profile|brands|ext|extension|help)(\/|$)/,
  /^\/catalog\/(shopify|woo|store)(\/|$)/,
  /^\/inbox\/[^/]+\/(ask|draft|adapt)$/,
  /^\/agent\/(test|preview)$/,
  /^\/training\/(selftest|transcribe|rules\/preview)(\/|$)/,
  /^\/content\/(write|posts\/[^/]+\/publish)$/,
];
export const sandboxBlocked = (method, path) => method !== 'GET' && method !== 'HEAD' && BLOCKED.some((re) => re.test(path));

// Wraps the dashboard's auth middleware: after sign-in, refuses the writes above in a sandbox shop
// (the shop is looked up only for those writes).
export function sandboxGuard(db, auth) {
  return (req, res, next) => auth(req, res, async (err) => {
    if (err) return next(err);
    try {
      if (!sandboxBlocked(req.method, req.dashPath ?? req.path) || !req.user?.workspace_id) return next();
      const ws = await db.workspaces.findById(req.user.workspace_id, { settings: 1 }).lean();
      if (!isSandbox(ws)) return next();
      res.status(403).json({ error: 'This is a demo shop, so this is switched off. Create your free shop to use it.', code: 'demo_shop' });
    } catch (e) { next(e); }
  });
}

// For routes outside /api/dash that a demo shop may never use at all (connecting Facebook or WhatsApp).
export function refuseSandbox(db) {
  return async (req, res, next) => {
    try {
      const ws = req.user?.workspace_id ? await db.workspaces.findById(req.user.workspace_id, { settings: 1 }).lean() : null;
      if (!isSandbox(ws)) return next();
      res.status(403).json({ error: 'This is a demo shop, so connecting accounts is switched off. Create your free shop to connect yours.', code: 'demo_shop' });
    } catch (e) { next(e); }
  };
}
