# VajraAI Architecture Changelog, Revision 3 (response to R2)

Date: 2026-12-17
Responds to: `docs/reviews/ARCH_REVIEW_R2.md` (APPROVE WITH CHANGES, blocking; 29 new findings, 11 R1 findings PARTIAL).
Revised files: `docs/00_OVERVIEW.md`, `docs/PHASE1_BACKEND.md`, `docs/PHASE2_FRONTEND.md`, `docs/PHASE3_LATER.md`, `docs/TRACEABILITY.md`, `docs/reviews/ARCH_CHANGELOG_R2.md` (totals corrected), architecture page `vajra-architecture.html`.

IDs in this file are revision 3 IDs unless marked "R2". §3 maps R2 IDs to R3 IDs.

**Totals.** R2 findings: APPLIED 28 (2 modified) · DEFERRED (partial) 1 · REJECTED 0. R1 partials: APPLIED 11 · DEFERRED 0 · REJECTED 0.
"DEFERRED (partial)" means part of the recommendation moved to a later phase. It is counted as deferred, not applied.

## Requirement counts

| Milestone | R2 MUST / SHOULD | R3 MUST / SHOULD | Change |
|---|---|---|---|
| Phase 1a | 102 / 5 | **69 / 4** | −33 MUST |
| Phase 1b | 33 / 14 | 32 / 12 | −1 MUST, −2 SHOULD |
| Phase 2 | 33 / 2 | 35 / 2 | +2 MUST (P2-OPS-13 bank-data champion gate, P2-OPS-14 break-glass) |
| Phase 3 (deferred) | 18 rows | 22 rows | +4 (spool, Isolation Forest, transformer serving, calendars) |
| **Total** | **207** | **176** | −31 |

## 1. R2 findings

| Finding | Sev | Action | Where | Note |
|---|---|---|---|---|
| R2-01 | CRITICAL | APPLIED | P1-FS-1, P1-FS-4, PHASE1 §0 step 1 | Time-bucketed aggregates (1-min / 15-min, ≤ 100 rows per key per window); email domain and device dropped as velocity keys and used as categorical priors instead; feasibility spike under co-located load is the first 1a deliverable, and failure pulls Redis into 1a. |
| R2-02 | HIGH | APPLIED | P1-FS-3, P1-RULE-2, P1-AN-11 | Long-horizon entity profile (seen sets, log-bucket amount histogram, last region; 180 d [TBC]); purge clock is the event-time watermark; entity history API reads transactions and decisions. |
| R2-03 | CRITICAL | APPLIED | PHASE1 §2, P1-DATA-5, P1-MLA-3, P2-OPS-13, 00_OVERVIEW §2 | Bank-agnostic canonical schema plus IEEE adapter; decision API accepts canonical only; IEEE-full and canonical-only LightGBM both reported; release gate needs a champion trained on the bank's data. |
| R2-04 | HIGH | APPLIED | PHASE1 §3, P1-DEC-3, P1-ENR-1, P1-NFR-1 | Budget table sums to 50 ms with 8 ms slack; deadline propagation skips stages instead of timing them out; `num_threads=1`; per-stage histograms. |
| R2-05 | HIGH | APPLIED | PHASE1 §4, P1-DEC-4, P1-RULE-1, P1-DEC-1 (`persisted`) | One matrix with six modes; rules declare `requires` and evaluate to UNKNOWN when inputs are missing; `persisted=false` + reconciliation log for DB outage; spool cut to P3-DEC-1; override per mode × amount band × channel; fault suite at full TPS; bank stand-in contract note. |
| R2-06 | HIGH | APPLIED | P1-SEC-7, P1-SEC-8, P1-HA-1, PHASE1 §1 rule 2 | Option A: hashed per-client API keys validated from a local cache read directly from Postgres, stale-while-revalidate; human tokens carry `aud`/`token_use` and are rejected on decision-service; OAuth server removed; AC: platform-api down 30 min → decisions continue. |
| R2-07 | HIGH | APPLIED | P1-MLA-4, P1-MLA-9, P3-MLA-3 | Champion must be servable without PyTorch within the model budget; transformer is SHOULD, challenger / batch only; online serving deferred. |
| R2-08 | HIGH | APPLIED | P1-SEC-2, P1-SEC-4, P1-LBL-1, P1-LBL-2, P1-ALERT-4, P1-CASE-3, Appendix A | API-client creation and scope changes are maker-checker; labels from untrusted sources and all manual labels land PENDING; training uses trusted labels only; FALSE_POSITIVE above threshold needs a checker; 5% QA sample of dismissals and FP closures; subject users cannot act on their own linked entities. |
| R2-09 | HIGH | APPLIED (modified) | P1-PRIV-2, P2-OPS-4 | `tok_v` on every token; key exempt from periodic rotation; compromise rotation via `token_aliases`. **Modified:** an HMAC cannot be re-keyed from the old token alone, so the old→new mapping comes from a bank-supplied identifier file processed in memory plus a dual-key aliasing window. Raw values are never persisted. |
| R2-10 | HIGH | APPLIED | P1-ML-4 | Ed25519; private key only in TRAIN via KeyProvider; serving holds the public key; scan AC. |
| R2-11 | HIGH | APPLIED | P1-SEC-3 (`/me/permissions`), P1-SEC-6 (MFA endpoints), P1-SEC-8 (API-client endpoints), P1-GOV-3 (`governance_tasks`), P1-GOV-5 (approvals API, confirmations), P1-NFR-6 + Appendix C | Every Phase 2 dependency is listed in Appendix C and checked against OpenAPI in CI. |
| R2-12 | HIGH | APPLIED | All phase files; 00_OVERVIEW §5–§6 | 1a reduced from 102 to 69 MUST via the §4 cut / demote / merge list (see §2); scope rule added. |
| R2-13 | MEDIUM | APPLIED | PHASE1 §0 build order | Six gated steps, spike first; checker signs off each step. |
| R2-14 | MEDIUM | APPLIED | P1-FS-2, P1-GOV-4 | Point-in-time semantics defined by ingestion order with stored `ingested_at`; out-of-order parity AC; shadow uses the stored snapshot. |
| R2-15 | MEDIUM | APPLIED | P1-GRAPH-1, P1-MLA-1 | Graph training features bounded by the split; `graph_as_of` per decision; fit-range assertion covers graph artifacts. |
| R2-16 | MEDIUM | APPLIED | P1-DEC-1, P1-ING-4, P1-FS-2 | One key space `(source_system, transaction_id)` across `/decisions` and `/events:batch`; concurrent duplicate → `409 IN_PROGRESS`. |
| R2-17 | MEDIUM | APPLIED | P1-NFR-8, P1-XAI-1, P1-AN preamble | Sizing document with peak vs sustained TPS and a 90-day projection; compact float32 snapshots; incremental rollups replace full-refresh MVs; per-consumer outbox cursors with partition drop; 24 h soak. |
| R2-18 | MEDIUM | DEFERRED (partial) | P1-AUD-2; P2-OPS-14 | Applied: hash computed by a `BEFORE INSERT` trigger under an advisory lock, 15-min anchors. Deferred: break-glass DB access to Phase 2, because privileged DBA access paths exist only in the production environment. |
| R2-19 | MEDIUM | APPLIED | P1-GOV-6 | Emergency block-list adds and channel kill switch without checker; auto-expire in 24 h [TBC] unless approved after the fact; flagged on decisions. |
| R2-20 | MEDIUM | APPLIED | P1-SEC-2, Appendix A | Bootstrap seeds PLATFORM_ADMIN + SUPERVISOR; scripted AC reaches ≥ 2 MODEL_RISK without bypass; matrix aligned. |
| R2-21 | MEDIUM | APPLIED | P2-OPS-10, P1-GOV-5 | Release gate is a pipeline step; running services never refuse to start; unconfirmed [TBC] cannot be approved in production. Region allowlist moved into the same pipeline gate. |
| R2-22 | MEDIUM | APPLIED | P1-DEC-4, P1-ING-2, P1-SEC-5/-11, P1-NFR-8, P1-ML-2, P1-GOV-2, P1-PRIV-3, P2-OPS-2/-6/-9/-12 | Each vague AC rewritten as listed by the reviewer; the breach runbook moved into P2-OPS-9 with a dated-drill AC. |
| R2-23 | MEDIUM | APPLIED | TRACEABILITY.md; P1-AUD-3 and P1-GRAPH-1 promoted to MUST | Strict COVERED rule; 13 COVERED, 5 PARTIAL, each naming where the gap lands. |
| R2-24 | MEDIUM | APPLIED | P1-AML-1, Appendix A | AML alerts restricted at creation; AML queue membership restricted. |
| R2-25 | MEDIUM | APPLIED | P1-REG-1 | Logic-less templates, XML serializer, optional XSD hook, injection AC. |
| R2-26 | LOW | APPLIED | ARCH_CHANGELOG_R2.md totals | R1-19, R1-29, R1-46 relabelled DEFERRED (partial); totals corrected. |
| R2-27 | LOW | APPLIED | P3-DEC-1, P1-CASE-6 | Spool cut (encryption required if it returns); evidence content checks + AV hook. |
| R2-28 | MEDIUM | APPLIED | P1-MLA-1, P1-ML-3 | Early stopping on an internal train split; validation for calibration and thresholds only; `holdout_uses` with K = 5 limit. |
| R2-29 | MEDIUM | APPLIED (modified) | P1-GOV-1, P2-OPS-13 | **Shadow before promotion must be on labelled data or live traffic, never on unlabelled replay.** Non-production may use `LABELLED_REPLAY` of the labelled holdout. Production needs `LIVE` shadow, or labelled replay of the bank's own history plus a MODEL_RISK + COMPLIANCE waiver. **Modified:** stricter than the reviewer's version, which still allowed unlabelled REPLAY outside production. |

## 2. R1 findings that were PARTIAL in R2

| Finding | Action | Where | Note |
|---|---|---|---|
| R1-02 | APPLIED | PHASE1 §3–§4, P1-DEC-1, P1-DEC-3, P1-DEC-4 | Via R2-04, R2-05, R2-16. |
| R1-03 | APPLIED | P1-FS-1..4 | Via R2-01, R2-02, R2-14. |
| R1-11 | APPLIED | P1-GOV-1 | Via R2-29; REPLAY on unlabelled data removed entirely. |
| R1-12 | APPLIED | P1-SEC-7, P1-SEC-8 | Via R2-06; no hot-path dependency on platform-api. |
| R1-18 | APPLIED | P1-MLA-4, P1-MLA-9 | Via R2-07. |
| R1-22 | APPLIED | P1-AML-1 | Via R2-24. |
| R1-27 | APPLIED | Appendix C, P1-NFR-6 | Via R2-11. |
| R1-38 | APPLIED | P1-ML-4 | Via R2-10. |
| R1-40 | APPLIED | P1-PRIV-2 | Via R2-09. |
| R1-42 | APPLIED | See R2-22 | Remaining vague ACs rewritten. |
| R1-49 | APPLIED | All phase files | Via R2-12; 1a at 69 MUST with a build order. |

### Review §4 cut / demote / merge list, as applied

| Item | Applied as |
|---|---|
| Spool cut | P3-DEC-1 |
| Home-built OAuth2 server | Removed; API keys (P1-SEC-8) |
| StreamSource interface | P3-ING-1 |
| ENR-2 field storage | P3-ENR-1 |
| Track A Isolation Forest | P3-MLA-2 |
| Decision sandbox page | Deleted |
| Deadline calendars | P3-REG-1 (offsets in calendar days kept) |
| Transformer retrain | SHOULD 1b, challenger / batch only (P1-MLA-9) |
| Shadow for transformer | GOV-4 MUST covers LightGBM variants and rulesets |
| Async explanations | SHOULD (P1-XAI-3); sync `pred_contrib` is MUST |
| Object lock in compose | P2-OPS-5 only |
| At-rest encryption in compose | Documented in P1-PRIV-3; verified in P2-OPS-6 |
| Key rotation runbook in CI | P2-OPS-4 |
| SBOM + Trivy | SHOULD P1-NFR-9; MUST P2-OPS-1 |
| Replicas of every service | MUST for decision-service only (P1-HA-1) |
| Region allowlist start refusal | Pipeline check in P2-OPS-10 |
| Timing test | SHOULD, nightly (P1-SEC-11) |
| Policy grid editor | SHOULD (P2-UI-14); YAML editor MUST (P2-UI-8) |
| Promote AUD-4, GRAPH-1 | P1-AUD-3 MUST, P1-GRAPH-1 MUST (minimal, time-bounded) |
| Merges (DEC-4/5/6; HA-1 + DEC-3 AC; FS-3/5 into FS-2; REG-4 into AN; GOV-4 into MLA-7; SEC-11 into SEC-5/-8; NFR-12 into NFR-1) | All applied; further merges listed in §3 |

## 3. R2 → R3 ID map (Phase 1)

| R2 | R3 |
|---|---|
| SEC-1, -2, -3, -4 | SEC-1, SEC-2 (+ API clients, bootstrap; absorbs SEC-15), SEC-3 (+ `/me/permissions`), SEC-4 |
| SEC-5 + SEC-14 | SEC-10 |
| SEC-6 + SEC-11 (login limit) | SEC-5; statistical timing test → SEC-11 (SHOULD) |
| SEC-7 | SEC-6 |
| SEC-8 + SEC-9 | SEC-7 |
| SEC-10 (OAuth) | SEC-8 (API keys) |
| SEC-12, SEC-13 | SEC-9, NFR-2 |
| PRIV-1, -2, -3 | PRIV-1, PRIV-2 (+ key versioning), PRIV-3 |
| PRIV-4, -5, -6, -7, -8 | ING-2, NFR-1, PRIV-4, P2-OPS-9, P2-OPS-10 |
| DATA-1 + DATA-3 | DATA-1 |
| DATA-2 + RET-1 | DATA-2 |
| DATA-4, -5, -6, -7 | DATA-3, DATA-4, AN-10 / NFR-10, DATA-5 (now the canonical schema) |
| ING-1 + ING-2 + ING-7 | ING-1 |
| ING-3 + ING-4 | ING-2 |
| ING-5 + ING-6, ING-8, ING-9 | ING-3, ING-4, P3-ING-1 |
| JOB-1 + JOB-2, JOB-3 + JOB-4 | JOB-1, JOB-2 |
| FS-1, FS-2 + FS-3 + FS-5, FS-4 | FS-1 (buckets), FS-2, FS-4 (spike); new FS-3 (profile) |
| ML-1 + ML-2, ML-3, ML-4 + ML-5, ML-6, ML-7, ML-8 | ML-1, ML-2, ML-3, ML-4 (Ed25519), ML-5, ML-6 |
| MLA-1, MLA-2 + MLA-3, MLA-4, MLA-5 | MLA-1, MLA-2, MLA-3 (+ canonical-only), MLA-9 (SHOULD 1b) |
| MLA-6, -7, -8 | MLA-4, MLA-5, MLA-6 |
| MLA-9 + MLA-10 + GOV-4 | MLA-7 |
| MLA-11, MLA-12 | MLA-8, P3-MLA-2 |
| XAI-1, XAI-2, XAI-3 + DEC-7 | XAI-1, XAI-3 (SHOULD), XAI-2 |
| RULE-1..3 | RULE-1..3 |
| DEC-1, DEC-2, DEC-3, DEC-4 + DEC-5 + DEC-6, DEC-8 | DEC-1, DEC-2, DEC-3 (+ budget table), DEC-4 (matrix), DEC-5 |
| ENR-1, ENR-2 | ENR-1, P3-ENR-1 |
| GOV-1, GOV-2, GOV-3 | GOV-1, GOV-2, GOV-3 (+ governance_tasks) |
| GOV-5, GOV-6, GOV-7, GOV-8 | GOV-7, GOV-4, GOV-5 (+ approvals API), GOV-8; new GOV-6 (emergency) |
| HA-1 + HA-2 + HA-5, HA-3, HA-4 | HA-1, NFR-8, HA-2 |
| AUD-1, AUD-2 + AUD-3, AUD-4 | AUD-1, AUD-2, AUD-3 (now MUST) |
| RET-2, RET-3 | RET-1, RET-2 |
| ALERT-1..4, CASE-1..6, AML-1..3, LBL-1..4 | same IDs |
| LBL-5 | REG-3 |
| REG-1..3, REG-4 | same; AN-12 (`/analytics/timeliness`) |
| AN-1..9; AN-10 + AN-11; AN-12, -13, -14, -15 | AN-1..9; AN-10; AN-11, AN-12, AN-13, AN-14 |
| GRAPH-1 (SHOULD) | GRAPH-1 (MUST, minimal) |
| NFR-1; NFR-2 + NFR-3 + NFR-12; NFR-4 + NFR-5; NFR-6; NFR-7 | NFR-10; NFR-1; NFR-2; NFR-3; NFR-4 |
| NFR-8 + NFR-11 (pinning, audits); NFR-9; NFR-10; NFR-11 (SBOM, Trivy) | NFR-5; NFR-6; NFR-7; NFR-9 (SHOULD) |
| new | DATA-5 schema, FS-3, FS-4 spike, ML-4 Ed25519, GOV-6, NFR-8 sizing |

Phase 2: P2-UI-14 (sandbox) deleted; new P2-UI-14 (policy grid editor, SHOULD); new P2-OPS-13 and P2-OPS-14; P2-OPS-9 absorbs the breach runbook; P2-OPS-10 becomes a pipeline gate.
