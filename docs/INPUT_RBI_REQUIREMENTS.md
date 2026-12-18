# Owner-supplied requirements input (India / RBI focus)

Provided by the project owner on 2026-12-17. Treat as requirements input for the architecture.

## 1. Regulatory & Compliance Requirements (India / RBI Focus)

- Board-approved policies & oversight: Maintain formal fraud risk management and Early Warning Signal (EWS) / Red Flagged Account (RFA) policies with clear committee ownership.
- Reporting & escalation SLAs: Support timely filings (such as Fraud Monitoring Returns / FMR, Central Fraud Registry submissions, CRILC red-flag reporting, and law enforcement reporting) with logged detection timestamps and audit trails.
- Due process & accountability: For commercial banks under RBI's 2026 directions, frameworks also cover natural justice procedures (show cause notices, response windows, reasoned orders), penal/debarment controls, and independent audits on large-value exposures.
- AML/CFT & scheme rules: Align transaction monitoring with anti-money laundering controls (including suspicious transaction reporting without tipping off) and card-network dispute/chargeback obligations.

## 2. Technical & Architecture Requirements

- Low-latency real-time scoring + batch analytics: Combine streaming pipelines for inline authorization decisions with batch jobs for historical profiling and graph/network analysis.
- Hybrid detection logic: Pair deterministic rules (velocity limits, geo/IP mismatches, merchant risk thresholds) with supervised and unsupervised ML models (e.g., gradient boosting, anomaly detection, graph models) to catch both known and evolving patterns.
- High availability & resilience: Design for horizontal scaling, graceful failover, and low-latency feature lookups (caching, microservices) so fraud checks don't stall payments.
- Explainability & model governance: Capture feature-level reasons for blocks/alerts (for analysts, disputes, and audits), track precision/recall/false-positive rates, and retrain against drift.

## 3. Data, Identity & Prevention Controls

- Rich telemetry & enrichment: Aggregate transaction attributes, device fingerprints, IP/ASN reputation, behavioral biometrics, and account/relationship history.
- Step-up authentication: Trigger 2FA, biometrics, or out-of-band confirmation on high-risk anomalies rather than relying on static passwords.
- Privacy & security: Enforce encryption in transit/at rest, strict access controls, and data-minimization rules aligned with applicable privacy laws.

## 4. Case Management & Feedback Loops

- Triage & SLAs: Route alerts into structured queues with clear priority tiers for account takeover, payment fraud, mule networks, and insider activity.
- Closed-loop labeling: Feed confirmed fraud, false positives, and chargeback outcomes back into rules, allow/block lists, and training sets.

Owner-cited references: RBI Commercial Banks – Fraud Risk Management Directions, 2026; RBI Urban Co-operative Banks – Fraud Risk Management Directions, 2026; Razorpay's guide to fraud detection in financial transactions.

## Feasibility notes from initial assessment (Claude, 2026-12-17)

- Available data: IEEE-CIS card transactions (590,540 labelled + 506,691 unlabelled; anonymised device fields only, no IP, no biometrics, no chargebacks, no account-to-account transfers) and small procurement samples.
- Regulator filings (FMR, CFR, CRILC, FIU-IND STR) can only be generated as report exports; submission requires regulated-entity credentials.
- Inline authorisation and step-up auth can be provided as a decision API (ALLOW / STEP_UP / REVIEW / BLOCK); the platform does not control a live payment switch or customer login.
- Device/IP/behavioural enrichment requires third-party feeds: design pluggable enrichment interfaces, mark as integration points.
- Primary audience assumed: banks / payment fraud (fits IEEE data). Procurement remains a secondary track.
