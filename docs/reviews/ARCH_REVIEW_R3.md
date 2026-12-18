# VajraAI Architecture Review, Round 3 (R3, final)

Reviewer: Architecture Reviewer (adversarial)
Date: 2026-12-17
Inputs reviewed (revision 3, read in full): `docs/00_OVERVIEW.md`, `docs/PHASE1_BACKEND.md`, `docs/PHASE2_FRONTEND.md`, `docs/PHASE3_LATER.md`, `docs/TRACEABILITY.md`, `docs/reviews/ARCH_CHANGELOG_R3.md` (including the R2→R3 ID map), the corrected `docs/reviews/ARCH_CHANGELOG_R2.md`, and `scratchpad/vajra-architecture.html`.
Requirement counts checked by script: Phase 1a 69 MUST / 4 SHOULD, Phase 1b 32 / 12, Phase 2 35 / 2, Phase 3 22 rows. Total 176, which matches the changelog. No duplicate IDs.

## Verdict: **APPROVE WITH CHANGES**

**Phase 1a can start once one blocking item is fixed.** R3-01 is a one-paragraph rewrite of the P1-FS-4 acceptance criterion, so the step 1 spike gate can actually be evaluated. Every other finding is non-blocking. Each is tagged with the 1a build-step gate it must be fixed before.

**Summary**

1. Revision 3 is a solid, implementable spec.
   - R2 findings: 25 of 29 RESOLVED, 4 PARTIAL, 0 NOT RESOLVED.
   - R1 partials: 9 of 11 RESOLVED, 2 PARTIAL. These are the same residual issues tracked under R2-05 and R2-14.
   - Both modifications (R2-09, R2-29) and the R2-18 deferral are accepted.
2. The latency budget sums correctly (50 ms with 8 ms slack). It has one hidden contradiction: API keys are hashed with argon2id, a deliberately slow password hash, but the key check has a 2 ms budget (R3-02).
3. The bucketed feature store and the local API-key cache are coherent designs. Three things are left undefined or wrong:
   - concurrency semantics for point-in-time features (R3-08);
   - the bucket-row bound arithmetic, which is wrong (R3-09);
   - how the holdout replay is seeded, since the IEEE ingest order makes the 1a exit replay ill-defined (R3-03).
4. The degraded-mode matrix is mostly coherent. Stage skipping can still produce states that are not in the matrix, such as a skipped commit or a skipped explanation, which conflicts with "every decision stores an explanation" (R3-06).
5. The canonical-only model is trainable from IEEE columns. The adapter's `channel` and `currency` mappings invent semantics and should be honest placeholders (R3-12). There are two dependency-order defects: approvals and change control arrive at step 5 but are needed from step 2 (R3-04), and the audit chain is built last (R3-10). Under the strict rule, traceability is 12 COVERED / 6 PARTIAL, not 13 / 5 (R3-11).

Severity counts (new findings): **CRITICAL 0 · HIGH 4 · MEDIUM 7 · LOW 5** (16 findings)
Blocking for starting Phase 1a: **1** (R3-01)
Unresolved from earlier rounds: **6 PARTIAL** (R2-05, R2-13, R2-14, R2-23, R1-02, R1-03), **0 NOT RESOLVED**

---

## 1. Verification

### 1.1 R2 findings

| R2 | Status | Evidence / note |
|---|---|---|
| R2-01 | RESOLVED | P1-FS-1: `entity_buckets` 1-min/15-min, upsert. Email domain and device type removed as velocity keys (§2, FS-1). P1-FS-4 spike is step 1 with a Redis fallback. Its AC defects are R3-01 and R3-09. |
| R2-02 | RESOLVED | P1-FS-3: long-horizon profile, log-bucket histogram, event-time watermark purge, "backfilled 2017–2018 events survive" AC. P1-AN-11 reads history from transactions/decisions. RULE-2 now reads the profile. |
| R2-03 | RESOLVED | §2 canonical schema, P1-DATA-5, design rule 3, P1-MLA-3 (IEEE-full and canonical-only), P2-OPS-13 gate, overview §2 first row. |
| R2-04 | RESOLVED | §3 table sums to 50 ms. Deadline propagation with stage skipping, `num_threads=1`, per-stage histograms (DEC-3, NFR-1). Residual contradictions: R3-02 (argon2id vs 2 ms), R3-06 (which stages may be skipped). |
| R2-05 | **PARTIAL** | The §4 matrix, `requires`/UNKNOWN, `persisted`, a fault suite at full TPS and the spool cut are all present. Not closed: stage skipping can yield states outside the matrix (skipped commit, skipped explanation), and whether the model runs in FEATURES_UNAVAILABLE is unstated (R3-06). |
| R2-06 | RESOLVED | P1-SEC-8: API keys validated from a Postgres-read cache with stale-while-revalidate, and an AC that platform-api stopped for 30 min doesn't affect decisions. P1-SEC-7: `aud`/`token_use`, human tokens → 401 on decision-service. The OAuth server is gone. |
| R2-07 | RESOLVED | P1-MLA-4 eligibility (no PyTorch, within the model budget); transformer is SHOULD 1b challenger only (MLA-9); P3-MLA-3. |
| R2-08 | RESOLVED | SEC-2 (API-client maker-checker), LBL-1/2 (PENDING, trusted only), CASE-3 (FP above threshold + QA sample), ALERT-4 (QA sample), SEC-4 (linked-entity restriction), Appendix A "Manual labels". |
| R2-09 Mod | RESOLVED, **modification accepted** | The architect is right that an HMAC token cannot be re-keyed from the token alone. A bank-supplied identifier file processed in memory, plus a dual-key aliasing window, is the correct mechanism. Follow-up R3-14: old tokens should be rewritten, not just aliased, once the window ends. |
| R2-10 | RESOLVED | P1-ML-4: Ed25519, public key only in serving, container scan AC. |
| R2-11 | RESOLVED | `/me/permissions` (SEC-3), MFA endpoints (SEC-6), API-client endpoints (SEC-8), `governance_tasks` (GOV-3), approvals API (GOV-5), Appendix C plus a CI contract check (NFR-6). Minor: P2-UI-3 (MUST) shows evidence from CASE-6 (SHOULD), see R3-15. |
| R2-12 | RESOLVED | Verified 69 MUST / 4 SHOULD in 1a; scope rule in overview §6. |
| R2-13 | **PARTIAL** | Six gated steps exist with the spike first. The order has two defects: approvals/change control (step 5) are needed by steps 2 and 4 (R3-04), and the audit chain (step 6) must be retrofitted onto everything built earlier (R3-10). |
| R2-14 | **PARTIAL** | FS-2 defines point-in-time by ingestion with stored `ingested_at`, plus an out-of-order parity AC. GOV-4 shadow uses the stored snapshot. Not closed: "ingested before the decision" is undefined for concurrent same-entity events (R3-08). Shadow-on-snapshot cannot score a model whose feature list differs from the champion's (R3-05). That flaw comes from this reviewer's own R2 recommendation and is corrected here. |
| R2-15 | RESOLVED | GRAPH-1: time-bounded training edges and labels, `graph_as_of` per decision, fit-range assertion. |
| R2-16 | RESOLVED | DEC-1, ING-4, FS-2: one key space `(source_system, transaction_id)`, `409 IN_PROGRESS`. Interaction with bulk ingest is R3-03. |
| R2-17 | RESOLVED | NFR-8 sizing document and 24 h soak; XAI-1 compact float32 snapshots; AN preamble incremental rollups; outbox cursors and partition drop. |
| R2-18 | RESOLVED, **deferral accepted** | AUD-2: `BEFORE INSERT` trigger under an advisory lock, 15-min anchors. Break-glass moved to P2-OPS-14; accepted, because privileged DBA paths exist only in production. |
| R2-19 | RESOLVED | GOV-6: emergency blocks and kill switch, 24 h auto-expiry [TBC], flagged on decisions. |
| R2-20 | RESOLVED | SEC-2 seeds PLATFORM_ADMIN + SUPERVISOR, scripted no-bypass AC; Appendix A aligned (PLATFORM_ADMIN M, SUPERVISOR C). |
| R2-21 | RESOLVED | P2-OPS-10 is a pipeline gate whose AC says restarting a running service always succeeds; GOV-5 blocks approval of unconfirmed [TBC] values. |
| R2-22 | RESOLVED | The listed ACs were rewritten (DEC-4 5xx < 0.1%, ING-2 bucket count, SEC-11 nightly statistical test, NFR-8 config test, GOV-2 ±0.002, PRIV-3 deferral to P2-OPS-6). New AC defects are R3-09 and R3-15. |
| R2-23 | **PARTIAL** | Strict rule adopted; AUD-3 and GRAPH-1 promoted to MUST. One misclassification: 2.1a is COVERED with an INTEGRATION-POINT secondary, but the StreamSource interface it relies on was cut to P3-ING-1 (R3-11). |
| R2-24 | RESOLVED | AML-1: alerts and cases restricted at creation; queue membership restricted; Appendix A row. |
| R2-25 | RESOLVED | REG-1: logic-less templates, serializer, XSD hook, injection AC. |
| R2-26 | RESOLVED | The R2 changelog totals line is corrected (46 applied, 3 partial deferrals). |
| R2-27 | RESOLVED | Spool to P3-DEC-1 with encryption required if it returns; CASE-6 EICAR AC. |
| R2-28 | RESOLVED | MLA-1: internal train split for early stopping, validation only for calibration and thresholds, `holdout_uses` with K = 5. |
| R2-29 Mod | RESOLVED, **modification accepted** | GOV-1 is stricter than the reviewer's version: no unlabelled replay anywhere, `LIVE` or bank `LABELLED_REPLAY` + waiver in production, enforced again by P2-OPS-13. Follow-up R3-16: non-production `LABELLED_REPLAY` reuses the selection holdout. |

R2 totals: RESOLVED 25 · PARTIAL 4 · NOT RESOLVED 0.

### 1.2 R1 findings that were PARTIAL in R2

| R1 | Status | Evidence / note |
|---|---|---|
| R1-02 | **PARTIAL** | Decision API, policy, SLO and degraded modes are present. The residual is the same as R2-05 (R3-06). |
| R1-03 | **PARTIAL** | Online state is feasible by design and gated by a spike. The residual is the same as R2-14 (R3-08). |
| R1-11 | RESOLVED | GOV-1 lifecycle and shadow basis (R2-29). |
| R1-12 | RESOLVED | SEC-6/7/8; no hot-path dependency on platform-api. |
| R1-18 | RESOLVED | MLA-4 eligibility; transformer batch-only. |
| R1-22 | RESOLVED | AML-1 covers alerts and cases. |
| R1-27 | RESOLVED | Appendix C + NFR-6 CI check. |
| R1-38 | RESOLVED | ML-4 Ed25519. |
| R1-40 | RESOLVED | PRIV-2 `tok_v`, alias procedure, P2-OPS-4 drill. |
| R1-42 | RESOLVED | Remaining vague ACs rewritten. |
| R1-49 | RESOLVED | 1a at 69 MUST with a build order. |

R1 partial totals: RESOLVED 9 · PARTIAL 2 · NOT RESOLVED 0.

---

## 2. New findings (revision 3)

"Fix before" names the 1a build-step gate (PHASE1 §0) by which the spec change must land. Only R3-01 blocks starting Phase 1a.

| ID | Sev | Blocking? / fix before | Area | Finding | Evidence | Recommended change |
|---|---|---|---|---|---|---|
| R3-01 | HIGH | **BLOCKING** (before step 1 starts) | Dependency order / testability | **The spike gate cannot be evaluated at step 1 as written.** §0 step 1 is "FS-1, FS-4 and a stub DEC-1 on **synthetic** canonical events". P1-FS-4's AC requires "the **real IEEE key distribution** … with a concurrent **SCORE job, rollup consumer** and analytics queries". IEEE ingest is step 2, SCORE is step 3, and the rollup consumer and analytics are Phase 1b. The checker must either fail the first gate or waive it, which defeats the purpose of building the riskiest item first. It is also unstated whether the spike runs with TLS and connection pooling, both of which affect commit latency. | PHASE1 §0 step 1 and gate; P1-FS-4; P1-AN preamble (rollups 1b); P1-JOB-1 | Rewrite the P1-FS-4 AC: "Step 1 spike uses (a) a synthetic canonical event generator whose `card_token`/`billing_region`/`email_domain` key frequencies are fitted to the IEEE `card1`/`addr1`/`P_emaildomain` distributions read directly from the CSV, including the 99.9th-percentile busiest cards; (b) load generators emulating SCORE write load (COPY of 4096-row chunks at the ML-5 rate) and analytics read load (named representative queries); (c) TLS and the production pool configuration. AC: feature-read p99 ≤ 8 ms and commit p99 ≤ 8 ms at 200 TPS sustained for 30 min. The full-component version of this test is the DEC-3 load test at step 4." |
| R3-02 | HIGH | Before step 2 gate (SEC-8 is built in step 2) | Latency / security | **argon2id per request breaks the 2 ms key-check budget.** SEC-8 hashes API keys with argon2id. argon2id is a deliberately slow password hash (tens of ms by design) and is meant for low-entropy secrets. API keys are high-entropy random values, so a fast keyed hash is the correct choice. As written, either every decision costs tens of ms in the key check, or the implementer silently caches results without a spec. | P1-SEC-8; PHASE1 §3 row 1 (2 ms) | Amend SEC-8: API keys are ≥ 256-bit random. Store `HMAC-SHA256(pepper, key)` (pepper via KeyProvider) and look it up in O(1) from the local cache. argon2id stays for human passwords (SEC-5). AC: key-check stage p99 ≤ 2 ms in the DEC-3 report; an invalid key costs the same as a valid one (constant-time compare). |
| R3-03 | HIGH | Before step 4 gate | Feature parity / test design | **The 1a exit replay and the FS-2 parity AC have no defined starting state.** Step 2 ingests IEEE train **and** test, which builds buckets and profiles for all of them (ING-2), registers their keys and moves the event-time watermark to the end of the test period. Exit criterion (2) then replays the labelled holdout (part of train, earlier than test) through `POST /decisions`. Those `transaction_id`s are already in state, so DEC-1 has no stored decision to return for them. The holdout buckets have also been purged by the watermark (FS-3), so replayed events count as late. FS-2's "online equals offline for 100% of rows" depends on exactly this seeding, which is unspecified. | PHASE1 §0 step 2 gate, exit (2); ING-2; FS-2; FS-3; DEC-1; ING-4 | Add to §0 a **replay harness definition**: "The parity and exit replays run on a fresh state seeded by ingesting only train-period events with `event_ts` < holdout start (the train and validation slices including gaps). Holdout events are then sent through `POST /decisions` in event-time order. IEEE test events are ingested into a separate dataset whose rows do **not** update online state (`mode=dataset_only`), or after the replay." Add the AC: "Seeding + replay script is in the repo; replay reports 0 idempotency conflicts and 0 late events." |
| R3-04 | HIGH | Before step 2 gate | Dependency order | **Approvals and change control (step 5) are prerequisites of steps 2 and 4.** SEC-2 (role grants, API-client creation), SEC-6 (MFA reset) and SEC-8 (scope changes) need the GOV-5 approvals API, but SEC core is step 2. Step 4 needs an **active** ruleset, policy, lists, reason catalogue, operating points and champion, all of which "change via GOV-5". Before step 5 nothing can be activated, and no bootstrap path for initial versions exists. The DEC-3/DEC-4 suites at the step 4 gate therefore cannot run per spec. | PHASE1 §0 steps 2/4/5; SEC-2, SEC-6, SEC-8; GOV-5; DEC-2; RULE-3; XAI-2; MLA-6 | Move the **approvals core** (tables `approvals`, `config_versions`, generic maker-checker service, `GET /approvals?pending`, approve/reject) into step 2. Step 5 keeps lifecycle, shadow, emergency and confirmations. Add a bootstrap rule: migration seeds v1 of the ruleset, policy, catalogue and empty lists as `APPROVED` by the two seeded principals, recorded as `basis=BOOTSTRAP`, valid only outside the production profile. AC: a fresh install can serve a decision at step 4 with every version recorded and none created by bypassing maker-checker. |
| R3-05 | MEDIUM | Before step 5 gate | Governance / parity | **Shadow on the stored snapshot only works for models with the champion's exact feature list.** GOV-4 says shadow models are scored from the stored decision-time snapshot, "never recomputed features". XAI-1 stores the champion's feature vector (array + feature-list hash). The canonical-only model shadowing the IEEE-full model, or any new model with an added feature, cannot be scored. This reviewer's R2-14 recommendation caused the issue. | P1-GOV-4; P1-XAI-1; P1-MLA-3 | Amend XAI-1/GOV-4: the snapshot stores the **full computed feature space** of the active `feature_version` (all features `vajra.features` produces, a superset of any model's inputs), not the champion's subset. A shadow model is eligible only if its features are a subset of the logged `feature_version`. A new feature first ships as a `feature_version` bump (computed and logged, unused) before any model using it can shadow. AC: canonical-only LightGBM shadows the IEEE-full champion from snapshots; a model needing an unlogged feature is refused SHADOW with a reason. |
| R3-06 | MEDIUM | Before step 4 gate | Degraded mode | **Stage skipping can produce states that are not in the matrix.** §3 says any stage is skipped when the remaining budget is below its p99, and "a skipped stage selects a degraded-mode row". (a) If the idempotency claim or the commit is skipped while the DB is up, no row covers it. (b) If the explanation is skipped, XAI-1's "every decision stores" contributions is broken, and no EXPLAIN job exists because XAI-3 is SHOULD and JOB-1 has no EXPLAIN type. (c) Whether the model runs in FEATURES_UNAVAILABLE is unstated; it cannot run meaningfully without features. (d) MODEL_SKIPPED has no explanation. | PHASE1 §3, §4; XAI-1; XAI-3; JOB-1; DEC-4 | Amend §3: **mandatory stages**, never skipped: key check, idempotency claim, lists, rules + policy, commit. **Skippable**: enrichment → ENRICHMENT_TIMEOUT; features → FEATURES_UNAVAILABLE (model also skipped); model → MODEL_SKIPPED; explanation → `explanation_status=SKIPPED`. Amend XAI-1: every decision stores an explanation **or** an `explanation_status ∈ {SKIPPED, NO_MODEL}`, and the skipped share is a metric with an alert threshold. AC: fixture per row including explanation skip; no response ever has `persisted=true` without a committed row. |
| R3-07 | MEDIUM | Before step 4 gate | Latency / idempotency | **The transaction semantics of the idempotency claim are unspecified, and the budget depends on them.** For a concurrent duplicate to "wait up to the remaining budget, then 409 IN_PROGRESS", the claim must either be committed on its own (a second commit/fsync per decision, not in §3) or held in an open transaction for the whole request, so the duplicate blocks on the unique index. The second option ties a pooled connection up for the full request time. Pool size and `lock_timeout` are not specified. | PHASE1 §3 rows 2 and 9; DEC-1 | Specify: one transaction opened at the claim (`INSERT … ON CONFLICT DO NOTHING`), held through commit. Concurrent duplicates use `lock_timeout = remaining budget` and receive the stored response or `409 IN_PROGRESS`. Pool size ≥ TPS × p99 duration × 2 per replica (documented in SIZING.md). AC: the parallel-duplicate test runs at DEC-3 TPS and the pool-wait time is reported in the load test. |
| R3-08 | MEDIUM | Before step 4 gate | Feature parity | **Point-in-time semantics are undefined under concurrency.** FS-2: "a window includes events *ingested before* the current event's decision". With ≥ 2 replicas, two events for one card can be in flight at once, which is common in card-testing bursts. Event B may read state before event A commits even though A arrived first. Offline recomputation from `ingested_at` then includes A, so offline ≠ online. The sequential replay AC cannot detect this. Profile updates (bounded sets, histogram) also risk lost updates without row locking. | PHASE1 FS-2, FS-3, HA-1 | Define "ingested" as **committed before this decision's feature read**. Record a monotonic `state_seq` (e.g. commit LSN or a sequence assigned at commit) per event and the observed high-water mark per decision. Offline reproduces with `seq < observed_hwm`. Profile updates use `UPDATE … ` with row locking (or `SELECT … FOR UPDATE` inside the decision transaction). Training on production data uses the **logged decision-time snapshots** (R3-05), which are parity-exact by construction. AC: a concurrent same-card fixture (2 replicas, 50 parallel events) gives online features equal to offline as-of-hwm features. |
| R3-09 | MEDIUM | Before step 1 gate (spike measures it) | Testability | **The FS-1 bound "touches ≤ 300 bucket rows" is wrong.** Per key, the 1 h window is 60 one-minute buckets and the 24 h window is 96 fifteen-minute buckets (6 h is a subset), so 156 rows. Three velocity keys give a worst case of 468. Sparse storage keeps the typical case far lower, but an adversarial busy card, which is exactly the fraud case, breaks the AC. The window-edge rule for partial buckets is also not stated. | P1-FS-1 AC; §2 velocity keys | Change the AC to "worst case ≤ 156 rows per key (≤ 468 per event); p99 rows touched reported in the spike". Define the edge rule: "window [t − W, t) includes buckets with `bucket_start ≥ floor(t − W, bucket_size)`; the current bucket includes only events committed before the read (R3-08)". Offline uses the same function. |
| R3-10 | MEDIUM | Before step 2 gate | Dependency order | **The audit chain is built last (step 6), but AUD-1 requires an audit row for actions built in steps 2–5:** logins, MFA, role and API-client changes, imports, jobs, config versions, approvals, emergency changes, model transitions. Every earlier step would need retrofitting, and step gates 2–5 cannot verify audit behaviour. | PHASE1 §0 step 6; AUD-1, AUD-2 | Move the AUD-1 event API, the `audit_log` table and the AUD-2 hash trigger into step 2 (cheap). Step 6 keeps anchors, verify endpoint hardening and read-access logging completeness. AC at each step gate: the actions introduced in that step each produce exactly one audit row. |
| R3-11 | MEDIUM | Non-blocking (doc) | Traceability | **2.1a is misclassified under the strict rule.** It is marked "COVERED + INTEGRATION-POINT (stream transport)". The INTEGRATION-POINT status requires an interface "specified and tested with mocks", but the StreamSource interface was cut to P3-ING-1, so in Phase 1 the streaming part depends on Phase 3. By the file's own rule that makes it PARTIAL. All other rows re-checked are correctly classified (§3). | TRACEABILITY §2 row 2.1a, status table; PHASE3 P3-ING-1 | Reclassify 2.1a as PARTIAL ("streaming transport P3-ING-1; Phase 1 uses `/events:batch` micro-batches"). Totals become **12 COVERED / 6 PARTIAL / 4 EXPORT-ONLY / 1 INTEGRATION-POINT / 2 OUT OF SCOPE**. |
| R3-12 | LOW | Before step 2 gate | Canonical schema | **The canonical-only model is trainable, but the adapter invents semantics.** Trainable inputs: amount, product type (`ProductCD`), card attributes (`card2–6`), billing region (`addr1/2`), distance (`dist1`), email domain, device type, `DeviceInfo`, plus card/uid velocity and profile features. Problems: (a) `channel` "derived from ProductCD / DeviceType" invents a mapping, because ProductCD values are anonymised codes. `channel` is also a policy and override dimension, so invented channels shape decisions. (b) `currency` is required ISO 4217, but the adapter says "`currency_unknown` flag". (c) `DeviceInfo` is a device-model string, not a device identifier, so "first-seen device token" is weak. `card1` is a card-group proxy, not a card, so card velocity aggregates multiple real cards. | PHASE1 §2 table; RULE-2; DEC-2 | Adapter: `channel = "UNKNOWN"` (single value) unless a documented mapping is approved under GOV-5. `currency = "XXX"` (the ISO 4217 code for "no currency"). Document in the model card that `device_token` is a device-model proxy and `card_token` a card-group proxy for IEEE. These limits apply only to the demonstrators. |
| R3-13 | LOW | Non-blocking | Degraded mode | DB_UNAVAILABLE decisions are logged off-host but never reconciled into `decisions` or feature state, so velocity undercounts after an outage and audit/report data has a hole. | §4 DB_UNAVAILABLE; DEC-4 | State that the bank's later `/events:batch` feed (shared idempotency key, ING-4) restores state. Add `P1-DEC-6 SHOULD (1b)`: an import tool loads reconciliation-log lines into `decisions` with `persisted_late=true`. |
| R3-14 | LOW | Non-blocking (Phase 2 drill) | Privacy | After a tokenisation-key compromise, `token_aliases(old, new)` keeps old tokens in the DB. Anyone holding the compromised key and a DB copy can still link them to raw identifiers. | P1-PRIV-2; P2-OPS-4 | At the end of the aliasing window, rewrite stored old tokens to new ones (or delete the alias rows once all references are migrated). AC in the P2-OPS-4 drill: no `tok_v=old` values remain after the window. |
| R3-15 | LOW | Non-blocking | Testability / consistency | (a) The P1-ML-2 AC is circular: the default threshold is set from the measured holdout missingness and then asserted equal to it ± 0.5 pp. (b) P2-UI-3 (MUST) shows evidence with hashes via `/cases/:id/evidence`, which belongs to P1-CASE-6 (SHOULD). | P1-ML-2; P2-UI-3; P1-CASE-6; Appendix C | (a) AC: "the contract records the measured rate; a fixture with injected missingness above the threshold yields INSUFFICIENT_DATA". (b) Make the evidence panel conditional ("when CASE-6 delivered") or promote CASE-6 to MUST. |
| R3-16 | LOW | Non-blocking | Governance | Non-production `LABELLED_REPLAY` shadows on the same holdout used for champion selection, so it is not independent evidence, and it is unclear whether it increments `holdout_uses`. | P1-GOV-1; P1-MLA-1 | State that LABELLED_REPLAY increments `holdout_uses` and is labelled "selection holdout, non-independent" in the model card. Acceptable for non-production only, as already specified. |

---

## 3. Traceability re-verification (strict rule)

Rule (TRACEABILITY.md): COVERED means every in-scope part is delivered by MUST requirements in Phase 1 with testable AC. PARTIAL means some part depends on a SHOULD, Phase 2 or Phase 3. Each row was checked against the revision 3 IDs and priorities.

| # | Architect | Reviewer | Check |
|---|---|---|---|
| 1.1a | OUT + EXPORT | OUT + EXPORT ✔ | REG-1 `FRAUD_MIS_MONTHLY` MUST. |
| 1.1b | OUT | OUT ✔ | |
| 1.2a–d | EXPORT-ONLY | EXPORT-ONLY ✔ | REG-1..3 MUST (C). Evidence hashing for 1.2d is SHOULD (noted by architect). |
| 1.2e | COVERED | COVERED ✔ | DATA-3, AUD-1/2 MUST in 1a; WORM is hardening in Phase 2. |
| 1.3a | COVERED (C) | COVERED ✔ | CASE-4 MUST (C). |
| 1.3b | COVERED (record) | COVERED ✔ | Execution out of scope. |
| 1.3c | PARTIAL | PARTIAL ✔ | CASE-5 SHOULD. |
| 1.4a | PARTIAL | PARTIAL ✔ | AML-3 SHOULD. |
| 1.4b | COVERED + EXPORT | COVERED ✔ | AML-1/2 MUST (C), XAI-2 MUST (C), SEC-4 MUST. |
| 1.4c | INTEGRATION | INTEGRATION ✔ | LBL-1 endpoint MUST, REG-3 MUST. |
| 2.1a | COVERED + INTEGRATION | **PARTIAL** ✘ | Stream-transport interface cut to P3-ING-1, so it cannot be an integration point in Phase 1 (R3-11). Also conditional on the FS-4 gate. |
| 2.1b | COVERED | COVERED ✔ | FS-3, GRAPH-1 MUST, AN MUST. |
| 2.2 | PARTIAL | PARTIAL ✔ | Unsupervised P3-MLA-2; IP/merchant via providers. |
| 2.3 | PARTIAL | PARTIAL ✔ | Replica/failover P2-OPS-3. |
| 2.4a | COVERED | COVERED ✔ | XAI-1/2 MUST. Explanation-skip semantics to be fixed (R3-06). |
| 2.4b | COVERED | COVERED ✔ | MLA-6/7, GOV-7 MUST. |
| 2.4c | COVERED | COVERED ✔ | GOV-1..4 MUST; GOV-8 SHOULD is an extra, not required for the claim. |
| 3.1 | COVERED + INTEGRATION | COVERED ✔ | FS-3, GRAPH-1 MUST; ENR-1 interface MUST with mock. |
| 3.2 | COVERED + INTEGRATION | COVERED ✔ | DEC-1/2/5 MUST. |
| 3.3 | PARTIAL | PARTIAL ✔ | At-rest verification P2-OPS-6, KMS P2-OPS-4. |
| 4.1 | COVERED + INTEGRATION | COVERED ✔ | ALERT-1..4 MUST; INSIDER ← AUD-3 MUST; MULE ← GRAPH-1 MUST; ATO via ENR-1 interface MUST. |
| 4.2 | COVERED + INTEGRATION | COVERED ✔ | LBL-1..3 MUST, RULE-3, GOV-5. |

**Verified totals: COVERED 12 · PARTIAL 6 · EXPORT-ONLY 4 · INTEGRATION-POINT 1 · OUT OF SCOPE 2 (= 25).** The architect's file says 13 / 5; the difference is 2.1a. Progression: R1 0 COVERED → R2 8 (reviewer) → R3 12.

---

## 4. Cut / demote check

No further cuts are needed. 1a is at 69 MUST with a build order, which is proportionate for a small team. Two notes:

- R3-04 and R3-10 **move** existing requirements between build steps; they add no scope. R3-05, R3-06 and R3-08 refine existing requirements. R3-13's tool is a SHOULD in 1b. The scope rule (overview §6) is respected.
- D8 (keep CASE-5 and AML-3 as SHOULD) is an owner decision. It leaves 1.3c and 1.4a PARTIAL, which is acceptable if stated in the approval.

---

## 5. Blocking vs non-blocking summary

| Gate | Findings to fix before it |
|---|---|
| **Before Phase 1a starts (blocking)** | **R3-01** (spike AC executable at step 1) |
| Before step 1 gate | R3-09 |
| Before step 2 gate | R3-02, R3-04, R3-10, R3-12 |
| Before step 4 gate | R3-03, R3-06, R3-07, R3-08 |
| Before step 5 gate | R3-05 |
| Non-blocking documentation / later | R3-11, R3-13, R3-14, R3-15, R3-16 |
