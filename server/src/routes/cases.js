'use strict';
// Minimal investigation (C7): alerts from REVIEW/BLOCK decisions -> cases with a status flow.
// Classifying a case as CONFIRMED_FRAUD needs a second user (maker-checker).
const { Router } = require('express');
const { z } = require('zod');
const { requireRole } = require('../auth');
const { audit } = require('../audit');
const { withTx } = require('../db');
const { conflict, forbidden, notFound } = require('../errors');

const idParam = z.coerce.number().int().positive();
// from -> allowed targets
const TRANSITIONS = {
  OPEN: ['INVESTIGATING'],
  INVESTIGATING: ['PENDING_APPROVAL', 'FALSE_POSITIVE', 'CLOSED_NO_ACTION'],
  PENDING_APPROVAL: ['CONFIRMED_FRAUD', 'INVESTIGATING'],
  CONFIRMED_FRAUD: [], FALSE_POSITIVE: [], CLOSED_NO_ACTION: [],
};
const transitionBody = z.object({
  to: z.enum(['INVESTIGATING', 'PENDING_APPROVAL', 'CONFIRMED_FRAUD', 'FALSE_POSITIVE', 'CLOSED_NO_ACTION']),
  reason: z.string().min(3).max(2000),
}).strict();

async function caseEvent(c, caseId, actor, type, details) {
  await c.query('INSERT INTO case_events (case_id, actor, event_type, details) VALUES ($1, $2, $3, $4)', [caseId, actor, type, JSON.stringify(details)]);
}

module.exports = function caseRoutes({ pool }) {
  const r = Router();
  r.use(['/alerts', '/cases'], requireRole('ADMIN', 'ANALYST'));

  r.get('/alerts', async (req, res) => {
    const q = z.object({ status: z.enum(['OPEN', 'IN_CASE', 'DISMISSED']).optional(), limit: z.coerce.number().int().min(1).max(200).default(50),
      before_id: z.coerce.number().int().positive().optional() }).parse(req.query);
    const conds = ['true']; const p = [];
    if (q.status) { p.push(q.status); conds.push(`status = $${p.length}`); }
    if (q.before_id) { p.push(q.before_id); conds.push(`id < $${p.length}`); }
    p.push(q.limit);
    const { rows } = await pool.query(`SELECT * FROM alerts WHERE ${conds.join(' AND ')} ORDER BY id DESC LIMIT $${p.length}`, p);
    res.json({ items: rows });
  });

  r.get('/alerts/:id', async (req, res) => {
    const { rows } = await pool.query('SELECT * FROM alerts WHERE id = $1', [idParam.parse(req.params.id)]);
    if (!rows.length) throw notFound('alert not found');
    res.json(rows[0]);
  });

  r.post('/alerts/:id/dismiss', async (req, res) => {
    const id = idParam.parse(req.params.id);
    const { reason } = z.object({ reason: z.string().min(3).max(500) }).strict().parse(req.body);
    const out = await withTx(pool, async (c) => {
      const { rows } = await c.query('SELECT status FROM alerts WHERE id = $1 FOR UPDATE', [id]);
      if (!rows.length) throw notFound('alert not found');
      if (rows[0].status !== 'OPEN') throw conflict(`alert is ${rows[0].status}`, 'INVALID_TRANSITION');
      await c.query("UPDATE alerts SET status = 'DISMISSED', dismiss_reason = $2 WHERE id = $1", [id, reason]);
      await audit(c, `user:${req.user.id}`, 'alert.dismissed', `alert:${id}`, { reason });
      return { id, status: 'DISMISSED' };
    });
    res.json(out);
  });

  r.post('/cases', async (req, res) => {
    const b = z.object({ title: z.string().min(3).max(200), alert_ids: z.array(z.number().int().positive()).min(1).max(100) }).strict().parse(req.body);
    const ids = [...new Set(b.alert_ids)];
    const out = await withTx(pool, async (c) => {
      const { rows } = await c.query('SELECT id, status, amount FROM alerts WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE', [ids]);
      if (rows.length !== ids.length) throw notFound('alert not found');
      const bad = rows.find((a) => a.status !== 'OPEN');
      if (bad) throw conflict(`alert ${bad.id} is ${bad.status}`, 'INVALID_TRANSITION');
      const amount = rows.reduce((s, a) => s + Number(a.amount || 0), 0);
      const { rows: [cs] } = await c.query('INSERT INTO cases (title, created_by, assignee, amount_at_risk) VALUES ($1, $2, $2, $3) RETURNING *',
        [b.title, req.user.id, amount]);
      await c.query("UPDATE alerts SET status = 'IN_CASE', case_id = $1 WHERE id = ANY($2::bigint[])", [cs.id, ids]);
      await caseEvent(c, cs.id, req.user.id, 'CREATED', { alert_ids: ids });
      await audit(c, `user:${req.user.id}`, 'case.created', `case:${cs.id}`, { alert_ids: ids });
      return cs;
    });
    res.status(201).json(out);
  });

  r.get('/cases', async (req, res) => {
    const q = z.object({ status: z.enum(Object.keys(TRANSITIONS)).optional() }).parse(req.query);
    const { rows } = await pool.query(`SELECT * FROM cases ${q.status ? 'WHERE status = $1' : ''} ORDER BY id DESC LIMIT 200`, q.status ? [q.status] : []);
    res.json({ items: rows });
  });

  r.get('/cases/:id', async (req, res) => {
    const id = idParam.parse(req.params.id);
    const { rows } = await pool.query('SELECT * FROM cases WHERE id = $1', [id]);
    if (!rows.length) throw notFound('case not found');
    const [alerts, events] = await Promise.all([
      pool.query('SELECT * FROM alerts WHERE case_id = $1 ORDER BY id', [id]),
      pool.query('SELECT * FROM case_events WHERE case_id = $1 ORDER BY id', [id]),
    ]);
    await audit(pool, `user:${req.user.id}`, 'case.read', `case:${id}`, {});
    res.json({ ...rows[0], alerts: alerts.rows, events: events.rows });
  });

  r.post('/cases/:id/comments', async (req, res) => {
    const id = idParam.parse(req.params.id);
    const { text } = z.object({ text: z.string().min(1).max(5000) }).strict().parse(req.body);
    await withTx(pool, async (c) => {
      const { rows } = await c.query('SELECT id FROM cases WHERE id = $1', [id]);
      if (!rows.length) throw notFound('case not found');
      await caseEvent(c, id, req.user.id, 'COMMENT', { text });
    });
    res.status(201).json({ ok: true });
  });

  r.post('/cases/:id/transition', async (req, res) => {
    const id = idParam.parse(req.params.id);
    const b = transitionBody.parse(req.body);
    const out = await withTx(pool, async (c) => {
      const { rows } = await c.query('SELECT * FROM cases WHERE id = $1 FOR UPDATE', [id]);
      if (!rows.length) throw notFound('case not found');
      const cs = rows[0];
      if (!TRANSITIONS[cs.status].includes(b.to)) throw conflict(`cannot move case from ${cs.status} to ${b.to}`, 'INVALID_TRANSITION');
      const me = req.user.id;
      let sql; let params;
      if (b.to === 'PENDING_APPROVAL') {
        // maker proposes CONFIRMED_FRAUD; a different user must approve
        sql = "UPDATE cases SET status = 'PENDING_APPROVAL', proposed_outcome = 'CONFIRMED_FRAUD', proposed_by = $2, proposed_reason = $3, updated_at = now() WHERE id = $1";
        params = [id, me, b.reason];
      } else if (b.to === 'CONFIRMED_FRAUD') {
        if (Number(cs.proposed_by) === me) throw forbidden('maker-checker: the proposer cannot approve their own classification');
        sql = "UPDATE cases SET status = 'CONFIRMED_FRAUD', classified_by = $2, classified_at = now(), updated_at = now() WHERE id = $1";
        params = [id, me];
      } else if (b.to === 'FALSE_POSITIVE' || b.to === 'CLOSED_NO_ACTION') {
        sql = 'UPDATE cases SET status = $2, classified_by = $3, classified_at = now(), updated_at = now() WHERE id = $1';
        params = [id, b.to, me];
      } else { // INVESTIGATING (start, or a checker/maker sends a proposal back)
        sql = "UPDATE cases SET status = 'INVESTIGATING', proposed_outcome = NULL, proposed_by = NULL, proposed_reason = NULL, updated_at = now() WHERE id = $1";
        params = [id];
      }
      await c.query(sql, params);
      await caseEvent(c, id, me, 'TRANSITION', { from: cs.status, to: b.to, reason: b.reason, maker: cs.proposed_by ? Number(cs.proposed_by) : null });
      await audit(c, `user:${me}`, 'case.transition', `case:${id}`, { from: cs.status, to: b.to });
      const { rows: [updated] } = await c.query('SELECT * FROM cases WHERE id = $1', [id]);
      return updated;
    });
    res.json(out);
  });
  return r;
};
