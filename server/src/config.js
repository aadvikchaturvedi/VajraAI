'use strict';
// Startup config validation (C1): exit non-zero naming the first missing/invalid item.
const { z } = require('zod');

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32, 'must be at least 32 characters'),
  API_KEY_PEPPER: z.string().min(32, 'must be at least 32 characters'),
  ADMIN_EMAIL: z.string().email(),
  ADMIN_PASSWORD: z.string().min(12, 'must be at least 12 characters'),
  PORT: z.coerce.number().int().positive().default(3000),
  CORS_ORIGINS: z.string().default(''),
  ALLOW_REGISTRATION: z.enum(['true', 'false']).default('false'),
  DB_POOL_SIZE: z.coerce.number().int().positive().default(10),
  JWT_TTL: z.string().default('30m'),
});

function loadConfig(env = process.env) {
  const required = ['DATABASE_URL', 'JWT_SECRET', 'API_KEY_PEPPER', 'ADMIN_EMAIL', 'ADMIN_PASSWORD'];
  for (const k of required) {
    if (!env[k]) {
      const e = new Error(`required config ${k} is missing`);
      e.configKey = k;
      throw e;
    }
  }
  const r = schema.safeParse(env);
  if (!r.success) {
    const issue = r.error.issues[0];
    const e = new Error(`config ${issue.path.join('.')} invalid: ${issue.message}`);
    e.configKey = issue.path.join('.');
    throw e;
  }
  const c = r.data;
  return {
    ...c,
    corsOrigins: c.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean),
    allowRegistration: c.ALLOW_REGISTRATION === 'true',
  };
}

module.exports = { loadConfig };
