# Phase 2: Frontend and Production Specification (revision 3)

Status: **REVISION 3, under architecture review**. Starts after Phase 1b is signed off by the checker.
Conventions as in `docs/00_OVERVIEW.md` §7. Stack: React 19, Vite, Tailwind, Recharts, TanStack Query, zod. Leaflet is not needed (geo map is Phase 3).

Every page calls only endpoints listed in `PHASE1_BACKEND.md` Appendix C (enforced by P1-NFR-6). Every page AC compares the UI with that API. Playwright runs every AC marked E2E.

Requirement counts: 35 MUST / 2 SHOULD.

---

## 1. Platform: `P2-APP`

| ID | Pri | Requirement | Acceptance criteria |
|---|---|---|---|
| P2-APP-1 | MUST | One API client (`src/api/client.js`): base URL from `VITE_API_URL`, `/api/v1` applied once, refresh handling, request-ID header, typed errors. | CI grep finds no direct `axios` / `fetch` to `/api` outside the client. |
| P2-APP-2 | MUST | Access token in memory only; refresh via the httpOnly same-site cookie; nothing auth-related in web storage. | E2E: storage holds no token after login; reload restores the session via refresh. |
| P2-APP-3 | MUST | Login with TOTP step and MFA enrolment (SEC-6 endpoints); idle warning at 13 min and forced logout at the server idle timeout. | E2E: idle past timeout → login screen; enrolment yields a working TOTP. |
| P2-APP-4 | MUST | Navigation and route guards built from `GET /me/permissions`, never hard-coded. The server still enforces. | E2E per role: menu equals the permissions response; direct URL to a forbidden page → 403 page. |
| P2-APP-5 | MUST | Global scope selector (Live decisions or a dataset). Every page shows scope and `as_of`; data older than 2× the rollup interval shows a staleness badge. | Component test with stale `as_of` shows the badge. |
| P2-APP-6 | MUST | Loading, empty and error states on every data view; root error boundary. | Component tests per state per page. |
| P2-APP-7 | MUST | Accessibility: keyboard navigable, WCAG AA contrast, table fallback for every chart. | axe in CI: no serious or critical violations. |
| P2-APP-8 | MUST (C) | Tokenised identifiers shown masked; exports and copy actions go through audited server endpoints only; no client-side CSV from page data. | E2E: export creates an audit row; CI grep finds no client CSV builder. |
| P2-APP-9 | MUST | Views of responses with `time_basis=relative` label hours and weekdays "relative (offset unknown)". | Component test. |

## 2. Pages: `P2-UI`

| ID | Pri | Page | Content | Acceptance criteria |
|---|---|---|---|---|
| P2-UI-1 | MUST | Overview | KPI tiles (AN-1) incl. decision mix and degraded rate by mode, risk distribution, decisions over time, top entities, SLA breaches, filings due. | Tile values equal `GET /analytics/overview` for the same scope (E2E). |
| P2-UI-2 | MUST | Alert queues | Queues by typology × priority, SLA countdown, claim / assign / escalate / dismiss with reason / promote. AML queue visible only to permitted users. ATO queue shows "no signal source until an enrichment provider is connected". | E2E: dismiss without reason blocked; countdown equals `due_at`; ANALYST_L1 sees no AML queue or count. |
| P2-UI-3 | MUST | Case detail | Timeline, linked alerts / decisions / entities, evidence with hashes, maker-checker panel (incl. FALSE_POSITIVE above threshold), due-process stepper with due dates, legal-hold and restricted badges. | E2E: maker sees no Approve button on own request and a forced call returns 403; stepper state equals the case API. |
| P2-UI-4 | MUST | Decision detail | Decision, score, risk level, versions, `degraded_reason` and `persisted`, internal and customer-safe reason codes, contribution waterfall, rule hits incl. UNKNOWN, step-up outcome, emergency-change flag. | Waterfall equals `GET /decisions/:id`; view creates a read-audit row (E2E). |
| P2-UI-5 | MUST | Entity profile | Profile (first/last seen, seen devices / email domains / regions, amount median), windows, history chart, linked alerts and cases. SHOULD: component graph when AN-13 is delivered. | Values equal AN-11; graph hidden when AN-13 absent. |
| P2-UI-6 | MUST | Analytics explorer | Score histogram, rule hits (active / shadow / UNKNOWN), and when delivered breakdowns, relative heatmap, amount distribution. | Chart data equals the API for the same filters. |
| P2-UI-7 | MUST | Model governance | Registry with lifecycle and transition actions (`shadow_basis` and `holdout_uses` shown), evaluation (curves with operating points, confusion per operating point, calibration, VDR, seen vs unseen), IEEE-full vs canonical-only gap, compare view, drift, governance tasks, production performance, model card. | ROC/PR points equal `/models/:id/evaluation`; self-approval blocked (E2E); governance task list equals `/governance-tasks`. |
| P2-UI-8 | MUST | Rules, policy, lists, emergency | YAML editor with schema validation and version diff for rules, policy (incl. degraded override tables) and lists; shadow and UNKNOWN hit results; every save creates a pending version. Emergency block and channel kill switch with expiry countdown. | E2E: edit → PENDING; second user approves → active within 30 s and used by the next decision. Emergency block applies immediately and shows its expiry. Invalid YAML is rejected before save. |
| P2-UI-9 | MUST (C) | Compliance | Report templates ("fields to be verified" banner until flagged), exports through DRAFT → CHECKED → EXPORTED → ACKNOWLEDGED, filings due / overdue, timeliness report, legal holds, retention status, [TBC] confirmations list. | E2E: two-user export lifecycle; downloaded hash equals stored hash; STR items invisible to INVESTIGATOR_L2. |
| P2-UI-10 | MUST | Approvals inbox | All items the user may check (config versions, case classifications, manual labels, exports, role and API-client changes, MFA resets, legal holds) with diff and reason. | List equals `GET /approvals?pending` for the user. |
| P2-UI-11 | MUST | Datasets and jobs | Import from object storage (admin); upload only when enabled; job list with polled progress; rejected-rows download; cancel. | E2E with a 10K sample: progress reaches 100 and the report downloads. No upload control when `ALLOW_BROWSER_UPLOAD=false`. |
| P2-UI-12 | MUST | Admin | Users and roles (grants need checker), MFA status and reset, API clients (scopes, quota, key rotation, revoke). PLATFORM_ADMIN sees no case or decision data. | E2E: revoked key fails within 60 s; PLATFORM_ADMIN navigation has no case pages. |
| P2-UI-13 | MUST (C) | Audit viewer | Search audit log; run chain verify and anchor comparison. | Result equals `GET /audit/verify`. |
| P2-UI-14 | SHOULD | Policy grid editor | Grid view over the 4-dimensional policy table as an alternative to YAML. | Grid edits produce the same pending version as the YAML editor. |

The R2 "decision sandbox" page is deleted (duplicated 1a replay tooling).

## 3. Production: `P2-OPS`

| ID | Pri | Requirement | Acceptance criteria |
|---|---|---|---|
| P2-OPS-1 | MUST | Images: client (nginx static), platform-api, decision-service, batch-worker. Non-root, pinned base digests, cosign-signed, CycloneDX SBOM attached, Trivy clean (HIGH/CRITICAL need an exception record). decision-service has no PyTorch. | CI verifies signatures, SBOM presence and scan result. |
| P2-OPS-2 | MUST | Sizing from `docs/SIZING.md` (P1-NFR-8): decision-service small (LightGBM in-process), batch-worker ≥ 4 GB when the transformer challenger runs, managed Postgres 16 with PITR and storage per the 90-day projection. | Deployment manifests: resource requests equal SIZING.md values (CI diff check). |
| P2-OPS-3 | MUST | Postgres streaming replica with documented failover; failover drill meets HA targets. | `docs/reports/FAILOVER_DRILL_<date>.md` shows measured RTO and RPO within targets. |
| P2-OPS-4 | MUST | Cloud KMS / secret-manager adapters for `KeyProvider`. Rotation drills in staging: JWT signing key, API-client keys, Ed25519 artifact key; tokenisation-key compromise drill (P1-PRIV-2 alias procedure). | Drill records show sessions, decisions, list hits and window counts unaffected. |
| P2-OPS-5 | MUST (C) | Audit anchors in a cloud bucket with object lock (compliance mode); retention ≥ audit retention [TBC]. | Delete attempt on an anchor fails. |
| P2-OPS-6 | MUST (C) | HTTPS everywhere (TLS 1.2+, HSTS), CSP without inline scripts, same-site SPA and API; at-rest encryption verified for Postgres volume and object storage. | Header scan clean; CSP reports no violations in E2E; deployment check script confirms encryption flags on volume and bucket. |
| P2-OPS-7 | MUST | Playwright E2E in CI: login with MFA → import sample → replay canonical decisions → alert in queue → promote → maker-checker classification → export DRAFT → CHECKED → EXPORTED → audit verify. | Green run on every PR to main. |
| P2-OPS-8 | MUST | Monitoring dashboards and alerts for every metric listed in P1-NFR-1, plus replica lag; uptime check on `/ready`; Sentry with PII scrubbing. | Staging alert test fires once per signal. |
| P2-OPS-9 | MUST (C) | Runbooks: incident response, DR / failover, key rotation and tokenisation-key compromise, breach response (notification timelines and recipients are [TBC] config verified by compliance), model rollback, config rollback, emergency changes. | Each runbook has a dated drill or tabletop record with findings and owner in `docs/reports/`. |
| P2-OPS-10 | MUST (C) | **Release pipeline gate** (CI/CD step, never a runtime start check): blocks a production release if any [TBC] value lacks a confirmation in `config_confirmations`, if a `COMPLIANCE_SIGNOFF_*.md` checklist item is unchecked, if the deployment region is outside the allowlist, or if P2-OPS-13 fails. Running services never refuse to start because of it. | Pipeline blocks a release with one unconfirmed value; restarting a running production service with confirmed config always succeeds. |
| P2-OPS-11 | SHOULD | OWASP ZAP baseline in CI against staging; external penetration test before first real-data use. | No HIGH findings; report filed. |
| P2-OPS-12 | MUST | README and DEPLOYMENT.md describe the real architecture and models, including the overview §2 data-limits table verbatim. | Doc check in CI: the limits table matches overview §2 exactly; grep finds no "autoencoder" claim. |
| P2-OPS-13 | MUST (C) | **Bank-data champion gate:** production needs a champion trained and evaluated on the onboarding bank's labelled history under a bank data contract (P1-ML-6), with `shadow_basis` valid for production (P1-GOV-1). An IEEE-trained model can never be the production champion. | Pipeline refuses a champion whose training data contract is IEEE-CIS or whose shadow basis is non-production. |
| P2-OPS-14 | MUST (C) | Break-glass DB access: named approver, time-boxed credential, pgaudit statement logging shipped off-host; every session produces an audit record. | Drill: a break-glass session appears in the off-host log and the audit trail. |

## 4. Definition of done

- Checker: every MUST PASS with evidence.
- Tester: no open HIGH or CRITICAL bugs from E2E and exploratory testing.
- Compliance: `docs/reports/COMPLIANCE_SIGNOFF_P2.md` signs every (C) item; every [TBC] value has a recorded confirmation (P2-OPS-10).
