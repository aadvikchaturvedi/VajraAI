# Vajra: fraud decisioning for Indian banks

Vajra decides, in about 30 ms, whether a card payment should be **allowed**, challenged with a **step-up** (OTP, biometric), held for **review**, or **blocked**. Every decision comes with reasons. Review and Block decisions become alerts, and analysts work them in a web console with maker-checker approval and a tamper-evident audit trail.

It is built for banks and payment issuers under RBI rules. Development and evaluation use the public IEEE-CIS fraud dataset; production use needs a model trained on the bank's own labelled history (see [Data limits](#data-limits)).

![Overview: the decision tape, volumes and decision mix](docs/images/overview.jpg)

## What it does

| | |
|---|---|
| **Decide** | A bank system sends one transaction to `POST /api/v1/decisions` with an API key and gets `ALLOW`, `STEP_UP`, `REVIEW` or `BLOCK`, a calibrated fraud probability, reason codes and the model, ruleset and policy versions used. Retries with the same `transaction_id` return the same answer. |
| **Detect** | Allow/block lists, a LightGBM model and configurable rules (card and identity velocity, amount against the card's history, new device or email domain, billing-region change, high-risk product amount, very high amount) run on one shared feature implementation, online and in batch. |
| **Explain** | TreeSHAP shows what pushed each score. Analysts see internal reasons; customers get a separate, safe reason text. |
| **Investigate** | Alerts are grouped into cases. Confirming fraud needs a second analyst (maker-checker). Notes and status changes are append-only. |
| **Govern** | Holdout metrics, cut-offs and calibration for every model; a hash-chained audit trail with a verify check; role-based access (Admin, Analyst, Viewer). |
| **Analyse** | Live and historical (batch-scored) views: volumes, decision mix, score distribution, segments, repeat offenders, rule hit rates. |

<table>
<tr>
<td><img src="docs/images/decision-detail.jpg" alt="Decision detail with score, reasons and SHAP contributions"></td>
<td><img src="docs/images/case.jpg" alt="Case confirmed through maker-checker"></td>
</tr>
<tr>
<td align="center">Every decision shows its score, reasons and what pushed it</td>
<td align="center">Cases move through maker-checker; the timeline is append-only</td>
</tr>
</table>

## Architecture

```mermaid
flowchart LR
  bank["Bank payment system<br/>(card switch, app)"] -- "X-API-Key<br/>POST /decisions" --> ds["decision-service<br/>Python, FastAPI :8000"]
  analyst["Analysts and admins<br/>(browser)"] -- "sign-in, JWT" --> web["web console<br/>React, nginx :8080"]
  web -- "/api" --> api["platform-api<br/>Node, Express :3000"]
  ds --> pg[("PostgreSQL 16")]
  api --> pg
  worker["batch-worker<br/>Python"] --> pg
```

| Service | Role |
|---|---|
| `decision-service` | The decision API. Per request: lists → idempotency claim → per-card lock → online features → model + explanation → rules → policy → one transaction that stores the decision, updates feature state and raises an alert. Holds no dependency on platform-api: it reads API keys, lists and the champion model from Postgres and refreshes them every 30 s. |
| `platform-api` | Everything people do: sign-in, users and roles, API clients and keys, alerts, cases, lists, jobs, models, analytics, audit. |
| `batch-worker` | A Postgres job queue. `INGEST` validates and imports an IEEE-format CSV; `SCORE` runs the same features, model, rules and policy over a whole dataset and swaps in the results atomically. |
| `web` | The analyst console, served by nginx, which also proxies `/api` so the browser sees one origin. |
| `ml-service/vajra` | One Python package for the canonical schema, features, rules, policy, model loading and explanations, used by training, batch and the API. A parity test checks online features equal offline features. |

If the model or explanation cannot finish inside the 50 ms budget, the service still answers from lists, rules and policy and marks the response `degraded: true`. Lists, idempotency, rules and persistence are never skipped.

## Models

| Model | Features | Holdout ROC-AUC | PR-AUC | Role |
|---|---|---|---|---|
| LightGBM **full** | 459 (incl. IEEE vendor aggregates) | 0.887 | 0.510 | Champion on IEEE data; a demonstrator |
| LightGBM **canonical** | 42 fields a bank actually sends | 0.806 | 0.199 | The bank-realistic baseline |

Both use a time-based 60/20/20 split with 7-day gaps: encoders fit on train, Platt calibration and cut-offs on validation, every metric on an untouched holdout of 99,547 transactions (3.44% fraud). At the Review cut-off the champion flags 1.8% of traffic, with 70.7% precision and 37.1% recall. Unsupervised anomaly models were benchmarked and are not used; details, runtime trade-offs and a second dataset are in [docs/MODELS.md](docs/MODELS.md).

![Model page: holdout metrics and operating points](docs/images/model.jpg)

## Measured performance

| Check | Result |
|---|---|
| Decision API at 50 requests/s (10,000 unseen transactions) | 10,000 of 10,000 answered; server p50 / p95 / p99 **31.6 / 32.7 / 44.0 ms** |
| Where the time goes | TreeSHAP explanation ≈ 29.5 ms; model 0.6 ms; features, rules, persistence ≈ 1.5 ms |
| Batch scoring | ≈ 130 rows/s with explanations (284,807 rows in 36 min) |
| Import | 284,807 rows in 4 s |
| Console analytics on a 284K-row dataset | 27–250 ms per endpoint |
| Block-list change reaching live decisions | 21 s (promise: within 30 s) |
| Tests | 114 Python tests and 52 Node API tests pass; strict TypeScript build |

Measured on a laptop (12 cores, Docker with 8 GB). Full notes: [docs/reports/CODER_NOTES_CORE.md](docs/reports/CODER_NOTES_CORE.md).

## Quick start

Needs Docker (8 GB memory), and the [IEEE-CIS CSVs](https://www.kaggle.com/c/ieee-fraud-detection/data) in `ieee-fraud-detection/` for training and the smoke test.

```bash
cp .env.example .env          # then replace every value (secrets must be >= 32 characters)
docker compose up -d --build  # postgres, migrate, platform-api, decision-service, batch-worker, web
```

Open **http://localhost:8080** and sign in with `ADMIN_EMAIL` / `ADMIN_PASSWORD` from `.env`.

The first time, train and register a model (a few minutes on a laptop CPU):

```bash
cd ml-service && python3.11 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
set -a && . ../.env && set +a
.venv/bin/python -m vajra.cli train --tx ../ieee-fraud-detection/train_transaction.csv \
    --identity ../ieee-fraud-detection/train_identity.csv
export DATABASE_URL=postgresql://vajra:$POSTGRES_PASSWORD@localhost:5433/vajra
.venv/bin/python -m vajra.cli register --dir ../artifacts/models/<printed lgbm-full-… dir> --champion
```

Or run the whole path end to end with `scripts/smoke.sh` (creates a `.env` with random secrets if none exists, trains or loads a model, imports and scores a 10K sample, calls the API and checks every analytics endpoint and the audit chain).

Send a first decision: create an API client under **Users and API keys**, then

```bash
curl -X POST http://localhost:8000/api/v1/decisions -H "X-API-Key: $KEY" -H 'content-type: application/json' \
  -d '{"source_system":"card-switch","transaction_id":"TXN-1","event_ts":"2026-12-18T10:15:00Z",
       "amount":4999,"currency":"INR","channel":"ECOM","card_token":"tok_9f3a1c77e2"}'
```

## Documentation

| Document | For |
|---|---|
| [docs/INTEGRATION.md](docs/INTEGRATION.md) | Bank engineers: the decision API, fields, responses, errors, retries, keys |
| [docs/CONSOLE_GUIDE.md](docs/CONSOLE_GUIDE.md) | Analysts and admins: every console page and the investigation workflow |
| [docs/MODELS.md](docs/MODELS.md) | Data scientists: training, evaluation, benchmarks, retraining on bank data |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Operators: configuration, running, upgrading, backups, production checklist |
| [web/README.md](web/README.md), [web/DESIGN.md](web/DESIGN.md) | Frontend development and design system |
| [docs/00_OVERVIEW.md](docs/00_OVERVIEW.md), [docs/CORE_SCOPE.md](docs/CORE_SCOPE.md) | Product specification and what the core build covers |
| [docs/TRACEABILITY.md](docs/TRACEABILITY.md) | RBI requirement → feature traceability |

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

## Testing

```bash
cd ml-service && .venv/bin/python -m pytest -q   # features, parity, training, rules, policy, batch, API, concurrency
cd server && npm test                            # security, contracts, cases, analytics, audit (needs the compose Postgres)
cd web && npm run build                          # strict TypeScript + production build
scripts/smoke.sh                                 # end to end
scripts/loadtest.sh 50 6000                      # latency at 50 rps; note: resets the compose database
```

## Repository layout

```
ml-service/vajra/            shared Python package: schema, adapter, features, rules, policy, model, training
ml-service/decision_service/ decision API (FastAPI)
ml-service/batch_worker/     INGEST and SCORE jobs
ml-service/benchmarks/       model accuracy-vs-runtime benchmarks
server/                      platform-api (Express), SQL migrations, API tests
web/                         analyst console (React 19, TypeScript, Tailwind v4)
config/                      rules, policy, thresholds and reason codes (YAML)
scripts/                     smoke and load tests
docs/                        specification, guides, reviews and build notes
```

`ml-service/ml_transformer_service.py` and `ml-service/train_ieee.py` are the previous prototype's transformer, kept as legacy per [docs/CORE_SCOPE.md](docs/CORE_SCOPE.md); nothing in this system uses them.

## Status

The core described in [docs/CORE_SCOPE.md](docs/CORE_SCOPE.md) is built and tested end to end. Not built yet: production hardening (TLS, secret manager, replicas, signed images), a label feedback endpoint for chargebacks, automated retraining, drift monitoring, MFA, and a model trained on a bank's own data. See [DEPLOYMENT.md](DEPLOYMENT.md#production-checklist) and [docs/PHASE2_FRONTEND.md](docs/PHASE2_FRONTEND.md).

## Data source

[IEEE-CIS Fraud Detection](https://www.kaggle.com/c/ieee-fraud-detection/data) (Vesta Corporation, via Kaggle). The ULB credit-card dataset ([OpenML 1597](https://www.openml.org/d/1597)) was used as a second, independent test set. The large IEEE transaction files and the ULB data are not committed; download them into `ieee-fraud-detection/` and `data/ulb/`.
