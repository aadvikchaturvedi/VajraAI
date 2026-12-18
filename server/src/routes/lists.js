'use strict';
const { Router } = require('express');
const { z } = require('zod');
const { requireRole } = require('../auth');
const { audit } = require('../audit');
const { withTx } = require('../db');
const { notFound } = require('../errors');

const body = z.object({
  list_type: z.enum(['ALLOW', 'BLOCK']),
  entity_type: z.enum(['card', 'uid', 'email_domain', 'device']),
  entity_value: z.string().min(1).max(300),
  reason: z.string().min(3).max(500),
  expires_at: z.string().datetime({ offset: true }).optional(),
}).strict();

module.exports = function listRoutes({ pool }) {
  const r = Router();
  r.get('/lists', requireRole('ADMIN', 'ANALYST'), async (req, res) => {
    const { rows } = await pool.query('SELECT * FROM entity_lists ORDER BY id DESC LIMIT 500');
    res.json({ items: rows });
  });
  r.post('/lists', requireRole('ADMIN', 'ANALYST'), async (req, res) => {
    const b = body.parse(req.body);
    const row = await withTx(pool, async (c) => {
      const { rows } = await c.query(
        `INSERT INTO entity_lists (list_type, entity_type, entity_value, reason, expires_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [b.list_type, b.entity_type, b.entity_value, b.reason, b.expires_at || null, req.user.id]);
      await audit(c, `user:${req.user.id}`, 'list.entry_added', `list_entry:${rows[0].id}`, { list_type: b.list_type, entity_type: b.entity_type });
      return rows[0];
    });
    res.status(201).json(row);
  });
  r.post('/lists/:id/deactivate', requireRole('ADMIN', 'ANALYST'), async (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    await withTx(pool, async (c) => {
      const u = await c.query('UPDATE entity_lists SET active = false WHERE id = $1 RETURNING id', [id]);
      if (!u.rowCount) throw notFound();
      await audit(c, `user:${req.user.id}`, 'list.entry_deactivated', `list_entry:${id}`, {});
    });
    res.json({ id, active: false });
  });
  return r;
};
