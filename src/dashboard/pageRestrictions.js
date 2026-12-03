import { connectionEvent } from '../telemetry.js';

// CH-05: Meta tells us when it blocks, warns or unblocks a Page or Instagram account through the
// `messaging_policy_enforcement` webhook field. The app subscribes to that field only when
// META_POLICY_WEBHOOK=1 (the field has to be turned on in the Meta app first).
//   { object: 'page', entry: [{ id, messaging: [{ recipient: { id }, policy_enforcement: { action, reason } }] }] }
export function parsePolicyEvents(body) {
  const object = body?.object;
  if (object !== 'page' && object !== 'instagram') return [];
  const platform = object === 'page' ? 'messenger' : 'instagram';
  const out = [];
  for (const entry of body.entry ?? []) {
    for (const m of entry.messaging ?? []) {
      const p = m.policy_enforcement;
      if (!p?.action) continue;
      out.push({
        platform,
        externalId: String(m.recipient?.id ?? entry.id ?? ''),
        action: String(p.action).toLowerCase(),
        reason: p.reason ? String(p.reason).slice(0, 300) : '',
        at: m.timestamp ? new Date(Number(m.timestamp)) : new Date(),
      });
    }
  }
  return out.filter((e) => e.externalId);
}

// Stores the restriction on the channel and records a connection event the admin console reads.
export async function applyPolicyEvent(db, ev, { emit = () => {} } = {}) {
  const channel = await db.channels.findOne({ platform: ev.platform, external_id: ev.externalId }).lean();
  if (!channel) return { ignored: 'unknown account' };
  const unblocked = ev.action === 'unblock';
  const restriction = unblocked ? null : { action: ev.action, reason: ev.reason, at: ev.at };
  await db.channels.updateOne({ _id: channel._id }, { $set: { meta_restricted: restriction } });
  connectionEvent(db, {
    workspaceId: channel.workspace_id, channelId: channel._id, platform: channel.platform, externalId: channel.external_id,
    status: unblocked ? 'ok' : ev.action === 'block' ? 'broken' : 'warning',
    event: unblocked ? 'unrestricted' : 'restricted', errorCode: unblocked ? null : `policy_${ev.action}`,
    errorMessage: unblocked ? null : `Restricted by Meta${ev.reason ? `: ${ev.reason}` : ''}`,
  });
  emit(channel.workspace_id, 'channels', null);
  return { channelId: channel._id, restriction };
}
