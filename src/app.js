import { pushOrderToStore } from './dashboard/storeSync.js';
import express from 'express';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { userForToken } from './auth.js';
import { createInbox } from './inbox.js';
import { createOrders } from './orders.js';
import { createImporter } from './importer.js';
import { createAiProvider } from './ai/provider.js';
import { createAgent } from './ai/agent.js';
import { withModelSettings } from './ai/fallback.js';
import { createTranscriber } from './ai/transcribe.js';
import { onStatusChange, onCourierStatus, onAiOrder, autoBook } from './dashboard/orderOps.js';
import { createCapi } from './dashboard/capi.js';
import { createDeliveryUpdater } from './dashboard/deliveryUpdates.js';
import { recordReturn } from './dashboard/money.js';
import { apiRoutes } from './routes/api.js';
import { publicApiRoutes } from './routes/publicApi.js';
import { webhookRoutes } from './routes/webhooks.js';
import { connectRoutes } from './routes/connect.js';
import { legalRoutes } from './routes/legal.js';
import { courierHookRoutes } from './routes/courierHooks.js';
import { dashboardRoutes } from './routes/dashboard/index.js';
import { dashboardMounts } from './routes/dashboard/mounts.js';
import { createAdapters } from './adapters/index.js';
import { attachPresence } from './dashboard/presence.js';
import { fileRoute } from './routes/dashboard/savedReplies.js';
import { mountAdmin } from '../admin/server/index.js';
import { createNotifier } from './dashboard/notify.js';
import { billRoutes } from './routes/bill.js';
import { invoiceRoutes } from './dashboard/invoices.js';
import { dataExportRoutes } from './dashboard/dataExport.js';
import { widgetRoutes } from './routes/widget.js';
import { sizePageRoutes } from './routes/sizePage.js';
import { productPageRoutes } from './routes/productPage.js';
import { storefrontRoutes } from './routes/storefront.js';
import { createPostbackHandler } from './dashboard/postbacks.js';
import { createWebhooks, fireEvent, orderData, messageEvent } from './dashboard/webhooks.js';
import { payRoutes } from './routes/pay.js';
import { extensionPublicRoutes } from './routes/extension.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));
// The React dashboard, built by `npm run build`.
const CLIENT_DIR = fileURLToPath(new URL('../client/dist', import.meta.url));

// aiProvider: optional stand-in for the model provider (tests); by default it comes from config.
// env: where the admin console reads its ADMIN_* settings (tests pass their own).
export function createApp(db, config, { fetchImpl, clientDir = CLIENT_DIR, aiProvider, adapters = createAdapters(process.env, { fetchImpl }), env = process.env } = {}) {
  const app = express();
  const server = createServer(app);
  const io = new Server(server);

  const emit = (workspaceId, event, payload) => io.to(`workspace:${workspaceId}`).emit(event, payload);
  const notify = createNotifier(db, emit, adapters);
  const inbox = createInbox(db, config, { emit, fetchImpl });
  const orders = createOrders(db, inbox, { emit, notify });
  const importer = createImporter(db, config, inbox, { fetchImpl, emit });
  // AIQ-11 / ST-02: with no provider passed in, replies go through the model settings and the fallback switch
  // (the main model, or the backup when the switch is on).
  const provider = aiProvider === undefined ? withModelSettings(db, config.ai, createAiProvider) : aiProvider;
  const agent = createAgent(db, inbox, provider, { replyDelayMs: config.ai.replyDelayMs, notify, config, emit, fetchImpl,
    transcriber: createTranscriber({ apiKey: config.ai.openaiKey, model: config.ai.transcribeModel }) });
  // INT-04: every customer message also goes to the shop's webhooks.
  inbox.setInboundHandler(async (conversationId, messageId) => {
    messageEvent(db, conversationId, messageId).catch(() => {});
    return agent.onInbound(conversationId, messageId);
  });
  const deliveryUpdates = createDeliveryUpdater(db, inbox, config, { notify });
  const capi = createCapi(db, config, { fetchImpl });
  const webhooks = createWebhooks(db, config, { fetchImpl });
  onStatusChange(db, async (order, from, to) => {
    if (to === 'returned') await recordReturn(db, order).catch((err) => console.warn(`return record for order ${order._id}: ${err.message}`));
    if (to === 'approved') autoBook(db, config, order, { emit, fetchImpl, notify }).catch((err) => console.warn(`auto-booking order ${order._id}: ${err.message}`));
    if (to === 'approved') pushOrderToStore(db, config, order, { fetchImpl }).catch((err) => console.warn(`store order ${order._id}: ${err.message}`));
    capi.onStatus(order, from, to).catch((err) => console.warn(`Conversions API for order ${order._id}: ${err.message}`));
    fireEvent(db, order.workspace_id, 'order.status_changed', { ...orderData(order, { publicUrl: config.publicUrl }), previous_status: from }).catch(() => {});
    return deliveryUpdates.onStatus(order, from, to);
  });
  onAiOrder(db, capi.onAiOrder);
  onCourierStatus(db, deliveryUpdates.onCourier);
  inbox.setPostbackHandler(createPostbackHandler(db, inbox, { notify, emit, publicUrl: config.publicUrl }));

  io.use(async (socket, next) => {
    try {
      const user = await userForToken(db, socket.handshake.auth?.token);
      if (!user) return next(new Error('unauthorized'));
      socket.data.user = user;
      socket.join(`workspace:${user.workspace_id}`);
      next();
    } catch (err) {
      next(err);
    }
  });

  attachPresence(io);

  app.disable('x-powered-by');
  // The admin console answers only on ADMIN_HOST; this must come before every other route.
  const admin = mountAdmin(app, { db, notify, adapters, env, config, agent, ...(fetchImpl ? { fetchImpl } : {}) });
  // Keep the raw body so webhook signatures can be checked against the exact bytes.
  app.use(express.json({ limit: '1mb', verify: (req, _res, buf) => { req.rawBody = buf; } }));
  app.get('/healthz', (_req, res) => res.json({ ok: true }));
  app.get('/files/:id', fileRoute(db));
  app.use(webhookRoutes(config, inbox, { db, emit, onComment: agent.replyToComment }));
  app.use(connectRoutes(db, config, { fetchImpl, emit, importer }));
  app.use(legalRoutes(config));
  app.use(courierHookRoutes(db, { emit, notify }));
  // Customer bill pages (screen 20): public, behind each order's unguessable link.
  app.use(billRoutes(db, config, { notify }));
  // HeyQuicky invoices for shops (BC-08): public, behind each invoice's unguessable link.
  app.use(invoiceRoutes(db, config));
  // A shop's data export (AB-06): public, behind an unguessable link that expires.
  app.use(dataExportRoutes(db));
  app.use(payRoutes(db, config, { inbox, notify, fetchImpl }));
  app.use(extensionPublicRoutes(db, config));
  app.use(sizePageRoutes(db));
  app.use(productPageRoutes(db, config, { inbox, notify }));
  app.use(storefrontRoutes(db, config));
  app.use(widgetRoutes(db, config, inbox));
  app.use('/api/dash', dashboardRoutes(db, config, { adapters, inbox, orders, agent, importer, emit, notify, io, fetchImpl, webhooks, mounts: dashboardMounts }));
  // INT-04: the shop's own API (API keys), before the dashboard's /api routes.
  app.use('/api/v1', publicApiRoutes(db, config, { notify }));
  app.use('/api', apiRoutes(db, config, inbox, orders, importer, agent, { fetchImpl }));
  // The dashboard is a single page; its assets live under /app/assets.
  app.use('/app', express.static(clientDir, { index: false }));
  app.get(['/app', '/app/'], (_req, res) => {
    if (!existsSync(join(clientDir, 'index.html'))) {
      return res.status(503).type('text/plain').send('The dashboard has not been built yet. Run: npm run build');
    }
    res.sendFile('index.html', { root: clientDir });
  });
  // A built file that doesn't exist (an old screen file after a deploy) is a 404, never the page itself: the app then
  // offers a reload, and the offline cache can't store the page under a script's name (UX-12).
  app.get('/app/assets/{*rest}', (_req, res) => res.status(404).type('text/plain').send('Not found'));
  // Dashboard deep links (/app/orders/1051 …) load the same single page.
  app.get('/app/{*rest}', (_req, res, next) => {
    if (!existsSync(join(clientDir, 'index.html'))) return next();
    res.sendFile('index.html', { root: clientDir });
  });
  app.get('/bn', (_req, res) => res.sendFile('bn.html', { root: PUBLIC_DIR }));
  app.use(express.static(PUBLIC_DIR));

  return { app, server, io, admin, inbox, orders, importer, agent, adapters, notify, deliveryUpdates, webhooks };
}
