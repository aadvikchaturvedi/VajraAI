'use strict';
const crypto = require('crypto');
const { Router } = require('express');
const { z } = require('zod');
const { requireRole } = require('../auth');
const { audit } = require('../audit');
const { withTx } = require('../db');
const { HttpError, notFound } = require('../errors');

const SCOPES = ['decisions:write'];
const idParam = z.coerce.number().int().positive();

// API keys: high-entropy random secrets, stored as HMAC-SHA256(pepper, key) (ARCH R3-02).
// The raw key is returned exactly once at creation/rotation.
function newKey(pepper) {
  const key = `vk_${crypto.randomBytes(4).toString('hex')}_${crypto.randomBytes(32).toString('base64url')}`;
  return { key, prefix: key.slice(0, 11), hmac: crypto.createHmac('sha256', pepper).update(key).digest('hex') };
}

module.exports = function apiClientRoutes({ pool, config }) {
  const r = Router();
  r.use('/api-clients', requireRole('ADMIN'));

  r.get('/api-clients', async (req, res) => {
    const { rows } = await pool.query(
      `SELECT c.id, c.name, c.scopes, c.active, c.created_at,
              coalesce(json_agg(json_build_object('id', k.id, 'prefix', k.key_prefix, 'active', k.active, 'created_at', k.created_at))
                       FILTER (WHERE k.id IS NOT NULL), '[]') AS keys
       FROM api_clients c LEFT JOIN api_client_keys k ON k.client_id = c.id GROUP BY c.id ORDER BY c.id`);
    res.json({ items: rows });
  });

  r.post('/api-clients', async (req, res) => {
    const b = z.object({ name: z.string().regex(/^[A-Za-z0-9 ._-]{1,100}$/), scopes: z.array(z.enum(SCOPES)).min(1).default(['decisions:write']) }).strict().parse(req.body);
    const k = newKey(config.API_KEY_PEPPER);
    const out = await withTx(pool, async (c) => {
      const { rows } = await c.query('INSERT INTO api_clients (name, scopes, created_by) VALUES ($1, $2, $3) ON CONFLICT (name) DO NOTHING RETURNING id',
        [b.name, b.scopes, req.user.id]);
      if (!rows.length) throw new HttpError(409, 'CONFLICT', 'client name exists');
      await c.query('INSERT INTO api_client_keys (client_id, key_prefix, key_hmac) VALUES ($1, $2, $3)', [rows[0].id, k.prefix, k.hmac]);
      await audit(c, `user:${req.user.id}`, 'api_client.created', `api_client:${rows[0].id}`, { name: b.name, scopes: b.scopes, key_prefix: k.prefix });
      return rows[0].id;
    });
    res.status(201).json({ id: Number(out), name: b.name, scopes: b.scopes, api_key: k.key });
  });

  r.post('/api-clients/:id/keys', async (req, res) => {
    const id = idParam.parse(req.params.id);
    const k = newKey(config.API_KEY_PEPPER);
    await withTx(pool, async (c) => {
      const { rows } = await c.query('SELECT id FROM api_clients WHERE id = $1 AND active FOR UPDATE', [id]);
      if (!rows.length) throw notFound('api client not found');
      // at most two active keys: rotating deactivates all but the newest existing one
      await c.query(`UPDATE api_client_keys SET active = false, revoked_at = now()
                     WHERE client_id = $1 AND active AND id NOT IN (SELECT id FROM api_client_keys WHERE client_id = $1 AND active ORDER BY id DESC LIMIT 1)`, [id]);
      await c.query('INSERT INTO api_client_keys (client_id, key_prefix, key_hmac) VALUES ($1, $2, $3)', [id, k.prefix, k.hmac]);
      await audit(c, `user:${req.user.id}`, 'api_client.key_rotated', `api_client:${id}`, { key_prefix: k.prefix });
    });
    res.status(201).json({ id, api_key: k.key });
  });

  r.post('/api-clients/:id/revoke', async (req, res) => {
    const id = idParam.parse(req.params.id);
    await withTx(pool, async (c) => {
      const u = await c.query('UPDATE api_clients SET active = false WHERE id = $1 RETURNING id', [id]);
      if (!u.rowCount) throw notFound('api client not found');
      await c.query('UPDATE api_client_keys SET active = false, revoked_at = now() WHERE client_id = $1 AND active', [id]);
      await audit(c, `user:${req.user.id}`, 'api_client.revoked', `api_client:${id}`, {});
    });
    res.json({ id, active: false });
  });
  return r;
};
