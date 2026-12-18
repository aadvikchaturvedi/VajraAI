'use strict';
const { Router } = require('express');
const { z } = require('zod');
const { requireRole } = require('../auth');
const { audit } = require('../audit');
const { withTx } = require('../db');
const { HttpError, notFound, conflict } = require('../errors');

const relCsv = z.string().max(200).regex(/^[A-Za-z0-9_][A-Za-z0-9_./-]*\.csv$/).refine((s) => !s.split('/').includes('..'), 'no ..');
const jobBody = z.discriminatedUnion('type', [
  z.object({ type: z.literal('INGEST'), params: z.object({
    dataset_name: z.string().regex(/^[A-Za-z0-9 ._-]{1,100}$/), transaction_file: relCsv, identity_file: relCsv.optional(),
    nrows: z.number().int().positive().max(2_000_000).optional(), force: z.boolean().optional() }).strict() }).strict(),
  z.object({ type: z.literal('SCORE'), params: z.object({
    dataset_id: z.number().int().positive(), model_id: z.number().int().positive().optional() }).strict() }).strict(),
]);
const MAX_QUEUE = 20;

module.exports = function jobRoutes({ pool }) {
  const r = Router();
  const idParam = z.coerce.number().int().positive();

  r.post('/jobs', requireRole('ADMIN'), async (req, res) => {
    const b = jobBody.parse(req.body);
    const job = await withTx(pool, async (c) => {
      const { rows: [{ n }] } = await c.query("SELECT count(*)::int AS n FROM jobs WHERE status IN ('QUEUED','RUNNING')");
      if (n >= MAX_QUEUE) {
        const e = new HttpError(429, 'QUEUE_FULL', 'job queue is full'); e.retryAfter = 30; throw e;
      }
      const params = { ...b.params, requested_by: req.user.id };
      const { rows } = await c.query('INSERT INTO jobs (type, params, created_by) VALUES ($1, $2, $3) RETURNING id, type, status, params, created_at',
        [b.type, JSON.stringify(params), req.user.id]);
      await audit(c, `user:${req.user.id}`, b.type === 'INGEST' ? 'dataset.import_requested' : 'job.created', `job:${rows[0].id}`, { type: b.type, params: b.params });
      return rows[0];
    });
    res.status(201).json({ ...job, id: Number(job.id) });
  });

  r.get('/jobs', requireRole('ADMIN', 'ANALYST'), async (req, res) => {
    const { rows } = await pool.query('SELECT id, type, status, progress, params, result, error, attempts, created_at, started_at, finished_at FROM jobs ORDER BY id DESC LIMIT 200');
    res.json({ items: rows });
  });

  r.get('/jobs/:id', requireRole('ADMIN', 'ANALYST'), async (req, res) => {
    const { rows } = await pool.query('SELECT id, type, status, progress, params, result, error, attempts, cancel_requested, created_at, started_at, heartbeat_at, finished_at FROM jobs WHERE id = $1', [idParam.parse(req.params.id)]);
    if (!rows.length) throw notFound('job not found');
    res.json(rows[0]);
  });

  r.post('/jobs/:id/cancel', requireRole('ADMIN'), async (req, res) => {
    const id = idParam.parse(req.params.id);
    const out = await withTx(pool, async (c) => {
      const { rows } = await c.query('SELECT status FROM jobs WHERE id = $1 FOR UPDATE', [id]);
      if (!rows.length) throw notFound('job not found');
      if (!['QUEUED', 'RUNNING'].includes(rows[0].status)) throw conflict(`job is ${rows[0].status}`);
      const st = rows[0].status === 'QUEUED' ? 'CANCELLED' : 'RUNNING';
      await c.query(`UPDATE jobs SET cancel_requested = true, status = $2, finished_at = CASE WHEN $2 = 'CANCELLED' THEN now() END WHERE id = $1`, [id, st]);
      await audit(c, `user:${req.user.id}`, 'job.cancel_requested', `job:${id}`, {});
      return { id, status: st, cancel_requested: true };
    });
    res.json(out);
  });

  r.get('/datasets', requireRole('ADMIN', 'ANALYST'), async (req, res) => {
    const { rows } = await pool.query(
      `SELECT d.id, d.name, d.source_files, d.has_labels, d.row_count, d.rejected_count, d.created_at,
              (SELECT id FROM prediction_sets p WHERE p.dataset_id = d.id AND p.active) AS active_prediction_set_id
       FROM datasets d WHERE d.deleted_at IS NULL ORDER BY d.id DESC LIMIT 200`);
    res.json({ items: rows });
  });

  r.get('/datasets/:id/rejected-rows', requireRole('ADMIN', 'ANALYST'), async (req, res) => {
    const { rows } = await pool.query('SELECT rejected_count, rejected_rows FROM datasets WHERE id = $1', [idParam.parse(req.params.id)]);
    if (!rows.length) throw notFound('dataset not found');
    res.json({ rejected_count: rows[0].rejected_count, items: rows[0].rejected_rows || [] });
  });
  return r;
};
