'use strict';
const { Router } = require('express');
const { z } = require('zod');
const { requireRole } = require('../auth');
const { audit } = require('../audit');
const { badRequest, notFound } = require('../errors');

const enc = (parts) => Buffer.from(JSON.stringify(parts)).toString('base64url');
const dec = (c) => {
  try { const v = JSON.parse(Buffer.from(c, 'base64url').toString()); if (Array.isArray(v) && v.length === 2) return v; } catch (e) { /* fallthrough */ }
  throw badRequest('invalid cursor');
};
const listQ = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(500).optional(),
  decision: z.enum(['ALLOW', 'STEP_UP', 'REVIEW', 'BLOCK']).optional(),
  risk_level: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
});

module.exports = function decisionRoutes({ pool }) {
  const r = Router();
  r.use(['/decisions', '/predictions'], requireRole('ADMIN', 'ANALYST'));

  // keyset pagination on (decided_at DESC, id DESC); no OFFSET
  r.get('/decisions', async (req, res) => {
    const q = listQ.parse(req.query);
    const conds = ['decision IS NOT NULL']; const p = [];
    const add = (sql, v) => { p.push(v); conds.push(sql.replaceAll('?', `$${p.length}`)); };
    if (q.decision) add('decision = ?', q.decision);
    if (q.risk_level) add('risk_level = ?', q.risk_level);
    if (q.from) add('decided_at >= ?', q.from);
    if (q.to) add('decided_at < ?', q.to);
    if (q.cursor) {
      const [ts, id] = dec(q.cursor);
      p.push(ts, id);
      conds.push(`(decided_at, id) < ($${p.length - 1}::timestamptz, $${p.length}::uuid)`);
    }
    p.push(q.limit + 1);
    const { rows } = await pool.query(
      `SELECT id, source_system, transaction_id, decided_at, event_ts, amount, decision, risk_level, score, reason_codes,
              degraded, degraded_reason, model_version FROM decisions WHERE ${conds.join(' AND ')}
       ORDER BY decided_at DESC, id DESC LIMIT $${p.length}`, p);
    const more = rows.length > q.limit;
    const items = rows.slice(0, q.limit);
    const last = items[items.length - 1];
    res.json({ items, next_cursor: more ? enc([last.decided_at.toISOString(), last.id]) : null });
  });

  r.get('/decisions/:id', async (req, res) => {
    const id = z.string().uuid().parse(req.params.id);
    const { rows } = await pool.query(
      `SELECT d.id, d.source_system, d.transaction_id, d.event_ts, d.decided_at, d.amount, d.currency, d.channel, d.product_type,
              d.card_token, d.email_domain, d.device_type, d.score, d.risk_level, d.decision, d.reason_codes, d.customer_reason_code,
              d.contributions, d.rule_hits, d.list_hit, d.features, d.model_version, d.ruleset_version, d.policy_version,
              d.degraded, d.degraded_reason, d.explanation_status,
              (SELECT json_build_object('id', a.id, 'status', a.status, 'case_id', a.case_id) FROM alerts a WHERE a.decision_id = d.id) AS alert
       FROM decisions d WHERE d.id = $1 AND d.decision IS NOT NULL`, [id]);
    if (!rows.length) throw notFound('decision not found');
    await audit(pool, `user:${req.user.id}`, 'decision.read', `decision:${id}`, {});
    res.json(rows[0]);
  });

  const predQ = listQ.extend({
    dataset_id: z.coerce.number().int().positive().optional(),
    prediction_set_id: z.coerce.number().int().positive().optional(),
    sort: z.enum(['event_ts', 'score']).default('event_ts'),
  });
  r.get('/predictions', async (req, res) => {
    const q = predQ.parse(req.query);
    let psId = q.prediction_set_id;
    if (!psId) {
      const { rows } = await pool.query(q.dataset_id
        ? 'SELECT id FROM prediction_sets WHERE dataset_id = $1 AND active'
        : 'SELECT id FROM prediction_sets WHERE active ORDER BY activated_at DESC LIMIT 1', q.dataset_id ? [q.dataset_id] : []);
      if (!rows.length) throw notFound('no active prediction set');
      psId = rows[0].id;
    }
    const p = [psId]; const conds = ['prediction_set_id = $1'];
    const add = (sql, v) => { p.push(v); conds.push(sql.replaceAll('?', `$${p.length}`)); };
    if (q.decision) add('decision = ?', q.decision);
    if (q.risk_level) add('risk_level = ?', q.risk_level);
    if (q.from) add('event_ts >= ?', q.from);
    if (q.to) add('event_ts < ?', q.to);
    if (q.cursor) {
      const [k, tid] = dec(q.cursor);
      p.push(k, String(tid));
      conds.push(q.sort === 'score'
        ? `(score < $${p.length - 1}::real OR (score = $${p.length - 1}::real AND transaction_id > $${p.length}))`
        : `(event_ts, transaction_id) > ($${p.length - 1}::timestamptz, $${p.length})`);
    }
    const order = q.sort === 'score' ? 'score DESC, transaction_id ASC' : 'event_ts ASC, transaction_id ASC';
    p.push(q.limit + 1);
    const { rows } = await pool.query(
      `SELECT prediction_set_id, transaction_id, event_ts, amount, score, risk_level, decision, reason_codes, rule_hits, is_fraud
       FROM predictions WHERE ${conds.join(' AND ')} ORDER BY ${order} LIMIT $${p.length}`, p);
    const more = rows.length > q.limit;
    const items = rows.slice(0, q.limit);
    const last = items[items.length - 1];
    const next = more ? enc(q.sort === 'score' ? [last.score, last.transaction_id] : [last.event_ts.toISOString(), last.transaction_id]) : null;
    res.json({ prediction_set_id: Number(psId), sort: q.sort, items, next_cursor: next });
  });
  return r;
};
