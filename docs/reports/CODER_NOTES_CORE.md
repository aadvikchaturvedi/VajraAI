# Coder notes: VajraAI core (CORE_SCOPE C1–C8)

Running change note, one section per build step. Test counts are the actual results of the stated command.

Environment: Postgres 16 runs in docker compose (host port 5433). Python 3.11 venv at `ml-service/.venv` (uv), installed from the pinned `ml-service/requirements-dev.txt`. Node 20+ for platform-api.

---

## Step 1: Foundation (C1)

Built:
- `docker-compose.yml` with postgres:16, a one-shot `migrate` service, platform-api, decision-service and batch-worker. Every secret is `${VAR:?}`, so compose refuses to start without it. The build context is the repo root, so images can include `contracts/` and `config/`.
- `.env.example` files: root (compose), `server/.env.example`, `ml-service/decision_service.env.example`, `ml-service/batch_worker.env.example`.
- `scripts/pg-init/01-test-dbs.sql` creates `vajra_test_node` and `vajra_test_py`.
- Versioned migrations: `server/migrations/1734400000000_core-schema.sql`, run by node-pg-migrate in SQL mode. They replace `dbSetup.js` and `add_columns.js`, which are deleted along with the old procurement routes and services that targeted the old schema. Python never runs DDL.
- `contracts/enums.json`: the shared enums (risk level, decision, degraded reason, job, alert, case, role and so on). Node and Python both read it, and a contract test checks it against the DB CHECK constraints.
- All FKs are `ON DELETE RESTRICT`. `audit_log` and `case_events` are append-only through triggers.
- `ml-service/vajra/` package skeleton.
- `.gitignore` additions: `.venv/`, `artifacts/`, `data/`, `*.parquet`, model files.

Test: `cd server && DATABASE_URL=postgres://vajra:$POSTGRES_PASSWORD@localhost:5433/vajra_test_node npm run migrate && npm run migrate:down && npm run migrate`. Up, down to zero, and up again all succeed. A Jest contract test is added in Step 5.

## Step 2: Correct ML pipeline (C2 model safety, C3)

Built (in `ml-service/vajra/`):
- `schema.py`: pydantic `CanonicalEvent` with `extra=forbid`. A non-canonical payload is rejected. Also the flat-row mapping.
- `adapter_ieee.py`: IEEE-CIS adapter. Joins transaction and identity files and normalises `id-01` to `id_01`. Validates rows and produces a rejected-rows report. Tokenises the card (HMAC of card1–card6) and the device. Per **ARCH R3-12**, `channel=UNKNOWN`, `currency=XXX`, and ProductCD stays a separate `product_type` feature.
- `features.py`: the single feature implementation.
  - Velocity windows (card / card+region / uid × 1h / 6h / 24h, count and amount) over 1-minute and 15-minute buckets. `windows_from_buckets` is the semantic definition.
  - The offline path is vectorised when ingestion is time-ordered per key, with an exact in-memory bucket store as fallback for out-of-order data.
  - Light card profile: prior count, first/last seen, median from an amount histogram, last 20 devices and emails, region change.
  - `FeatureEncoder`: vocabularies are fit on train only. The same transform code runs for 1 row and for 590K rows.
- `train.py`:
  - Event-time split 60/20/20 with 7-day gaps.
  - Encoders fit on train. Early stopping uses the last 15% of train by time.
  - Platt calibration and thresholds are fit on validation only. All metrics come from the holdout.
  - Data contract with prevalence checks.
  - Evaluation record: ROC/PR AUC and points, confusion matrix per threshold, calibration bins, ECE, precision@k, VDR, feature importance, seen/unseen card segments, variant comparison.
- `model.py`: LightGBM native text plus JSON metadata, with sha256 verified at load. No pickle or joblib anywhere. TreeSHAP reasons come from `pred_contrib`. The reason-code catalogue is `config/reason_codes.yaml`.
- `rules.py`: safe AST-whitelist DSL with three-valued logic (missing input gives UNKNOWN). Config in `config/rules.yaml`.
- `policy.py`: lists, then risk level or the degraded amount-band table, then rule-severity escalation. Config in `config/policy.yaml`.
- `cli.py`: `vajra train | register | make-sample`.
- The legacy transformer files (`train_ieee.py`, `ml_transformer_service.py`, `dtypes.py`, `models/*.pt|*.pkl`, `requirements.txt`) are left in place and marked LEGACY. They are not on any decision path.

**Fraud-rate discrepancy (C3), measured from the data.** `train_transaction.csv` has 590,540 rows and 20,663 positives, so prevalence is **3.499%**. The legacy 0.0281 is not reproducible as a full-data rate. Prevalence rises over time: the first 20% of rows by time are at 2.39% and the last 20% at 3.44%. The cumulative rate of a file-order prefix of about 30% of the rows equals 0.0281, which is consistent with a `--subset/nrows` run reported as "full dataset". The exact prefix N is computed and stored in each model's `data_contract.legacy_discrepancy_explanation`.

**Decisions taken (simplest correct choice):**
- Calibration is Platt on the LightGBM margin, fit with a damped Newton solver in numpy. It is monotone, so ranking metrics are unchanged. The first full run with an undamped solver diverged; it now uses a line search and refuses to save a non-increasing map.
- Thresholds (`config/thresholds.yaml`, fit on validation):
  - BLOCK is the lowest score with validation precision of at least 0.80, capped at a 0.5% validation alert rate. Without the cap, BLOCK fell below the 2% REVIEW cut and collapsed the REVIEW band.
  - REVIEW is set at a 2% validation alert rate and STEP_UP at 5%.
  - Cost-based operating points (MLA-6) are deferred.
- The hour feature is the UTC hour of the relative timeline. There is no weekday feature, because weekday would change when the reference is shifted by 3 days. Hour does not.
- `device_token` is a categorical feature over HMAC tokens, so its vocabulary depends on `TOKEN_KEY`. Training and serving must use the same `TOKEN_KEY`.
- Two variants are trained on the same split: `full` (canonical + `ext.ieee.*`, the demonstrator champion) and `canonical` (bank-realistic). Both are evaluated, which shows the gap honestly.

Tests: `cd ml-service && .venv/bin/python -m pytest tests/test_adapter.py tests/test_features.py tests/test_training.py tests/test_rules_policy.py -q`. Result: **64 passed, 0 failed**. Covers: id-01 normalisation, test-file join, R3-12 mapping, a 1,000-row round trip, non-canonical payloads giving errors, the reference-shift invariance, bucket boundaries, vectorised path equal to the reference, out-of-order data, profile behaviour, gaps and order in the split, train-only vocabulary, `fit_row_ranges`, validation-only calibration and thresholds, single-row score equal to the score in a batch of 10,000, TreeSHAP contributions summing to the margin, tampered model rejected, and DSL code-execution rejection plus a positive/negative/UNKNOWN test per rule and parametrised policy cells.

## Step 3: Decision service (C2 machine auth, C4)

Built:
- `vajra/online.py`: the Postgres feature store. One read covers buckets and profile, and the read feeds the same `windows_from_buckets` and `profile_features` used offline. Writes are bucket upserts plus a profile upsert. `seed_state` bulk-loads pre-replay history.
- `vajra/decide.py`: the decision pipeline.
  - Lists from an in-memory cache, refreshed every 30 s.
  - **ARCH R3-07:** the claim is `INSERT … ON CONFLICT DO NOTHING` inside the same transaction as the decision, bucket and profile writes and the alert. A concurrent duplicate blocks on the uncommitted unique row and then receives the stored decision. It gets 409 IN_PROGRESS only after `claim_wait_ms` (1 s). The same id with a different payload gets 409 IDEMPOTENCY_CONFLICT.
  - **ARCH R3-08:** `pg_advisory_xact_lock(hashtextextended(card_token))` serialises in-flight events per card, so every event sees all previously committed events of its card.
  - **ARCH R3-06:** idempotency, lists, rules and persist are never skipped. Only the model and the explanation can be skipped. A skipped or failed model sets `degraded=true` with `degraded_reason=MODEL_SKIPPED` and the policy's amount-band table decides. A skipped explanation sets `explanation_status=NOT_COMPUTED`.
  - Also handled: `FEATURES_UNAVAILABLE` (feature-dependent rules become UNKNOWN) and `DB_UNAVAILABLE` (`persisted=false` plus a reconciliation log line).
  - REVIEW and BLOCK decisions insert an `alerts` row in the same transaction.
- `decision_service/app.py`: FastAPI.
  - **ARCH R3-02:** API keys are stored as HMAC-SHA256 with a server pepper (`API_KEY_PEPPER`). A local cache is read directly from Postgres every 30 s and the last good copy is kept on failure.
  - Human JWTs (`Authorization: Bearer`) are rejected with 401. A missing scope gives 403.
  - 1 MB body limit. Validation errors give 400. A central handler returns the standard error JSON with no stack traces.
  - Unauthenticated `/health` and `/ready`; `/ready` returns `{status}` only.
  - Explicit `DB_POOL_SIZE` (default 8) per uvicorn worker. LightGBM runs with `num_threads=1` on the decision path.
- `vajra/online_cli.py`: `vajra seed-online` (**ARCH R3-03**: seeds only events with `event_ts` before the holdout start, and refuses to double-seed) and `vajra replay` (open-loop load test).
- `ml-service/Dockerfile.decision` installs serving deps only (no torch or sklearn); `Dockerfile.worker` adds the training deps.

Decisions:
- The decision row is claimed first with nullable columns, then filled by an UPDATE in the same transaction. A row is never visible half-written, because both statements commit together.
- The deadline budget defaults to 50 ms (`DECISION_BUDGET_MS`), and a client can pass `X-Deadline-Ms` to lower it. The model stage needs at least 10 ms remaining and the explanation at least 5 ms.

Tests: `cd ml-service && .venv/bin/python -m pytest tests/test_decision_service.py tests/test_parity.py -q`. Result: **36 passed, 0 failed**.
- Auth: no key, JWT, wrong key, missing scope, revoked key, HMAC storage.
- Validation: 9 invalid bodies give 400, garbage bodies never give 500, oversize gives 413.
- Persistence and velocity accumulation.
- Idempotency: replay is identical with no double counting; a different payload gives 409; 8 parallel duplicates produce one decision.
- R3-08: 10 concurrent same-card events see `card_cnt_1h` values 0..9 exactly.
- Block list, expired entry, allow list; rule escalation creates an alert.
- Degraded: model failure, no champion, tampered champion, deadline, explanation failure, feature-store failure, DB failure.
- **Parity:** online features through the real decision path, with state seeded only with pre-replay events, equal offline features (atol 1e-5) for 100% of rows. Run on synthetic data, an out-of-order fixture, and 4,000 real IEEE rows (1,000 replayed). Online scores equal offline scores (1e-6). A replayed request changes no counts.

## Step 4: Batch worker and jobs (C5)

Built: `ml-service/batch_worker/worker.py`.
- Job claim with `FOR UPDATE SKIP LOCKED`, a 15 s heartbeat, stale jobs (over 2 min) re-queued up to 3 attempts, and cancel honoured at every chunk boundary.
- INGEST: path is confined to `DATA_DIR` and must be `.csv`; sha256 file hash; same name and hash gives `DUPLICATE_DATASET` unless `force`; rejected-rows report; the job fails above 5% bad rows; canonical, tokenised parquet in the worker's own volume; `transactions` loaded via COPY into staging, then `INSERT … ON CONFLICT DO NOTHING`; audited.
- SCORE: point-in-time features, champion model (sha-verified), the same rules, policy and lists as online, and top-3 TreeSHAP reason codes. **One transaction** creates the prediction set, COPYs all rows and flips `active`. The previous set stays active until the flip, and old sets are kept (SUPERSEDED, no delete).

Decisions:
- Batch features are point-in-time *within the dataset*. The test file does not inherit train history.
- Ingest does not write online `entity_buckets`; the online state is seeded explicitly with `vajra seed-online` (R3-03).

Tests: `cd ml-service && .venv/bin/python -m pytest tests/test_batch.py -q`. Result: **14 passed, 0 failed**. Covers: ingest with identity and a report listing exactly the 3 bad rows, identity-populated share equal to the raw file, duplicate gives FAILED unless forced, more than 5% bad gives FAILED, 5 path-traversal cases, atomic flip with no global delete, crash inside the write transaction (previous set stays active and the retry yields exactly N rows), cancel, two workers never claiming one job, stale requeue and fail, and **batch score, risk level, decision and rule hits equal to the online decision for every row**.

## Step 5: platform-api, auth fixes and analytics APIs (C1 config, C2, C6)

Rewritten in `server/src/`:
- `config.js`: required config is validated at startup. A missing or short secret exits non-zero and names the item.
- `app.js`:
  - helmet; a CORS allowlist (a non-allowlisted origin gets no CORS headers); 1 MB JSON limit.
  - A central error handler returns `{error:{code,message}}` with no stack traces.
  - Only `POST /auth/login`, `POST /auth/register`, `/health` and `/ready` are unauthenticated.
- Auth:
  - HS256 JWT with `aud=platform` and `token_use=human`; the role is re-read from the DB on every request.
  - Roles are **ADMIN / ANALYST / VIEWER** (CORE_SCOPE simplification of the 8-role matrix).
  - argon2id passwords; a dummy-hash verify for unknown emails; login rate limit of 5 per minute per IP+email.
  - Registration is disabled by default. When enabled it is VIEWER-only, and `.strict()` rejects any `role` field.
  - The first ADMIN is seeded from `ADMIN_EMAIL` / `ADMIN_PASSWORD` when no ADMIN exists.
  - Role changes are ADMIN-only, never self-service, and audited.
- `/api-clients`: create, rotate (at most 2 active keys) and revoke. Keys are `vk_<prefix>_<secret>`, returned once and stored as HMAC-SHA256 with `API_KEY_PEPPER` (the same HMAC decision-service computes; R3-02).
- `/lists`: allow/block entries with reason and expiry.
- `/jobs` (INGEST/SCORE with zod params, file path confined to relative `.csv`, queue depth gives 429 with `Retry-After`, cancel); `/datasets`; `/datasets/:id/rejected-rows`.
- `/models`, `/models/:id` (no binary), `/models/:id/evaluation` (also `champion`).
- Analytics (`source=live|dataset`, `dataset_id`, `from`, `to`, `risk_level`; every response has `as_of` and `time_basis`): `overview`, `risk-distribution`, `score-histogram`, `timeseries`, `breakdown` (whitelisted dimensions), `top-entities` (whitelisted entities), `rule-hits` (ACTIVE vs SHADOW, UNKNOWN counted separately).
- `/decisions` (keyset on `(decided_at, id)`), `/decisions/:id` (reasons, contributions, versions, rule hits, alert; read is audited), `/predictions` (keyset by `event_ts` or `score`, at most 200 per page).

Decisions:
- Analytics query base tables directly with indexes. The incremental rollup tables in the spec are deferred, because direct queries are adequate at IEEE scale for core.
- Dataset analytics always read the dataset's **active** prediction set.

Tests: `cd server && npm test` (Jest + Supertest on real Postgres `vajra_test_node`, run in band).
- `security.test.js`, 21 tests:
  - Router enumeration: every non-public route returns 401 without a token.
  - Tampered, expired, wrong-audience, non-human, other-secret and alg=none tokens give 401.
  - Admin is seeded once; failed logins are audited; the dummy verify is spied; the 6th login gives 429.
  - Registration: 404 when disabled, VIEWER-only when enabled, a role field gives 400.
  - Role matrix; role change is audited, effective immediately, and refused for self.
  - helmet, CORS, invalid JSON, 413, 8 SQL-injection probes giving 400, config validation and exit code.
- `analytics.test.js`, 20 tests: every analytics endpoint matches SQL fixtures for both sources, histogram bins sum to the total, whitelist violations give 400, the models endpoints, keyset pagination returns every row exactly once, decision detail and its read audit, API-client HMAC/rotation/revoke, and job validation/audit/cancel/429.
- `contract.test.js`, 3 tests: every enum value in `contracts/enums.json` is accepted by the DB and a bogus value is rejected; no CASCADE FKs; migrate down to zero and back up.

## Step 6: Alerts, cases with maker-checker, hash-chained audit (C7)

Built:
- Alerts are created by decision-service **in the decision transaction** for REVIEW and BLOCK.
- `GET /alerts`, `GET /alerts/:id`, `POST /alerts/:id/dismiss` (reason required, OPEN only).
- `POST /cases` from OPEN alerts: the alerts become IN_CASE and the alert amounts are summed into `amount_at_risk`.
- Status flow `OPEN → INVESTIGATING → PENDING_APPROVAL → CONFIRMED_FRAUD`, `INVESTIGATING → FALSE_POSITIVE | CLOSED_NO_ACTION`, and `PENDING_APPROVAL → INVESTIGATING` (sent back). Rows are locked with `FOR UPDATE`.
- **Maker-checker:** CONFIRMED_FRAUD can only be reached from PENDING_APPROVAL, by a user other than the proposer (403 otherwise). `classified_by` and `classified_at` are set on approval.
- `case_events` is append-only (UPDATE, DELETE and TRUNCATE are blocked by trigger).
- Audit log: a `BEFORE INSERT` trigger assigns `seq` and `hash = sha256(prev_hash | canonical_row)` under `pg_advisory_xact_lock`, so the chain order is commit-serialised across writers and the app cannot supply its own seq or hash. UPDATE, DELETE and TRUNCATE are blocked.
- `GET /audit` and `GET /audit/verify` (ADMIN) recompute every hash in SQL and report the first broken seq.
- Audited actions: logins and failures, registration, admin seeding, user creation, role changes, API-client changes, list changes, upload/import requests, job lifecycle (worker), dataset ingested, prediction set activated, model registered and champion set, case create/transition/read, alert dismiss, decision read.

Decisions:
- Only CONFIRMED_FRAUD needs a checker. The amount-threshold maker-checker for FALSE_POSITIVE (CASE-3) and the audit anchors in object storage (AUD-2) are deferred, since CORE_SCOPE asks for "a simple hash chain".
- A single DB role is used. Append-only is enforced by triggers rather than separate owner and app roles.

Tests: `cd server && npm test`.
- `cases.test.js`, 5 tests: dismiss rules; case creation (amount sum, 409 for an alert already in a case, 404 for a missing alert); maker-checker (direct confirm gives 409, self-approval gives 403, a second user succeeds); the **full 6×5 transition table** (allowed gives 200, everything else 409); append-only `case_events` and audit rows.
- `auditlog.test.js`, 3 tests: the chain verifies after real API actions plus 40 concurrent writers, with a gap-free seq; UPDATE/DELETE/TRUNCATE blocked and a forged seq/hash overwritten; a superuser edit is detected as `HASH_MISMATCH` at the exact seq, and a deleted row is detected at the next seq.

**Full Node suite: 52 passed, 0 failed** (5 suites).

## Step 7: smoke test and load test (C8, C4 latency): both run, 2026-12-18

Built:
- `scripts/smoke.sh` steps:
  1. Generate `.env` with random secrets if it is missing, then `compose up --build`.
  2. Make a 10K time-spread IEEE sample (`vajra make-sample`, every 59th row; it now streams in chunks so it fits the Docker VM).
  3. Register the newest `artifacts/models/lgbm-full-*` as champion, or train a canonical model on the sample if none exists.
  4. Admin login, INGEST job, SCORE job.
  5. Create an API client; `POST /decisions` checks persisted, fields and versions; an idempotent replay returns an identical body; a human JWT gives 401.
  6. Replay 300 sample events at 50 rps.
  7. Every analytics endpoint returns data for both `source=dataset` and `source=live`, plus models evaluation, decisions, predictions, alerts and decision detail.
  8. `GET /audit/verify` returns ok, and the script prints `SMOKE PASS`.
- `scripts/loadtest.sh [rate] [events]` (ARCH R3-03):
  1. Wipe the compose DB and register the full champion.
  2. `vajra seed-online` with **only pre-holdout events**, run from the host venv because the 650 MB CSV is too much for the 8 GB Docker VM.
  3. Replay holdout events in event-time order, open loop at a fixed rate with concurrency 64, through `POST /decisions`.
  4. Write client and server p50/p95/p99 to `artifacts/loadtest_<rate>rps.json`.
- `httpx` moved from dev to the train/worker requirements, since the replay client runs in the worker image.

Status: **both run to completion on 2026-12-18.** Docker Desktop was quit twice on 2026-12-17 (a GUI `POST /app/quit`, not a crash), which blocked the earlier runs.

**Smoke (`scripts/smoke.sh`): SMOKE PASS, exit 0.**
- Ingested the 10K sample: 10,000 rows, 0 rejected.
- SCORE job with `lgbm-full-20261217110858`: ALLOW 9,426 / STEP_UP 372 / REVIEW 136 / BLOCK 66.
- `POST /decisions`: persisted, all version fields present. The idempotent replay was identical, and a human JWT got 401.
- 300-event replay at 50 rps: all 300 returned 200. Client p50/p95/p99 73.8 / 75.5 / 77.0 ms; server 32.3 / 33.9 / 42.8 ms.
- All 19 analytics, model, decision, prediction and alert checks returned data. The audit chain verified ok (16 rows).

**Load test (`scripts/loadtest.sh 50 6000`), honest holdout, written to `artifacts/loadtest_50rps.json`:**
- Online state seeded with 490,993 pre-holdout events (2,436,421 bucket rows, 13,931 profiles). The 99,547 holdout events were excluded.
- 6,000 holdout events replayed at 50.0 rps achieved, concurrency cap 64.

| | p50 | p95 | p99 | max |
|---|---|---|---|---|
| Server (`x-decision-ms`) | 34.2 ms | 50.4 ms | 62.3 ms | |
| Client (end to end) | 75.9 ms | 90.0 ms | 101.5 ms | 231.0 ms |

- Status: 5,986 × 200 and 14 × 599. A 599 is a client-side network exception in the replay client. Server logs and the `decisions` table both show exactly 5,986, so the 14 never reached the app. The exception type is not kept in the summary JSON.
- Decision mix: ALLOW 5,524 / STEP_UP 337 / REVIEW 98 / BLOCK 27.
- Degraded: 15 × `MODEL_SKIPPED`. These hit the 50 ms deadline budget, mostly through `entity_lock` waits of 25–37 ms when concurrent events share a card, plus `features` at 15–50 ms. The degraded path still decided via the amount-band table.

Open findings (measured, not tuned, per CORE_SCOPE "don't tune to perfection"):
1. **~40 ms client-vs-server gap** at p50, at both 300 and 6,000 events, even at low load. This is outside the handler's timer: the host-to-Docker port-forward, JSON and connection overhead. It may be a fixed per-request cost such as Nagle or delayed ACK. Not investigated.
2. **Server p95 ≈ the 50 ms budget.** Entity-lock contention and feature-read time are the tail drivers.
3. **14 client network errors / 6,000 (0.23%).** To find the cause, record the exception type in the summary.

## Full-data training run (C3)

`lgbm-full-20261217110858` and `lgbm-canonical-20261217110913` are the full-data run with the final code: 590,540 rows, 0 rejected, prevalence 0.03499. No code that affects training changed after this run; the only later change was the sample/CLI tooling, so it was not repeated.

Command: `cd ml-service && .venv/bin/python -m vajra.cli train --tx ../ieee-fraud-detection/train_transaction.csv --identity ../ieee-fraud-detection/train_identity.csv --out ../artifacts/models`

Split:

| Part | Rows | Notes |
|---|---|---|
| LightGBM fit | 301,176 | |
| Early stopping | 53,148 | Last 15% of train |
| Gap | | 7 days |
| Validation | 97,362 | Calibration and thresholds |
| Gap | | 7 days |
| Holdout | 99,547 | 3,424 fraud |

Honest holdout results, calibrated, with thresholds fit on validation only:

| Model | ROC-AUC | PR-AUC | ECE |
|---|---|---|---|
| full (champion) | 0.8868 | 0.5097 | 0.0042 |
| canonical (fields a bank would send) | 0.8059 | 0.1986 | 0.0051 |

Full-model thresholds on the holdout:

| Threshold | Score cut | Precision | Recall | Alert rate | FPR |
|---|---|---|---|---|---|
| block | 0.9734 | 0.959 | 0.115 | 0.41% | 0.02% |
| review | 0.4379 | 0.707 | 0.372 | 1.81% | 0.55% |
| step_up | 0.1273 | 0.380 | 0.567 | 5.13% | 3.30% |

Canonical-model thresholds on the holdout:

| Threshold | Precision | Recall |
|---|---|---|
| block | 0.661 | 0.012 |
| review | 0.341 | 0.172 |
| step_up | 0.232 | 0.321 |

## Test totals (last green runs)
- Node: `cd server && npm test`: **52 passed / 0 failed** (5 suites).
- Python: `cd ml-service && .venv/bin/python -m pytest -q`: **114 passed / 0 failed**, made up of 64 (step 2), 36 (step 3) and 14 (step 4).
  - A re-run after Docker was quit gave 63 passed (all DB-free tests) and 50 errors at the DB fixture ("migrations failed"), because Postgres was down. This was not a code failure.
  - Both suites need the compose Postgres on port 5433.

## Decisions recorded for steps 5–7
- JWT is HS256 with the role re-read every request; three roles (ADMIN/ANALYST/VIEWER).
- Only CONFIRMED_FRAUD needs a checker.
- Analytics query base tables directly (no rollups).
- No audit anchors.
- A single DB role, with append-only enforced by triggers.
- Up to 156 bucket rows per key (60 one-minute plus 96 fifteen-minute buckets). This replaces the spec's ≤100, which contradicts the windows the spec defines.
- `vajra seed-online` and `replay` for the full IEEE file run from the host venv against the compose DB on port 5433, because the Docker VM has 8 GB.

## System test on ULB data, 2026-12-18 (corrects Step 7 finding 3)

- **Crash fixed.** Concurrent `Booster.predict` calls (any mix of raw_score and pred_contrib, and even same-type calls)
  abort a decision-service worker with heap corruption ("double free or corruption"); uvicorn restarts it and the
  in-flight requests are dropped. This, not client networking, explains the 14 load-test 599s. ULB replay before the
  fix: 36 of 20,000 dropped, 18 worker restarts in 25 min. Fix: `ModelBundle` lends each call a Booster no other
  thread holds, from a lazily grown pool (`VAJRA_PREDICT_POOL`, default 4, ~11 MB per Booster). Regression test:
  `tests/test_model_concurrency.py` (fails 2/2 without the fix). After: 30,000 of 30,000 OK, 0 restarts; server
  p50/p95/p99 31.6/32.7/44.0 ms at 50 rps (unchanged from before the fix).
- **Latency is SHAP.** TreeSHAP explanation is 29.5 of 31.6 ms p50 per decision; batch SCORE runs at ~130 rows/s
  because it explains every row (284,807 rows in 36 min). Explaining only non-ALLOW rows would cut both ~8x.
- **Transfer.** The IEEE-trained champion on ULB (amount and time only, no card history): ROC-AUC 0.56, recall in
  top 2% = 2.2% (random). A LightGBM trained on ULB's own features: ROC-AUC 0.975, PR-AUC 0.77
  (`docs/benchmarks/ulb.json`).
- Console: datasets list now refreshes when a job finishes; amounts in other currencies are still summed and shown as ₹.
