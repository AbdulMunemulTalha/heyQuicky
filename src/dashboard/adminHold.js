import { teamId } from './brands.js';

// AC-02 / SHP-14: HeyQuicky staff can pause a shop's AI or broadcasts, or suspend the shop.
// Returns why the shop can't do `kind` ('ai' | 'broadcasts') right now, or null when it can.
export function holdOf(state, kind, now = new Date()) {
  const a = state ?? {};
  if (a.suspended_at) return { type: 'suspended', reason: a.suspend_reason || '' };
  const until = kind === 'ai' ? a.ai_paused_until : a.broadcasts_paused_until;
  if (until && new Date(until) > now) return { type: 'paused', reason: a.pause_reason || '', until: new Date(until) };
  return null;
}

export async function adminHold(db, workspaceId, kind, now = new Date()) {
  const root = await teamId(db, workspaceId);
  const ws = await db.workspaces.findById(root, { admin_state: 1 }).lean();
  return holdOf(ws?.admin_state, kind, now);
}

// For the seller dashboard banner: what's paused or suspended, if anything.
export function holdBanner(state, now = new Date()) {
  const ai = holdOf(state, 'ai', now);
  const broadcasts = holdOf(state, 'broadcasts', now);
  if (!ai && !broadcasts) return null;
  if (ai?.type === 'suspended') return { type: 'suspended', reason: ai.reason };
  const forever = (d) => d && d.getUTCFullYear() >= 9999;
  const until = [ai?.until, broadcasts?.until].filter(Boolean).sort((x, y) => x - y)[0] ?? null;
  return { type: 'paused', what: ai && broadcasts ? 'both' : ai ? 'ai' : 'broadcasts', reason: (ai ?? broadcasts).reason, until: forever(until) ? null : until };
}
