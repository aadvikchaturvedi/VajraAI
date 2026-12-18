# Phase 1: Backend and Functions Specification (revision 3)

Status: **REVISION 3, under architecture review** (responds to `docs/reviews/ARCH_REVIEW_R2.md`, verdict APPROVE WITH CHANGES)
Read `docs/00_OVERVIEW.md` first. RBI traceability: `docs/TRACEABILITY.md`. Changes: `docs/reviews/ARCH_CHANGELOG_R3.md` (R2 → R3 ID map in §3 there).

Every requirement has an ID, a priority, a milestone and at least one executable acceptance criterion (AC).

- **MS**: milestone, `1a` (decisioning core) or `1b` (operations and compliance).
- **(C)**: compliance-tagged; needs named compliance sign-off before production release.
- **[TBC]**: a default the bank or compliance must confirm. It never blocks development or a running service. It blocks the Phase 2 release pipeline (P2-OPS-10).
- Phase 1 runs only on IEEE-CIS and synthetic data.
- Scope rule (overview §6): a requirement added after R2 must name the requirement it replaces or the risk it closes.

Requirement counts: 1a = 69 MUST / 4 SHOULD; 1b = 32 MUST / 12 SHOULD (117 total; R2 had 154).

---

## 0. Milestones and 1a build order

| Milestone | Goal | Exit criteria (in addition to the overview DoD) |
|---|---|---|
| **1a: Decisioning core** | A bank system can call a secure decision API on canonical events and get ALLOW / STEP_UP / REVIEW / BLOCK from honest, governed models and rules. | (1) FS-4 spike passed. (2) The IEEE **labelled holdout**, converted to canonical events, replays through `POST /decisions` in event-time order within the DEC-3 budget while a 506K SCORE job runs. (3) A LightGBM champion was selected on the holdout and approved through GOV-1. (4) `GET /audit/verify` passes. |
| **1b: Operations and compliance** | Decisions become alerts, queues, cases and regulator-ready exports with maker-checker, due process, trusted labels and retention. | (1) Smoke script: decision → alert → case → maker-checker classification → export DRAFT → CHECKED → EXPORTED. (2) PITR restore drill passes. (3) Compliance sign-off recorded for every (C) item. |

1a is built as a walking skeleton. The checker signs off each step before the next starts (internal gates):

| Step | Scope | Gate |
|---|---|---|
| 1 | **Feasibility spike**: FS-1, FS-4 and a stub DEC-1 on synthetic canonical events | FS-4 AC passes. If it fails, Redis (P3-FS-1) moves into 1a and D5 is reopened before step 2. |
| 2 | DATA, SEC core, PRIV-2, ING, JOB, offline FS-2/FS-3 | Ingest of IEEE train + test passes ING ACs. |
| 3 | ML, MLA (LightGBM full and canonical, calibration, operating points, evaluation) | Evaluation record complete; data contract gate passes. |
| 4 | Online FS, DEC, RULE, policy, XAI, ENR | FS-2 parity and DEC-3 / DEC-4 load and fault suites pass. |
| 5 | GOV (approvals, change control, lifecycle, shadow, emergency) | GOV ACs pass. |
| 6 | AUD, remaining SEC/PRIV hardening, NFR | Full 1a exit criteria. |

---

## 1. Target architecture

```
 Bank systems                                     Analysts / compliance (React SPA, Phase 2)
   │ per-client API key (or mTLS at ingress), TLS     │ HTTPS, same-site cookie, MFA
   ▼                                                  ▼
 decision-service (Python, FastAPI, ≥2 replicas)   platform-api (Node 20, Express 5)
   canonical events only                            users, MFA, RBAC+ABAC, API-client admin,
   POST /decisions · /events:batch · /labels        approvals, alerts, queues, cases, due process,
   validates API keys from a local cache of         exports, analytics, audit
   api_clients (no call to platform-api)            reads outbox → alerts and rollups
   writes decision + bucket/profile updates +
   outbox in ONE Postgres transaction
   │                                                  │
   ▼                                                  ▼
 PostgreSQL 16: decisions, entity_buckets, entity_profiles, transactions, prediction_sets,
   config_versions, approvals, governance_tasks, models, labels, alerts, cases, exports,
   audit_log, outbox (+ per-consumer cursors), jobs        (PITR in 1b, replica in Phase 2)
   ▲
 batch-worker (Python): INGEST, SCORE, EVALUATE, TRAIN, THRESHOLDS, DRIFT, SHADOW_SCORE,
   GRAPH, RETENTION, EXPORT. Transformer challenger (SHOULD) runs only here.
 Object storage (S3 API, MinIO locally) · KeyProvider (local keys in compose, cloud KMS in Phase 2)
 Integration points (interfaces only): enrichment providers, regulator portals
```

Design rules:

1. **One Python core package** (`ml-service/vajra/`: canonical schema, features, rules, policy, models, explain) is used by training, batch-worker and decision-service.
2. **The decision path depends only on Postgres and its own memory.** It never calls platform-api, never touches the job queue, never loads PyTorch. A platform-api outage does not affect decisions.
3. **Only canonical events cross the decision API.** IEEE-CIS is one adapter. Models trained on IEEE-CIS are demonstrators. A production champion must be trained on the onboarding bank's own labelled history (P2-OPS-13).
4. **Everything that changes a decision is versioned and maker-checker approved** (GOV-5), except time-boxed emergency changes (GOV-6). Every decision row records the versions it used.

## 2. Canonical event schema (P1-DATA-5)

Bank-agnostic. Optional fields may be null; the bank-specific remainder goes in `ext` (each key classified under PRIV-1).

| Field | Type | Required | IEEE-CIS adapter source |
|---|---|---|---|
| `source_system` | string | yes | constant `ieee-cis` |
| `transaction_id` | string | yes | `TransactionID` |
| `event_ts` | UTC timestamp | yes | `TransactionDT` + configurable reference (relative; see DATA-5) |
| `amount`, `currency` | decimal, ISO 4217 | yes | `TransactionAmt`, `currency_unknown` flag |
| `channel` | enum (config) | yes | derived from `ProductCD` / `DeviceType` (documented mapping) |
| `product_type` | string | no | `ProductCD` |
| `card_token` | token | yes | HMAC of `card1` (IEEE card identifier proxy) |
| `card_attrs` | object | no | `card2`–`card6` |
| `account_token`, `customer_token` | token | no | none |
| `merchant_token`, `merchant_category` | token, string | no | none (no merchant data in IEEE) |
| `billing_region` | string | no | `addr1` (+ `addr2`) |
| `distance` | number | no | `dist1` |
| `email_domain` | string | no | `P_emaildomain` |
| `device_token`, `device_type` | token, string | no | `DeviceInfo`, `DeviceType` |
| `ext` | map | no | `ext.ieee.*` = V1–V339, C1–C14, D1–D15, M1–M9, `id_*` (only the IEEE-full demonstrator model reads these) |

Velocity keys (FS-1): `card_token`; `card_token + billing_region`; `uid = card_token + billing_region + email_domain`.

## 3. Latency budget (P1-DEC-3)

Defaults [TBC]; all values are config. Deadline propagation: the request deadline is `arrival + min(SLO, client deadline header)`. Before each stage the service checks the remaining budget and **skips** the stage when the remainder is below that stage's measured p99. A skipped stage selects a degraded-mode row (§4). Nothing is pre-empted mid-call. LightGBM runs with `num_threads=1` per worker.

| Stage | p99 budget (ms) |
|---|---|
| API-key check (local cache) + schema validation | 2 |
| Idempotency claim (`INSERT … ON CONFLICT`) | 3 |
| Allow / block lists (in-memory, alias-aware) | 1 |
| Enrichment (null provider = 0) | 8 |
| Feature read: buckets + profile, one round trip | 8 |
| Model + calibration | 5 |
| Explanation (`pred_contrib`) | 5 |
| Rules + policy | 2 |
| Commit: decision + bucket/profile updates + outbox | 8 |
| Slack | 8 |
| **Total (SLO, default p99 at 200 TPS sustained)** | **50** |

## 4. Degraded-mode matrix (P1-DEC-4)

Every rule declares `requires: [request | features | profile | enrichment]`. A rule whose inputs are missing evaluates to `UNKNOWN`, never to false; the policy maps `UNKNOWN` explicitly. Every response carries `degraded`, `degraded_reason` and `persisted`.

| Mode | Trigger | Inputs available | Rules evaluated | Persistence / idempotency | Action |
|---|---|---|---|---|---|
| `ENRICHMENT_TIMEOUT` | provider exceeds its remaining budget | request, features, profile | all except `enrichment` rules (→ UNKNOWN) | normal; exactly-once | normal policy |
| `MODEL_SKIPPED` | model unavailable or remaining budget < model p99 | request, features, profile | all | normal; exactly-once | policy override table for this mode (per amount band × channel) [TBC] |
| `FEATURES_UNAVAILABLE` | feature read fails or exceeds budget | request (+ cached lists) | `request` rules only | normal if commit succeeds; exactly-once | override table for this mode [TBC] |
| `DB_UNAVAILABLE` | idempotency claim or commit fails | request (+ cached lists) | `request` rules only | `persisted=false`; structured reconciliation log line shipped off-host; **no idempotency guarantee** | override table for this mode [TBC] |
| `OVERLOAD` | concurrency limit reached (checked before any DB call) | request (+ cached lists) | `request` rules only | best-effort commit; exactly-once if committed | override table for this mode [TBC] |
| `CLIENT_OVER_QUOTA` | client exceeds its TPS quota | none | none | not persisted | HTTP 429 + `Retry-After` |

Client contract: the bank's switch must apply its own stand-in rules if VajraAI exceeds the switch timeout. The durable local spool from R2 is cut (deferred to P3-DEC-1).

---

## 5. Security and identity: `P1-SEC`

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-SEC-1 | MUST | 1a | Unauthenticated routes: platform-api `POST /auth/login`, `POST /auth/mfa/verify`, `POST /auth/refresh`, `POST /auth/logout`, `POST /auth/register` (only if enabled), `GET /health`, `GET /ready`; decision-service `GET /health`, `GET /ready`. Unauthenticated `/ready` returns `{status}` only. | A test enumerates both routers and asserts 401 for every other route without credentials. |
| P1-SEC-2 | MUST | 1a | Roles: `VIEWER`, `ANALYST_L1`, `INVESTIGATOR_L2`, `SUPERVISOR`, `COMPLIANCE_OFFICER`, `MODEL_RISK`, `AUDITOR`, `PLATFORM_ADMIN` (no case, decision-detail or PII read). No self-grant. Role grants above VIEWER and **API-client creation or scope change** need PLATFORM_ADMIN maker + SUPERVISOR checker. Bootstrap: first migration seeds one PLATFORM_ADMIN and one SUPERVISOR from the secret store, both with forced password reset and MFA enrolment. Self-registration (VIEWER only) is disabled in the production profile. | Self-grant → 403. Grant or client creation without checker stays PENDING. From a fresh install, ≥ 2 MODEL_RISK users and an API client can be created without bypassing maker-checker (scripted test). |
| P1-SEC-3 | MUST | 1a | Permission matrix (Appendix A) stored as data; `GET /me/permissions` returns the caller's effective permissions from that table. | Matrix test covers every route × role. `/me/permissions` equals the table rows for each role. |
| P1-SEC-4 | MUST | 1b | ABAC on alerts and cases: `restricted`, queue membership, `subject_user_id`. A user never sees, dismisses or classifies an alert or case where they are the subject or which is linked to an entity they are recorded against. Applies to list, search, count, detail, export, analytics drill-down. | Enumerated test route × role × attribute: subject user gets 404 and zero counts. |
| P1-SEC-5 | MUST | 1a | Passwords: argon2id, min length 12; dummy hash compare for unknown accounts; lockout after 10 failures for 15 min; login rate limit 5/min per IP+email. | Unit test (spy) proves the dummy compare runs for unknown emails; 6th login in a minute → 429; 11th failure → locked. |
| P1-SEC-6 | MUST | 1a | TOTP MFA, mandatory for all human users in the production profile. Endpoints: `POST /auth/mfa/enrol`, `POST /auth/mfa/verify`, `POST /users/:id/mfa/reset` (PLATFORM_ADMIN maker + SUPERVISOR checker). Recovery codes hashed. | Production profile: no session without second factor. Reset without checker stays PENDING. |
| P1-SEC-7 | MUST | 1a | Human sessions (platform-api only): access token 10 min, ES256 with `kid` and overlapping key rotation, claims `aud=platform`, `token_use=human`; refresh rotation with reuse detection; idle timeout 15 min, absolute 12 h; logout revokes. | Reused refresh → family revoked. Key rotation keeps old tokens valid until expiry. Human token on any decision-service route → 401. |
| P1-SEC-8 | MUST | 1a | Machine clients use hashed per-client API keys (argon2id), up to two active per client, with scopes (`decisions:write`, `events:write`, `labels:write`, `outcomes:write`), TPS quota and channel list. Management on platform-api: `GET/POST /api-clients`, `POST /api-clients/:id/keys` (rotate), `POST /api-clients/:id/revoke`, quota and scope updates (maker-checker per SEC-2). decision-service validates keys against a local cache of `api_clients` read **directly from Postgres** every ≤ 30 s; if the refresh fails it keeps the last good copy up to a max staleness (config, default 24 h [TBC]). mTLS at the ingress is optional. | platform-api stopped for 30 min → decisions continue normally. Revoked key → 401 within 60 s while Postgres is up. Missing scope → 403. Two active keys both work during rotation. |
| P1-SEC-9 | MUST | 1a | Web hardening: `helmet`, CORS allowlist, JSON body limit 1 MB, SPA and API same-site, `Origin` check on `/auth/refresh` and `/auth/logout`. | Refresh from a disallowed origin → 403; non-allowlisted origin gets no CORS headers. |
| P1-SEC-10 | MUST | 1a | Config and secrets: required config validated at startup (exit non-zero, naming the item); deployed profiles read secrets from a secret manager, env vars only in compose; data keys via a `KeyProvider` interface (local files in compose, cloud KMS adapter in Phase 2). | Start with each required item missing → non-zero exit naming it. Production profile with secrets in env → refuses to start. |
| P1-SEC-11 | SHOULD | 1a | Statistical login-timing test (≥ 1,000 samples, Mann-Whitney p > 0.01) run nightly, not per PR. | Nightly job report. |

## 6. Privacy and data protection: `P1-PRIV`

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-PRIV-1 | MUST (C) | 1a | Data classification register `config/data_classes.yaml`: every stored column and every `ext` key → class (`PUBLIC`, `INTERNAL`, `PII`, `SENSITIVE`), purpose, retention class. | CI fails if a migration or adapter adds an unclassified field. |
| P1-PRIV-2 | MUST (C) | 1a | Direct identifiers (card number, account number, phone, email local part, device ID) are tokenised at the boundary (ingest and decision API) with keyed HMAC-SHA256 per field; raw values are never stored, logged or exported. **Key versioning:** every token stores `tok_v`. The tokenisation key is a pseudonymisation key, exempt from periodic rotation, and rotated only on compromise. Rotation keeps entity continuity in two ways. (a) A one-time re-tokenisation job processes a bank-supplied identifier file in memory inside the key boundary and writes `token_aliases(old, new)`; raw values are never persisted. (b) For a configured window, decision-service computes both old and new tokens for incoming identifiers and writes aliases on first sight. Features, lists, labels and case links resolve through aliases. | Fixture scan of DB dump, logs and object storage finds no raw PAN (Luhn 13–19 digits) or phone pattern. Rotation drill on fixtures: list hits, window counts, profile history and case links are unchanged after rotation. |
| P1-PRIV-3 | MUST (C) | 1a | TLS 1.2+ on every hop: client → platform-api, bank → decision-service, services → Postgres (`verify-full`), services → object storage. Compose generates a local CA. At-rest encryption is documented for compose and **verified in Phase 2** (P2-OPS-6). | Postgres rejects a non-TLS connection; a TLS scan of every listener shows no protocol below 1.2. |
| P1-PRIV-4 | SHOULD (C) | 1b | Data-principal requests (`POST /privacy/requests`): access export; erasure only where no legal retention or hold applies, reason recorded either way. | Erasure on a held entity → `DEFERRED_LEGAL_OBLIGATION`. |

## 7. Data model: `P1-DATA`

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-DATA-1 | MUST | 1a | Versioned migrations (node-pg-migrate); `dbSetup.js` and `add_columns.js` removed; Python never runs DDL. Shared enums (risk level, decision, degraded mode, job/alert/case/export/label states) are defined once in a contract file used by Node, Python and migrations. | Migrate up from empty and down to zero work. Contract test: every enum value either service emits is accepted by the DB. |
| P1-DATA-2 | MUST (C) | 1a | Tables per Appendix B. All FKs `ON DELETE RESTRICT`. No hard delete through any API: datasets, transactions, predictions and decisions are soft-deleted (`deleted_at`); only the retention job (RET-1) purges. In 1b, soft-deleting a dataset linked to an open alert, case or export → 409. | Test asserts no CASCADE FK. CI grep finds no DELETE on these tables outside the retention job. |
| P1-DATA-3 | MUST (C) | 1a | Lifecycle timestamps, UTC, set once server-side and immutable by trigger: `event_ts`, `ingested_at`, `decided_at` / `scored_at`, `alerted_at`, `case_opened_at`, `classified_at`, `reported_at` (last four in 1b). `/ready` reports clock skew. | Updating any of them fails. |
| P1-DATA-4 | MUST | 1a | Batch results go to a `prediction_set` (model and ruleset version, status) via COPY to staging with unique `(prediction_set_id, transaction_id)`; one transaction flips `active` on success. | Kill the worker at 50% → re-queued job ends with exactly N rows; previous active set stays active until the flip. |
| P1-DATA-5 | MUST | 1a | Canonical event schema (§2) in `vajra.schema`, plus the IEEE-CIS adapter. The decision API and `/events:batch` accept canonical events only. `TransactionDT` maps via a configurable reference; derived hour/weekday are relative and responses using them carry `time_basis: "relative"`. | Adapter round-trip test on 1,000 IEEE rows; non-canonical payload → 400. Shifting the reference date by 3 days changes no feature or score. |

## 8. Ingestion: `P1-ING`

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-ING-1 | MUST | 1a | Ingestion paths: object-storage drop + `POST /datasets/import` (PLATFORM_ADMIN); `/events:batch` (ING-4); browser upload `POST /datasets` (streamed, ≤ 500 MB) only when `ALLOW_BROWSER_UPLOAD=true` (default false in production). IEEE import joins transaction and identity files on `TransactionID` and normalises `id-NN` → `id_NN`. | Train: 590,540 rows, `has_labels=true`. Test: 506,691 rows with identity-populated share equal to the raw file. Production profile: upload route → 404. 400 MB upload keeps Node RSS < 300 MB. |
| P1-ING-2 | MUST | 1a | INGEST job: validate rows (rejected-rows report; fail if > 5% bad, config) → adapt to canonical → tokenise → parquet in object storage → COPY to `transactions` → build buckets and profiles in ingestion order (FS-2) → delete the raw upload unless retention class `RAW_UPLOAD` says keep. | 3 bad rows → report lists exactly those 3. 590K rows in < 10 min on 4 cores. Bucket row count equals the fixture-computed count of (key, bucket) pairs over non-null keys. Raw object deleted after success. |
| P1-ING-3 | MUST | 1a | File safety and idempotency: content sniffing, zip/gzip bomb limits, filename sanitising, CSV formula neutralising on every export; same file hash + dataset name → 409 unless `force=true`. | Tester malicious-file suite passes; second identical import → 409. |
| P1-ING-4 | MUST | 1a | `POST /events:batch` (scope `events:write`): ≤ 1000 canonical events; idempotency key `(source_system, transaction_id)` shared with `/decisions`, so a transaction seen at authorisation and again at clearing counts once; `mode=store` or `mode=score` (no customer-facing decision). | 100K holdout events replay at ≥ DEC-3 TPS; retried batch changes no state; an event already decided via `/decisions` does not change bucket counts. |

## 9. Batch jobs: `P1-JOB` (batch only, never on the decision path)

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-JOB-1 | MUST | 1a | Types `INGEST, SCORE, EVALUATE, TRAIN, THRESHOLDS, DRIFT, SHADOW_SCORE` (1a) and `GRAPH, RETENTION, EXPORT` (1b); states `QUEUED → RUNNING → SUCCEEDED / FAILED / CANCELLED` with progress and error; claim via `FOR UPDATE SKIP LOCKED`; heartbeat 15 s; stale > 2 min re-queued (max 3); idempotent steps. | Two workers never run one job; a killed worker's job completes elsewhere without duplicate output. |
| P1-JOB-2 | MUST | 1a | `POST /jobs/:id/cancel` stops at the next chunk boundary; max concurrent jobs per type and max queue depth (config) → 429 with `Retry-After`. | Cancel during a 506K SCORE → CANCELLED within 30 s, previous prediction set active. Exceeding depth → 429. |

## 10. Feature state: `P1-FS`

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-FS-1 | MUST | 1a | **Time-bucketed aggregates**: `entity_buckets(key_type, key, bucket_start, count, amount_sum)` with 1-min buckets for the 1 h window and 15-min buckets for 6 h / 24 h, written by `INSERT … ON CONFLICT DO UPDATE`. Window value = sum over the window's buckets (≤ 100 rows per key), excluding the current event. Velocity keys only from §2 (card-level, high cardinality). `email_domain` and `device_type` are categorical features with batch-computed priors (fraud rate as of the training cutoff), never velocity keys. | Unit tests per feature. Read of all windows for one event touches ≤ 300 bucket rows. |
| P1-FS-2 | MUST | 1a | One implementation in `vajra.features` for offline and online. **Point-in-time semantics:** a window includes events *ingested before* the current event's decision whose bucket falls in the window (online sees exactly this; offline reproduces it using stored `ingested_at`). No wall-clock time. State updates are idempotent per `(source_system, transaction_id)` and committed in the decision's transaction. | Holdout replay: online features equal offline features (atol 1e-5) for 100% of rows. An out-of-order fixture (late events) gives equal online and offline results. Clock perturbation changes nothing. A replayed request changes no counts. |
| P1-FS-3 | MUST | 1a | **Long-horizon entity profile** `entity_profiles` per velocity key: first/last seen, bounded sets (last 20) of seen device tokens, email domains and billing regions, amount histogram over fixed log buckets (median from the histogram), last billing region. Horizon config (default 180 days [TBC]). **Purge clock is event time:** rows with `last_seen` < (max processed `event_ts` − horizon) are purged; buckets older than (watermark − 24 h − lateness) likewise. Wall-clock time is never used. | Parity (as FS-2) for every RULE-2 input on the holdout replay. Backfilled 2017–2018 IEEE events survive ingestion and replay. |
| P1-FS-4 | MUST | 1a | **Feasibility spike and load-test gate (first 1a deliverable).** `FeatureStore` interface with a Postgres implementation; one round trip reads buckets and profile. Load test replays the real IEEE key distribution at the DEC-3 TPS (sustained) with a concurrent SCORE job, rollup consumer and analytics queries. | Feature-read p99 ≤ its §3 budget and commit p99 ≤ its budget under that load. Failure blocks 1a step 2 and triggers the Redis decision (D5). |

## 11. Model platform: `P1-ML`

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-ML-1 | MUST | 1a | One core package `ml-service/vajra/`; model code defined once; `train_ieee.py` replaced by `vajra train`. Scores depend only on the feature vector and model version; risk levels come from stored operating points (MLA-6), never batch percentiles. | No duplicate class definitions (CI). Identical feature vectors score identically alone and in a batch of 10,000. |
| P1-ML-2 | MUST | 1a | Core inputs are canonical fields listed in the registry. `INSUFFICIENT_DATA` when more than the configured share is missing; the threshold default is set from the **measured** IEEE holdout missingness and recorded in the data contract. Policy maps the level to an action. | Holdout INSUFFICIENT_DATA rate is reported and equals the contract value ± 0.5 pp. |
| P1-ML-3 | MUST | 1a | Registry (`models`) with type, version, artifact URIs, sha256, signature, feature list + hash, core inputs, operating points, calibrator, lifecycle state, manifest, `holdout_uses`, `shadow_basis`, training data contract ID. Artifact formats: LightGBM native text; JSON for encoders, calibrator and thresholds; `safetensors` for any transformer. No pickle / joblib / `torch.load(weights_only=False)` in serving. | `GET /models/:id` returns every field. CI grep for unsafe loaders passes. |
| P1-ML-4 | MUST | 1a | **Ed25519 artifact signing.** TRAIN signs via KeyProvider with the private key; serving holds only the public key and verifies signature and sha256 at load. | Container scan: no private signing key in decision-service or batch-worker serving images, env or filesystem. Artifact signed with any other key → `model_loaded=false`, `/ready` fails. |
| P1-ML-5 | MUST | 1a | Batch scoring in chunks (default 4096) with COPY to staging (DATA-4). | 506K rows scored in < 15 min on 4 cores, memory < 3 GB. |
| P1-ML-6 | MUST | 1a | Data contract gate before TRAIN and EVALUATE: row count, label prevalence, per-column null rates. The true IEEE prevalence is re-established and the `training_metrics.txt` value 0.0281 vs public ≈3.5% is explained in the contract. | Training fails on prevalence deviation > 0.2 pp or row-count mismatch. |

## 12. Card / payment models: `P1-MLA`

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-MLA-1 | MUST | 1a | Split by event time: train / validation / holdout 60/20/20 with ≥ 7-day gaps. Encoders, priors, scaler and fill values fit on train; **early stopping uses an internal time-ordered split of train**; calibrator and operating points fit on validation only. `holdout_uses` increments per evaluation; after K uses (config, default 5) champion selection returns 409 until the holdout rolls forward to newer labelled data. | Each artifact's `fit_row_range` asserted (graph artifacts too, GRAPH-1). Selection at `holdout_uses > K` → 409. |
| P1-MLA-2 | MUST | 1a | No synthetic app fields (`department / location / vendor_id`); event time from `event_ts` only. | Feature list has none of them; clock-perturbation test passes in batch. |
| P1-MLA-3 | MUST | 1a | Two LightGBM models on the same split: **IEEE-full** (canonical + `ext.ieee.*`; demonstrator) and **canonical-only** (no V/C/D/M/`id_*`). Both are evaluated and reported, so the gap a bank should expect is measured honestly. Fixed seed, deterministic mode. | Both registered with evaluation records; the model card shows the gap. |
| P1-MLA-4 | MUST | 1a | Champion eligibility and selection: a candidate is eligible only if it is servable in decision-service without PyTorch within the §3 model budget. Among eligible candidates the higher holdout PR-AUC (ties → lower p99) is proposed and must pass GOV-1. No absolute floor until the first approved champion; afterwards ≥ champion PR-AUC − tolerance (config 0.01). The transformer is challenger / batch only (MLA-9). | Ineligible candidate → transition to APPROVED returns 409 with reason. Below-floor candidate → 409. |
| P1-MLA-5 | MUST | 1a | Isotonic or Platt calibration on validation; exposed scores are calibrated probabilities. | Holdout ECE and reliability bins in the evaluation record. |
| P1-MLA-6 | MUST | 1a | Cost-based operating points on validation minimising `C_fn·amount·FN + C_fp·FP + C_review·alerts` under a daily alert budget (config [TBC]); per band store precision, recall, FPR, value detection rate (VDR), alert rate and FP:TP. Active only through GOV-5. | Changed cost config → new operating points with rationale, inactive until approved. |
| P1-MLA-7 | MUST | 1a | Evaluation record and generated model card: ROC/PR curves, confusion matrix per operating point, calibration, ECE, precision@k, VDR, FP:TP, alert rate, global importance, INSUFFICIENT_DATA rate, metrics for entities seen vs unseen in train (card and uid), data contract hash. The hand-written card is replaced. | `GET /models/:id/evaluation` returns every field; card fields match it exactly. |
| P1-MLA-8 | SHOULD | 1a | Segment performance (product type, card attributes, device type, top-10 email domains); flag FPR > 2× overall; protected-attribute limitation stated. | Segment table in the model card. |
| P1-MLA-9 | SHOULD | 1b | TabularTransformer retrained on the same split as **challenger only**, scored in batch-worker (SHADOW_SCORE, offline evaluation). Never champion in Phases 1–2. | Parity test training vs serving transform (atol 1e-5); appears in `/models/compare`. |

## 13. Explainability: `P1-XAI`

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-XAI-1 | MUST | 1a | Every decision and prediction stores top-10 contributions from LightGBM native `pred_contrib` (log-odds), computed synchronously within the §3 budget, plus `model_version`, `explainer_version` and the feature snapshot (compact float32 array + feature-list hash). | Contributions + base = log-odds within 1e-4. Explanation of an old decision is byte-identical after a champion change. |
| P1-XAI-2 | MUST (C) | 1a | Versioned reason-code catalogue (code, internal text, customer-safe text, mapped features/rules, `aml_sensitive`). All reason text comes from it; `customer_reason_code` uses only customer-safe text; AML-sensitive codes map to a generic code. Changes via GOV-5. | Every emitted code exists in the active catalogue. No AML-sensitive text ever appears in `customer_reason_code`. |
| P1-XAI-3 | SHOULD | 1a | Async explanation fallback, built only if FS-4 / DEC-3 measurements show `pred_contrib` exceeds its budget. | Spike report records the decision. |

## 14. Rules and lists: `P1-RULE`

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-RULE-1 | MUST | 1a | Rule engine in `vajra.rules`: id, version, safe DSL expression (no `eval`), `requires`, severity, action hint, typology hint, owner, mode `ACTIVE` / `SHADOW`. Missing inputs → `UNKNOWN`. Same engine online and in batch; hits stored per decision / prediction. | DSL rejects code execution. Positive, negative and UNKNOWN test per rule. Batch and online hits identical. |
| P1-RULE-2 | MUST | 1a | Starter ruleset (limits config): card / uid velocity above limit; amount > k × profile median; billing-region change vs profile; first-seen device token or email domain for the card (profile); high-risk product-type amount. Merchant and IP rules ship disabled (`NO_DATA_SOURCE`) and read `enr.*`. | Each rule tested; disabled slots report their reason. |
| P1-RULE-3 | MUST | 1a | Allow / block lists per entity type (tokenised, alias-aware) with reason and expiry; changes via GOV-5 (or GOV-6 emergency). A list hit short-circuits scoring (still logged). | Block-listed card → BLOCK with list code; expired entry → normal path. |

## 15. Decision API: `P1-DEC`

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-DEC-1 | MUST | 1a | `POST /api/v1/decisions` (scope `decisions:write`), canonical event body. Idempotency key `(source_system, transaction_id)`: a replay returns the stored response; same key with a different payload → 409; a concurrent duplicate waits up to the remaining budget, then returns `409 IN_PROGRESS`. Response: `decision_id, decision, score, risk_level, reason_codes[], customer_reason_code, step_up_hint, model_version, ruleset_version, policy_version, degraded, degraded_reason, persisted, enrichment_status`. | Replay → identical response, no double counting. Parallel duplicates never yield two decisions. |
| P1-DEC-2 | MUST | 1a | Versioned decision policy: (risk band × max rule severity × amount band × channel) → action; explicit actions for list hits, `INSUFFICIENT_DATA`, `UNKNOWN` rules and each degraded mode. Changes via GOV-5. | Parametrised test of every policy cell. |
| P1-DEC-3 | MUST | 1a | Latency budget (§3) with deadline propagation and stage skipping; SLO default p99 ≤ 50 ms at 200 TPS **sustained** on 4 vCPU + Postgres [TBC]; per-stage histograms exported (NFR-1). Report `docs/reports/LOAD_DECISIONS.md`. | Each stage's p99 within budget and end-to-end p99 within SLO, including while a 506K SCORE job runs. |
| P1-DEC-4 | MUST | 1a | Degraded-mode matrix (§4) implemented exactly; override tables are config [TBC]; alert when degraded share exceeds a configured rate. | Fixture test per matrix cell. Fault-injection suite at DEC-3 TPS for each mode: every response within SLO, correct `degraded_reason` and `persisted`. At 2× capacity: 5xx rate < 0.1% and p99 within SLO. |
| P1-DEC-5 | MUST | 1a | STEP_UP returns `step_up_hint` (`OTP`, `OUT_OF_BAND`, `BIOMETRIC`; policy config); the bank executes it. `POST /decisions/:id/outcome` (scope `outcomes:write`) records step-up and authorisation results; they become labels with source `STEP_UP_OUTCOME` (LBL-1). | Outcome stored, audited, visible on the decision. |

## 16. Enrichment: `P1-ENR`

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-ENR-1 | MUST | 1a | `EnrichmentProvider.enrich(event, deadline) → {fields, provider, latency_ms}`; null provider (default) and mock provider; fields namespaced `enr.*`. Real device, IP/ASN, biometric and login-event providers are integration points. | Mock provider exceeding its budget → `ENRICHMENT_TIMEOUT` row, response within SLO. |

## 17. Governance: `P1-GOV`

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-GOV-1 | MUST | 1a | Lifecycle `REGISTERED → VALIDATED → APPROVED → SHADOW → CHAMPION → RETIRED` via `POST /models/:id/transition` (audited). APPROVED needs a MODEL_RISK user ≠ the trainer. **Shadow before promotion must be on labelled data or live traffic, never on unlabelled replay.** `shadow_basis ∈ {LIVE, LABELLED_REPLAY}`: non-production may promote after `LABELLED_REPLAY` of the labelled holdout through the online path; the production profile requires `LIVE` for ≥ N days (config, default 7 [TBC]) on the bank's traffic, or `LABELLED_REPLAY` on the bank's own labelled history plus a waiver signed by MODEL_RISK and COMPLIANCE_OFFICER. | Self-approval → 403. Promotion with any other basis → 409. Production promotion of a non-production basis without waiver → 409. |
| P1-GOV-2 | MUST | 1a | Reproducibility manifest: git commit, data snapshot hash and row ranges, data contract, feature list hash, label snapshot (1b), seed, lockfile hash, metrics. | Retrain from manifest reproduces holdout PR-AUC within ±0.002 (LightGBM, deterministic). |
| P1-GOV-3 | MUST | 1a | DRIFT job daily and per batch: PSI per top-20 feature and score vs training reference; PSI > 0.2 (config) creates a `governance_tasks` row (type, state `OPEN → ACKED → RESOLVED`, owner, links). API `GET/PATCH /governance-tasks`. | Shifted fixture batch → task row created and listed. |
| P1-GOV-4 | MUST | 1a | Shadow scoring: SHADOW models (LightGBM variants) and SHADOW rulesets are scored asynchronously by SHADOW_SCORE from the outbox using the **stored decision-time feature snapshot**, never recomputed features. `GET /models/compare?a&b` reports agreement and metric / decision-mix deltas. | Shadow inputs byte-equal to the snapshot. A failing shadow model changes neither decisions nor p99. |
| P1-GOV-5 | MUST | 1a | Change control and approvals API. Versioned, effective-dated config objects: ruleset, policy (incl. degraded overrides), operating points, lists, champion, reason catalogue, enrichment config, label-source trust (1a); queue routing, SLA config, report templates, deadline rules, retention config (1b). Maker ≠ checker (Appendix A). API: `GET /config/:type/versions`, `POST /config/:type/versions`, `GET /approvals?pending`, `POST /approvals/:id/approve\|reject` (ABAC-aware; also used by SEC-2, SEC-6, CASE-3, REG-2, RET-2). [TBC] values are recorded as confirmations (who, when, source) via `GET/POST /config-confirmations`; in the production profile an unconfirmed [TBC] value cannot be approved. decision-service picks up a new active version within 30 s. | Unapproved version cannot activate (409). Each decision stores its versions. Production profile: approving a version with an unconfirmed [TBC] → 409. |
| P1-GOV-6 | MUST | 1a | Emergency changes: SUPERVISOR or INVESTIGATOR_L2 may add block-list entries and set a channel kill switch (force a degraded-mode override) without a checker. They take effect immediately, are flagged on every affected decision, and auto-expire after a configured period (default 24 h [TBC]) unless a checker approves after the fact. API `POST /emergency/blocks`, `POST /emergency/kill-switch`. | Emergency block applies within 30 s; unapproved entry expires; audit shows approval or expiry. |
| P1-GOV-7 | MUST | 1b | Production performance per model / ruleset version and day from trusted labels and case outcomes: alert volume, precision, FP:TP, recall proxy, VDR, time-to-detect; late labels update past days within a maturity window. `GET /analytics/performance`. | A late trusted label changes the correct day; PENDING labels are excluded. |
| P1-GOV-8 | SHOULD | 1b | Drift or a GOV-7 precision drop below a floor opens a RETRAIN governance task; promotion is never automatic. | Task created; no model state change. |

## 18. Availability: `P1-HA`

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-HA-1 | MUST | 1a | Separate stateless deployables (platform-api, decision-service, batch-worker); uploads, parquet, artifacts, exports and audit anchors in object storage; no shared POSIX volume; decision-service has no runtime dependency on platform-api (SEC-8) and runs ≥ 2 replicas in the compose HA profile (other services SHOULD). | Compose has no volume shared by two services. Decision p99 within SLO during a 506K SCORE (DEC-3 report). Killing one decision-service replica under load: only in-flight requests fail; retries with the same key get the stored decision. |
| P1-HA-2 | MUST | 1b | Postgres PITR (WAL archiving to object storage) and a restore drill script; result in `docs/reports/DR_DRILL_<date>.md`. Replica and failover: P2-OPS-3. | Point-in-time restore on a fresh instance; `GET /audit/verify` passes on it. |

## 19. Audit: `P1-AUD`

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-AUD-1 | MUST (C) | 1a | Audit events: logins and failures, MFA, role and API-client changes, imports, jobs, config versions, approvals, confirmations, emergency changes, model transitions, outcome callbacks; in 1b alert, case, label, export and legal-hold actions. **Read access** logged for decision detail, case detail, entity profile, search and export. | Test per action: exactly one audit row. |
| P1-AUD-2 | MUST (C) | 1a | Tamper evidence: `hash = SHA-256(prev_hash ‖ canonical_row)` computed by a `BEFORE INSERT` trigger under a transaction-level advisory lock (single serialisation point across replicas); app role INSERT-only; table and trigger owned by a separate role. Anchor (last hash + count) written to object storage every 15 min (config) and on demand. `GET /audit/verify` checks chain and anchors. Object lock (WORM) is Phase 2 (P2-OPS-5); break-glass DB access is P2-OPS-14. | Superuser edit inside an anchored interval → verify reports the first broken link. Deleting trailing rows is detected against the latest anchor. |
| P1-AUD-3 | MUST | 1b | Insider signal: a user's read volume of decision / case / entity details above a threshold (config) creates an `INSIDER` alert visible only to SUPERVISOR and COMPLIANCE_OFFICER. | Scripted bulk reads → alert in the INSIDER queue. |

## 20. Retention and legal hold: `P1-RET` (1b)

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-RET-1 | MUST (C) | 1b | RETENTION job purges per data class after its configured period (config [TBC], default empty = disabled); skips legal holds and open cases; logs counts; audited. | Purge skips held rows and records counts. |
| P1-RET-2 | MUST (C) | 1b | Legal hold on case, entity or dataset set and released by COMPLIANCE_OFFICER with checker (`/legal-holds`). | Release without checker stays PENDING. |

## 21. Alerts and queues: `P1-ALERT` (1b)

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-ALERT-1 | MUST | 1b | Alerts generated from the outbox: REVIEW / BLOCK / failed STEP_UP decisions, batch predictions ≥ a configured band, rule hits ≥ a configured severity, AUD-3 and GRAPH-1 signals. De-duplicated per entity in a window; attached to an open case for the same entity. `alerted_at` set. | Two hits on one card in the window → one alert with two triggers. |
| P1-ALERT-2 | MUST | 1b | Queues: typology `PAYMENT_FRAUD, ACCOUNT_TAKEOVER, MULE_NETWORK, INSIDER, AML_SUSPICIOUS` × priority P1–P4; routing is versioned config (GOV-5) documented in `docs/TYPOLOGY_ROUTING.md`. Signal sources in Phase 1: INSIDER ← AUD-3, MULE_NETWORK ← GRAPH-1, ACCOUNT_TAKEOVER ← enrichment rules only (empty until a provider exists; shown in UI). API `GET /queues`, `GET /alerts`. | Routing fixture assigns each sample alert to the expected queue. |
| P1-ALERT-3 | MUST | 1b | SLA per queue × priority (config [TBC]) sets `due_at`; a timer task (advisory-lock leader) escalates to SUPERVISOR at breach and sets `SLA_BREACHED`. | With the clock frozen past `due_at`: status, escalation event and SLA metric entry exist. |
| P1-ALERT-4 | MUST | 1b | Actions: claim, assign, escalate, dismiss (reason code mandatory), promote to case (`POST /alerts/:id/<action>`). A random QA sample of dismissals (config, default 5% [TBC]) goes to SUPERVISOR review. | Dismiss without reason → 400; QA sample rate within ±20% over 2,000 dismissals. |

## 22. Cases and due process: `P1-CASE` (1b)

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-CASE-1 | MUST | 1b | Case: typology, priority, assignee, linked alerts / decisions / entities, amount at risk, `restricted`, `subject_user_id`, `case_opened_at`. States `OPEN → INVESTIGATING → PENDING_APPROVAL → CONFIRMED_FRAUD \| FALSE_POSITIVE \| CLOSED_NO_ACTION`. API `/cases`, `/cases/:id/transition`. | Full transition-table test; invalid → 409. |
| P1-CASE-2 | MUST | 1b | Case events (comments, transitions, assignments, approvals, evidence) are append-only. | No update/delete route; DB role INSERT-only. |
| P1-CASE-3 | MUST (C) | 1b | Maker-checker (SUPERVISOR ≠ maker, reason recorded): CONFIRMED_FRAUD; FALSE_POSITIVE and CLOSED_NO_ACTION above an amount threshold (config [TBC]); reopening. `classified_at` set on approval. A random QA sample of below-threshold FALSE_POSITIVE closures (default 5% [TBC]) goes to SUPERVISOR review. | Self-approval → 403; FALSE_POSITIVE above threshold stays PENDING_APPROVAL without checker. |
| P1-CASE-4 | MUST (C) | 1b | Optional due-process sub-workflow: `SCN_DRAFTED → SCN_ISSUED → RESPONSE_WINDOW (due = issued_at + configured days [TBC]) → RESPONSE_RECEIVED \| WINDOW_LAPSED → REASONED_ORDER (decision-maker ≠ investigator) → ORDER_ISSUED`; letters from REG templates; the order records any penal / debarment recommendation (execution is outside the platform). API `/cases/:id/due-process`. | CONFIRMED_FRAUD before ORDER_ISSUED → 409; decision-maker = investigator → 403. |
| P1-CASE-5 | SHOULD (C) | 1b | Large-value cases (threshold [TBC]) get an independent-audit task; closure needs the audit outcome. | Closing without it → 409. |
| P1-CASE-6 | SHOULD | 1b | Evidence attachments: ING-3 content checks + antivirus scan hook; stored in object storage with sha256 in the case event. | EICAR fixture rejected; hash matches on download. |

## 23. AML and tipping-off: `P1-AML` (1b)

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-AML-1 | MUST (C) | 1b | `AML_SUSPICIOUS` **alerts and cases** are `restricted=true` at creation. AML queue membership is limited to COMPLIANCE_OFFICER and named investigators; AUDITOR has read-only, read-logged access. Their existence is hidden from everyone else (lists, search, counts, exports, analytics drill-down). | Enumerated ABAC test: ANALYST_L1 sees no trace of a restricted alert or case on any endpoint. |
| P1-AML-2 | MUST (C) | 1b | STR export requires a COMPLIANCE_OFFICER maker and a different COMPLIANCE_OFFICER checker; STR status never reaches the decision API or customer-safe fields. | Self-check → 403; decision API schema has no STR field. |
| P1-AML-3 | SHOULD | 1b | AML rule slots (e.g. repeated just-below-threshold amounts per uid) routed to `AML_SUSPICIOUS`; limitation (little AML signal in card purchases) documented. | Positive/negative tests. |

## 24. Labels: `P1-LBL` (1b)

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-LBL-1 | MUST | 1b | Label intake with provenance: machine clients via decision-service `POST /labels` (API key, scope `labels:write`); humans via platform-api `POST /labels` (roles per Appendix A). Sources `CASE_OUTCOME, CHARGEBACK, DISPUTE, CUSTOMER_CONFIRMED, STEP_UP_OUTCOME, DATASET`. Idempotent; never overwrites dataset labels. Labels from sources not marked trusted (GOV-5 config) land as `PENDING`; manual labels need a checker. Chargeback / dispute tested with fixtures. | Replay creates no duplicates. Untrusted-source label → PENDING. Manual label without checker → PENDING. |
| P1-LBL-2 | MUST | 1b | Training-set builder uses only `TRUSTED`/approved labels selected by source and maturity; label snapshot recorded in the manifest (GOV-2). | Training set excludes PENDING labels (fixture); manifest has the snapshot hash. |
| P1-LBL-3 | MUST | 1b | A confirmed case can create a list or rule **proposal** that enters GOV-5; nothing changes without approval. | Proposal visible in `/approvals`; list unchanged until approved. |
| P1-LBL-4 | SHOULD | 1b | Random below-threshold sample (default 0.1% [TBC]) routed to review to estimate missed fraud. | Rate within ±20% over 100K events. |

## 25. Regulatory exports: `P1-REG` (1b; generate only, never submit)

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-REG-1 | MUST (C) | 1b | Report templates are versioned config owned by COMPLIANCE_OFFICER. They are **logic-less**: field-path mapping plus whitelisted formatters; XML is built through a serializer with escaping, with an optional XSD validation hook (XSD supplied by compliance). Shipped placeholders, marked "fields to be verified by compliance against current RBI / FIU-IND formats": `FMR`, `CFR`, `LEA_REPORT`, `FIU_STR`, `CRILC_PLACEHOLDER`, `FRAUD_MIS_MONTHLY`, `SCN_LETTER`, `REASONED_ORDER`. No field lists are invented. | Template with an expression or attribute-access payload is rejected at validation. XML with `<`/`&` in data is well-formed. Unverified template cannot be approved in production profile. |
| P1-REG-2 | MUST (C) | 1b | Export lifecycle `DRAFT → CHECKED → EXPORTED → ACKNOWLEDGED` (manual regulator reference); maker ≠ checker; file encrypted in object storage with sha256; `reported_at` set; CSV formula-safe. API `/exports`. | Self-check → 403; downloaded hash equals stored hash. |
| P1-REG-3 | MUST (C) | 1b | Deadline rules: report type (incl. card-network dispute responses) + anchor event + offset in **calendar days**; defaults empty until compliance supplies them; holiday calendars deferred (P3-REG-1). `GET /filings/due`; overdue metric. | With a configured rule and frozen clock, an item moves from due to overdue; empty rule → "not configured" warning. |

## 26. Analytics: `P1-AN`

All analytics take `source=live|dataset`, `dataset_id`, `from`, `to`, `risk_level`, `model_id` and return `as_of` and `time_basis`. Live aggregates come from **incremental rollup tables** (hour × dimension) maintained by an outbox consumer; dataset aggregates are computed once at SCORE job end. No full-refresh materialized views over decisions.

| ID | Pri | MS | Endpoint | Acceptance criteria |
|---|---|---|---|---|
| P1-AN-1 | MUST | 1b | `GET /analytics/overview`: volume, amount, decision mix, flagged count/amount, fraud rate (labelled), open alerts/cases, SLA breaches, degraded rate. | Equals SQL fixtures. |
| P1-AN-2 | MUST | 1b | `GET /analytics/risk-distribution`. | Fixture check. |
| P1-AN-3 | MUST | 1b | `GET /analytics/score-histogram` (calibrated; fraud vs legit when labelled). | Bins sum to total. |
| P1-AN-4 | MUST | 1b | `GET /analytics/timeseries` (volume, decisions by action, flagged amount, fraud count). | Fixture check. |
| P1-AN-5 | SHOULD | 1b | `GET /analytics/breakdown?dimension=` (whitelisted). | Non-whitelisted → 400. |
| P1-AN-6 | SHOULD | 1b | `GET /analytics/heatmap/hour-weekday` (`time_basis=relative`). | Field present. |
| P1-AN-7 | SHOULD | 1b | `GET /analytics/amount-distribution`. | Fixture check. |
| P1-AN-8 | MUST | 1b | `GET /analytics/top-entities?entity=card\|uid\|email_domain\|device`. | Fixture check. |
| P1-AN-9 | MUST | 1b | `GET /analytics/rule-hits` (per rule version, active vs shadow, UNKNOWN count). | Shadow and UNKNOWN reported separately. |
| P1-AN-10 | MUST | 1a | Read APIs for 1a: `GET /models`, `/models/:id`, `/models/:id/evaluation`, `/models/compare`, `/drift?model_id=` (fields per MLA-7, GOV-3, GOV-4); `GET /decisions` and `/predictions` (filters, whitelisted sort, keyset pagination ≤ 200/page); `GET /decisions/:id` (explanation, versions, rule hits, outcome; read-logged). | Fields present; 590K rows paginate with no OFFSET scan (`EXPLAIN`). |
| P1-AN-11 | MUST | 1b | `GET /entities/:type/:id`: profile (FS-3), current windows, history from `transactions` / `decisions`, linked alerts and cases (ABAC-filtered). | History equals fixture rows. |
| P1-AN-12 | MUST | 1b | `GET /analytics/performance` (GOV-7), `/analytics/sla`, `/filings/due`, `/analytics/feedback`, `/analytics/timeliness` (event → decided → alerted → case → classified → reported durations). | Each equals fixture values. |
| P1-AN-13 | SHOULD | 1b | `GET /analytics/network?entity=` (GRAPH-1 components). | Returns top components. |
| P1-AN-14 | SHOULD | 1b | `GET /decisions/export?format=csv` (INVESTIGATOR_L2+), formula-safe, audited, ABAC-filtered. | Restricted rows never exported to unauthorised roles. |

## 27. Graph: `P1-GRAPH` (1b)

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-GRAPH-1 | MUST | 1b | Minimal shared-attribute graph: card ↔ {billing region, email domain, device token, uid}; connected components with size and fraud density; one rule feeding `MULE_NETWORK`. **Time-bounded:** training features use only edges with `event_ts` before the split boundary and labels matured before it; serving uses the latest run, with `graph_as_of` stored per decision and a max-staleness config. Money-flow mule detection is out of scope (no transfers). | Graph job on 590K rows < 15 min; graph artifacts pass the MLA-1 fit-range assertion; a decision stores `graph_as_of`. |

## 28. Engineering: `P1-NFR`

| ID | Pri | MS | Requirement | Acceptance criteria |
|---|---|---|---|---|
| P1-NFR-1 | MUST | 1a | Observability: structured JSON logs with request/trace IDs across services and redaction of secrets, tokens and raw identifiers; `GET /health` and `GET /ready` (DB, object storage, model loaded and signature-verified, config loaded, clock skew); Prometheus metrics: per-stage decision latency histograms, decision mix, degraded rate by mode, enrichment timeouts, job durations, rows scored, PSI, outbox lag per consumer, alert/SLA counts (1b). This list is the single source for P2-OPS-8. | Log scan after injecting secrets and PAN fixtures through every endpoint: zero hits. `/ready` fails on invalid model signature. Each metric series is exposed. |
| P1-NFR-2 | MUST | 1a | Input safety: zod / pydantic validation on every endpoint; parameterised SQL with whitelisted sort/filter fields; central error handler with standard error JSON and no stack traces. | Fuzz suite: invalid bodies → 400, never 500. SQLi suite passes; CI grep finds no request-built SQL. |
| P1-NFR-3 | MUST | 1a | Tests: Jest + Supertest on real Postgres; pytest. ≥ 80% line coverage on core modules only (schema adapter, features, decision path, rules, policy, auth/RBAC, approvals, alert/case state machines, exports, audit chain). Parity tests FS-2, FS-3. | CI coverage report per core module. |
| P1-NFR-4 | MUST | 1a | `docker compose up` starts Postgres, MinIO, platform-api, decision-service (×2 in HA profile), batch-worker with TLS; `.env.example` per service; `scripts/smoke.sh`. | Smoke script passes on a clean machine. |
| P1-NFR-5 | MUST | 1a | CI on every PR: lint, tests, coverage gate, image build; lockfiles with hashes (`uv lock` / `package-lock.json`); `pip-audit` and `npm audit` fail on HIGH/CRITICAL without an exception record; training and serving dependency sets separate (decision-service image has no torch, matplotlib or seaborn). | A failing test blocks merge; decision-service image inspection finds no torch. |
| P1-NFR-6 | MUST | 1a | OpenAPI for platform-api and decision-api at `/api/v1/docs`. **Phase 2 contract test:** Appendix C lists every endpoint Phase 2 calls; CI asserts each exists in the OpenAPI spec. | Contract tests validate responses; Appendix C check passes. |
| P1-NFR-7 | MUST | 1a | Repo hygiene: model binaries and datasets out of git; history purge run by the owner after confirmation; unused deps removed. | `.git` < 100 MB after purge. |
| P1-NFR-8 | MUST | 1a | Sizing and targets document `docs/SIZING.md`: peak vs sustained TPS; bytes per decision per table; daily growth and 90-day projection; availability 99.9%, RPO ≤ 5 min, RTO ≤ 1 h [TBC]. Outbox has a per-consumer cursor table and daily partitions dropped once every consumer has passed them. | Config loader test asserts each target key exists and is used by an alert rule. 24 h soak at DEC-3 TPS: outbox size bounded, storage within 10% of the projection. |
| P1-NFR-9 | SHOULD | 1a | CycloneDX SBOM and Trivy container scan in CI (MUST in P2-OPS-1). | CI artefact present. |
| P1-NFR-10 | MUST | 1b | Platform API performance on the 590K dataset: analytics p95 < 500 ms, lists p95 < 300 ms. | k6 report in `docs/reports`. |

---

## 29. Deliberately deferred

| Item | Goes to | Why |
|---|---|---|
| Durable decision spool | P3-DEC-1 (SHOULD) | Ephemeral disks defeat it; the DB_UNAVAILABLE row with `persisted=false` + reconciliation log covers Phase 1. |
| OAuth2 authorisation server, JWKS on decision path | Removed | Replaced by locally validated API keys (SEC-8). |
| `StreamSource` interface, Kafka / Kinesis | P3-ING-1 | `/events:batch` covers Phase 1. |
| Enrichment field storage, real providers | P3-ENR-1 | No provider exists. |
| Track A Isolation Forest | P3-MLA-2 | Little payoff before bank data. |
| Transformer as champion / served online | P3-MLA-3 | Challenger in batch only (MLA-9). |
| Async explanations | SHOULD (XAI-3) | Built only if measurement requires it. |
| Holiday calendars in deadline rules | P3-REG-1 | Compliance-supplied data. |
| Redis feature store | P3-FS-1, or 1a if FS-4 fails | Postgres buckets expected to meet budget. |
| WORM object lock, at-rest encryption verification, key rotation drill, break-glass DB access, region allowlist check | Phase 2 (P2-OPS-5, -6, -4, -14, -10) | Need the production environment. |
| Track B procurement, policy register, SSO, multi-tenancy | Phase 3 | Out of Phase 1 scope. |

## Appendix A: permission matrix (P1-SEC-3)

R = read, W = act, M = maker, C = checker. Nobody checks their own item.

| Capability | VIEWER | ANALYST_L1 | INVESTIGATOR_L2 | SUPERVISOR | COMPLIANCE_OFFICER | MODEL_RISK | AUDITOR | PLATFORM_ADMIN |
|---|---|---|---|---|---|---|---|---|
| Aggregate analytics | R | R | R | R | R | R | R | – |
| Decision / entity detail | – | R | R | R | R | R | R | – |
| Alerts in member queues (non-AML) | – | W | W | W | W | – | R | – |
| AML queue, restricted alerts and cases | – | – | W (named) | – | W | – | R | – |
| Cases (non-restricted) | – | R (assigned) | W | W | W | – | R | – |
| Case classification, FP above threshold | – | – | M | C | M/C | – | – | – |
| Manual labels | – | – | M | C | M/C | – | – | – |
| Rules, policy, lists, label-source trust | – | – | M | M/C | R | R | R | – |
| Emergency block / kill switch (GOV-6) | – | – | W | W | – | – | R | – |
| Operating points, model transitions | – | – | – | – | – | M/C | R | – |
| Reason-code catalogue | – | – | – | M | M/C | R | R | – |
| Templates, deadlines, retention, legal hold, [TBC] confirmations | – | – | – | – | M/C | – | R | – |
| Regulatory exports (non-STR) | – | – | M | C | M/C | – | R | – |
| STR exports | – | – | – | – | M/C | – | R | – |
| Jobs | – | – | W (SCORE/EVALUATE) | W | – | W (TRAIN/THRESHOLDS) | – | W (INGEST) |
| Users, roles, MFA reset, API clients | – | – | – | C | – | – | R | M |
| Audit log + verify, governance tasks (read) | – | – | – | – | R | R | R | – |

## Appendix B: tables (P1-DATA-2)

1a: `users`, `user_roles`, `refresh_tokens`, `api_clients`, `api_client_keys`, `datasets`, `transactions`, `prediction_sets`, `predictions`, `decisions`, `entity_buckets`, `entity_profiles`, `token_aliases`, `explanations`, `reason_codes`, `config_versions`, `config_confirmations`, `approvals`, `emergency_changes`, `governance_tasks`, `models`, `model_evaluations`, `jobs`, `outbox`, `outbox_cursors`, `audit_log`, `audit_anchors`.
1b adds: `alerts`, `queues`, `cases`, `case_events`, `labels`, `report_templates`, `exports`, `deadline_rules`, `legal_holds`, `rollups_*`, `graph_components`, `privacy_requests`.

## Appendix C: endpoints Phase 2 depends on (P1-NFR-6)

| Phase 2 page / feature | Endpoints | Phase 1 requirement |
|---|---|---|
| Login, MFA, session | `/auth/login`, `/auth/mfa/enrol`, `/auth/mfa/verify`, `/auth/refresh`, `/auth/logout` | SEC-5, SEC-6, SEC-7 |
| Navigation | `GET /me/permissions` | SEC-3 |
| Overview, analytics explorer | `/analytics/overview`, `/risk-distribution`, `/score-histogram`, `/timeseries`, `/top-entities`, `/rule-hits`, (`/breakdown`, `/heatmap/hour-weekday`, `/amount-distribution`) | AN-1..9 |
| Alert queues | `GET /queues`, `GET /alerts`, `POST /alerts/:id/{claim,assign,escalate,dismiss,promote}` | ALERT-2, ALERT-4 |
| Case detail | `/cases`, `/cases/:id`, `/cases/:id/events`, `/cases/:id/transition`, `/cases/:id/due-process`, `/cases/:id/evidence` | CASE-1..4, CASE-6 |
| Decision detail | `GET /decisions`, `GET /decisions/:id` | AN-10 |
| Entity profile | `GET /entities/:type/:id`, (`/analytics/network`) | AN-11, AN-13 |
| Model governance | `/models`, `/models/:id`, `/models/:id/evaluation`, `/models/compare`, `/models/:id/transition`, `/drift`, `/governance-tasks`, `/analytics/performance` | AN-10, GOV-1, GOV-3, GOV-7 |
| Rules, policy, lists, emergency | `/config/:type/versions`, `/emergency/blocks`, `/emergency/kill-switch` | GOV-5, GOV-6 |
| Approvals inbox | `GET /approvals?pending`, `POST /approvals/:id/approve\|reject` | GOV-5 |
| Compliance | `/report-templates` (via `/config`), `/exports`, `/filings/due`, `/analytics/timeliness`, `/legal-holds`, `/config-confirmations`, (`/privacy/requests`) | REG-1..3, AN-12, RET-2, GOV-5, PRIV-4 |
| Datasets and jobs | `/datasets/import`, `/datasets`, `/datasets/:id/rejected-rows`, `/jobs`, `/jobs/:id/cancel` | ING-1, ING-2, JOB-1, JOB-2 |
| Admin | `/users`, `/users/:id/roles`, `/users/:id/mfa/reset`, `/api-clients`, `/api-clients/:id/keys`, `/api-clients/:id/revoke` | SEC-2, SEC-6, SEC-8 |
| Audit | `GET /audit`, `GET /audit/verify` | AUD-1, AUD-2 |
