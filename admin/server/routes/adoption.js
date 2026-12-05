import { Router } from 'express';
import { need } from '../permissions.js';
import { adoptionData } from '../adoption.js';

// Feature adoption (FA-01, FA-02, FA-03). Worked out from 60 days of data, so the result is kept for 5 minutes.
const TTL = 5 * 60_000;

export function adoptionRoutes(db) {
  const router = Router();
  let cache = null;
  router.get('/adoption', need('view', 'see'), async (req, res) => {
    if (req.query.fresh === '1' || !cache || Date.now() - cache.at > TTL) cache = { at: Date.now(), data: await adoptionData(db) };
    res.json({ ...cache.data, at: new Date(cache.at) });
  });
  return router;
}
