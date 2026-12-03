import { Router } from 'express';
import { record } from '../audit.js';
import { need } from '../permissions.js';
import { pauseBroadcasts } from '../alerts.js';

const STATUS = { open: { status: { $ne: 'resolved' } }, new: { status: 'open' }, handling: { status: 'handling' }, resolved: { status: 'resolved' }, all: {} };
const view = (a) => ({
  id: a._id, rule: a.rule, title: a.title, summary: a.summary, detail: a.detail, severity: a.severity, kind: a.kind, shopId: a.shop_id,
  status: a.status, handler: a.handler_name, snoozedUntil: a.snoozed_until, message: a.message, sentTo: a.sent_to, payload: a.payload,
  timeline: a.timeline, at: a.created_at, lastSeen: a.last_seen_at, resolvedAt: a.resolved_at, resolvedBy: a.resolved_by,
});

// AL-13: the alerts inbox. Anyone who can see screens can read it; Founder and Support act on it.
export function alertRoutes(db, { notify = null } = {}) {
  const router = Router();

  router.get('/alerts', need('view', 'see'), async (req, res) => {
    const filter = STATUS[req.query.status] ?? STATUS.open;
    const [list, counts] = await Promise.all([
      db.alerts.find(filter).sort({ created_at: -1, _id: -1 }).limit(200).lean(),
      db.alerts.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    ]);
    const c = Object.fromEntries(counts.map((x) => [x._id, x.n]));
    res.json({ alerts: list.map(view), counts: { open: (c.open ?? 0) + (c.handling ?? 0), new: c.open ?? 0, handling: c.handling ?? 0, resolved: c.resolved ?? 0 } });
  });

  router.get('/alerts/count', need('view', 'see'), async (_req, res) => {
    const now = new Date();
    res.json({ open: await db.alerts.countDocuments({ status: 'open', $or: [{ snoozed_until: null }, { snoozed_until: { $lte: now } }] }) });
  });

  async function act(req, res, fn) {
    const a = await db.alerts.findById(Number(req.params.id)).lean();
    if (!a) return res.status(404).json({ error: 'No such alert' });
    const out = await fn(a, { at: new Date(), by: req.staff.name });
    if (res.headersSent) return;
    const fresh = await db.alerts.findById(a._id).lean();
    res.json(out ?? view(fresh));
  }

  router.post('/alerts/:id/handle', need('pause'), (req, res) => act(req, res, async (a, t) => {
    if (a.status === 'resolved') return res.status(409).json({ error: 'Already resolved' });
    await db.alerts.updateOne({ _id: a._id }, { $set: { status: 'handling', handler_id: req.staff.id, handler_name: req.staff.name }, $push: { timeline: { ...t, text: `${req.staff.name} is handling it` } } });
    return null;
  }));

  router.post('/alerts/:id/resolve', need('pause'), (req, res) => act(req, res, async (a, t) => {
    if (a.status === 'resolved') return null;
    const note = String(req.body?.note ?? '').trim().slice(0, 300);
    await db.alerts.updateOne({ _id: a._id }, { $set: { status: 'resolved', open_key: null, resolved_at: t.at, resolved_by: req.staff.name, ...(a.rule === 'AL-08' ? { 'payload.cancelled': true } : {}) },
      $push: { timeline: { ...t, text: `Resolved by ${req.staff.name}${note ? `: ${note}` : ''}` } } });
    await record(db, req, { action: 'alert_resolved', shopId: a.shop_id, targetType: 'alert', targetId: a._id, summary: `${a.rule} · ${a.title}`, reason: note });
    return null;
  }));

  router.post('/alerts/:id/snooze', need('pause'), (req, res) => act(req, res, async (a, t) => {
    const hours = Math.min(24, Math.max(1, Number(req.body?.hours) || 1));
    const until = new Date(t.at.getTime() + hours * 3_600_000);
    await db.alerts.updateOne({ _id: a._id }, { $set: { snoozed_until: until }, $push: { timeline: { ...t, text: `Snoozed for ${hours}h by ${req.staff.name}` } } });
    return null;
  }));

  // AL-08: stop the automatic pause, or pause the shop's broadcasts now.
  router.post('/alerts/:id/cancel-pause', need('pause'), (req, res) => act(req, res, async (a, t) => {
    if (a.rule !== 'AL-08') return res.status(400).json({ error: 'Only broadcast alerts pause by themselves' });
    if (a.payload?.paused) return res.status(409).json({ error: 'Already paused. Resume the shop from its page' });
    await db.alerts.updateOne({ _id: a._id }, { $set: { 'payload.cancelled': true }, $push: { timeline: { ...t, text: `${req.staff.name} stopped the automatic pause` } } });
    await record(db, req, { action: 'alert_pause_cancelled', shopId: a.shop_id, targetType: 'alert', targetId: a._id, summary: `${a.rule} · ${a.title}`, reason: String(req.body?.reason ?? '') });
    return null;
  }));

  router.post('/alerts/:id/pause-now', need('pause'), (req, res) => act(req, res, async (a) => {
    if (a.rule !== 'AL-08' || !a.shop_id) return res.status(400).json({ error: 'This alert has no broadcast to pause' });
    if (a.payload?.paused) return null;
    await pauseBroadcasts(db, a, { staff: req.staff, reason: String(req.body?.reason ?? '').trim() || `Paused from alert: ${a.summary}`, notify, req });
    return null;
  }));

  return router;
}
