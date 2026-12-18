'use strict';
const crypto = require('crypto');
const { setup, tokenFor, login, BASE_ENV } = require('./helpers');

let ctx; let viewer; let analyst; let admin; let psId; let modelId;
const H = (t) => ({ Authorization: `Bearer ${t}` });

async function fixtures(pool) {
  const m = await pool.query(`INSERT INTO models (version, variant, model_text, model_sha256, metadata, evaluation, is_champion)
    VALUES ('lgbm-full-test', 'full', 'tree', 'abc', $1, $2, true) RETURNING id`,
  [JSON.stringify({ version: 'lgbm-full-test', features: [{ name: 'amount', kind: 'num' }] }),
    JSON.stringify({ roc_auc: 0.9, pr_auc: 0.5, roc_points: [[0, 0], [1, 1]], pr_points: [[0, 1], [1, 0.03]],
      confusion: { block: { tp: 1 } }, calibration_bins: [], ece: 0.01, precision_at_k: [], feature_importance: [] })]);
  modelId = Number(m.rows[0].id);
  const ds = await pool.query("INSERT INTO datasets (name, source_files, row_count, has_labels) VALUES ('d', '{}', 6, true) RETURNING id");
  const ps = await pool.query(`INSERT INTO prediction_sets (dataset_id, model_id, model_version, ruleset_version, policy_version, status, active, activated_at)
    VALUES ($1, $2, 'lgbm-full-test', 'rules-x', 'policy-x', 'ACTIVE', true, now()) RETURNING id`, [ds.rows[0].id, modelId]);
  psId = Number(ps.rows[0].id);
  // prediction fixture: 6 rows
  const preds = [
    ['p1', '2018-01-01T01:00:00Z', 10, 'c1', 0.01, 'LOW', 'ALLOW', 0, 'W', []],
    ['p2', '2018-01-01T02:00:00Z', 20, 'c1', 0.12, 'MEDIUM', 'STEP_UP', 0, 'W', [{ rule_id: 'R1', result: 'UNKNOWN', mode: 'ACTIVE' }]],
    ['p3', '2018-01-02T01:00:00Z', 30, 'c2', 0.50, 'HIGH', 'REVIEW', 1, 'C', [{ rule_id: 'R1', result: 'HIT', mode: 'ACTIVE' }]],
    ['p4', '2018-01-02T05:00:00Z', 40, 'c2', 0.99, 'CRITICAL', 'BLOCK', 1, 'C', [{ rule_id: 'R2', result: 'HIT', mode: 'SHADOW' }]],
    ['p5', '2018-01-03T01:00:00Z', 50, 'c3', 1.00, 'CRITICAL', 'BLOCK', 0, 'H', []],
    ['p6', '2018-01-03T02:00:00Z', 60, 'c3', 0.03, 'LOW', 'ALLOW', 0, 'W', []],
  ];
  for (const [t, ts, amt, card, sc, rl, d, f, pt, rh] of preds) {
    await pool.query(`INSERT INTO predictions (prediction_set_id, transaction_id, event_ts, amount, card_token, uid, email_domain, device_type,
      product_type, score, risk_level, decision, reason_codes, rule_hits, is_fraud) VALUES ($1,$2,$3,$4,$5,$6,'g.com','mobile',$7,$8,$9,$10,'["AMOUNT_PATTERN"]',$11,$12)`,
    [psId, t, ts, amt, card, `${card}|r|g.com`, pt, sc, rl, d, JSON.stringify(rh), f]);
  }
  // live decisions: 5 rows, one degraded
  for (let i = 0; i < 5; i++) {
    const d = ['ALLOW', 'ALLOW', 'STEP_UP', 'REVIEW', 'BLOCK'][i];
    await pool.query(`INSERT INTO decisions (source_system, transaction_id, request_hash, event_ts, amount, currency, channel, product_type, card_token,
      score, risk_level, decision, reason_codes, contributions, rule_hits, features, model_version, ruleset_version, policy_version, degraded, degraded_reason, response, decided_at)
      VALUES ('bank', $1, 'h', now(), $2, 'INR', 'ECOM', 'W', $3, $4, $5, $6, '["VELOCITY_CARD"]', '[{"feature":"card_cnt_1h","contribution":0.4,"code":"VELOCITY_CARD"}]',
      $7, '{"card_cnt_1h": 3}', 'lgbm-full-test', 'rules-x', 'policy-x', $8, $9, '{}', now() - ($10 || ' minutes')::interval)`,
    [`L${i}`, 100 * (i + 1), `lc${i % 2}`, i === 4 ? null : 0.2 * i, i === 4 ? null : ['LOW', 'LOW', 'MEDIUM', 'HIGH'][i], d,
      JSON.stringify([{ rule_id: 'R1', result: i === 3 ? 'HIT' : 'NO_HIT', mode: 'ACTIVE' }, { rule_id: 'R9', result: 'UNKNOWN', mode: 'SHADOW' }]),
      i === 4, i === 4 ? 'MODEL_SKIPPED' : null, String(i)]);
  }
}

beforeAll(async () => {
  ctx = await setup();
  await fixtures(ctx.pool);
  viewer = await tokenFor(ctx, 'VIEWER');
  analyst = await tokenFor(ctx, 'ANALYST');
  admin = await login(ctx.agent, BASE_ENV.ADMIN_EMAIL, BASE_ENV.ADMIN_PASSWORD);
});
afterAll(async () => { await ctx.pool.end(); });

const get = (p, t = viewer.token) => ctx.agent.get(p).set(H(t));

describe('C6 analytics (dataset source = active prediction set)', () => {
  test('overview equals fixture', async () => {
    const r = await get('/api/v1/analytics/overview?source=dataset');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ source: 'dataset', prediction_set_id: psId, volume: 6, amount: 210,
      decision_mix: { ALLOW: 2, STEP_UP: 1, REVIEW: 1, BLOCK: 2 }, flagged_count: 3, flagged_amount: 120, labelled_rows: 6, time_basis: 'relative' });
    expect(r.body.fraud_rate).toBeCloseTo(2 / 6);
    expect(r.body.as_of).toBeDefined();
  });
  test('risk distribution', async () => {
    const r = await get('/api/v1/analytics/risk-distribution?source=dataset');
    expect(r.body.items.map((x) => [x.risk_level, x.count, x.fraud])).toEqual([['LOW', 2, 0], ['MEDIUM', 1, 0], ['HIGH', 1, 1], ['CRITICAL', 2, 1]]);
  });
  test('score histogram: bins sum to total; score 1.0 in last bin', async () => {
    const r = await get('/api/v1/analytics/score-histogram?source=dataset&bins=10');
    expect(r.body.total).toBe(6);
    expect(r.body.items.reduce((s, x) => s + x.count, 0)).toBe(6);
    expect(r.body.items[9].count).toBe(2);
    expect(r.body.items[0]).toMatchObject({ count: 2, fraud: 0, legit: 2 });
  });
  test('timeseries by day', async () => {
    const r = await get('/api/v1/analytics/timeseries?source=dataset&interval=day');
    expect(r.body.items.map((x) => [x.volume, x.block, x.fraud])).toEqual([[2, 0, 0], [2, 1, 2], [2, 1, 0]]);
  });
  test('breakdown whitelist', async () => {
    const r = await get('/api/v1/analytics/breakdown?source=dataset&dimension=product_type');
    expect(r.body.items.find((x) => x.value === 'C')).toMatchObject({ count: 2, flagged: 2, fraud_rate: 1 });
    expect((await get('/api/v1/analytics/breakdown?source=dataset&dimension=card_token')).status).toBe(400);
    expect((await get('/api/v1/analytics/breakdown?source=dataset')).status).toBe(400);
  });
  test('top entities', async () => {
    const r = await get('/api/v1/analytics/top-entities?source=dataset&entity=card&limit=2');
    expect(r.body.items.map((x) => [x.entity, x.flagged])).toEqual([['c2', 2], ['c3', 1]]);
    expect((await get('/api/v1/analytics/top-entities?entity=password_hash')).status).toBe(400);
  });
  test('rule hits: shadow and UNKNOWN reported separately', async () => {
    const r = await get('/api/v1/analytics/rule-hits?source=dataset');
    expect(r.body.active).toEqual([{ ruleset_version: 'rules-x', rule_id: 'R1', mode: 'ACTIVE', hits: 1, unknown: 1 }]);
    expect(r.body.shadow).toEqual([{ ruleset_version: 'rules-x', rule_id: 'R2', mode: 'SHADOW', hits: 1, unknown: 0 }]);
  });
  test('filters: risk_level and time window', async () => {
    const r = await get('/api/v1/analytics/overview?source=dataset&risk_level=CRITICAL&from=2018-01-03T00:00:00Z');
    expect(r.body.volume).toBe(1);
  });
  test('unknown dataset -> 404', async () => {
    expect((await get('/api/v1/analytics/overview?source=dataset&dataset_id=999')).status).toBe(404);
  });
});

describe('C6 analytics (live source = decisions)', () => {
  test('overview, degraded rate, open alerts', async () => {
    const r = await get('/api/v1/analytics/overview');
    expect(r.body).toMatchObject({ source: 'live', volume: 5, amount: 1500, decision_mix: { ALLOW: 2, STEP_UP: 1, REVIEW: 1, BLOCK: 1 }, flagged_count: 2, fraud_rate: null });
    expect(r.body.degraded_rate).toBeCloseTo(0.2);
  });
  test('histogram excludes unscored (degraded) rows and reports them', async () => {
    const r = await get('/api/v1/analytics/score-histogram');
    expect(r.body.total).toBe(4);
    expect(r.body.unscored).toBe(1);
  });
  test('rule hits live', async () => {
    const r = await get('/api/v1/analytics/rule-hits');
    expect(r.body.active).toEqual([{ ruleset_version: 'rules-x', rule_id: 'R1', mode: 'ACTIVE', hits: 1, unknown: 0 }]);
    expect(r.body.shadow).toEqual([{ ruleset_version: 'rules-x', rule_id: 'R9', mode: 'SHADOW', hits: 0, unknown: 5 }]);
  });
  test('breakdown by channel (live only)', async () => {
    expect((await get('/api/v1/analytics/breakdown?dimension=channel')).body.items[0]).toMatchObject({ value: 'ECOM', count: 5 });
    expect((await get('/api/v1/analytics/breakdown?source=dataset&dimension=channel')).status).toBe(400);
  });
});

describe('C6 models', () => {
  test('list, detail without binary, evaluation, champion alias', async () => {
    const l = await get('/api/v1/models');
    expect(l.body.items[0]).toMatchObject({ version: 'lgbm-full-test', is_champion: true });
    const d = await get(`/api/v1/models/${modelId}`);
    expect(d.body.model_text).toBeUndefined();
    const e = await get('/api/v1/models/champion/evaluation');
    expect(e.status).toBe(200);
    for (const k of ['roc_auc', 'pr_auc', 'roc_points', 'pr_points', 'confusion', 'calibration_bins', 'ece', 'precision_at_k', 'feature_importance']) {
      expect(e.body.evaluation).toHaveProperty(k);
    }
    expect((await get('/api/v1/models/12345/evaluation')).status).toBe(404);
  });
});

describe('C6 decision / prediction lists and detail', () => {
  test('decisions keyset pagination: all rows once, newest first', async () => {
    const seen = [];
    let cursor = null;
    do {
      const r = await get(`/api/v1/decisions?limit=2${cursor ? `&cursor=${cursor}` : ''}`, analyst.token);
      expect(r.status).toBe(200);
      seen.push(...r.body.items.map((x) => x.transaction_id));
      cursor = r.body.next_cursor;
    } while (cursor);
    expect(seen).toEqual(['L0', 'L1', 'L2', 'L3', 'L4']);
  });
  test('decision list query uses keyset (no OFFSET)', async () => {
    const src = require('fs').readFileSync(require.resolve('../src/routes/decisions.js'), 'utf8');
    expect(src).not.toMatch(/OFFSET\s+(\$|\d)/i);
  });
  test('decision detail with reasons, versions, rule hits; read is audited', async () => {
    const id = (await get('/api/v1/decisions?limit=1', analyst.token)).body.items[0].id;
    const r = await get(`/api/v1/decisions/${id}`, analyst.token);
    expect(r.body).toMatchObject({ reason_codes: ['VELOCITY_CARD'], model_version: 'lgbm-full-test', ruleset_version: 'rules-x', policy_version: 'policy-x' });
    expect(r.body.contributions[0]).toMatchObject({ feature: 'card_cnt_1h', code: 'VELOCITY_CARD' });
    expect(r.body.request_hash).toBeUndefined();
    const { rows } = await ctx.pool.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'decision.read' AND target = $1", [`decision:${id}`]);
    expect(rows[0].n).toBe(1);
    expect((await get(`/api/v1/decisions/${crypto.randomUUID()}`, analyst.token)).status).toBe(404);
  });
  test('predictions paginate by score and by event_ts', async () => {
    const all = [];
    let cursor = null;
    do {
      const r = await get(`/api/v1/predictions?sort=score&limit=4${cursor ? `&cursor=${cursor}` : ''}`, analyst.token);
      all.push(...r.body.items.map((x) => x.transaction_id));
      cursor = r.body.next_cursor;
    } while (cursor);
    expect(all).toEqual(['p5', 'p4', 'p3', 'p2', 'p6', 'p1']);
    const byTs = await get('/api/v1/predictions?limit=200', analyst.token);
    expect(byTs.body.items.map((x) => x.transaction_id)).toEqual(['p1', 'p2', 'p3', 'p4', 'p5', 'p6']);
    expect((await get('/api/v1/predictions?limit=500', analyst.token)).status).toBe(400);
  });
});

describe('C2/C5 admin APIs', () => {
  test('API client: key returned once, stored as HMAC with pepper, rotation keeps <= 2 active, revoke', async () => {
    const c = await ctx.agent.post('/api/v1/api-clients').set(H(admin)).send({ name: 'bank-a' });
    expect(c.status).toBe(201);
    const key = c.body.api_key;
    expect(key).toMatch(/^vk_[0-9a-f]{8}_/);
    const hmac = crypto.createHmac('sha256', BASE_ENV.API_KEY_PEPPER).update(key).digest('hex');
    const { rows } = await ctx.pool.query('SELECT key_hmac FROM api_client_keys WHERE client_id = $1', [c.body.id]);
    expect(rows).toEqual([{ key_hmac: hmac }]);
    expect(JSON.stringify((await ctx.agent.get('/api/v1/api-clients').set(H(admin))).body)).not.toContain(key);
    for (let i = 0; i < 3; i++) expect((await ctx.agent.post(`/api/v1/api-clients/${c.body.id}/keys`).set(H(admin))).status).toBe(201);
    const act = await ctx.pool.query('SELECT count(*)::int AS n FROM api_client_keys WHERE client_id = $1 AND active', [c.body.id]);
    expect(act.rows[0].n).toBe(2);
    await ctx.agent.post(`/api/v1/api-clients/${c.body.id}/revoke`).set(H(admin));
    const act2 = await ctx.pool.query('SELECT count(*)::int AS n FROM api_client_keys WHERE client_id = $1 AND active', [c.body.id]);
    expect(act2.rows[0].n).toBe(0);
    const aud = await ctx.pool.query("SELECT action FROM audit_log WHERE target = $1 ORDER BY seq", [`api_client:${c.body.id}`]);
    expect(aud.rows.map((x) => x.action)).toEqual(['api_client.created', 'api_client.key_rotated', 'api_client.key_rotated', 'api_client.key_rotated', 'api_client.revoked']);
  });

  test('jobs: validation, audit, cancel, queue depth 429', async () => {
    const bad = [
      { type: 'INGEST', params: { dataset_name: 'x', transaction_file: '../etc/passwd.csv' } },
      { type: 'INGEST', params: { dataset_name: 'x', transaction_file: '/abs/file.csv' } },
      { type: 'INGEST', params: { dataset_name: 'x', transaction_file: 'a.txt' } },
      { type: 'DROP', params: {} },
      { type: 'SCORE', params: { dataset_id: 'one' } },
    ];
    for (const b of bad) expect((await ctx.agent.post('/api/v1/jobs').set(H(admin)).send(b)).status).toBe(400);
    const ok = await ctx.agent.post('/api/v1/jobs').set(H(admin)).send({ type: 'INGEST', params: { dataset_name: 'smp', transaction_file: 'samples/a.csv' } });
    expect(ok.status).toBe(201);
    const { rows } = await ctx.pool.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'dataset.import_requested' AND target = $1", [`job:${ok.body.id}`]);
    expect(rows[0].n).toBe(1);
    const cancel = await ctx.agent.post(`/api/v1/jobs/${ok.body.id}/cancel`).set(H(admin));
    expect(cancel.body.status).toBe('CANCELLED');
    expect((await ctx.agent.post(`/api/v1/jobs/${ok.body.id}/cancel`).set(H(admin))).status).toBe(409);
    for (let i = 0; i < 20; i++) await ctx.agent.post('/api/v1/jobs').set(H(admin)).send({ type: 'SCORE', params: { dataset_id: 1 } });
    const full = await ctx.agent.post('/api/v1/jobs').set(H(admin)).send({ type: 'SCORE', params: { dataset_id: 1 } });
    expect(full.status).toBe(429);
    expect(full.headers['retry-after']).toBe('30');
  });
});
