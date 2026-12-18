'use strict';
const { Pool } = require('pg');

function createPool(config) {
  return new Pool({ connectionString: config.DATABASE_URL, max: config.DB_POOL_SIZE });
}

async function withTx(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

module.exports = { createPool, withTx };
