'use strict';
const fs = require('fs');
const path = require('path');

function rootEnv() {
  const p = path.join(__dirname, '..', '..', '.env');
  const env = {};
  if (fs.existsSync(p)) {
    for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
      const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
      if (m) env[m[1]] = m[2];
    }
  }
  return env;
}

function testDbUrl() {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  return `postgres://vajra:${rootEnv().POSTGRES_PASSWORD || 'postgres'}@localhost:5433/vajra_test_node`;
}

module.exports = { testDbUrl, rootEnv };
