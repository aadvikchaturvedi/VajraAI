# VajraAI Architecture Changelog, Revision 2 (response to R1)

Date: 2026-12-17
Responds to: `docs/reviews/ARCH_REVIEW_R1.md` (verdict REJECT, 49 findings).
Revised files: `docs/00_OVERVIEW.md`, `docs/PHASE1_BACKEND.md`, `docs/PHASE2_FRONTEND.md`, new `docs/PHASE3_LATER.md`, new `docs/TRACEABILITY.md`, architecture page `vajra-architecture.html`.

Requirement IDs were renumbered in R2. IDs below are R2 IDs. "P1-" = `PHASE1_BACKEND.md`, "P2-" = `PHASE2_FRONTEND.md`, "P3-" = `PHASE3_LATER.md`.

**Totals (corrected in revision 3 per R2-26): APPLIED 46 (of which 5 modified) · DEFERRED (partial) 3 (R1-19, R1-29, R1-46) · REJECTED 0.** The original R2 line read "APPLIED 49 · DEFERRED 0", which miscounted partial deferrals.
Parts of findings that were deferred or not taken are listed in the second table. Requirement IDs in this file use revision 2 numbering; see `ARCH_CHANGELOG_R3.md` §3 for the revision 3 map.

## 1. Finding → action

| Finding | Sev | Action | Where | Note |
|---|---|---|---|---|
| R1-01 | CRITICAL | APPLIED | 00_OVERVIEW §1–2, §5; TRACEABILITY.md; new areas P1-DEC, FS, RULE, GOV, ALERT, CASE, REG, AML, PRIV, RET, ENR, LBL, HA, AUD, GRAPH | Product redefined as bank decisioning + investigation; every owner bullet traced. |
| R1-02 | CRITICAL | APPLIED | P1-DEC-1..6 | Public decision API with idempotency, versioned policy, SLO config (p99 ≤ 50 ms @ 200 TPS [TBC]), model / DB / overload degraded modes. |
| R1-03 | CRITICAL | APPLIED | P1-FS-1..5, P1-ML-2 | Postgres online entity state, one feature implementation, replay parity AC, event-time closed-left windows; `card4` dropped as key; ML-2 AC rewritten. |
| R1-04 | CRITICAL | APPLIED | P1-MLA-1, P1-MLA-6, P1-MLA-9; 00_OVERVIEW §3 | 60/20/20 time split with 7-day gaps, fit-range assertions, seen/unseen entity metrics; AUC floor removed until honest baseline. |
| R1-05 | CRITICAL | APPLIED | P1-CASE-3, P1-GOV-7, Appendix A | Maker-checker for classification, high-value closure, reopen, exports and all decision config. |
| R1-06 | CRITICAL | APPLIED | P1-DATA-2 (RESTRICT FKs), P1-RET-1..3 | Soft delete only; retention job with empty defaults (purge disabled); legal hold with checker. |
| R1-07 | HIGH | APPLIED | P1-RULE-1..3 | Track-agnostic safe-DSL rule engine with shadow mode; IEEE starter rules; IP/merchant as disabled enrichment slots; lists with expiry. |
| R1-08 | HIGH | APPLIED | P1-MLA-4, P1-MLA-5, P1-MLA-6 | LightGBM and retrained transformer on same split; holdout PR-AUC picks proposed champion; loser runs in shadow. |
| R1-09 | HIGH | APPLIED | P1-MLA-7, P1-MLA-8 | Calibration on validation with holdout ECE; cost-based operating points under an alert budget; thresholds activate only via change control. |
| R1-10 | HIGH | APPLIED | P1-GOV-5, P1-MLA-8, P1-MLA-10, P1-AN-13 | Daily production precision / FP:TP / recall proxy / VDR / time-to-detect with late-label updates. |
| R1-11 | HIGH | APPLIED (modified) | P1-GOV-1..4, P1-GOV-8 | Lifecycle, manifest, drift, generated model card. Modified: first champion may satisfy shadow by IEEE test replay (`shadow_basis=REPLAY`), since no live traffic exists yet. |
| R1-12 | HIGH | APPLIED (modified) | P1-SEC-7..10, P1-SEC-14 | OAuth2 client credentials, TOTP MFA, idle/absolute timeouts. Modified: the Node→ML static token is removed by removing the synchronous hop (decision-service verifies JWTs itself) instead of adding internal mTLS. |
| R1-13 | HIGH | APPLIED | P1-SEC-2, P1-SEC-3, P1-SEC-4, Appendix A | Eight roles, PLATFORM_ADMIN without case/PII read, ABAC (restricted, queue, subject_user_id), no self-grant. |
| R1-14 | HIGH | APPLIED | P1-AUD-1..3 | Hash chain, INSERT-only role, WORM daily anchor, read-access logging. Placed in 1a (not 1b) so the chain covers all rows from day one. |
| R1-15 | HIGH | APPLIED | P1-PRIV-1..8 | Classification register, HMAC tokenisation, TLS every hop + at-rest encryption in 1a, raw-file deletion, DPDP requests, breach runbook, residency config. |
| R1-16 | HIGH | APPLIED (modified) | P1-XAI-1..3, P1-DEC-7 | Stored, versioned TreeSHAP explanations and reason-code catalogue with customer-safe text. Modified: synchronous only within a 10 ms budget; otherwise async from the stored snapshot (100% within 60 s) so the SLO holds. |
| R1-17 | HIGH | APPLIED | P1-GOV-6 | Async shadow scoring from the outbox; compare endpoint. |
| R1-18 | HIGH | APPLIED (modified) | P1-HA-1, P1-HA-2 | Separate deployables and object storage. Modified: no separate `ml-scorer`; the LightGBM champion runs in-process in decision-service (one less network hop); PyTorch only in batch-worker. |
| R1-19 | HIGH | DEFERRED (partial) | P1-HA-3, P1-HA-4, P1-DEC-5, P2-OPS-3 | Targets as [TBC] config, PITR + restore drill in 1b, durable spool when DB is down, streaming replica + failover drill in Phase 2. |
| R1-20 | HIGH | APPLIED | P1-GOV-7 | Versioned, effective-dated, maker-checker config for every decision-affecting object; versions stored per decision. |
| R1-21 | HIGH | APPLIED | P1-ALERT-1..4, P2-UI-2 | Outbox-driven alerts with dedupe, typology × priority queues, SLA timers and escalation. |
| R1-22 | HIGH | APPLIED | P1-AML-1, P1-AML-2, P1-DEC-7, P1-SEC-4 | Restricted AML cases hidden everywhere; STR maker-checker; customer-safe codes only. |
| R1-23 | HIGH | APPLIED | P1-REG-1..3 | Template framework with placeholder templates marked for compliance verification; lifecycle with hashes; deadline engine with empty defaults; no submission. |
| R1-24 | HIGH | APPLIED | P1-DATA-4, P1-REG-4 | Immutable lifecycle timestamps and timeliness report. |
| R1-25 | HIGH | APPLIED | P1-CASE-4, P1-CASE-5 | Due-process sub-workflow blocking classification until ORDER_ISSUED; large-value audit task (SHOULD). |
| R1-26 | HIGH | APPLIED | P1-LBL-1..5 | Label intake with provenance, label snapshot in manifest, proposals through change control, random review sample, chargeback deadlines as config. |
| R1-27 | HIGH | APPLIED | P1-PRIV-3, P1-SEC-14 (1a); P1-AN-12; P1-GOV-1; P2-UI-5; 00_OVERVIEW §5 | TLS/encryption/secrets in 1a; entity profile API added; model transition API in 1a; network view conditional on GRAPH-1; Phase 1 uses only IEEE/synthetic data. |
| R1-28 | MEDIUM | APPLIED | P1-GRAPH-1, P1-MLA-12, P1-AN-14 | Shared-attribute graph and Track A Isolation Forest as SHOULD; money-flow mule graph stated not feasible. |
| R1-29 | MEDIUM | DEFERRED (partial) | 00_OVERVIEW §2, TRACEABILITY.md, P1-REG-1 (`FRAUD_MIS_MONTHLY`) | Scope/feasibility per bullet; committee MIS export. Policy register deferred (see §2). |
| R1-30 | MEDIUM | APPLIED | P1-ENR-1, P1-ENR-2, P1-AUD-4, P1-ALERT-2 | Pluggable enrichment with budget and mock; insider signal from audit log; ATO dependency stated. |
| R1-31 | MEDIUM | APPLIED | P1-ING-8, P1-ING-9, P1-JOB intro; HTML D5 | `/events:batch` with TPS AC; StreamSource interface only; Postgres queue explicitly batch-only; unverified throughput claim removed. |
| R1-32 | MEDIUM | APPLIED | P1-DATA-5, P1-ING-6, P1-JOB-2 | Prediction sets with staging + unique key + atomic flip; import idempotency now MUST. |
| R1-33 | MEDIUM | APPLIED | P1-JOB-4, P1-DEC-6, P1-SEC-10, P1-SEC-11 | Job concurrency and queue-depth limits; load shedding to degraded path; per-client TPS quotas. |
| R1-34 | MEDIUM | APPLIED | P1-AN preamble, P2-APP-5 | `REFRESH ... CONCURRENTLY` every 5 min + job end; `as_of` on every response; staleness badge. |
| R1-35 | MEDIUM | APPLIED | P1-ML-3, P1-DEC-2 | Core inputs listed in registry; holdout INSUFFICIENT_DATA rate ≤ configured max; mapped to a policy action. |
| R1-36 | MEDIUM | APPLIED | P1-ING-2 | `id-NN` → `id_NN` normalisation with test-set AC. |
| R1-37 | MEDIUM | APPLIED | P1-ML-8 | Data contract gate; the 0.0281 vs ≈3.5% prevalence discrepancy must be explained before any metric is accepted. |
| R1-38 | MEDIUM | APPLIED | P1-ML-5, P1-ML-6 | No pickle in serving; safetensors / JSON / LightGBM text; signed artifacts verified at load. |
| R1-39 | MEDIUM | APPLIED | P1-NFR-11, P2-OPS-1 | Hashed lockfiles, split train/serve deps, audits, Trivy, SBOM in Phase 1; signed images in Phase 2. |
| R1-40 | MEDIUM | APPLIED | P1-SEC-9, P1-SEC-14, P2-OPS-4 | ES256 with `kid` and overlapping rotation; KeyProvider + KMS; secret manager in deployed profiles. |
| R1-41 | MEDIUM | APPLIED | P1-SEC-1, P1-SEC-12 | Public route list fixed; `/ready` minimal when unauthenticated; same-site deployment; Origin check on refresh/logout. |
| R1-42 | MEDIUM | APPLIED | All three phase files | Every requirement has priority and an executable AC; P2-UI rows now have priority and AC. |
| R1-43 | MEDIUM | APPLIED | 00_OVERVIEW §6; P2-OPS-10 | Named compliance reviewer and sign-off file; [TBC] defaults block the production release gate, not development. |
| R1-44 | MEDIUM | APPLIED | P1-MLA-11 | Segment performance with FPR-disparity flag (SHOULD); protected-attribute limitation documented. |
| R1-45 | LOW | APPLIED | P1-MLA-5; 00_OVERVIEW §1; HTML D3 | Retraining stated as certain; "Calibrated" now backed by P1-MLA-7; Track A detector = LightGBM champion candidate + transformer challenger. |
| R1-46 | LOW | DEFERRED (partial) | P1-AN-9; P1-AN-14; P2-UI-5; HTML analytics table | Rule hits are Track A. Modified: `locations` table not added; it moves to Phase 3 with the geo map (P3-AN-1). Network is SHOULD in both API and UI. |
| R1-47 | LOW | APPLIED | P1-DATA-7, P1-AN-6, P2-APP-9 | `time_basis: relative` in responses and UI labels; reference-date invariance AC. |
| R1-48 | LOW | APPLIED | P1-ING-1, P1-ING-7 | Browser upload behind `ALLOW_BROWSER_UPLOAD`, off in production; object-storage drop + `/events:batch` are the production paths. |
| R1-49 | HIGH | APPLIED (modified) | 00_OVERVIEW §5; PHASE1 §0, §26; PHASE3_LATER.md | Phase 1a / 1b / 2 / 3 re-cut and cut list applied. Modified: audit hash chain moved to 1a (reviewer had it in 1b). |

## 2. Parts of findings not taken or deferred

| Finding | Part | Decision | Reason |
|---|---|---|---|
| R1-12 | mTLS (or rotating tokens) on the Node→ML hop | Not taken | The hop no longer exists. mTLS at the bank edge stays optional (ingress). |
| R1-16 | Always compute explanations synchronously at decision time | Modified | TreeSHAP on a large GBDT can cost several ms per row; a strict budget with async fallback keeps the SLO and still gives every decision a stored, reproducible explanation. |
| R1-18 | Separate `ml-scorer` deployable | Not taken | An extra network hop on a 50 ms path buys nothing when the champion is a sub-millisecond in-process LightGBM. Isolation from batch load is still achieved (HA-1). |
| R1-19 | Postgres streaming replica in Phase 1 | Deferred to Phase 2 (P2-OPS-3) | A replica on a single compose host proves nothing; PITR and the restore drill stay in 1b. |
| R1-29 | Policy register (`P1-GOV-8` in review) | Deferred to Phase 3 (P3-GOV-1) | Board policy management belongs in the bank's GRC tool; committee MIS export covers the software side. |
| R1-46 | Add `locations` to the Phase 1 schema | Deferred to Phase 3 | Only the Track B geo map uses it; IEEE `addr1/addr2` are anonymised codes that cannot be mapped. |
| Cut list | Transformer as champion + Integrated Gradients | Deferred (P3-XAI-1) | Only if the transformer wins on the holdout. |
| Cut list | Track B, Benford, geo, synthetic generator, vendor network | Deferred (PHASE3_LATER §1) | As recommended. |
| Cut list | Redis, Kafka | Deferred behind interfaces (P3-FS-1, P3-ING-1) | As recommended. |
| Cut list | 80% coverage everywhere | Narrowed to core modules (P1-NFR-6) | As recommended. |
| Cut list | AN-5/6/7 breakdown variants | Kept as SHOULD in 1b | Cheap once views exist; can slip without blocking sign-off. |

## 3. Open decisions for the owner

See the "Decisions to approve" list on the architecture page. Summary: (1) confirm bank-first scope with Track B in Phase 3; (2) LightGBM champion candidate with transformer challenger, no AUC target until the honest baseline; (3) Python decision-service owning online logic; (4) Postgres for online state and batch queue, Redis/Kafka deferred; (5) default values marked [TBC] need a named bank/compliance owner; (6) git history purge (destructive); (7) hosting sizes; (8) no real customer data before the Phase 2 release gate; (9) who is the named compliance reviewer.
