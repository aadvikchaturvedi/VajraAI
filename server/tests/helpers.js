'use strict';
const crypto = require('crypto');
const request = require('supertest');
const { loadConfig } = require('../src/config');
const { createPool } = require('../src/db');
const { createApp } = require('../src/app');
const { seedAdmin } = require('../src/seed');
const { hashPassword } = require('../src/routes/auth');
const { testDbUrl } = require('./env');

const BASE_ENV = {
  DATABASE_URL: testDbUrl(),
  JWT_SECRET: 'test-jwt-secret-0123456789abcdef0123456789',
  API_KEY_PEPPER: 'test-pepper-0123456789abcdef0123456789abcd',
  ADMIN_EMAIL: 'admin@test.local',
  ADMIN_PASSWORD: 'Admin-password-123',
  CORS_ORIGINS: 'http://localhost:5173',
  ALLOW_REGISTRATION: 'false',
};

const ALL_TABLES = 'audit_log, case_events, alerts, cases, decisions, entity_buckets, entity_profiles, entity_lists, predictions, prediction_sets, transactions, datasets, jobs, api_client_keys, api_clients, models, users';

async function resetDb(pool) {
  // test-only: the DB owner temporarily lifts the append-only TRUNCATE guards
  await pool.query('ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_truncate');
  await pool.query('ALTER TABLE case_events DISABLE TRIGGER case_events_no_truncate');
  try {
    await pool.query(`TRUNCATE ${ALL_TABLES} RESTART IDENTITY`);
  } finally {
    await pool.query('ALTER TABLE audit_log ENABLE TRIGGER audit_log_no_truncate');
    await pool.query('ALTER TABLE case_events ENABLE TRIGGER case_events_no_truncate');
  }
}

async function setup(envOverrides = {}) {
  const config = loadConfig({ ...BASE_ENV, ...envOverrides });
  const pool = createPool(config);
  await resetDb(pool);
  await seedAdmin(pool, config);
  const app = createApp({ pool, config });
  return { config, pool, app, agent: request(app) };
}

async function login(agent, email, password) {
  const r = await agent.post('/api/v1/auth/login').send({ email, password });
  if (r.status !== 200) throw new Error(`login failed ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.token;
}

let userSeq = 0;
async function makeUser(pool, role, password = 'User-password-123') {
  userSeq += 1;
  const email = `${role.toLowerCase()}${userSeq}-${crypto.randomBytes(3).toString('hex')}@test.local`;
  const { rows } = await pool.query('INSERT INTO users (email, name, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id',
    [email, `${role} user`, await hashPassword(password), role]);
  return { id: Number(rows[0].id), email, password, role };
}

async function tokenFor(ctx, role) {
  const u = await makeUser(ctx.pool, role);
  return { ...u, token: await login(ctx.agent, u.email, u.password) };
}

module.exports = { BASE_ENV, setup, login, makeUser, tokenFor, resetDb };
