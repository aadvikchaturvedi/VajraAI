'use strict';
const { Router } = require('express');
const { z } = require('zod');
const { requireRole } = require('../auth');
const { verifyChain } = require('../audit');

module.exports = function auditRoutes({ pool }) {
  const r = Router();
  r.use('/audit', requireRole('ADMIN'));
  r.get('/audit', async (req, res) => {
    const q = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100), before_seq: z.coerce.number().int().positive().optional(),
      action: z.string().regex(/^[a-z_.]{1,64}$/).optional() }).parse(req.query);
    const conds = ['true']; const p = [];
    if (q.before_seq) { p.push(q.before_seq); conds.push(`seq < $${p.length}`); }
    if (q.action) { p.push(q.action); conds.push(`action = $${p.length}`); }
    p.push(q.limit);
    const { rows } = await pool.query(`SELECT * FROM audit_log WHERE ${conds.join(' AND ')} ORDER BY seq DESC LIMIT $${p.length}`, p);
    res.json({ items: rows });
  });
  r.get('/audit/verify', async (req, res) => {
    res.json(await verifyChain(pool));
  });
  return r;
};
