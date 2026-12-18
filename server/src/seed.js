'use strict';
const { hashPassword } = require('./routes/auth');
const { audit } = require('./audit');

// First admin is seeded from env (ADMIN_EMAIL / ADMIN_PASSWORD) when no ADMIN exists yet.
async function seedAdmin(pool, config) {
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM users WHERE role = 'ADMIN'");
  if (rows[0].n > 0) return false;
  const hash = await hashPassword(config.ADMIN_PASSWORD);
  const r = await pool.query(
    `INSERT INTO users (email, name, password_hash, role) VALUES ($1, 'Administrator', $2, 'ADMIN')
     ON CONFLICT (email) DO UPDATE SET role = 'ADMIN' RETURNING id`, [config.ADMIN_EMAIL.toLowerCase(), hash]);
  await audit(pool, 'system:bootstrap', 'user.admin_seeded', `user:${r.rows[0].id}`, {});
  return true;
}

module.exports = { seedAdmin };
