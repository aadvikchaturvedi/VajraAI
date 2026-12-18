# RBI Requirements Traceability (revision 3)

Maps every owner bullet in `docs/INPUT_RBI_REQUIREMENTS.md` to revision 3 requirement IDs. Bullet numbering follows `docs/reviews/ARCH_REVIEW_R1.md` §2.

**Status rule (strict, per R2-23)**

| Status | Meaning |
|---|---|
| COVERED | Every in-scope part is delivered by **MUST** requirements in **Phase 1** with testable AC. Phase 2 items may harden it but are not needed for the claim. |
| PARTIAL | Some part depends only on a SHOULD, on Phase 2, or on Phase 3. The row names where the missing part lands. |
| EXPORT-ONLY | The platform produces the report; submission is outside (needs regulated-entity credentials). |
| INTEGRATION-POINT | The interface is specified and tested with mocks; the real source or executor is the bank or a third party. |
| OUT OF SCOPE | Not delivered, with a reason. |

A row may combine a lead status with secondary parts, for example "COVERED + INTEGRATION-POINT". Templates, deadlines, windows and retention periods are compliance-verified configuration; none are invented.

## 1. Regulatory and compliance

| # | Owner bullet | Requirement IDs | Status | Where the gap lands / notes |
|---|---|---|---|---|
| 1.1a | Board-approved fraud risk policies, committee ownership | P1-REG-1 (`FRAUD_MIS_MONTHLY`), P1-AUD-1, P1-GOV-5 | OUT OF SCOPE (governance process) + EXPORT-ONLY (committee MIS) | Policy register deferred (P3-GOV-1). |
| 1.1b | EWS / RFA policies | none | OUT OF SCOPE | No credit data (P3-DATA-1). |
| 1.2a | FMR filing support | P1-REG-1 (`FMR`), P1-REG-2, P1-REG-3, P1-DATA-3, P1-AN-12 (timeliness) | EXPORT-ONLY | Template placeholder pending compliance. |
| 1.2b | Central Fraud Registry | P1-REG-1 (`CFR`), P1-REG-2, P1-REG-3 | EXPORT-ONLY | As 1.2a. |
| 1.2c | CRILC red-flag reporting | P1-REG-1 (`CRILC_PLACEHOLDER`) | EXPORT-ONLY (placeholder) | No credit-exposure source data. |
| 1.2d | Law-enforcement reporting | P1-REG-1 (`LEA_REPORT`), P1-REG-2 | EXPORT-ONLY | Evidence hashing is SHOULD (P1-CASE-6). |
| 1.2e | Detection timestamps and audit trails | P1-DATA-3, P1-AUD-1, P1-AUD-2, P1-AN-12 | COVERED | WORM object lock and break-glass logging harden it in Phase 2 (P2-OPS-5, P2-OPS-14). |
| 1.3a | Show-cause notice, response window, reasoned order | P1-CASE-4, P1-REG-1 (`SCN_LETTER`, `REASONED_ORDER`) | COVERED (C) | Window length [TBC]. |
| 1.3b | Penal / debarment controls | P1-CASE-4 | COVERED (record only) | Executing penalties is out of scope. |
| 1.3c | Independent audit on large-value exposures | P1-CASE-5 (SHOULD) | **PARTIAL** | SHOULD only; promote to MUST if the owner requires it (owner decision). |
| 1.4a | AML transaction-monitoring alignment | P1-ALERT-2 (`AML_SUSPICIOUS` queue), P1-AML-1, P1-AML-3 (SHOULD) | **PARTIAL** | The queue and restriction are MUST; AML detection rules are SHOULD and data-limited (no transfers). |
| 1.4b | STR without tipping off | P1-AML-1 (alerts and cases restricted), P1-AML-2, P1-XAI-2, P1-SEC-4, P1-REG-1 (`FIU_STR`) | COVERED + EXPORT-ONLY (filing) | |
| 1.4c | Card-network dispute / chargeback obligations | P1-LBL-1, P1-REG-3 | INTEGRATION-POINT | Dispute events come from the bank; deadlines from compliance. |

## 2. Technical and architecture

| # | Owner bullet | Requirement IDs | Status | Where the gap lands / notes |
|---|---|---|---|---|
| 2.1a | Low-latency real-time scoring for inline authorisation | P1-DEC-1..4, P1-FS-1, P1-FS-2, P1-FS-4, P1-ING-4, P1-DATA-5, P1-HA-1 | COVERED + INTEGRATION-POINT (stream transport) | Conditional on the P1-FS-4 feasibility gate. Streaming transport is micro-batch `/events:batch` in Phase 1; Kafka adapters are P3-ING-1. Production accuracy depends on bank-data training (P2-OPS-13). |
| 2.1b | Batch analytics, historical profiling, graph analysis | P1-JOB-1, P1-ML-5, P1-FS-3, P1-AN-1..12, P1-GRAPH-1 | COVERED | Graph is shared-attribute only (no transfers). |
| 2.2 | Hybrid: rules (velocity, geo/IP, merchant) + supervised + unsupervised + graph | P1-RULE-1..3, P1-MLA-3, P1-MLA-4, P1-GRAPH-1, P1-ENR-1 | **PARTIAL** + INTEGRATION-POINT | Unsupervised anomaly model deferred (P3-MLA-2). IP and merchant rules need enrichment providers (P3-ENR-1). |
| 2.3 | HA: horizontal scaling, graceful failover, fast feature lookups | P1-HA-1, P1-DEC-3, P1-DEC-4, P1-FS-4, P1-SEC-8 | **PARTIAL** | Postgres replica and failover are Phase 2 (P2-OPS-3). |
| 2.4a | Feature-level reasons | P1-XAI-1, P1-XAI-2, P1-AN-10 | COVERED | |
| 2.4b | Track precision / recall / FP rates | P1-MLA-6, P1-MLA-7, P1-GOV-7, P1-AN-12 | COVERED | |
| 2.4c | Retrain against drift | P1-GOV-1..4, P1-LBL-2, P1-JOB-1 (TRAIN) | COVERED | Drift opens a governance task; retraining is a governed TRAIN job. Auto-task on precision drop is SHOULD (P1-GOV-8). |

## 3. Data, identity and prevention

| # | Owner bullet | Requirement IDs | Status | Where the gap lands / notes |
|---|---|---|---|---|
| 3.1 | Telemetry and account / relationship history | P1-FS-3, P1-GRAPH-1, P1-AN-11; P1-ENR-1 | COVERED (transaction attributes, relationship history) + INTEGRATION-POINT (device fingerprint, IP/ASN, biometrics) | Providers P3-ENR-1. |
| 3.2 | Step-up authentication | P1-DEC-1, P1-DEC-2, P1-DEC-5 | COVERED (decision output) + INTEGRATION-POINT (bank executes) | |
| 3.3 | Encryption in transit and at rest, access control, minimisation | P1-PRIV-1..3, P1-SEC-1..10, P1-ML-4, P1-DATA-2, P1-RET-1 | **PARTIAL** | At-rest encryption is verified only in Phase 2 (P2-OPS-6); KMS adapters are P2-OPS-4. |

## 4. Case management and feedback

| # | Owner bullet | Requirement IDs | Status | Where the gap lands / notes |
|---|---|---|---|---|
| 4.1 | Triage queues (ATO, payment fraud, mule, insider) with SLAs | P1-ALERT-1..4, P1-AUD-3 (INSIDER source), P1-GRAPH-1 (MULE source), P1-SEC-4 | COVERED + INTEGRATION-POINT (ATO signals) | The ATO queue is empty until an enrichment provider exists. |
| 4.2 | Closed-loop labelling incl. chargebacks | P1-LBL-1..3, P1-RULE-3, P1-GOV-5 | COVERED + INTEGRATION-POINT (chargeback feed) | Labels gated by source trust and checker. |

## 5. Totals (25 sub-bullets, lead status)

| Status | Count | Bullets |
|---|---|---|
| COVERED | 13 | 1.2e, 1.3a, 1.3b, 1.4b, 2.1a, 2.1b, 2.4a, 2.4b, 2.4c, 3.1, 3.2, 4.1, 4.2 |
| PARTIAL | 5 | 1.3c, 1.4a, 2.2, 2.3, 3.3 |
| EXPORT-ONLY | 4 | 1.2a, 1.2b, 1.2c, 1.2d |
| INTEGRATION-POINT | 1 | 1.4c |
| OUT OF SCOPE | 2 | 1.1a, 1.1b |

History: R1 review counted 0 COVERED. R2 claimed 18, which the R2 review corrected to 8. Revision 3 counts 13 under the strict rule. The PARTIAL items close in Phase 2 (2.3, 3.3), in Phase 3 (2.2), or by owner decision (1.3c, 1.4a).
