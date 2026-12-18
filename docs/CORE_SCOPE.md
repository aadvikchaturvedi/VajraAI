# Core Scope: what gets built first

Owner direction (2026-12-17): "just make the core correct, I am not looking for perfection."
No more architecture rounds. This file overrides the phase specs **for build order and for what the checker gates on**. Where it is silent, use `docs/PHASE1_BACKEND.md` as the detailed reference (map each item below to its requirement IDs there). Everything not listed here is **deferred**. Don't build it, and don't let it block.

Goal: a correct, tested, end-to-end fraud decisioning core on the IEEE-CIS data that runs with `docker compose up`.

## C1. Foundation
- docker-compose: postgres, platform-api (Node), decision-service (Python FastAPI), batch-worker (Python). `.env.example` per service. App refuses to start without required secrets.
- Versioned migrations replace `dbSetup.js` / `add_columns.js`.
- One shared Python package `vajra/` (features, rules, policy, model loading, explanations) used by training, batch and decision-service. Model architecture or feature code defined once.

## C2. Security basics
- platform-api: JWT on every route except login/health; roles ADMIN / ANALYST / VIEWER; self-registration can never create ADMIN (or is disabled); first admin seeded from env.
- decision-service: per-client hashed API keys; human JWTs rejected.
- Parameterised SQL only; zod / pydantic validation on every endpoint; login rate limit; helmet; CORS allowlist; no stack traces in responses.
- No pickle loading. Models are saved in native formats (LightGBM text plus JSON metadata) with a sha256 check.

## C3. Correct ML (the most important part)
- Canonical event schema plus an IEEE-CIS adapter (handle `id-01` vs `id_01` column names in the test identity file).
- Time-based split 60/20/20 with a gap. Every encoder, scaler and fill value is fit on train only. Calibration and thresholds are fit on validation only. All metrics come from the untouched holdout.
- Explain or record the fraud-rate discrepancy (0.0281 vs ~3.5%) from the data itself.
- LightGBM model (champion). The existing transformer is NOT on the decision path; leave it as legacy and don't spend time on it.
- Fixed thresholds stored with the model → risk levels and ALLOW / STEP_UP / REVIEW / BLOCK. Same score for a row alone or in a batch.
- Evaluation report saved and served: ROC-AUC, PR-AUC, ROC and PR points, confusion matrix per threshold, calibration bins, precision@k, feature importance. No hardcoded target; report the honest numbers.
- Parity test: features computed online equal features computed offline for the same events.

## C4. Decision API
- `POST /decisions` (decision-service): idempotent on `transaction_id`. Returns decision, score, risk level, top reason codes (TreeSHAP), model version and rules version.
- Online features from time-bucketed aggregates in Postgres (card / uid velocity windows).
- Rules engine (config file) plus allow/block lists, run alongside the model.
- One simple degraded mode: if the model fails or runs out of time, decide with lists and rules and set `degraded=true`.
- Persist every decision.
- Load test: report p50 / p95 / p99 at a modest rate. Measure honestly; don't tune to perfection.

## C5. Batch
- Job table in Postgres; the batch-worker ingests an IEEE CSV (sample and full), scores it and stores predictions atomically per run (no global delete).

## C6. Analytics APIs (platform-api) for the dashboard
overview, risk-distribution, score-histogram, timeseries, breakdown (whitelisted dimensions), top-entities, rule-hits, model evaluation, decision/prediction list (paginated) and decision detail with reasons.

## C7. Minimal investigation
- REVIEW / BLOCK decisions create alerts.
- A case is opened from alerts, with status flow. Classifying as fraud needs a second user (maker-checker).
- Append-only audit log with a simple hash chain (logins, uploads, jobs, case changes, role changes).

## C8. Quality
- Tests prove each item above: Jest + Supertest against real Postgres, pytest for features, split, parity, thresholds and rules.
- `scripts/smoke.sh`: compose up → ingest a 10K IEEE sample → train or load the model → score → call `/decisions` → every analytics endpoint returns data.

## Deferred (do not build now)
MFA/TOTP, KMS, tokenisation key rotation, DPDP tooling, regulatory exports and deadlines, due process, SLA timers and escalation, legal hold and retention, AML restrictions, HA and replicas, WORM anchors, SBOM and signing, OpenAPI polish, the transformer challenger, graph analytics, Track B procurement, and all frontend changes (Phase 2). The existing React UI may break against the new APIs; Phase 2 rewires it.

Git history purge: **not** done by agents. The owner decides separately.

## Checker gate
Core is done when every item in C1–C8 is proven by passing tests or command output, the tester has no open CRITICAL or HIGH bugs in core scope, and `scripts/smoke.sh` passes. MEDIUM and LOW findings are recorded, not blocking.
