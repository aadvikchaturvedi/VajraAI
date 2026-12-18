'use strict';
const { setup, tokenFor } = require('./helpers');

let ctx; let a1; let a2; let viewer;
const H = (t) => ({ Authorization: `Bearer ${t}` });

async function mkAlert(pool, n, amount = 100, decision = 'REVIEW') {
  const d = await pool.query(`INSERT INTO decisions (source_system, transaction_id, request_hash, decision, amount, response)
    VALUES ('bank', $1, 'h', $2, $3, '{}') RETURNING id`, [`alert-tx-${n}-${Math.random()}`, decision, amount]);
  const a = await pool.query(`INSERT INTO alerts (decision_id, transaction_id, card_token, amount, score, risk_level, decision)
    VALUES ($1, $2, 'card1', $3, 0.9, 'HIGH', $4) RETURNING id`, [d.rows[0].id, `t${n}`, amount, decision]);
  return Number(a.rows[0].id);
}

beforeAll(async () => {
  ctx = await setup();
  a1 = await tokenFor(ctx, 'ANALYST');
  a2 = await tokenFor(ctx, 'ANALYST');
  viewer = await tokenFor(ctx, 'VIEWER');
});
afterAll(async () => { await ctx.pool.end(); });

const post = (p, t, b = {}) => ctx.agent.post(p).set(H(t)).send(b);

test('alerts list and dismiss (reason mandatory, OPEN only)', async () => {
  const id = await mkAlert(ctx.pool, 1);
  const l = await ctx.agent.get('/api/v1/alerts?status=OPEN').set(H(a1.token));
  expect(l.body.items.map((x) => Number(x.id))).toContain(id);
  expect((await post(`/api/v1/alerts/${id}/dismiss`, a1.token, {})).status).toBe(400);
  expect((await post(`/api/v1/alerts/${id}/dismiss`, a1.token, { reason: 'known customer' })).body.status).toBe('DISMISSED');
  expect((await post(`/api/v1/alerts/${id}/dismiss`, a1.token, { reason: 'again' })).status).toBe(409);
  expect((await ctx.agent.get('/api/v1/alerts').set(H(viewer.token))).status).toBe(403);
});

test('case opened from alerts; alerts move to IN_CASE; amount at risk summed', async () => {
  const ids = [await mkAlert(ctx.pool, 2, 100), await mkAlert(ctx.pool, 3, 250.5)];
  const r = await post('/api/v1/cases', a1.token, { title: 'card ring', alert_ids: ids });
  expect(r.status).toBe(201);
  expect(Number(r.body.amount_at_risk)).toBeCloseTo(350.5);
  const det = await ctx.agent.get(`/api/v1/cases/${r.body.id}`).set(H(a2.token));
  expect(det.body.alerts.map((x) => x.status)).toEqual(['IN_CASE', 'IN_CASE']);
  expect(det.body.events[0].event_type).toBe('CREATED');
  // an alert already in a case cannot open another case
  expect((await post('/api/v1/cases', a1.token, { title: 'dup', alert_ids: [ids[0]] })).status).toBe(409);
  expect((await post('/api/v1/cases', a1.token, { title: 'missing', alert_ids: [999999] })).status).toBe(404);
});

async function openCase() {
  const r = await post('/api/v1/cases', a1.token, { title: 'case', alert_ids: [await mkAlert(ctx.pool, Math.random())] });
  return r.body.id;
}
const tr = (id, t, to) => post(`/api/v1/cases/${id}/transition`, t, { to, reason: `move to ${to}` });

test('maker-checker: proposer cannot confirm fraud; a second user can', async () => {
  const id = await openCase();
  expect((await tr(id, a1.token, 'INVESTIGATING')).status).toBe(200);
  expect((await tr(id, a1.token, 'CONFIRMED_FRAUD')).status).toBe(409); // must go through approval
  expect((await tr(id, a1.token, 'PENDING_APPROVAL')).body).toMatchObject({ status: 'PENDING_APPROVAL', proposed_outcome: 'CONFIRMED_FRAUD' });
  const self = await tr(id, a1.token, 'CONFIRMED_FRAUD');
  expect(self.status).toBe(403);
  expect((await ctx.agent.get(`/api/v1/cases/${id}`).set(H(a1.token))).body.status).toBe('PENDING_APPROVAL');
  const ok = await tr(id, a2.token, 'CONFIRMED_FRAUD');
  expect(ok.status).toBe(200);
  expect(ok.body).toMatchObject({ status: 'CONFIRMED_FRAUD', classified_by: String(a2.id) });
  expect(ok.body.classified_at).toBeTruthy();
  expect((await tr(id, a2.token, 'INVESTIGATING')).status).toBe(409); // terminal
});

test('full transition table: every (from, to) pair is allowed or 409', async () => {
  const allowed = {
    OPEN: ['INVESTIGATING'],
    INVESTIGATING: ['PENDING_APPROVAL', 'FALSE_POSITIVE', 'CLOSED_NO_ACTION'],
    PENDING_APPROVAL: ['CONFIRMED_FRAUD', 'INVESTIGATING'],
    CONFIRMED_FRAUD: [], FALSE_POSITIVE: [], CLOSED_NO_ACTION: [],
  };
  const path = { OPEN: [], INVESTIGATING: ['INVESTIGATING'], PENDING_APPROVAL: ['INVESTIGATING', 'PENDING_APPROVAL'],
    CONFIRMED_FRAUD: ['INVESTIGATING', 'PENDING_APPROVAL', 'CONFIRMED_FRAUD'], FALSE_POSITIVE: ['INVESTIGATING', 'FALSE_POSITIVE'],
    CLOSED_NO_ACTION: ['INVESTIGATING', 'CLOSED_NO_ACTION'] };
  const targets = ['INVESTIGATING', 'PENDING_APPROVAL', 'CONFIRMED_FRAUD', 'FALSE_POSITIVE', 'CLOSED_NO_ACTION'];
  for (const from of Object.keys(allowed)) {
    for (const to of targets) {
      const id = await openCase();
      for (const step of path[from]) {
        const who = step === 'CONFIRMED_FRAUD' ? a2.token : a1.token;
        expect((await tr(id, who, step)).status).toBe(200);
      }
      const r = await tr(id, a2.token, to); // a2 is never the maker, so maker-checker does not interfere
      expect([from, to, r.status]).toEqual([from, to, allowed[from].includes(to) ? 200 : 409]);
    }
  }
});

test('case events are append-only in the DB; actions are audited', async () => {
  const id = await openCase();
  await post(`/api/v1/cases/${id}/comments`, a1.token, { text: 'note' });
  await expect(ctx.pool.query('UPDATE case_events SET details = $1 WHERE case_id = $2', ['{}', id])).rejects.toThrow(/append-only/);
  await expect(ctx.pool.query('DELETE FROM case_events WHERE case_id = $1', [id])).rejects.toThrow(/append-only/);
  await expect(ctx.pool.query('TRUNCATE case_events')).rejects.toThrow(/append-only/);
  await tr(id, a1.token, 'INVESTIGATING');
  const { rows } = await ctx.pool.query('SELECT action FROM audit_log WHERE target = $1 ORDER BY seq', [`case:${id}`]);
  expect(rows.map((x) => x.action)).toEqual(['case.created', 'case.transition']);
});
