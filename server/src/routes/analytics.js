'use strict';
// Analytics APIs for the dashboard (C6). source=live -> decisions; source=dataset -> the active
// prediction set of a dataset. All SQL is parameterised; dimensions/entities are whitelisted.
const { Router } = require('express');
const { z } = require('zod');
const { badRequest, notFound } = require('../errors');

const common = z.object({
  source: z.enum(['live', 'dataset']).default('live'),
  dataset_id: z.coerce.number().int().positive().optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  risk_level: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
}).passthrough();

const DIMENSIONS = { product_type: 'product_type', device_type: 'device_type', email_domain: 'email_domain', risk_level: 'risk_level', decision: 'decision', channel: 'channel' };
const ENTITIES = { card: 'card_token', uid: 'uid', email_domain: 'email_domain', device: 'device_type' };

async function resolveSource(pool, q) {
  if (q.source === 'dataset') {
    const sql = q.dataset_id
      ? 'SELECT id, dataset_id, model_version, ruleset_version FROM prediction_sets WHERE dataset_id = $1 AND active'
      : 'SELECT id, dataset_id, model_version, ruleset_version FROM prediction_sets WHERE active ORDER BY activated_at DESC LIMIT 1';
    const { rows } = await pool.query(sql, q.dataset_id ? [q.dataset_id] : []);
    if (!rows.length) throw notFound('no active prediction set for this dataset');
    const ps = rows[0];
    return { table: 'predictions', time: 'event_ts', conds: ['prediction_set_id = $1'], params: [ps.id], labelled: true,
      meta: { source: 'dataset', dataset_id: Number(ps.dataset_id), prediction_set_id: Number(ps.id), model_version: ps.model_version, ruleset_version: ps.ruleset_version, time_basis: 'relative' } };
  }
  return { table: 'decisions', time: 'decided_at', conds: ['decision IS NOT NULL'], params: [], labelled: false,
    meta: { source: 'live', time_basis: 'decided_at' } };
}

function where(src, q) {
  const conds = [...src.conds];
  const params = [...src.params];
  const add = (sql, v) => { params.push(v); conds.push(sql.replace('?', `$${params.length}`)); };
  if (q.from) add(`${src.time} >= ?`, q.from);
  if (q.to) add(`${src.time} < ?`, q.to);
  if (q.risk_level) add('risk_level = ?', q.risk_level);
  return { sql: conds.join(' AND '), params };
}

const num = (v) => (v == null ? null : Number(v));

module.exports = function analyticsRoutes({ pool }) {
  const r = Router();
  const ctx = async (req) => {
    const q = common.parse(req.query);
    const src = await resolveSource(pool, q);
    return { q, src, w: where(src, q), meta: { ...src.meta, as_of: new Date().toISOString() } };
  };

  r.get('/analytics/overview', async (req, res) => {
    const { src, w, meta } = await ctx(req);
    const labelSql = src.labelled ? 'avg(is_fraud)::float AS fraud_rate, count(is_fraud)::int AS labelled' : 'NULL::float AS fraud_rate, 0 AS labelled';
    const degSql = src.table === 'decisions' ? 'avg(degraded::int)::float AS degraded_rate' : 'NULL::float AS degraded_rate';
    const { rows: [o] } = await pool.query(
      `SELECT count(*)::int AS volume, coalesce(sum(amount), 0)::float AS amount,
              count(*) FILTER (WHERE decision = 'ALLOW')::int AS allow, count(*) FILTER (WHERE decision = 'STEP_UP')::int AS step_up,
              count(*) FILTER (WHERE decision = 'REVIEW')::int AS review, count(*) FILTER (WHERE decision = 'BLOCK')::int AS block,
              count(*) FILTER (WHERE decision IN ('REVIEW','BLOCK'))::int AS flagged_count,
              coalesce(sum(amount) FILTER (WHERE decision IN ('REVIEW','BLOCK')), 0)::float AS flagged_amount,
              ${labelSql}, ${degSql}
       FROM ${src.table} WHERE ${w.sql}`, w.params);
    const { rows: [inv] } = await pool.query(
      `SELECT (SELECT count(*) FROM alerts WHERE status = 'OPEN')::int AS open_alerts,
              (SELECT count(*) FROM cases WHERE status IN ('OPEN','INVESTIGATING','PENDING_APPROVAL'))::int AS open_cases`);
    res.json({ ...meta, volume: o.volume, amount: o.amount,
      decision_mix: { ALLOW: o.allow, STEP_UP: o.step_up, REVIEW: o.review, BLOCK: o.block },
      flagged_count: o.flagged_count, flagged_amount: o.flagged_amount, fraud_rate: o.fraud_rate, labelled_rows: o.labelled,
      degraded_rate: o.degraded_rate, open_alerts: inv.open_alerts, open_cases: inv.open_cases });
  });

  r.get('/analytics/risk-distribution', async (req, res) => {
    const { src, w, meta } = await ctx(req);
    const lab = src.labelled ? ', count(*) FILTER (WHERE is_fraud = 1)::int AS fraud' : ', NULL::int AS fraud';
    const { rows } = await pool.query(
      `SELECT coalesce(risk_level, 'UNSCORED') AS risk_level, count(*)::int AS count, coalesce(sum(amount),0)::float AS amount ${lab}
       FROM ${src.table} WHERE ${w.sql} GROUP BY 1`, w.params);
    const order = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL', 'UNSCORED'];
    rows.sort((a, b) => order.indexOf(a.risk_level) - order.indexOf(b.risk_level));
    res.json({ ...meta, items: rows });
  });

  r.get('/analytics/score-histogram', async (req, res) => {
    const { src, w, meta } = await ctx(req);
    const bins = z.coerce.number().int().min(5).max(100).default(20).parse(req.query.bins);
    const lab = src.labelled ? `count(*) FILTER (WHERE is_fraud = 1)::int AS fraud, count(*) FILTER (WHERE is_fraud = 0)::int AS legit`
      : 'NULL::int AS fraud, NULL::int AS legit';
    const p = [...w.params, bins];
    const { rows } = await pool.query(
      `SELECT LEAST(width_bucket(score, 0, 1, $${p.length}), $${p.length}) AS b, count(*)::int AS count, ${lab}
       FROM ${src.table} WHERE ${w.sql} AND score IS NOT NULL GROUP BY 1 ORDER BY 1`, p);
    const { rows: [u] } = await pool.query(`SELECT count(*)::int AS n FROM ${src.table} WHERE ${w.sql} AND score IS NULL`, w.params);
    const byBin = new Map(rows.map((x) => [x.b, x]));
    const items = Array.from({ length: bins }, (_, i) => {
      const x = byBin.get(i + 1) || { count: 0, fraud: src.labelled ? 0 : null, legit: src.labelled ? 0 : null };
      return { lo: i / bins, hi: (i + 1) / bins, count: x.count, fraud: x.fraud, legit: x.legit };
    });
    res.json({ ...meta, calibrated: true, bins, total: items.reduce((s, x) => s + x.count, 0), unscored: u.n, items });
  });

  r.get('/analytics/timeseries', async (req, res) => {
    const { src, w, meta } = await ctx(req);
    const interval = z.enum(['hour', 'day', 'week']).default('day').parse(req.query.interval);
    const p = [...w.params, interval];
    const lab = src.labelled ? 'count(*) FILTER (WHERE is_fraud = 1)::int AS fraud' : 'NULL::int AS fraud';
    const { rows } = await pool.query(
      `SELECT date_trunc($${p.length}, ${src.time}) AS bucket, count(*)::int AS volume,
              count(*) FILTER (WHERE decision = 'ALLOW')::int AS allow, count(*) FILTER (WHERE decision = 'STEP_UP')::int AS step_up,
              count(*) FILTER (WHERE decision = 'REVIEW')::int AS review, count(*) FILTER (WHERE decision = 'BLOCK')::int AS block,
              coalesce(sum(amount) FILTER (WHERE decision IN ('REVIEW','BLOCK')), 0)::float AS flagged_amount, ${lab}
       FROM ${src.table} WHERE ${w.sql} GROUP BY 1 ORDER BY 1 LIMIT 2000`, p);
    res.json({ ...meta, interval, items: rows });
  });

  r.get('/analytics/breakdown', async (req, res) => {
    const dim = req.query.dimension;
    if (typeof dim !== 'string' || !Object.prototype.hasOwnProperty.call(DIMENSIONS, dim)) throw badRequest(`dimension must be one of ${Object.keys(DIMENSIONS).join(', ')}`);
    const { src, w, meta } = await ctx(req);
    if (dim === 'channel' && src.table !== 'decisions') throw badRequest('channel is only available for source=live');
    const col = DIMENSIONS[dim];
    const lab = src.labelled ? ', avg(is_fraud)::float AS fraud_rate' : ', NULL::float AS fraud_rate';
    const { rows } = await pool.query(
      `SELECT coalesce(${col}::text, '(none)') AS value, count(*)::int AS count, coalesce(sum(amount),0)::float AS amount,
              count(*) FILTER (WHERE decision IN ('REVIEW','BLOCK'))::int AS flagged, avg(score)::float AS avg_score ${lab}
       FROM ${src.table} WHERE ${w.sql} GROUP BY 1 ORDER BY count DESC LIMIT 50`, w.params);
    res.json({ ...meta, dimension: dim, items: rows });
  });

  r.get('/analytics/top-entities', async (req, res) => {
    const ent = req.query.entity;
    if (typeof ent !== 'string' || !Object.prototype.hasOwnProperty.call(ENTITIES, ent)) throw badRequest(`entity must be one of ${Object.keys(ENTITIES).join(', ')}`);
    const limit = z.coerce.number().int().min(1).max(100).default(20).parse(req.query.limit);
    const { src, w, meta } = await ctx(req);
    const col = ENTITIES[ent];
    const lab = src.labelled ? ', count(*) FILTER (WHERE is_fraud = 1)::int AS fraud' : ', NULL::int AS fraud';
    const p = [...w.params, limit];
    const { rows } = await pool.query(
      `SELECT ${col} AS entity, count(*)::int AS count, coalesce(sum(amount),0)::float AS amount,
              count(*) FILTER (WHERE decision IN ('REVIEW','BLOCK'))::int AS flagged, max(score)::float AS max_score ${lab}
       FROM ${src.table} WHERE ${w.sql} AND ${col} IS NOT NULL GROUP BY 1 ORDER BY flagged DESC, count DESC LIMIT $${p.length}`, p);
    res.json({ ...meta, entity: ent, items: rows });
  });

  r.get('/analytics/rule-hits', async (req, res) => {
    const { src, w, meta } = await ctx(req);
    const ver = src.table === 'decisions' ? 'ruleset_version' : "'dataset'::text";
    const { rows } = await pool.query(
      `SELECT ${ver} AS ruleset_version, h->>'rule_id' AS rule_id, h->>'mode' AS mode,
              count(*) FILTER (WHERE h->>'result' = 'HIT')::int AS hits,
              count(*) FILTER (WHERE h->>'result' = 'UNKNOWN')::int AS unknown
       FROM ${src.table}, jsonb_array_elements(coalesce(rule_hits, '[]'::jsonb)) h
       WHERE ${w.sql} AND h->>'result' IN ('HIT','UNKNOWN') GROUP BY 1, 2, 3 ORDER BY hits DESC`, w.params);
    const { rows: [t] } = await pool.query(`SELECT count(*)::int AS n FROM ${src.table} WHERE ${w.sql}`, w.params);
    const items = rows.map((x) => ({ ...x, ruleset_version: src.table === 'decisions' ? x.ruleset_version : src.meta.ruleset_version }));
    res.json({ ...meta, total: t.n, active: items.filter((x) => x.mode === 'ACTIVE'), shadow: items.filter((x) => x.mode === 'SHADOW') });
  });

  return r;
};
