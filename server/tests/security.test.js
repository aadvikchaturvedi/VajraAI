'use strict';
const jwt = require('jsonwebtoken');
const argon2 = require('argon2');
const { spawnSync } = require('child_process');
const path = require('path');
const { setup, login, tokenFor, BASE_ENV } = require('./helpers');
const { loadConfig } = require('../src/config');

let ctx;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.pool.end(); });

describe('C2: authentication on every route', () => {
  const PUBLIC = new Set(['POST /auth/login', 'POST /auth/register']);
  test('router enumeration: every API route without a token -> 401', async () => {
    const api = ctx.app.router.stack.find((l) => l.handle && l.handle.stack && l.handle.stack.some((x) => x.route || x.handle?.stack));
    const routes = [];
    for (const layer of api.handle.stack) {
      if (!layer.handle || !layer.handle.stack) continue;
      for (const sub of layer.handle.stack) {
        if (!sub.route) continue;
        for (const m of Object.keys(sub.route.methods)) {
          const paths = Array.isArray(sub.route.path) ? sub.route.path : [sub.route.path];
          for (const p of paths) routes.push([m.toUpperCase(), p]);
        }
      }
    }
    expect(routes.length).toBeGreaterThan(30);
    let checked = 0;
    for (const [m, p] of routes) {
      if (PUBLIC.has(`${m} /auth${p}`) || ['/login', '/register'].includes(p)) continue;
      const url = '/api/v1' + p.replace(/:id/g, '1');
      const r = await ctx.agent[m.toLowerCase()](url).send({});
      expect([m, p, r.status]).toEqual([m, p, 401]);
      checked += 1;
    }
    expect(checked).toBe(routes.length - 2); // only login + register are public
  });

  test('health and ready are public', async () => {
    expect((await ctx.agent.get('/health')).body).toEqual({ status: 'ok' });
    expect((await ctx.agent.get('/ready')).body).toEqual({ status: 'ready' });
  });

  test('tampered, expired, wrong-audience and non-human tokens -> 401', async () => {
    const admin = await login(ctx.agent, BASE_ENV.ADMIN_EMAIL, BASE_ENV.ADMIN_PASSWORD);
    expect((await ctx.agent.get('/api/v1/me').set('Authorization', `Bearer ${admin}`)).status).toBe(200);
    const bad = [
      admin.slice(0, -2) + 'xx',
      jwt.sign({ sub: '1', role: 'ADMIN', token_use: 'human' }, BASE_ENV.JWT_SECRET, { audience: 'platform', expiresIn: -10 }),
      jwt.sign({ sub: '1', role: 'ADMIN', token_use: 'human' }, BASE_ENV.JWT_SECRET, { audience: 'other' }),
      jwt.sign({ sub: '1', role: 'ADMIN', token_use: 'machine' }, BASE_ENV.JWT_SECRET, { audience: 'platform' }),
      jwt.sign({ sub: '1', role: 'ADMIN', token_use: 'human' }, 'another-secret-0123456789abcdef012345', { audience: 'platform' }),
      jwt.sign({ sub: '1', role: 'ADMIN', token_use: 'human' }, null, { algorithm: 'none', audience: 'platform' }),
    ];
    for (const t of bad) expect((await ctx.agent.get('/api/v1/me').set('Authorization', `Bearer ${t}`)).status).toBe(401);
  });
});

describe('C2: login', () => {
  test('first admin is seeded from env exactly once', async () => {
    const { rows } = await ctx.pool.query("SELECT email, role FROM users WHERE role = 'ADMIN'");
    expect(rows).toEqual([{ email: BASE_ENV.ADMIN_EMAIL, role: 'ADMIN' }]);
    const { seedAdmin } = require('../src/seed');
    expect(await seedAdmin(ctx.pool, ctx.config)).toBe(false);
  });

  test('wrong password -> 401, success and failure audited', async () => {
    const r = await ctx.agent.post('/api/v1/auth/login').send({ email: BASE_ENV.ADMIN_EMAIL, password: 'wrong-password-xx' });
    expect(r.status).toBe(401);
    const { rows } = await ctx.pool.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'user.login_failed'");
    expect(rows[0].n).toBeGreaterThan(0);
  });

  test('unknown email still runs one argon2 verify (dummy hash)', async () => {
    const spy = jest.spyOn(argon2, 'verify');
    const r = await ctx.agent.post('/api/v1/auth/login').send({ email: 'nobody@nowhere.test', password: 'whatever-123456' });
    expect(r.status).toBe(401);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  test('6th login attempt in a minute for one IP+email -> 429', async () => {
    const email = 'ratelimit@test.local';
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await ctx.agent.post('/api/v1/auth/login').send({ email, password: 'nope-nope-nope' })).status);
    expect(codes.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(codes[5]).toBe(429);
  });
});

describe('C2: registration never creates ADMIN', () => {
  test('disabled by default -> 404', async () => {
    const r = await ctx.agent.post('/api/v1/auth/register').send({ email: 'a@b.test', name: 'a', password: 'long-password-123' });
    expect(r.status).toBe(404);
  });
  test('when enabled creates VIEWER only; role field rejected', async () => {
    const c2 = await setup({ ALLOW_REGISTRATION: 'true' });
    const ok = await c2.agent.post('/api/v1/auth/register').send({ email: 'v@b.test', name: 'v', password: 'long-password-123' });
    expect(ok.status).toBe(201);
    expect(ok.body.user.role).toBe('VIEWER');
    const bad = await c2.agent.post('/api/v1/auth/register').send({ email: 'x@b.test', name: 'x', password: 'long-password-123', role: 'ADMIN' });
    expect(bad.status).toBe(400);
    const { rows } = await c2.pool.query("SELECT count(*)::int AS n FROM users WHERE role = 'ADMIN'");
    expect(rows[0].n).toBe(1);
    await c2.pool.end();
    await ctx.pool.end();
    ctx = await setup();
  });
});

describe('C2: roles ADMIN / ANALYST / VIEWER', () => {
  test('permission matrix', async () => {
    const v = await tokenFor(ctx, 'VIEWER');
    const a = await tokenFor(ctx, 'ANALYST');
    const ad = await login(ctx.agent, BASE_ENV.ADMIN_EMAIL, BASE_ENV.ADMIN_PASSWORD);
    const cases = [
      // [method, path, viewer, analyst, admin]
      ['get', '/api/v1/analytics/overview', 200, 200, 200],
      ['get', '/api/v1/models', 200, 200, 200],
      ['get', '/api/v1/decisions', 403, 200, 200],
      ['get', '/api/v1/alerts', 403, 200, 200],
      ['get', '/api/v1/cases', 403, 200, 200],
      ['get', '/api/v1/lists', 403, 200, 200],
      ['get', '/api/v1/users', 403, 403, 200],
      ['get', '/api/v1/api-clients', 403, 403, 200],
      ['get', '/api/v1/audit', 403, 403, 200],
      ['get', '/api/v1/audit/verify', 403, 403, 200],
      ['post', '/api/v1/jobs', 403, 403, 400],
    ];
    for (const [m, p, ...exp] of cases) {
      const got = [];
      for (const t of [v.token, a.token, ad]) got.push((await ctx.agent[m](p).set('Authorization', `Bearer ${t}`).send({})).status);
      expect([p, ...got]).toEqual([p, ...exp]);
    }
  });

  test('role change: admin only, audited, not self, effective immediately', async () => {
    const ad = await login(ctx.agent, BASE_ENV.ADMIN_EMAIL, BASE_ENV.ADMIN_PASSWORD);
    const v = await tokenFor(ctx, 'VIEWER');
    expect((await ctx.agent.get('/api/v1/decisions').set('Authorization', `Bearer ${v.token}`)).status).toBe(403);
    const r = await ctx.agent.patch(`/api/v1/users/${v.id}/role`).set('Authorization', `Bearer ${ad}`).send({ role: 'ANALYST' });
    expect(r.status).toBe(200);
    expect((await ctx.agent.get('/api/v1/decisions').set('Authorization', `Bearer ${v.token}`)).status).toBe(200);
    const self = await ctx.agent.patch(`/api/v1/users/${v.id}/role`).set('Authorization', `Bearer ${v.token}`).send({ role: 'ADMIN' });
    expect(self.status).toBe(403);
    const me = (await ctx.agent.get('/api/v1/me').set('Authorization', `Bearer ${ad}`)).body.user;
    expect((await ctx.agent.patch(`/api/v1/users/${me.id}/role`).set('Authorization', `Bearer ${ad}`).send({ role: 'VIEWER' })).status).toBe(403);
    const { rows } = await ctx.pool.query("SELECT details FROM audit_log WHERE action = 'user.role_changed' AND target = $1", [`user:${v.id}`]);
    expect(rows).toEqual([{ details: { from: 'VIEWER', to: 'ANALYST' } }]);
  });
});

describe('C2: web hardening and input safety', () => {
  test('helmet headers and CORS allowlist', async () => {
    const ok = await ctx.agent.get('/health').set('Origin', 'http://localhost:5173');
    expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(ok.headers['x-content-type-options']).toBe('nosniff');
    const evil = await ctx.agent.get('/health').set('Origin', 'http://evil.example');
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
  });

  test('invalid JSON -> 400, >1MB -> 413, no stack traces', async () => {
    const r1 = await ctx.agent.post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{"email":');
    expect(r1.status).toBe(400);
    expect(JSON.stringify(r1.body)).not.toMatch(/at .*\.js/);
    const big = JSON.stringify({ email: 'a@b.c', password: 'x'.repeat(1_100_000) });
    const r2 = await ctx.agent.post('/api/v1/auth/login').set('Content-Type', 'application/json').send(big);
    expect(r2.status).toBe(413);
  });

  test('SQL injection attempts are rejected by whitelist/validation, never 500', async () => {
    const v = await tokenFor(ctx, 'ANALYST');
    const probes = [
      '/api/v1/analytics/breakdown?dimension=product_type;DROP%20TABLE%20users',
      "/api/v1/analytics/top-entities?entity=card_token'--",
      "/api/v1/analytics/overview?risk_level=LOW'%20OR%201=1--",
      "/api/v1/analytics/overview?from=2018'--",
      '/api/v1/decisions?cursor=%27%3BDROP',
      '/api/v1/decisions/not-a-uuid',
      '/api/v1/alerts/1;DROP',
      '/api/v1/analytics/timeseries?interval=year%27',
    ];
    for (const p of probes) {
      const r = await ctx.agent.get(p).set('Authorization', `Bearer ${v.token}`);
      expect([p, r.status]).toEqual([p, 400]);
    }
    const { rows } = await ctx.pool.query('SELECT count(*)::int AS n FROM users');
    expect(rows[0].n).toBeGreaterThan(0);
  });
});

describe('C1: config validation', () => {
  test.each(['DATABASE_URL', 'JWT_SECRET', 'API_KEY_PEPPER', 'ADMIN_EMAIL', 'ADMIN_PASSWORD'])('missing %s -> error naming it', (k) => {
    const env = { ...BASE_ENV };
    delete env[k];
    expect(() => loadConfig(env)).toThrow(k);
  });
  test('short secret rejected', () => {
    expect(() => loadConfig({ ...BASE_ENV, JWT_SECRET: 'short' })).toThrow('JWT_SECRET');
  });
  test('process exits non-zero naming the missing item', () => {
    const env = { PATH: process.env.PATH, ...BASE_ENV };
    delete env.JWT_SECRET;
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], { env, encoding: 'utf8', timeout: 20000 });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('JWT_SECRET');
  });
});
