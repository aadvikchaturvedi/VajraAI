# Deploying Vajra

This guide covers running Vajra with Docker Compose, its configuration, day-2 operations, and what has to be added before it handles real payments. For what the system is, see the [README](README.md).

## Contents

- [Services and ports](#services-and-ports)
- [Configuration](#configuration)
- [First start](#first-start)
- [Putting a model live](#putting-a-model-live)
- [Connecting a bank system](#connecting-a-bank-system)
- [Operations](#operations)
- [Production checklist](#production-checklist)
- [Data limits](#data-limits)

## Services and ports

`docker compose up -d --build` starts six containers. Every port is bound to `127.0.0.1` only.

| Service | Image | Port | Notes |
|---|---|---|---|
| `postgres` | postgres 16 | 5433 → 5432 | System of record. Volume `pgdata`. Health-checked. |
| `migrate` | built from `server/Dockerfile` | — | Runs the SQL migrations in `server/migrations/` once, then exits. Every other app service waits for it. |
| `platform-api` | `server/Dockerfile` (Node 20) | 3000 | Console API under `/api/v1`. Seeds the first admin from `.env`. |
| `decision-service` | `ml-service/Dockerfile.decision` (Python 3.11) | 8000 | Decision API. 4 uvicorn workers by default. No PyTorch. |
| `batch-worker` | `ml-service/Dockerfile.worker` (Python 3.11) | — | Polls the `jobs` table. Reads input files from `./data` (read-only) and `./ieee-fraud-detection` (as `ieee/`). Writes to `./artifacts` and volume `worker-data`. |
| `web` | `web/Dockerfile` (Node build → unprivileged nginx) | 8080 | The console. nginx serves the build and proxies `/api/` to `platform-api:3000`. |

Health checks: `GET :8000/health` (process up); `GET :8000/ready` returns `ready`, `degraded` (no champion model loaded) or HTTP 503 (database or API keys unavailable); `GET :3000/health` for platform-api.

## Configuration

### Root `.env` (read by docker compose)

Copy `.env.example` to `.env` and replace every value. The services refuse to start if a required value is missing or too short.

| Variable | Used by | Rule |
|---|---|---|
| `POSTGRES_PASSWORD` | all | Database password. |
| `JWT_SECRET` | platform-api | ≥ 32 characters. Signs console sessions (HS256). |
| `API_KEY_PEPPER` | platform-api, decision-service | ≥ 32 characters. HMAC pepper for stored API-key hashes. **Must be identical in both services.** Changing it invalidates every API key. |
| `TOKEN_KEY` | batch-worker, training | ≥ 32 characters. HMAC key that turns IEEE card, identity and device columns into tokens. **Keep it stable**: a model trained under one key sees every card as new under another. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | platform-api | The first admin, created on start if absent. Password ≥ 12 characters. Change it after first sign-in. |
| `CORS_ORIGINS` | platform-api | Comma-separated browser origins allowed to call the API directly. Not needed for the bundled console, which is same-origin through nginx. |
| `ALLOW_REGISTRATION` | platform-api | `false` by default. Self-registration can never create an admin. |
| `DECISION_WORKERS` | decision-service | uvicorn worker processes, default 4. |

### Service-level settings

| Variable | Default | Meaning |
|---|---|---|
| `DECISION_BUDGET_MS` | 50 | Per-decision time budget. If the model or explanation would not finish in time, the decision is made without it and marked `degraded`. |
| `DB_POOL_SIZE` | 8 | Postgres connections per decision-service worker. |
| `VAJRA_PREDICT_POOL` | 4 | Model copies per worker process (about 11 MB each). LightGBM models are not safe for concurrent use, so each request borrows its own copy. |
| `INGEST_MAX_BAD_SHARE` | 0.05 | An import fails if more than this share of rows is invalid. |
| `LOG_LEVEL` | INFO | All services log JSON lines to stdout. |

Per-service examples: `server/.env.example`, `ml-service/decision_service.env.example`, `ml-service/batch_worker.env.example`, `web/.env.example`.

### Behaviour configured in YAML (`config/`)

| File | Contents |
|---|---|
| `rules.yaml` | Rules, each `ACTIVE`, `SHADOW` (evaluated and logged, never decides) or `DISABLED`. |
| `policy.yaml` | How risk level, rule hits and list matches combine into Allow / Step-up / Review / Block. |
| `thresholds.yaml` | How the three cut-offs are chosen on validation data at training time. |
| `reason_codes.yaml` | Internal and customer-safe text for every reason code. |

These are baked into the images. Change a file, then rebuild `decision-service` and `batch-worker`. The ruleset and policy versions are returned on every decision.

## First start

```bash
cp .env.example .env            # fill in every value
docker compose up -d --build
docker compose ps               # all services Up; migrate Exited (0)
curl -s localhost:8000/health   # {"status":"ok"}
```

Open http://localhost:8080 and sign in as the admin from `.env`. Until a champion model is registered, `/ready` reports `degraded` and decisions are made from lists, rules and policy only (`degraded: true`, `degraded_reason: MODEL_SKIPPED`).

`scripts/smoke.sh` does all of this unattended and checks every step.

## Putting a model live

Models are LightGBM text files plus JSON metadata, checked by sha256 at load. They are never pickled.

```bash
cd ml-service
set -a && . ../.env && set +a
.venv/bin/python -m vajra.cli train --tx ../ieee-fraud-detection/train_transaction.csv \
    --identity ../ieee-fraud-detection/train_identity.csv          # writes artifacts/models/lgbm-{full,canonical}-<ts>/
export DATABASE_URL=postgresql://vajra:$POSTGRES_PASSWORD@localhost:5433/vajra
.venv/bin/python -m vajra.cli register --dir ../artifacts/models/lgbm-full-<ts> --champion
```

The decision service and batch worker load the new champion within 30 seconds; no restart is needed. To roll back, register the previous directory with `--champion` again. The **Model** page in the console shows each model's holdout evaluation before you promote it.

## Connecting a bank system

1. In the console, **Users and API keys → Add a client**. Copy the key; it is shown once.
2. The bank calls `POST http://<host>:8000/api/v1/decisions` with header `X-API-Key`.
3. **Rotate key** issues a new key while the previous one keeps working, so callers can switch without downtime. A client has at most two live keys: the next rotation retires the older one. **Revoke** disables the whole client and all its keys within about 30 seconds.

Payload, responses and error handling: [docs/INTEGRATION.md](docs/INTEGRATION.md).

## Operations

### Importing and scoring historical data

In the console, **Datasets and jobs → Import a dataset**, with a path relative to `./data` (or `ieee/…` for the IEEE folder). Then **Score**. Jobs show live progress and can be cancelled; a cancelled or failed score writes nothing. Re-scoring replaces a dataset's predictions atomically.

### Logs and timings

```bash
docker compose logs -f decision-service
```

Every decision logs one JSON line with its decision, degraded reason and per-stage timings in milliseconds (`lists`, `claim`, `entity_lock`, `features`, `model`, `explain`, `rules_policy`, `persist`, `total`). Use these to watch the latency budget.

### Backups

All state is in Postgres (`pgdata` volume) plus model files in `./artifacts/models`.

```bash
docker compose exec -T postgres pg_dump -U vajra -Fc vajra > vajra-$(date +%F).dump
docker compose exec -T postgres pg_restore -U vajra -d vajra --clean < vajra-<date>.dump
```

### Audit check

`GET /api/v1/audit/verify` (or **Audit trail → Verify**) recomputes the hash chain and reports the first broken entry, if any.

### Upgrading

```bash
git pull
docker compose up -d --build      # migrate runs first; services restart after it succeeds
```

### Resetting a local environment

`docker compose down -v` deletes the database and worker volumes. `scripts/loadtest.sh` does this on purpose before seeding.

### Sizing reference

On a 12-core laptop with Docker at 8 GB, four decision workers sustained 50 requests/s at server p95 32.7 ms, using about 0.7 GB. The explanation step (TreeSHAP) takes about 29.5 ms of each decision, so CPU, not the database, is the limit; add workers or replicas for higher rates.

## Production checklist

Compose on one host is a development and demonstration setup. Before real payments:

| Area | Needed | Status |
|---|---|---|
| Model | A champion trained and evaluated on the bank's own labelled history (see [Data limits](#data-limits)) | Not done |
| Rollout | A shadow period: score live traffic without acting on it, compare with confirmed outcomes | Not built |
| Network | TLS in front of both entry points (HSTS at the terminator); the decision API reachable only from the bank's network | Not built |
| Secrets | `.env` replaced by a secret manager or KMS; key rotation runbook | Not built |
| Database | Managed Postgres with point-in-time recovery and a replica | Not built |
| Availability | ≥ 2 decision-service replicas behind a load balancer; the bank's own fallback rule if Vajra times out | Not built |
| Images | Pinned base digests, signed images, SBOM, vulnerability scan in CI | Not built |
| Access | MFA for console users; SSO | Not built |
| Labels | An endpoint for chargebacks and confirmed fraud from other systems | Not built |
| Monitoring | Metrics, alerting on latency, degraded rate and error rate; drift monitoring | Logs only |

The detailed requirements are in [docs/PHASE2_FRONTEND.md](docs/PHASE2_FRONTEND.md) (P2-OPS).

## Data limits

| Limit | Consequence in the design |
|---|---|
| **IEEE-CIS models are demonstrators.** V1–V339, C, D, M and `id_*` are Vesta-proprietary aggregates that no bank sends. | The decision API accepts only the canonical schema (P1-DATA-5). A canonical-only model is measured alongside the IEEE-full model (P1-MLA-3). **A production champion must be trained and evaluated on the onboarding bank's own labelled history** (P2-OPS-13). |
| No IP, biometrics, login/session events or merchant ID in IEEE-CIS | IP, merchant and ATO signals come only through the enrichment interface (P1-ENR-1); those rules ship disabled. The ACCOUNT_TAKEOVER queue is empty until a provider exists. |
| No chargeback or dispute events | `POST /labels` accepts them as untrusted-until-configured sources (P1-LBL-1), tested with fixtures. |
| No account-to-account transfers | Mule detection is limited to a shared-attribute graph (P1-GRAPH-1). |
| No credit-exposure data | EWS, RFA and CRILC source data are out of scope; CRILC is a placeholder template. |
| Regulator filings need regulated-entity credentials | The platform generates exports with maker-checker and deadlines and never submits them (P1-REG). |
| The platform does not run a payment switch or customer login | STEP_UP and BLOCK are decision outputs. The bank executes them and also applies its own stand-in rules if VajraAI exceeds its timeout. |
| `TransactionDT` offset and timezone are unknown | Hour and weekday are labelled relative; no feature uses the absolute date. |
| RBI form fields and statutory deadlines are not invented here | Templates, deadlines, SLA timers, response windows and retention periods are configuration verified by compliance, shipped empty or as marked placeholders. |
