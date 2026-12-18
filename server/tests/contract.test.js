'use strict';
// C1: the shared enum contract (contracts/enums.json) matches the DB CHECK constraints, and
// migrations go down to zero and back up.
const { execSync } = require('child_process');
const path = require('path');
const { Pool } = require('pg');
const enums = require('../../contracts/enums.json');
const { testDbUrl } = require('./env');

let pool;
beforeAll(() => { pool = new Pool({ connectionString: testDbUrl() }); });
afterAll(async () => { await pool.end(); });

async function accepts(sql, params) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(sql, params);
    return true;
  } catch (e) {
    if (e.code === '23514') return false;
    throw e;
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

test('every enum value is accepted by the DB, and a bogus value is rejected', async () => {
  const u = (await pool.query("INSERT INTO users (email, name, password_hash, role) VALUES ('contract@x.t','c','h','VIEWER') ON CONFLICT (email) DO UPDATE SET name='c' RETURNING id")).rows[0].id;
  const checks = {
    user_role: (v) => ["UPDATE users SET role = $1 WHERE id = $2", [v, u]],
    job_type: (v) => ['INSERT INTO jobs (type) VALUES ($1)', [v]],
    job_status: (v) => ["INSERT INTO jobs (type, status) VALUES ('SCORE', $1)", [v]],
    case_status: (v) => ['INSERT INTO cases (title, created_by, status) VALUES ($2, $3, $1)', [v, 't', u]],
    list_type: (v) => ["INSERT INTO entity_lists (list_type, entity_type, entity_value, reason) VALUES ($1, 'card', 'x', 'r')", [v]],
    entity_type: (v) => ["INSERT INTO entity_lists (list_type, entity_type, entity_value, reason) VALUES ('BLOCK', $1, 'x', 'r')", [v]],
    risk_level: (v) => ["INSERT INTO decisions (source_system, transaction_id, request_hash, risk_level) VALUES ('s', 't', 'h', $1)", [v]],
    decision: (v) => ["INSERT INTO decisions (source_system, transaction_id, request_hash, decision) VALUES ('s', 't', 'h', $1)", [v]],
    degraded_reason: (v) => ["INSERT INTO decisions (source_system, transaction_id, request_hash, degraded_reason) VALUES ('s', 't', 'h', $1)", [v]],
  };
  for (const [name, mk] of Object.entries(checks)) {
    for (const v of enums[name]) {
      const [sql, p] = mk(v);
      expect([name, v, await accepts(sql, p)]).toEqual([name, v, true]);
    }
    const [sql, p] = mk('BOGUS_VALUE');
    expect([name, await accepts(sql, p)]).toEqual([name, false]);
  }
});

test('no FK uses CASCADE', async () => {
  const { rows } = await pool.query("SELECT conname FROM pg_constraint WHERE contype = 'f' AND confdeltype <> 'r'");
  expect(rows).toEqual([]);
});

test('migrate down to zero and up again', () => {
  const env = { ...process.env, DATABASE_URL: testDbUrl().replace('vajra_test_node', 'vajra_test_py') };
  const cwd = path.join(__dirname, '..');
  execSync('npm run migrate:down', { cwd, env, stdio: 'pipe' });
  execSync('npm run migrate', { cwd, env, stdio: 'pipe' });
});
