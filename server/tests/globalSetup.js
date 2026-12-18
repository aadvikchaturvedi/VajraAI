'use strict';
const { execSync } = require('child_process');
const path = require('path');
const { testDbUrl } = require('./env');

module.exports = async () => {
  execSync('npm run migrate', { cwd: path.join(__dirname, '..'), env: { ...process.env, DATABASE_URL: testDbUrl() }, stdio: 'pipe' });
};
