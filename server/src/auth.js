'use strict';
const jwt = require('jsonwebtoken');
const { HttpError } = require('./errors');

const ROLES = ['ADMIN', 'ANALYST', 'VIEWER'];

function signToken(config, user) {
  return jwt.sign({ sub: String(user.id), role: user.role, token_use: 'human' }, config.JWT_SECRET,
    { algorithm: 'HS256', audience: 'platform', expiresIn: config.JWT_TTL });
}

// JWT on every route except login/register/health (C2). Role is re-read from the DB on each
// request so a role change or deactivation takes effect immediately.
function authenticate(config, pool) {
  return async (req, res, next) => {
    const h = req.headers.authorization || '';
    const m = /^Bearer ([A-Za-z0-9._-]+)$/.exec(h);
    if (!m) return next(new HttpError(401, 'UNAUTHENTICATED', 'missing bearer token'));
    let claims;
    try {
      claims = jwt.verify(m[1], config.JWT_SECRET, { algorithms: ['HS256'], audience: 'platform' });
    } catch (e) {
      return next(new HttpError(401, 'UNAUTHENTICATED', 'invalid or expired token'));
    }
    if (claims.token_use !== 'human' || !/^\d+$/.test(String(claims.sub))) {
      return next(new HttpError(401, 'UNAUTHENTICATED', 'invalid token'));
    }
    const { rows } = await pool.query('SELECT id, email, name, role, active FROM users WHERE id = $1', [claims.sub]);
    if (!rows.length || !rows[0].active) return next(new HttpError(401, 'UNAUTHENTICATED', 'user inactive'));
    req.user = { id: Number(rows[0].id), email: rows[0].email, name: rows[0].name, role: rows[0].role };
    return next();
  };
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) return next(new HttpError(403, 'FORBIDDEN', 'insufficient role'));
    return next();
  };
}

module.exports = { ROLES, signToken, authenticate, requireRole };
