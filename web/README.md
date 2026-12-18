# Vajra web console

React 19 + TypeScript + Tailwind v4 + TanStack Query + Recharts. Replaced the old prototype's `client/` app.

```bash
docker compose up -d          # from the repo root: postgres, platform-api, decision-service, batch-worker
cd web && npm install && npm run dev   # http://localhost:5173, /api proxied to :3000
```

Sign in with the seeded admin (`ADMIN_EMAIL` / `ADMIN_PASSWORD` in the root `.env`). `npm run build` typechecks and builds to `dist/`.

## Deployment

`docker compose up -d --build` also builds the `web` service (`web/Dockerfile`). A Node stage builds the SPA, then unprivileged nginx serves it on **http://localhost:8080** (`web/nginx.conf`).

- **Single origin.** nginx proxies `/api/` to `platform-api:3000`, so the browser talks to one origin and needs no CORS entry.
- **Security headers.** Every response carries a strict CSP (no inline scripts), `X-Frame-Options DENY`, `nosniff` and `no-referrer`. Hashed assets are cached for a year; `index.html` is never cached.
- **Deep links.** Paths such as `/cases/12` fall back to `index.html`, so links work.
- **Still needed for a real server:** a TLS terminator or load balancer in front of port 8080 (HSTS belongs there), managed Postgres and secrets from a secret manager. P2-OPS in `docs/PHASE2_FRONTEND.md` lists the rest.

## Pages and the endpoints they use

| Page | Roles | Endpoints |
|---|---|---|
| Overview | all | `/analytics/overview`, `timeseries`, `risk-distribution`, `top-entities`, plus `/decisions` or `/predictions` for the tape, and `/models/champion/evaluation` for cut-offs |
| Decisions, decision detail | admin, analyst | `/decisions`, `/decisions/:id`, `/predictions` |
| Analytics | all | `score-histogram`, `breakdown`, `top-entities`, `rule-hits` |
| Alert queue, cases | admin, analyst | `/alerts`, `/alerts/:id/dismiss`, `/cases`, `/cases/:id`, `/transition`, `/comments` |
| Lists | admin, analyst | `/lists`, `/lists/:id/deactivate` |
| Model | all | `/models`, `/models/:id/evaluation` |
| Datasets and jobs | admin, analyst (jobs: admin) | `/datasets`, `/jobs`, `/jobs/:id/cancel` |
| Users and API keys | admin | `/users`, `/users/:id/role`, `/api-clients`, `/keys`, `/revoke` |
| Audit trail | admin | `/audit`, `/audit/verify` |

## Known gaps against PHASE2_FRONTEND.md

- **No refresh endpoint.** The token is kept in memory only (P2-APP-2), so reloading the page signs you out.
- **Navigation follows role.** The nav is built from a role matrix that mirrors `requireRole` (`src/auth/permissions.ts`), because there is no `GET /me/permissions` yet (P2-APP-4).
- **Reason-code text is copied.** It lives in `src/lib/reasons.ts`, copied from `config/reason_codes.yaml`, because the API does not serve the catalogue.
- **Deferred pages.** Entity profile, MFA, compliance exports, approvals inbox and the rules/policy editor are left out: their backend endpoints are deferred by CORE_SCOPE.
- **No automated tests yet.** There are no axe or Playwright tests for the console.
