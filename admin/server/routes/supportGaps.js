import { Router } from 'express';
import { record } from '../audit.js';
import { need } from '../permissions.js';
import { scrub } from './aiQuality.js';

// SUP-02 · Help bot gaps: questions the seller help bot couldn't answer from the help articles, grouped by wording,
// and the help videos planned from them.
const DAY = 86_400_000;

export async function helpGaps(db, { days = 7, now = new Date() } = {}) {
  const [groups, tasks] = await Promise.all([
    db.helpGaps.aggregate([
      { $match: { created_at: { $gte: new Date(now - days * DAY), $lt: now } } },
      { $sort: { created_at: -1 } },
      { $group: { _id: '$key', question: { $first: '$question' }, count: { $sum: 1 }, shops: { $addToSet: '$workspace_id' }, langs: { $addToSet: '$lang' }, last: { $first: '$created_at' } } },
      { $sort: { count: -1, last: -1 } },
      { $limit: 60 },
    ]),
    db.helpVideoTasks.find({}).sort({ status: -1, created_at: -1 }).limit(50).lean(),
  ]);
  const taskOf = new Map();
  for (const t of tasks) for (const k of t.keys) if (!taskOf.has(k)) taskOf.set(k, t);
  return {
    days,
    total: groups.reduce((t, g) => t + g.count, 0),
    gaps: groups.map((g) => {
      const t = taskOf.get(g._id);
      return { key: g._id, question: scrub(g.question), count: g.count, shops: g.shops.length, langs: g.langs, last: g.last, video: t ? { id: String(t._id), title: t.title, status: t.status } : null };
    }),
    videos: tasks.map((t) => ({ id: String(t._id), title: t.title, example: t.example, asked: t.asked, questions: t.keys.length, status: t.status, by: t.created_by_name, at: t.created_at, doneAt: t.done_at })),
  };
}

export function supportGapRoutes(db) {
  const router = Router();

  router.get('/support/gaps', need('view', 'see'), async (req, res) => {
    const days = [7, 30].includes(Number(req.query.days)) ? Number(req.query.days) : 7;
    res.json(await helpGaps(db, { days }));
  });

  // "Make a video": a task covering one or more grouped questions.
  router.post('/support/gaps/video', need('view'), async (req, res) => {
    const keys = [...new Set((Array.isArray(req.body?.keys) ? req.body.keys : []).map((k) => String(k).slice(0, 120)).filter(Boolean))].slice(0, 20);
    const title = String(req.body?.title ?? '').trim().slice(0, 120);
    if (!keys.length) return res.status(400).json({ error: 'Pick the questions it answers' });
    if (!title) return res.status(400).json({ error: 'Give the video a title' });
    const asked = await db.helpGaps.find({ key: { $in: keys } }, { question: 1 }).sort({ created_at: -1 }).lean();
    if (!asked.length) return res.status(400).json({ error: 'No such question' });
    const task = await db.helpVideoTasks.create({ title, keys, example: scrub(asked[0].question), asked: asked.length, created_by: req.staff.id, created_by_name: req.staff.name });
    await record(db, req, { action: 'help_video_planned', targetType: 'help_video', targetId: String(task._id), summary: `Help video to make: "${title}" (${asked.length} questions)` });
    res.status(201).json(task.toObject());
  });

  for (const state of ['done', 'todo']) {
    router.post(`/support/videos/:id/${state}`, need('view'), async (req, res) => {
      let t;
      try { t = await db.helpVideoTasks.findById(req.params.id).lean(); } catch { t = null; }
      if (!t) return res.status(404).json({ error: 'No such video' });
      await db.helpVideoTasks.updateOne({ _id: t._id }, { $set: { status: state, done_at: state === 'done' ? new Date() : null } });
      await record(db, req, { action: state === 'done' ? 'help_video_made' : 'help_video_reopened', targetType: 'help_video', targetId: String(t._id), summary: `Help video "${t.title}" ${state === 'done' ? 'made' : 'back on the list'}` });
      res.json({ ok: true });
    });
  }

  return router;
}
