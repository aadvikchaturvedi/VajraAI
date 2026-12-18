# VajraAI Production Rebuild: Overview (revision 3)

Status: **REVISION 3, under architecture review** (R2 verdict: APPROVE WITH CHANGES, blocking; see `docs/reviews/ARCH_REVIEW_R2.md`)
Date: 2026-12-17
Changes: `docs/reviews/ARCH_CHANGELOG_R3.md` (R2 → R3), `docs/reviews/ARCH_CHANGELOG_R2.md` (R1 → R2). RBI traceability: `docs/TRACEABILITY.md`.

## 1. Product

VajraAI is a fraud decisioning and investigation platform for **banks and payment issuers operating under RBI rules**.

1. **Decide.** A bank system sends a **canonical event** (a bank-agnostic schema) to `POST /api/v1/decisions` and gets `ALLOW`, `STEP_UP`, `REVIEW` or `BLOCK` within a stated latency budget. The response carries a score, reason codes, the model, ruleset and policy versions used, and whether the response was degraded and persisted.
2. **Detect.** Rules, allow/block lists and a LightGBM champion run on one shared feature implementation (time-bucketed velocity windows plus a long-horizon entity profile). Batch jobs add drift monitoring, a shared-attribute graph and shadow evaluation. A transformer exists only as a challenger, run in batch.
3. **Investigate.** Alerts land in typology queues with SLA timers. Cases need maker-checker approval, and there is an optional due-process workflow and legal hold.
4. **Report and learn.** Regulator-ready exports are produced from templates that compliance verifies, with filing deadlines tracked. Trusted labels feed rules, lists and retraining under governance.

| Track | Audience | Data | Detector | Phase |
|---|---|---|---|---|
| **A. Card / payment fraud** (primary) | Banks, RBI-regulated | IEEE-CIS for development (590,540 labelled + 506,691 unlabelled rows); the bank's own history for production | Rules + lists + LightGBM champion (IEEE-full demonstrator and canonical-only variant); transformer challenger in batch only | 1a / 1b / 2 |
| **B. Public procurement** (secondary) | Government buyers | Procurement schema, no labels | Isolation Forest + rules + Benford | Phase 3 (`docs/PHASE3_LATER.md`) |

## 2. Data limits and scope boundaries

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

Feasibility per owner bullet: `docs/TRACEABILITY.md`.

## 3. Why the rebuild

The current code has:

1. Unauthenticated routes and self-registration as ADMIN.
2. DB constraint violations.
3. The card model applied to procurement data.
4. Batch-percentile risk levels.
5. Train/serve scaler skew.
6. Encoder leakage and a best-fold selection that make the reported 0.852 / 0.413 CV metrics untrustworthy.
7. Velocity features that cannot be computed for a single live event.
8. Pickle artifacts and unpinned dependencies.
9. Synchronous whole-table analysis, and no tests, migrations, CI or logging.

R1 added the missing decision API, compliance workflow, audit, privacy and resilience. R2 added: feature-store feasibility, bank-data feasibility, the latency arithmetic, coherent degraded modes, independence from platform-api, label integrity, tokenisation-key continuity, artifact signing, and an oversized Phase 1. Revision 3 resolves these and cuts Phase 1a from 102 to 69 MUST requirements.

## 4. Architecture summary

| Component | Tech | Role |
|---|---|---|
| `decision-service` | Python 3.11, FastAPI, ≥ 2 replicas | Canonical decision API, `/events:batch`, machine `/labels`. It validates per-client API keys from a local cache of `api_clients` read directly from Postgres, so it has no runtime dependency on platform-api. It runs the stages lists → enrichment → features → LightGBM → rules → policy under a per-stage latency budget with deadline propagation, and applies a single degraded-mode matrix. |
| `platform-api` | Node 20, Express 5 | Human users (MFA, RBAC + ABAC), API-client administration, approvals, change control and emergency changes, alerts, queues, cases, due process, exports, analytics (incremental rollups), audit. |
| `batch-worker` | Python 3.11 | Postgres job queue (batch only): ingest, score, evaluate, train, thresholds, drift, shadow scoring from stored snapshots, graph, retention, exports. The transformer challenger runs only here. |
| `vajra` core package | Python | One implementation of the canonical schema, features, rules, policy, models and explanations. |
| PostgreSQL 16 | | System of record. Online state is held as time-bucketed aggregates plus entity profiles. PITR in 1b; replica in Phase 2. |
| Object storage | S3 API (MinIO locally) | Uploads, parquet, Ed25519-signed artifacts, exports, audit anchors (WORM in Phase 2). |
| KeyProvider | Local keys in compose; cloud KMS in Phase 2 | JWT ES256 keys, versioned tokenisation key, artifact signing private key (training only). |

Diagram, latency budget and degraded-mode matrix: architecture page `vajra-architecture.html` and `PHASE1_BACKEND.md` §1–§4.

## 5. Phases

| Phase | Scope | MUST / SHOULD | Spec |
|---|---|---|---|
| **Phase 1: Backend and functions** | | 101 / 16 | `docs/PHASE1_BACKEND.md` |
| ├ **1a: Decisioning core** | Built as a walking skeleton in 6 gated steps, starting with the **feature-store feasibility spike**. Covers the canonical schema, security (API keys, MFA, roles), tokenisation with versioned keys, ingestion, bucketed features and profiles, honest LightGBM models, stored explanations, rules, the decision API with latency budget and degraded matrix, change control with approvals and emergency changes, audit chain. | 69 / 4 | §0 |
| └ **1b: Operations and compliance** | Alerts, queues, SLA, cases with maker-checker and due process, AML restriction of alerts and cases, trusted labels, regulatory exports and deadlines, retention and legal hold, PITR drill, analytics, minimal graph, insider signal. | 32 / 12 | §0 |
| **Phase 2: Frontend and production** | Pages over the Appendix C APIs, signed images, replica and failover, KMS, WORM, monitoring, runbooks, E2E, release pipeline gate, bank-data champion gate, break-glass access. | 35 / 2 | `docs/PHASE2_FRONTEND.md` |
| **Phase 3 / later** | Track B, Redis, streaming, spool, enrichment providers, transformer serving, policy register, SSO, multi-tenancy, credit data. | deferred | `docs/PHASE3_LATER.md` |

Rules: 1b starts after 1a passes; Phase 2 starts after 1b passes. Phase 1 handles only IEEE-CIS and synthetic data. No real customer data is loaded and no IEEE model reaches production: the release pipeline gate (P2-OPS-10) and the bank-data champion gate (P2-OPS-13) enforce both.

## 6. Delivery workflow and definition of done

| Agent / person | Role | Output |
|---|---|---|
| **Coder** | Implements one requirement group at a time, in the 1a build order. | Code + tests; change note listing requirement IDs. |
| **Tester** | Attacks it: auth bypass, ABAC leaks, label poisoning, malformed files, replay and concurrent duplicates, fault injection per degraded mode, injection. | `docs/reports/TEST_REPORT_<milestone>.md` + tests. |
| **Checker** | Verifies every requirement ID with evidence; signs off each 1a build step (internal gate). | `docs/reports/CHECK_REPORT_<milestone>.md` |
| **Compliance reviewer** (named human) | Signs off every (C) requirement and confirms [TBC] values. | `docs/reports/COMPLIANCE_SIGNOFF_<milestone>.md` (checklist read by the release pipeline) |

A milestone is done when every MUST passes with evidence, the tester has no open HIGH or CRITICAL bugs, the milestone exit criteria pass, and compliance sign-off exists for (C) items. Unconfirmed [TBC] values do not block development; they block the release pipeline.

**Scope rule:** any requirement added after R2 must name the requirement it replaces or the risk it closes. Requirement counts are reported in each phase file header and must not grow without this justification.

## 7. Conventions

- IDs `P1-<AREA>-<n>`, `P2-…`, `P3-…`; renumbered in revision 3 (map in `ARCH_CHANGELOG_R3.md` §3).
- Priority MUST / SHOULD; milestone column `MS` = `1a` / `1b`.
- **(C)** = compliance-tagged. **[TBC]** = default to be confirmed by the bank or compliance.
- API base `/api/v1`; errors `{ "error": { "code", "message" } }`.
- Secrets from a secret manager in deployed profiles; env vars only in compose.
- All timestamps UTC; IEEE time is relative to a configurable reference.

## 8. Deliberately not built

Payment switch, customer authentication, regulator submission, enrichment feeds, Kafka, Redis (unless the spike fails), a durable decision spool, online transformer serving, money-flow graphs, credit-side EWS/RFA, board-policy management. Each is an integration point or a deferral with a reason in `docs/TRACEABILITY.md` or `docs/PHASE3_LATER.md`.
