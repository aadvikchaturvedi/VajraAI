'use strict';
const { Router } = require('express');
const argon2 = require('argon2');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const { signToken } = require('../auth');
const { audit } = require('../audit');
const { HttpError, notFound } = require('../errors');

const ARGON = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 };
const hashPassword = (pw) => argon2.hash(pw, ARGON);
let dummyHash = null;
const getDummy = async () => (dummyHash ||= await hashPassword('dummy-password-for-timing-equalisation'));

const loginBody = z.object({ email: z.string().email().max(200), password: z.string().min(1).max(200) }).strict();
const registerBody = z.object({ email: z.string().email().max(200), name: z.string().min(1).max(100), password: z.string().min(12).max(200) }).strict();

module.exports = function authRoutes({ pool, config }) {
  const r = Router();
  const limiter = rateLimit({
    windowMs: 60_000, limit: 5, standardHeaders: 'draft-7', legacyHeaders: false,
    keyGenerator: (req) => `${req.ip}|${String((req.body && req.body.email) || '').toLowerCase().slice(0, 200)}`,
    handler: (req, res) => res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'too many login attempts' } }),
  });

  r.post('/login', limiter, async (req, res) => {
    const { email, password } = loginBody.parse(req.body);
    const em = email.toLowerCase();
    const { rows } = await pool.query('SELECT id, email, name, role, password_hash, active FROM users WHERE email = $1', [em]);
    const user = rows[0];
    // Always run one argon2 verify (dummy hash for unknown emails) so timing does not reveal accounts.
    const ok = user ? await argon2.verify(user.password_hash, password) : (await argon2.verify(await getDummy(), password), false);
    if (!user || !ok || !user.active) {
      await audit(pool, `anon:${em}`, 'user.login_failed', user ? `user:${user.id}` : null, { reason: 'invalid_credentials' });
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'invalid credentials');
    }
    await audit(pool, `user:${user.id}`, 'user.login', `user:${user.id}`, {});
    res.json({ token: signToken(config, user), user: { id: Number(user.id), email: user.email, name: user.name, role: user.role } });
  });

  // Self-registration is disabled unless ALLOW_REGISTRATION=true, and can only ever create VIEWER.
  r.post('/register', async (req, res) => {
    if (!config.allowRegistration) throw notFound();
    const body = registerBody.parse(req.body); // .strict(): a `role` field is rejected outright
    const hash = await hashPassword(body.password);
    const { rows } = await pool.query(
      `INSERT INTO users (email, name, password_hash, role) VALUES ($1, $2, $3, 'VIEWER')
       ON CONFLICT (email) DO NOTHING RETURNING id, email, name, role`, [body.email.toLowerCase(), body.name, hash]);
    if (!rows.length) throw new HttpError(409, 'CONFLICT', 'email already registered');
    await audit(pool, `user:${rows[0].id}`, 'user.registered', `user:${rows[0].id}`, { role: 'VIEWER' });
    res.status(201).json({ user: { ...rows[0], id: Number(rows[0].id) } });
  });

  return r;
};

module.exports.hashPassword = hashPassword;
