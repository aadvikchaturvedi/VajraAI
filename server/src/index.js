'use strict';
const { loadConfig } = require('./config');
const { createPool } = require('./db');
const { createApp } = require('./app');
const { seedAdmin } = require('./seed');

async function main() {
  let config;
  try {
    config = loadConfig();
  } catch (e) {
    console.error(`FATAL: ${e.message}`);
    process.exit(1);
  }
  const pool = createPool(config);
  await seedAdmin(pool, config);
  const app = createApp({ pool, config });
  app.listen(config.PORT, () => console.log(JSON.stringify({ event: 'platform_api_started', port: config.PORT })));
}

main().catch((e) => {
  console.error(JSON.stringify({ event: 'startup_failed', name: e.name, message: e.message }));
  process.exit(1);
});
