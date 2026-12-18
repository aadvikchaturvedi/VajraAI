'use strict';
const { ZodError } = require('zod');

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const badRequest = (m) => new HttpError(400, 'VALIDATION_ERROR', m);
const notFound = (m = 'not found') => new HttpError(404, 'NOT_FOUND', m);
const forbidden = (m = 'forbidden') => new HttpError(403, 'FORBIDDEN', m);
const conflict = (m, code = 'CONFLICT') => new HttpError(409, code, m);

// Central error handler: standard error JSON, never a stack trace.
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  if (err instanceof ZodError) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'invalid request', fields: err.issues.map((i) => i.path.join('.')).slice(0, 20) },
    });
  }
  if (err instanceof HttpError) {
    if (err.retryAfter) res.set('Retry-After', String(err.retryAfter));
    return res.status(err.status).json({ error: { code: err.code, message: err.message } });
  }
  if (err && (err.type === 'entity.parse.failed' || err.type === 'entity.too.large')) {
    const status = err.type === 'entity.too.large' ? 413 : 400;
    return res.status(status).json({ error: { code: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR', message: 'invalid body' } });
  }
  if (err && err.code === '22P02') { // invalid_text_representation from pg (bad id etc.)
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'invalid parameter' } });
  }
  console.error(JSON.stringify({ event: 'unhandled_error', name: err && err.name, code: err && err.code, path: req.path }));
  return res.status(500).json({ error: { code: 'INTERNAL', message: 'internal error' } });
}

module.exports = { HttpError, badRequest, notFound, forbidden, conflict, errorHandler };
