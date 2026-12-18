'use strict';
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const { authenticate } = require('./auth');
const { errorHandler, notFound } = require('./errors');

function createApp({ pool, config }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);
  app.use(helmet());
  // CORS allowlist: non-allowlisted origins get no CORS headers.
  app.use(cors({ origin: (origin, cb) => cb(null, !!origin && config.corsOrigins.includes(origin)), credentials: true }));
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (req, res) => res.json({ status: 'ok' }));
  app.get('/ready', async (req, res) => {
    try { await pool.query('SELECT 1'); res.json({ status: 'ready' }); } catch (e) { res.status(503).json({ status: 'unavailable' }); }
  });

  const deps = { pool, config };
  const api = express.Router();
  api.use('/auth', require('./routes/auth')(deps)); // login / register: unauthenticated
  api.use(authenticate(config, pool)); // everything below requires a valid human JWT
  api.use(require('./routes/users')(deps));
  api.use(require('./routes/apiClients')(deps));
  api.use(require('./routes/lists')(deps));
  api.use(require('./routes/jobs')(deps));
  api.use(require('./routes/models')(deps));
  api.use(require('./routes/analytics')(deps));
  api.use(require('./routes/decisions')(deps));
  api.use(require('./routes/cases')(deps));
  api.use(require('./routes/audit')(deps));
  app.use('/api/v1', api);

  app.use((req, res, next) => next(notFound('route not found')));
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
