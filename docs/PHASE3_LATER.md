# Phase 3 and later: Deferred Scope

Status: **REVISION 3, deferred. Not scheduled.** Nothing here is built in Phase 1 or 2.
Requirements keep the R1 content where it is still valid, renumbered `P3-*`. Each item must be re-reviewed before it is scheduled.

## 1. Track B: public procurement (secondary audience)

Moved out of Phase 1 per review R1-49: secondary audience, no labelled data, and it doubled Phase 1 scope. The card model is never applied to procurement data.

Schema: `vendor_id, vendor_name, department, amount, location, transaction_date, estimated_cost, num_bidders`.

| ID | Pri | Requirement | Acceptance criteria |
|---|---|---|---|
| P3-MLB-1 | MUST | Features: amount, log amount, vendor/department robust z-score (median/MAD), vendor count in 7/30 days, days since vendor's last payment, overspend ratio `(amount − estimated_cost)/estimated_cost`, bidder count, round-number flag, weekend flag, vendor share of department spend. Computed in `vajra.features` (same rule as Phase 1: one implementation). | Unit test per feature. |
| P3-MLB-2 | MUST | Isolation Forest fitted on a reference dataset → anomaly score normalised to 0–1, stored with the model version (no per-batch refit, so scores do not depend on batch composition). | Same row scores identically alone and in a batch. |
| P3-MLB-3 | MUST | Procurement ruleset in the Phase 1 rule engine (P1-RULE-1), with GOV-7 change control: cost overrun > 50%; single bidder; split purchase (≥ 3 payments to one vendor within 7 days, each just under a configurable approval limit); amount > 4× vendor median; round amounts; weekend/holiday payment; new vendor with large first payment; duplicate payment (same vendor and amount within 3 days). | Positive and negative test per rule. |
| P3-MLB-4 | SHOULD | Benford first-digit test per vendor with ≥ 50 transactions (MAD, Nigrini thresholds); `GET /analytics/benford?vendor_id=`. | Observed vs expected returned with conformity verdict. |
| P3-MLB-5 | MUST | Risk fusion `final = w1·iforest + w2·rule_severity` with weights in versioned config; levels by fixed cut-offs. | Unit tested; weights change only via GOV-7. |
| P3-MLB-6 | SHOULD | Synthetic procurement generator with injected, labelled frauds for **testing only**. Its recall figure is reported as a self-test, not as evidence of real-world performance. | Generator deterministic with seed. |
| P3-AN-1 | SHOULD | Geo view with a `locations` reference table; vendor ↔ department network view. | AC written when scheduled (deferred item). |
| P3-ALERT-1 | MUST | `PROCUREMENT` queue enabled in P1-ALERT-2 routing. | Routing fixture. |

## 2. Other deferred items

| ID | Item | Trigger to schedule |
|---|---|---|
| P3-FS-1 | Redis implementation of `FeatureStore` | P1-FS-4 spike fails, or a confirmed bank SLO cannot be met on Postgres buckets. If the spike fails this moves into 1a. |
| P3-ING-1 | `StreamSource` interface and Kafka / Kinesis adapters | A bank integration requires streaming instead of `/events:batch`. |
| P3-DEC-1 | Durable decision spool (SHOULD): encrypted with a KeyProvider key, on a persistent volume, idempotent replay | Phase 1 `DB_UNAVAILABLE` (`persisted=false` + reconciliation log) proves insufficient for the bank. |
| P3-ENR-1 | Concrete enrichment providers (device fingerprint, IP/ASN reputation, behavioural biometrics, login events) and storage of returned fields as training features | A provider contract exists. Enables ATO detection and the disabled IP/merchant rule slots. |
| P3-XAI-1 | Async explanation path if not built under P1-XAI-3; transformer explanations (Integrated Gradients in logit space) | Measurement or a transformer champion requires it. |
| P3-MLA-1 | Transformer loss / hard-negative tuning | An honest LightGBM baseline exists and the challenger is within reach. |
| P3-MLA-2 | Track A Isolation Forest novelty signal | Bank data is available to measure incremental value. |
| P3-MLA-3 | Serving the transformer online (ONNX Runtime export, output parity atol 1e-5 on 10K rows, within the model budget) | The transformer wins on bank data. Until then it is challenger / batch only. |
| P3-REG-1 | Holiday / business-day calendars in deadline rules | Compliance supplies calendar data. |
| P3-GOV-1 | Policy register (policy reference, version, owning committee, approval date, next review) | The bank asks for it inside VajraAI rather than its GRC tool. |
| P3-SEC-1 | SSO / OIDC with the bank IdP | Pilot bank requires it. |
| P3-SEC-2 | Multi-tenancy | More than one bank on one deployment. |
| P3-DATA-1 | Credit-side data (EWS indicators, RFA, CRILC source data) | Credit-exposure data becomes available; only then do EWS rules and a real CRILC template make sense. |
| P3-GRAPH-1 | Money-flow graph for mule detection | Account-to-account transfer data becomes available. |
