'use strict';
const { Router } = require('express');
const { z } = require('zod');
const { requireRole, ROLES } = require('../auth');
const { audit } = require('../audit');
const { withTx } = require('../db');
const { HttpError, notFound, forbidden } = require('../errors');
const { hashPassword } = require('./auth');

const idParam = z.coerce.number().int().positive();
const createBody = z.object({
  email: z.string().email().max(200), name: z.string().min(1).max(100),
  password: z.string().min(12).max(200), role: z.enum(ROLES),
}).strict();

module.exports = function userRoutes({ pool }) {
  const r = Router();
  r.get('/me', (req, res) => res.json({ user: req.user }));

  r.get('/users', requireRole('ADMIN'), async (req, res) => {
    const { rows } = await pool.query('SELECT id, email, name, role, active, created_at FROM users ORDER BY id LIMIT 500');
    res.json({ items: rows.map((u) => ({ ...u, id: Number(u.id) })) });
  });

  r.post('/users', requireRole('ADMIN'), async (req, res) => {
    const b = createBody.parse(req.body);
    const hash = await hashPassword(b.password);
    const out = await withTx(pool, async (c) => {
      const { rows } = await c.query(
        `INSERT INTO users (email, name, password_hash, role) VALUES ($1, $2, $3, $4)
         ON CONFLICT (email) DO NOTHING RETURNING id, email, name, role`, [b.email.toLowerCase(), b.name, hash, b.role]);
      if (!rows.length) throw new HttpError(409, 'CONFLICT', 'email already exists');
      await audit(c, `user:${req.user.id}`, 'user.created', `user:${rows[0].id}`, { role: b.role });
      return rows[0];
    });
    res.status(201).json({ user: { ...out, id: Number(out.id) } });
  });

  r.patch('/users/:id/role', requireRole('ADMIN'), async (req, res) => {
    const id = idParam.parse(req.params.id);
    const { role } = z.object({ role: z.enum(ROLES) }).strict().parse(req.body);
    if (id === req.user.id) throw forbidden('cannot change your own role');
    const out = await withTx(pool, async (c) => {
      const { rows } = await c.query('SELECT role FROM users WHERE id = $1 FOR UPDATE', [id]);
      if (!rows.length) throw notFound('user not found');
      await c.query('UPDATE users SET role = $1 WHERE id = $2', [role, id]);
      await audit(c, `user:${req.user.id}`, 'user.role_changed', `user:${id}`, { from: rows[0].role, to: role });
      return { id, role };
    });
    res.json({ user: out });
  });
  return r;
};
