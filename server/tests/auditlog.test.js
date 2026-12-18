'use strict';
const { setup, login, tokenFor, BASE_ENV } = require('./helpers');
const { audit, verifyChain } = require('../src/audit');

let ctx; let admin;
beforeAll(async () => {
  ctx = await setup();
  admin = await login(ctx.agent, BASE_ENV.ADMIN_EMAIL, BASE_ENV.ADMIN_PASSWORD);
});
afterAll(async () => { await ctx.pool.end(); });

test('chain verifies after logins, role changes, uploads and concurrent writers', async () => {
  const v = await tokenFor(ctx, 'VIEWER');
  await ctx.agent.patch(`/api/v1/users/${v.id}/role`).set('Authorization', `Bearer ${admin}`).send({ role: 'ANALYST' });
  await ctx.agent.post('/api/v1/jobs').set('Authorization', `Bearer ${admin}`).send({ type: 'INGEST', params: { dataset_name: 'x', transaction_file: 'a.csv' } });
  await Promise.all(Array.from({ length: 40 }, (_, i) => audit(ctx.pool, 'test', 'test.concurrent', `t:${i}`, { i })));
  const r = await ctx.agent.get('/api/v1/audit/verify').set('Authorization', `Bearer ${admin}`);
  expect(r.body.ok).toBe(true);
  const { rows } = await ctx.pool.query('SELECT count(*)::int AS n, max(seq)::int AS m FROM audit_log');
  expect(r.body.rows).toBe(rows[0].n);
  expect(rows[0].m).toBe(rows[0].n); // gap-free sequence
  const actions = (await ctx.pool.query('SELECT DISTINCT action FROM audit_log')).rows.map((x) => x.action);
  for (const a of ['user.admin_seeded', 'user.login', 'user.role_changed', 'dataset.import_requested']) expect(actions).toContain(a);
});

test('UPDATE / DELETE / TRUNCATE are blocked; the app cannot set its own hash', async () => {
  await expect(ctx.pool.query("UPDATE audit_log SET action = 'x' WHERE seq = 1")).rejects.toThrow(/append-only/);
  await expect(ctx.pool.query('DELETE FROM audit_log WHERE seq = 1')).rejects.toThrow(/append-only/);
  await expect(ctx.pool.query('TRUNCATE audit_log')).rejects.toThrow(/append-only/);
  await ctx.pool.query("INSERT INTO audit_log (actor, action, details, prev_hash, hash, seq, ts) VALUES ('x', 'forge', '{}', 'f', 'f', 999, now())");
  const { rows } = await ctx.pool.query("SELECT seq, hash FROM audit_log WHERE action = 'forge'");
  expect(rows[0].hash).not.toBe('f');
  expect(Number(rows[0].seq)).not.toBe(999);
  expect((await verifyChain(ctx.pool)).ok).toBe(true);
});

test('a superuser edit (triggers disabled) is detected at the first broken row', async () => {
  for (let i = 0; i < 5; i++) await audit(ctx.pool, 'test', 'test.row', null, { i });
  const { rows: [{ m }] } = await ctx.pool.query('SELECT max(seq)::int AS m FROM audit_log');
  const target = m - 2;
  await ctx.pool.query('ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_update');
  try {
    await ctx.pool.query("UPDATE audit_log SET details = '{\"i\": 999}' WHERE seq = $1", [target]);
  } finally {
    await ctx.pool.query('ALTER TABLE audit_log ENABLE TRIGGER audit_log_no_update');
  }
  const r = await verifyChain(ctx.pool);
  expect(r).toMatchObject({ ok: false, first_broken_seq: target, problem: 'HASH_MISMATCH' });
  // deleting a middle row is detected as a sequence gap / broken link
  await ctx.pool.end();
  ctx = await setup();
  for (let i = 0; i < 4; i++) await audit(ctx.pool, 'test', 'test.row', null, { i });
  await ctx.pool.query('ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_update');
  try { await ctx.pool.query('DELETE FROM audit_log WHERE seq = 3'); } finally {
    await ctx.pool.query('ALTER TABLE audit_log ENABLE TRIGGER audit_log_no_update');
  }
  expect(await verifyChain(ctx.pool)).toMatchObject({ ok: false, first_broken_seq: 4 });
});
