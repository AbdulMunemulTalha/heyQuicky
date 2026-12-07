import { Router } from 'express';
import { parseWebhook, verifySignature } from '../platforms/meta.js';
import { parseCommentChanges, ingestComment } from '../dashboard/comments.js';
import { parsePolicyEvents, applyPolicyEvent } from '../dashboard/pageRestrictions.js';
import { parseQualityEvents, applyQualityEvent } from '../dashboard/waQuality.js';

// One callback URL serves Messenger, Instagram and WhatsApp: configure the same
// URL and verify token for all three products in the Meta app dashboard.
export function webhookRoutes(config, inbox, { db, emit = () => {}, onComment = null } = {}) {
  const router = Router();

  router.get('/webhooks/meta', (req, res) => {
    const { 'hub.mode': mode, 'hub.verify_token': token, 'hub.challenge': challenge } = req.query;
    if (mode === 'subscribe' && config.meta.verifyToken && token === config.meta.verifyToken) {
      return res.type('text/plain').send(String(challenge));
    }
    res.sendStatus(403);
  });

  router.post('/webhooks/meta', async (req, res) => {
    if (config.meta.appSecret) {
      if (!verifySignature(req.rawBody, req.get('x-hub-signature-256'), config.meta.appSecret)) {
        // Never log the secret itself; its length is enough to spot a bad paste (Meta's are 32 characters).
        console.warn(`webhook rejected: bad or missing signature (object=${req.body?.object ?? '?'}, `
          + `signature header ${req.get('x-hub-signature-256') ? 'present' : 'missing'}, `
          + `app secret length ${config.meta.appSecret.length})`);
        return res.sendStatus(401);
      }
    } else if (config.isProduction) {
      console.error('META_APP_SECRET is not set; refusing unsigned webhook');
      return res.sendStatus(500);
    }

    const { messages, statuses, history, contacts } = parseWebhook(req.body, { appId: config.meta.appId });
    const outcome = { stored: 0, ignored: 0, failed: 0 };
    for (const message of messages) {
      try {
        const result = await inbox.ingestMessage(message);
        outcome[result.ignored ? 'ignored' : 'stored'] += 1;
        // Enough to trace a message without logging what the customer wrote.
        const kinds = message.attachments.map((at) => at.type).join(',') || 'none';
        const where = result.ignored
          ? `ignored: ${result.ignored} (${message.platform} account ${message.channelExternalId})`
          : `shop ${result.conversation.workspace_id}, conversation ${result.conversation.id}`;
        console.log(`  ${message.direction === 'in' ? 'customer message' : 'sent by the page/account itself'}: `
          + `${where}, text ${message.text.length} chars, attachments ${kinds}`);
      } catch (err) {
        outcome.failed += 1;
        console.error('Failed to store webhook message', message.messageId, err);
      }
    }
    for (const status of statuses) {
      try {
        await inbox.applyStatus(status);
      } catch (err) {
        console.error('Failed to store message status', status.messageId, err);
      }
    }
    // One line per delivery, without message contents.
    console.log(`webhook ${req.body?.object ?? '?'}: ${messages.length} messages (${outcome.stored} stored, `
      + `${outcome.ignored} ignored, ${outcome.failed} failed), ${statuses.length} statuses`);
    // Page and Instagram comments (screen 14).
    for (const comment of parseCommentChanges(req.body)) {
      try {
        const out = await ingestComment(db, config, comment, { emit });
        if (onComment && out.stored && out.comment.status === 'needs_you') {
          Promise.resolve(onComment(out.comment.id)).catch((err) => console.error('AI comment reply failed:', err.message));
        }
      } catch (err) {
        console.error('comment webhook failed:', err.message);
      }
    }
    // AB-02: a WhatsApp number's quality rating or messaging limit changed.
    for (const ev of parseQualityEvents(req.body)) {
      try {
        const r = await applyQualityEvent(db, config, ev, { emit });
        console.log(`whatsapp quality: ${ev.event} on ${ev.number}${r.quality ? ` -> ${r.quality.rating}` : ''}`);
      } catch (err) {
        console.error('quality webhook failed:', err.message);
      }
    }
    // CH-05: Meta blocked, warned or unblocked a Page or Instagram account.
    for (const ev of parsePolicyEvents(req.body)) {
      try {
        await applyPolicyEvent(db, ev, { emit });
        console.log(`policy enforcement: ${ev.action} on ${ev.platform} account ${ev.externalId}`);
      } catch (err) {
        console.error('policy webhook failed:', err.message);
      }
    }
    // Always acknowledge quickly, otherwise Meta retries and eventually disables the webhook.
    res.sendStatus(200);
    // History chunks can hold thousands of messages, so they are stored after answering Meta.
    if (history.length || contacts.length) {
      setImmediate(() => storeSyncedData(history, contacts).catch((err) => console.error('Failed to store synced data', err)));
    }
  });

  const findChannel = (platform, externalId) =>
    db.channels.findOne({ platform, external_id: externalId }, { workspace_id: 1 }).lean();

  // import_count is added to (history arrives in chunks); other fields are replaced.
  async function setImport(channel, { import_count: count, ...fields }) {
    const update = { $set: fields };
    if (count !== undefined) update.$inc = { import_count: count };
    await db.channels.updateOne({ _id: channel._id }, update);
    emit(channel.workspace_id, 'channels', null);
  }

  async function storeSyncedData(history, contacts) {
    for (const contact of contacts) {
      const channel = await findChannel(contact.platform, contact.channelExternalId);
      if (channel) await inbox.setContactName(channel._id, contact.contactExternalId, contact.name);
    }
    for (const chunk of history) {
      const channel = await findChannel(chunk.platform, chunk.channelExternalId);
      if (!channel) continue;
      try {
        if (chunk.declined) {
          await setImport(channel, { import_status: 'declined', import_error: chunk.error });
          console.log(`history sync for channel ${channel._id}: declined by the business`);
          continue;
        }
        const { conversations, messages } = await inbox.importHistory(channel._id, chunk.threads);
        await setImport(channel, {
          import_count: conversations,
          ...(chunk.progress === 100 ? { import_status: 'done' } : {}),
        });
        console.log(`history sync for channel ${channel._id}: ${conversations} conversations, ${messages} new messages`
          + `${chunk.progress === null ? '' : `, ${chunk.progress}% done`}`);
      } catch (err) {
        console.error('Failed to store WhatsApp history', err);
      }
    }
  }

  return router;
}
