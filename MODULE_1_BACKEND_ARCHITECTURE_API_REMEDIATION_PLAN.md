# Module 1 — Backend Architecture & APIs
## Phase 1 Remediation Plan (Proposal Only — Not Executed)

**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`
**Baseline checkpoint:** `491dbfb783f9af402bf4921ffd03b9a41dd0696d` (branch `feat/medicare-voice-intelligence-integration`)
**Companion audit:** `MODULE_1_BACKEND_ARCHITECTURE_API_AUDIT.md`
**Status (2026-12-19):** Executed for WP-A1/A2, WP-B1–B4/B6, WP-C1–C4/C6/C7 (partial, see below), WP-D1/D2/D3 (except approved deletions) — see §7 Remediation Execution Status and `MODULE_1_FINAL_REMEDIATION_REPORT.md`. The baseline text below is preserved as the original proposal.

---

## 1. Purpose and Constraints

This plan converts the Phase 1 audit findings (2 Critical, 6 High, 10 Medium, 8 Low; estimated completion ~78%) into an ordered, testable remediation sequence that reaches the 100% definition in `MODULE_1_BACKEND_ARCHITECTURE_API_ACCEPTANCE_CRITERIA.md`.

Hard constraints for every remediation step:

1. No weakening of RBAC, tenant isolation, patient self-scope, or fail-closed production auth.
2. No paid dependencies; prefer existing libraries (Node built-ins, `jose`, `pg`, existing test runner).
3. No duplicate implementations — fix the canonical path, do not add parallel endpoints/clients.
4. Preserve checkpoint `491dbfb783f9af402bf4921ffd03b9a41dd0696d`; no reset, rebase, force-push, or history rewrite.
5. Tests are never altered to force a pass; skipped tests remain visible until a disposable PostgreSQL is provisioned.
6. Never touch the live `medicare_pro` database; all DB verification uses in-memory PGlite or a disposable PostgreSQL via `TEST_DATABASE_URL`.
7. Each work package lands with tests, docs, and verification evidence before the next dependent package starts.

---

## 2. Finding Reference (from Audit §5)

| ID | Severity | Short title | Primary files |
|---|---|---|---|
| C1 | Critical | Clinical Assistant payload field mismatch (`query` vs `question`) | `src/api/clinicalAssistant.js`; `backend/src/middleware/validateWorkflow.js`; `backend/src/controllers/clinicalAssistant.controller.js`; `src/components/...` callers |
| C2 | Critical | Billing frontend calls non-existent `/api/billing/invoices` & `/api/billing/summary` | `src/api/billingApi.js`; `src/hooks/useBilling.js`; `src/modules/billing/*`; `backend/src/routes/billing.routes.js` |
| H1 | High | Analytics dashboard lacks tenant + patient scoping | `backend/src/controllers/analytics.controller.js`; `backend/src/routes/analytics.routes.js` |
| H2 | High | Missing tenant/patient ownership checks across prescriptions-integration, pharmacy dispense, lab reports, approvals, versioning, clinical-assistant history, scanner QR, MedGemma OCR | See Audit §4 / §5.2; controllers & services listed below |
| H3 | High | Patient role can list/read/export other same-tenant patients and their reports/timeline | `backend/src/controllers/patients.controller.js`; `backend/src/controllers/labReports.controller.js`; `backend/src/config/roles.js` |
| H4 | High | MVI client contract mismatch (`patientId` filter ignored; error envelope parsing) | `medicare-voice-intelligence/mvi/medicare_client.py`; `backend/src/controllers/prescriptions.controller.js`; `backend/src/middleware/errorHandler.js` |
| H5 | High | Dead/duplicate legacy backend stack (queue + Firebase auth) and stale duplicate directories | `backend/routes/queue.js`; `backend/controllers/queueController.js`; `backend/services/queueService.js`; `backend/middleware/authMiddleware.js`; `backend/config/firebaseAdmin.js`; `voice-intelligence/`; `part1/`–`part3c/`; `backend/schema_enterprise.sql` |
| H6 | High | `docs/API.md` incomplete/inaccurate (~40 endpoint instances missing; wrong error envelope; no permission/tenant matrix) | `docs/API.md`; `README.md` |
| M1 | Medium | Repository layer bypassed (55 direct `pool.query` in controllers/services) | controllers listed in Audit §3.7 |
| M2 | Medium | Duplicate route mounts `/api/invoices`+`/api/billing`, `/api/auth`+`/api/rbac`; rate-limit placement | `backend/src/server.js` |
| M3 | Medium | Validation gaps/inconsistencies (silent coercion, unvalidated params/bodies) | `validate.js`, `validateWorkflow.js`, controllers |
| M4 | Medium | Schema-set drift PGlite (7 files) vs `migrate.js` (10 files) | `backend/src/config/db.js`; `backend/src/db/migrate.js` |
| M5 | Medium | Synchronous OCR/AI in HTTP path; no worker/background job | `prescriptions.controller.js`, `prescriptionUploads.controller.js` |
| M6 | Medium | Timeout 504 without cancelling handler; possible double-response/write-after-timeout | `backend/src/middleware/requestContext.js` |
| M7 | Medium | Frontend API client inconsistency (`/api/v1` default, localStorage token, multipart header, catalogue envelope) | `src/services/api.js`; `src/api/prescriptions.js`; `src/api/pharmacyOcr.js` |
| M8 | Medium | `GET /api/appointments/:id` returns array instead of object | `backend/src/controllers/appointments.controller.js` |
| M9 | Medium | Approval queue filters by `req.roles[0]`; no pagination metadata | `backend/src/controllers/approval.controller.js`; `backend/src/services/approval.service.js` |
| M10 | Medium | 5 live-PostgreSQL tests skipped by default; prod PG behaviors partially verified | `backend/tests/*`; `backend/tests/helpers/testEnv.js` |
| L1–L8 | Low | server import side effects; 23505→400; morgan/no requestId; health always 200; audit action naming; duplicate schema file; stray root artifacts; `.env.example` gaps | Audit §5.4 |

---

## 3. Ordered Remediation Plan

Ordering principle: **stop data/contract breakage first (Critical → High isolation → integration → documentation), then structural quality (Medium), then hygiene (Low).** Each work package (WP) lists: scope, files, implementation steps, test additions, acceptance gate, dependencies, and estimated effort.

> Effort is an estimate for planning only (person-days, single engineer familiar with the repo): total ≈ **14–19 person-days** excluding external environment provisioning (Keycloak realm, disposable PostgreSQL). Order may be parallelized where dependencies permit, but gates are sequential.

### Phase A — Critical contract breaks (Days 1–2)

#### WP-A1 — Fix Clinical Assistant request contract (C1)
- **Files:** `src/api/clinicalAssistant.js`, callers under `src/` (grep `askClinicalAssistant|clinical-assistant/query`), `backend/src/middleware/validateWorkflow.js`, `backend/src/controllers/clinicalAssistant.controller.js`, add `backend/tests/clinicalAssistant.contract.test.js` (or extend `securityAndIntegration.test.js`).
- **Steps:**
  1. Confirm every caller of `POST /api/clinical-assistant/query` and choose the canonical field name. Recommended: backend stays `question` (matches existing validators/tests/docs) and frontend `src/api/clinicalAssistant.js` sends `{ question: query, ... }`.
  2. Remove dead/alias handling if any; do not add a second accepted alias unless a third-party consumer is confirmed.
  3. Update any frontend form/demo fixtures referencing `query` for this endpoint.
- **Tests:** Backend HTTP test sending the exact frontend payload succeeds (201); missing `question` returns 400; frontend unit/contract test asserts the outgoing body key.
- **Acceptance gate:** A test that imports the frontend payload shape (or asserts the literal body) passes against the backend route; no 400 for the shipped client.
- **Est:** 0.5 day.

#### WP-A2 — Fix Billing frontend API contract (C2)
- **Files:** `src/api/billingApi.js`, `src/hooks/useBilling.js` and any `src/modules/billing/*` consumers, optionally a contract test file under `backend/tests/` or frontend test setup; backend `billing.routes.js`/`billing.controller.js`.
- **Steps:**
  1. Determine the intended billing UI operations from `src/modules/billing` (list invoices, summary, create invoice, fetch detail, update status). Compare with the live backend surface (`GET/PATCH /api/billing/:invoiceId`, `/api/billing/:invoiceId/status` aliases).
  2. Decide and record one canonical contract:
     - Either implement missing backend endpoints (`GET /api/billing/invoices` list, `GET /api/billing/summary`, `POST /api/billing/invoices`) in a service/repository following existing tenant/patient scoping and audit rules, **or** rewrite `src/api/billingApi.js` to use existing endpoints and capabilities already supported.
     - Given the UI calls exist and likely represent real product needs, recommended: add list/summary/create endpoints through `billing.service.js` + `billing.repository.js` + validators, with tenant filtering and patient-role self-scope, and register them **before** `/:invoiceId` in the router to avoid route shadowing.
  3. Replace raw `fetch` in `billingApi.js` with `src/api/client.js` so auth token propagation and error envelope handling are consistent.
  4. Document exact request/response shapes.
- **Tests:** Backend tests for new endpoints (happy path, tenant isolation, patient self-scope, validation, 403 for missing permission); contract test asserting each `billingApi.js` URL+method exists in the Express route table and responses match.
- **Acceptance gate:** Every URL used by `src/api/billingApi.js` returns a non-404/non-400(UUID) response with correct auth and matches documented shape.
- **Est:** 1–1.5 days.

---

### Phase B — High-severity tenant/patient isolation (Days 3–7)

#### WP-B1 — Analytics tenant + patient scoping (H1)
- **Files:** `backend/src/controllers/analytics.controller.js`, `backend/src/routes/analytics.routes.js`, add repository (`backend/src/repositories/analytics.repository.js`) or service.
- **Steps:**
  1. Apply `resolveTenantListContext(req)` to all five aggregate queries (`prescriptions`, `ai_analyses`, `medicines`/analysis children, high-risk analyses) using `hospital_id` join/filter; decide behavior for legacy NULL-tenant rows consistent with other modules (strict mode vs non-strict in `tenantGuard.service.js`).
  2. For patient-scoped callers (`isPatientScopedCaller` equivalent), restrict to the caller's verified `patientId` or deny; confirm permission `PATIENT_READ` is appropriate for dashboard or require an aggregate/report permission if one exists. Do not weaken existing permissions.
  3. Move SQL into repository/service; wrap params safely.
- **Tests:** Two tenants with overlapping data — each tenant sees only its counts; patient-role sees only own or 403; platform admin behavior explicitly tested; legacy NULL rows behavior tested.
- **Acceptance gate:** Negative test proves no cross-tenant counts/names leak; existing `analyticsOptimization` test updated only for new params if required (not weakened).
- **Est:** 1 day.

#### WP-B2 — Add missing tenant/ownership guards on sensitive endpoints (H2)
Break into small sub-packages, each reusing `assertTenantOwnership`, `assertPatientTenantAccess`, `resolveTenantListContext`, `assertPrescriptionAccess` (no new guard framework):

1. **B2.1 Prescription integration routes** (`link-patient`, `dispense`, `generateInvoice`): validate prescription tenant membership and, for `link-patient`, target patient tenant/existence; for `dispense`, verify prescription exists in tenant and status allows dispense; for `invoice`, verify prescription tenant before generating. Add negative tests (cross-tenant prescription id, cross-tenant patient id, missing patient). *0.75 day.*
2. **B2.2 Pharmacy dispensation update** (`PATCH /api/pharmacy/dispensations/:dispensationId`): load dispensation→prescription→tenant and enforce; add body validator (`validateDispensationUpdate`). *0.5 day.*
3. **B2.3 Lab reports** (`POST /api/lab-reports`, `GET /api/lab-reports/:id`): verify `patientId`/`prescriptionId` tenant membership on create; enforce patient self-scope on get. *0.5 day.*
4. **B2.4 Approvals & Versioning** (`/api/approvals/*`, `/api/versions/*`): add tenant column/filter participation (inspect existing schema: if tables lack `hospital_id`, either add migration with backfill from entity or derive tenant from target entity and enforce); ensure list, detail, decide, escalate, history, diff, restore all enforce tenant and owner/privileged checks in **all auth modes**, not only `keycloak`. *1.25 days.*
5. **B2.5 Clinical Assistant history** (`sessions/:sessionId`, `prescriptions/:id`): enforce owner-or-privileged in all auth modes and tenant membership for both session and prescription history. *0.5 day.*
6. **B2.6 Scanner QR** (`qr/lookup`, `qr/patients/:patientId`, `qr/prescriptions/:id`): enforce tenant on generate; on lookup resolve entity then enforce tenant/patient scope before returning; record denied scans as audit/scan events if appropriate. *0.75 day.*
7. **B2.7 MedGemma OCR & context IDs** (`analyze-ocr/:uploadId`, context patient/prescription IDs in `query`/`analyze-document`): enforce tenant ownership for uploads and any referenced patient/prescription IDs. *0.5 day.*
- **Implementation note:** If a shared helper is missing for “prescription in tenant” or “dispensation tenant”, extend `tenantGuard.service.js` once and reuse; do not copy-paste guard logic into each controller.
- **Tests:** For every endpoint, positive in-tenant + negative cross-tenant (403/404, not 200 and not 500) + missing-entity behavior; ensure no PHI details leak in error messages.
- **Acceptance gate:** Isolation test matrix covers every row; manual code review confirms no guard conditioned solely on `req.authMode === 'keycloak'`.
- **Est:** 4.75 days total.

#### WP-B3 — Patient self-scope for patient-facing endpoints (H3)
- **Files:** `backend/src/controllers/patients.controller.js`, `backend/src/controllers/labReports.controller.js`, `backend/src/services/patients.service.js`, `backend/src/services/labReports.service.js`, `backend/src/config/roles.js` (read-only unless permission redesign approved), relevant tests.
- **Steps:**
  1. Define a single `isPatientScopedCaller(req)` + `requireVerifiedPatientId(req)` helper (move duplicate copies from `prescriptions.controller.js` into shared tenantGuard/patientScope module).
  2. For `GET /api/patients`, `GET /api/patients/export`, `GET /api/patients/:id`, `GET /api/patients/:patientId/lab-reports`, `GET /api/patients/:patientId/timeline`, `GET /api/lab-reports/:id`: if caller is patient-scoped, restrict to own `patientId` (list/export return only own record; detail/subroutes 403 or 404 for other patient IDs); staff/admin behavior unchanged.
  3. Verify frontend patient portal expectations (what patients are supposed to see) before choosing 403 vs filtered list; prefer filtered list for list/export and 403 `CROSS_PATIENT_ACCESS` (or existing code) for direct ID access, consistent with existing `patientIdorClosure` patterns.
  4. Do not change `roles.js` permission assignments unless product owner approves; the fix is scoping, not removing `PATIENT_READ`.
- **Tests:** Patient-role user sees only own data for all six endpoints; staff sees tenant data; cross-tenant still 403; DB-level checks remain.
- **Acceptance gate:** Full patient-role test matrix passes.
- **Est:** 1 day.

#### WP-B4 — Fix MVI ↔ backend contract (H4)
- **Files:** `backend/src/controllers/prescriptions.controller.js`, `medicare-voice-intelligence/mvi/medicare_client.py`, `medicare-voice-intelligence/tests/*` (add tests; do not alter existing assertions to hide failures), optionally `docs/API.md`.
- **Steps:**
  1. Implement `patientId` query filtering on `GET /api/prescriptions` with tenant/self-scope rules: staff with matching tenant may filter by patient; patient-scoped callers remain restricted to own verified id; invalid UUID → 400. (Aligns with MVI query param.)
  2. Fix MVI `_request` error extraction to handle `{ success:false, error:{ code, message, details } }` and retain structured fields; keep backward compatibility with string `error`/`message` if any local endpoint still returns it.
  3. Run MVI pytest suite in the environment; record result (baseline not yet run in this audit).
- **Tests:** Backend tests for `patientId` filter (valid, cross-tenant patient → empty/403 per policy, patient-role ignoring/using own id, invalid UUID 400); MVI unit tests for error envelope parsing; integration test with mocked httpx transport asserting path/params and parsed error.
- **Acceptance gate:** MVI pytest green (or documented environment-only failures with evidence) and backend filter tests pass.
- **Est:** 1 day.

#### WP-B5 — Quarantine/remove dead legacy backend stack (H5)
- **Files:** `backend/routes/queue.js`, `backend/controllers/queueController.js`, `backend/services/queueService.js`, `backend/middleware/authMiddleware.js`, `backend/config/firebaseAdmin.js`, `backend/tests/queueHttp.test.js`, `backend/tests/queueWorkflow.test.js`; possible stale dirs `voice-intelligence/`, `part1/`–`part3c/`, `backend/schema_enterprise.sql`; `docs/ARCHITECTURE_CONSOLIDATION.md`.
- **Decision required from user before removal** (since deletion is destructive to user files):
  - Option 1 (recommended): delete the dead queue/Firebase files and their misleading tests; remove/ignore duplicate directories per existing `ARCHITECTURE_CONSOLIDATION.md` deprecation; delete duplicate `backend/schema_enterprise.sql`.
  - Option 2: if legacy queue is still planned, mount it properly with declared dependencies and OIDC auth — this is a feature decision, not a bug fix; would be out of Module 1 audit scope unless approved.
- **Steps (Option 1):** verify with repo-wide reference scan that files are unreferenced; remove files/dirs with explicit user approval; update docs; re-run backend tests and confirm count change is explained (queue tests removed).
- **Acceptance gate:** No unmounted route/controller/service/auth files remain in `backend/`; no test exercises unreachable endpoints; test count delta documented.
- **Est:** 0.5 day (pending user approval on deletions).

#### WP-B6 — Rebuild API documentation (H6)
- **Files:** `docs/API.md`, `README.md`, `.env.example`, optionally generate machine-readable route inventory (`docs/api-inventory` or script).
- **Steps:**
  1. After WPs A/B settle endpoints, document all **108 `/api` instances + `GET /`** (or consolidated final set): method, path, auth, required permission/role, tenant/ownership rules, request schema/params, response envelope, status codes, pagination.
  2. Document canonical vs alias mounts, or remove aliases (see WP-C2) and reflect outcome.
  3. Correct error envelope (`{ success:false, error:{ code,message,details?,requestId? } }`), health probes, prescription-uploads namespace, geo, MedGemma, appointments, doctors, notifications, auth logout, exports/documents.
  4. Update `README.md` architecture statement to match actual layering and note legacy removals; sync `.env.example` with all `env.js`/`authEnv.js` variables without secret values.
  5. Add a repeatable check (script or test) comparing Express route table to documented endpoints (either generated docs or a markdown table parse) to prevent drift.
- **Acceptance gate:** Doc-vs-route diff = 0 missing / 0 extra; sample requests verified against test server.
- **Est:** 1–1.5 days.

---

### Phase C — Medium-severity structural quality (Days 8–13)

#### WP-C1 — Repository layer consolidation / enforcement decision (M1)
- **Files:** `prescriptions.controller.js`, `aiAnalysis.controller.js`, `analytics.controller.js`, `search.controller.js`, `appointments.service.js`, `audit.service.js`, `billing.service.js`, `tenantGuard.service.js`, `tokenRevocation.service.js`; new/extended repositories as needed.
- **Steps:**
  1. For each of the 55 direct `pool.query` sites, move persistence into existing/new repository per module (e.g., `prescriptions.repository.js`, `aiAnalysis.repository.js`, `analytics.repository.js`, `search.repository.js`, `appointments.repository.js`).
  2. For cross-cutting infrastructure (`audit.service.js`, `tenantGuard.service.js`, `tokenRevocation.service.js`), either create repositories or explicitly document them as approved infrastructure exceptions in README/architecture doc.
  3. Do not change SQL semantics; tests must stay green.
- **Acceptance gate:** Static check (lint rule or test scanning `controllers/` and `services/` for `pool.query`) fails on new violations outside an explicit allowlist.
- **Est:** 2–3 days (incremental per module; can be split).

#### WP-C2 — Route alias & rate-limit normalization (M2)
- **Files:** `backend/src/server.js`, `billing.routes.js`, `rbac.routes.js`, frontend/MVI/docs references.
- **Steps:**
  1. Determine canonical prefix for billing (`/api/billing` vs `/api/invoices`) and RBAC (`/api/rbac` vs `/api/auth`); keep aliases only if justified, and document both.
  2. If keeping both, ensure auth limiter covers `/api/rbac/dev-token` too or move dev-token to a dedicated router/mount so limiter placement is intentional; ensure dev-token stays disabled in production.
  3. Add test asserting mounted route table and limiter behavior.
- **Acceptance gate:** Aliases explicitly decided and documented; no route shadowing; tests cover both prefixes if retained.
- **Est:** 0.5 day.

#### WP-C3 — Validation consistency (M3)
- **Files:** `validate.js`, `validateWorkflow.js`, `search.controller.js`, `billing`/`approval`/`versioning`/`biometric`/`rbac` routes/controllers.
- **Steps:**
  1. Add allowlists/enums: `entityType` (known versioned entity types), `versionNumber` positive integer, `roleName` allowlist, `credentialId` UUID, `types` (timeline) allowlist, `riskLevel` enum, strict ISO date parsing, `from`/`to` integer version validation.
  2. Add body validators: dispensation update, approval escalate (reason optional bounded string), invoice status requires at least one field.
  3. Decide pagination policy: either reject invalid values with 400 or document clamping; align tests.
  4. Keep validation errors in standard envelope with `details`.
- **Acceptance gate:** Table-driven validator tests per endpoint; no silently ignored invalid query params.
- **Est:** 1–1.5 days.

#### WP-C4 — Schema-set reconciliation (M4)
- **Files:** `backend/src/config/db.js`, `backend/src/db/migrate.js`, migration files.
- **Steps:**
  1. Make embedded PGlite apply the same ordered schema/migration set as `migrate.js` (share a single exported constant), including reschedule idempotency and perf-index migrations.
  2. Verify idempotency and checksums ledger behavior on both paths; run full suite against PGlite and, when available, disposable PostgreSQL.
- **Acceptance gate:** PGlite schema/index parity test/inspection; migration tests pass on both engines.
- **Est:** 0.5–1 day.

#### WP-C5 — Timeout, background processing, reliability (M5, M6)
- **Files:** `requestContext.js`, `prescriptions.controller.js`, `prescriptionUploads.controller.js`, related services.
- **Steps:**
  1. At minimum (M6): ensure timed-out requests cannot send a second response (`res.headersSent` guard) and abort/ignore further work; document limitation if full cancellation of DB/OCR is out of scope.
  2. For M5: decide architecture — recommended near-term: keep synchronous path but document operational limits and ensure timeouts/queueing are sane; if true async OCR is in Module 1 scope, design job queue with existing DB (e.g., `ocr_jobs` table + worker) — requires user approval and is a larger change. At minimum record accepted-risk decision in remediation status.
- **Acceptance gate:** Timeout double-response regression test; explicit recorded decision for OCR execution model.
- **Est:** 0.5 day for M6; 2–4 days if implementing worker (separate approval).

#### WP-C6 — Frontend/MVI client consistency & misc contract fixes (M7, M8, M9)
- **M7:** audit `src/services/api.js` consumers; either remove unused legacy default `/api/v1` or align with `/api`; move token retrieval to in-memory `client.js` mechanism (or document intentional exception); remove manual multipart Content-Type in `src/api/prescriptions.js`; fix `pharmacyOcr.js` catalogue envelope handling. Add tests where frontend test tooling exists.
- **M8:** `GET /api/appointments/:id` return single object (breaking change — check frontend/MVI consumers and update them together; document). If breaking contract is risky, return single object and update consumers in same WP.
- **M9:** approval queue filter should match any of `req.roles` (SQL `required_role = ANY(...)`), include pagination metadata consistent with other lists.
- **Acceptance gate:** Contract tests frontend/MVI; appointments response updated with consumers; approval multi-role test.
- **Est:** 1–1.5 days.

#### WP-C7 — Test coverage closure & disposable PostgreSQL verification (M10)
- **Files:** `backend/tests/*` (new tests), test env docs/scripts for `TEST_DATABASE_URL`.
- **Steps:**
  1. Add automated tests for every previously untested endpoint listed in Audit §6.4: positive, authn/authz failure, validation failure, cross-tenant/cross-patient denial, error path.
  2. Provision disposable PostgreSQL (never `medicare_pro`; test guard already enforces) and run the 5 skipped live tests; record command/result.
  3. Add frontend payload contract tests (C1/C2) and MVI pytest baseline.
  4. Consider coverage reporting (built-in `node --test --experimental-test-coverage`) to quantify gap; no paid tooling required.
- **Acceptance gate:** 0 failures; 0 unexplained skips; every endpoint in inventory maps to ≥1 automated test; disposable PG run evidence.
- **Est:** 2–3 days.

---

### Phase D — Low-severity hardening & hygiene (Days 14–15)

| WP | Findings | Steps | Est |
|---|---|---|---|
| WP-D1 | L1 | Split `backend/src/app.js` (app export) from `backend/src/server.js` (listen + signals); update scripts/tests; prevents import side effects. | 0.5 d |
| WP-D2 | L2, L3, L4 | Map PG `23505`→409, `23503`→400/409 as documented; include requestId in access logs or unify morgan with logger; document `/api/health` 200 semantics (or 503 optional? keep readiness separate, document clearly). | 0.5 d |
| WP-D3 | L5, L6, L7, L8 | Fix delete audit action to `PATIENT_DELETED` (or documented action) while preserving existing audit history compatibility; remove duplicate schema file after WP-B5; clean unrelated stray root artifacts **only with user approval**; complete `.env.example` (all non-secret vars, clearly empty placeholders). | 0.5 d |

---

## 4. Milestones and Gates

| Milestone | Includes | Exit gate | Cumulative est. |
|---|---|---|---|
| M1 — Critical contracts green | WP-A1, WP-A2 | Frontend clinical assistant & billing flows pass contract tests; backend suite green | ~2 d |
| M2 — Tenant/patient isolation closed | WP-B1, WP-B2, WP-B3 | Cross-tenant/cross-patient negative matrix passes for all scoped endpoints; 0 High isolation findings | ~9 d |
| M3 — Integration & docs aligned | WP-B4, WP-B5, WP-B6 | MVI pytest + error parsing + patientId filter verified; dead stack decision implemented; docs-vs-routes diff zero | ~11.5 d |
| M4 — Structural quality | WP-C1 → WP-C7 | Repository policy enforced/allowlisted; validation matrix; PGlite parity; tests for every endpoint incl. disposable PG run | ~19 d |
| M5 — Low hardening & final audit | WP-D1 → WP-D3 + re-audit | All acceptance criteria in `MODULE_1_BACKEND_ARCHITECTURE_API_ACCEPTANCE_CRITERIA.md` evidenced; new audit report | ~21 d |

*(Estimates are planning ranges; scope decisions from the user — especially WP-A2 endpoint additions, WP-B5 deletions, WP-C5 async worker, WP-C6 M8 breaking change — can shift effort. Documentation WP-B6 may run in parallel only after endpoint set freezes.)*

---

## 5. Verification Commands (for each WP)

Run from `E:\MediCare-Pro\smart-healthcare-dashboard`:

1. Backend tests: `cd backend; npm test` — expect exit 0, 0 failures, skipped count explained.
2. Disposable PostgreSQL tests (when provisioned): set `TEST_DATABASE_URL` to a disposable non-`medicare_pro` database; run the skipped live tests; record output.
3. Lint: `npm run lint` — expect 0 errors.
4. Build: `npm run build` — expect exit 0.
5. MVI tests: run the project's pytest command inside `medicare-voice-intelligence/` (record exact invocation and result).
6. Git checks: `git status --porcelain`, `git rev-parse HEAD`, `git merge-base --is-ancestor 491dbfb783f9af402bf4921ffd03b9a41dd0696d HEAD`.
7. Contract checks: route-table/doc diff test, frontend payload tests, MVI client parse tests.

---

## 6. Explicit Risks & Required User Decisions

1. **WP-A2:** Decide whether to add billing list/summary/create endpoints or remove/redirect UI features. Adding endpoints must preserve tenant/patient scoping and RBAC and stay within existing billing permission names.
2. **WP-B2.4:** Approvals/versioning schema may lack `hospital_id`; if migration is needed, it must include backfill/derivation rules and be tested on disposable PostgreSQL. No live DB changes.
3. **WP-B5/D3:** File/directory deletions (`queue` legacy stack, duplicate dirs, stray artifacts) require explicit user approval; otherwise quarantine/document only.
4. **WP-C5:** True asynchronous OCR/AI job execution is an architecture scope decision; if accepted as risk, record exception with rationale.
5. **WP-C6 (M8):** Changing `GET /api/appointments/:id` response shape is a potential breaking API change; confirm consumer list (frontend + MVI) before implementing.
6. **External provisioning:** Keycloak live realm verification and disposable PostgreSQL are environment dependencies; without them, those acceptance items remain exceptions, preventing unqualified 100%.

---

## 7. Status

### 7.1 Baseline status (2026-12-18, preserved)

- **No remediation executed.** This plan was a proposal awaiting explicit approval.
- Recommended first approval slice: **WP-A1 + WP-A2 + WP-B1** (fastest risk reduction), then WP-B2/B3/B4.

### 7.2 Remediation execution status (2026-12-19)

| Work package | Status | Notes |
|---|---|---|
| WP-A1 (C1) | **Complete** | Canonical `question`; frontend sends `question`; legacy `query` rejected 400; tests pass. |
| WP-A2 (C2) | **Complete** | Billing list/summary/create endpoints added before `/:invoiceId`; shared `apiClient`; tenant/patient/RBAC/validation tests pass. |
| WP-B1 (H1) | **Complete** | Analytics repository/controller with tenant + patient self-scope; negative tests pass. |
| WP-B2 (H2) | **Complete** | Tenant/ownership guards across all listed modules; nullable `hospital_id` added via migration; tests pass. |
| WP-B3 (H3) | **Complete** | Patient self-scope enforced across patients, exports, lab reports, timeline/invoices. |
| WP-B4 (H4) | **Complete** | `patientId` filter + tenant/patient isolation; MVI structured error parsing; tests pass. |
| WP-B5 (H5) | **Awaiting user approval** | Legacy queue/Firebase stack and deprecated directories retained and documented as deprecated; no destructive deletion without approval. |
| WP-B6 (H6) | **Complete** | `docs/API.md` rebuilt with full inventory and contracts; README/ARCHITECTURE_CONSOLIDATION updated. |
| WP-C1/C2 (M1, M2) | **Complete** | SQL moved to repositories; shared transaction helper; static policy guard; both alias mounts + auth limiter documented/tested. |
| WP-C3 (M3) | **Complete** | Validators extended; table-driven validator matrix test added. |
| WP-C4 (M4) | **Complete** | Shared `schemaFiles.js`; PGlite/PostgreSQL schema parity verified (392 columns / 129 indexes / 367 constraints). |
| WP-C5 (M5, M6) | **M6 complete; M5 recorded limitation** | Timeout double-response fixed + regression test; synchronous OCR/AI retained as documented limitation (no worker without architecture approval). |
| WP-C6 (M7, M8, M9) | **Complete** | Frontend API consistency + contract tests; appointment GET returns single object with test; approval queue multi-role + pagination test. |
| WP-C7 (M10) | **Partial — PaddleOCR environment blocker** | Backend 264 tests / 259 pass / 5 skipped / 0 fail; disposable PostgreSQL verified real-PG appointment + hardening branches and transaction rollback; 4 PaddleOCR live tests remain skipped because no PaddleOCR service implementation/startup command exists in repo, `paddleocr` is not installed, port 8001 is closed, and `PADDLEOCR_API_TOKEN` is empty; MVI `.venv` created and full suite **167/167 passed**. |
| WP-D1/D2 (L1–L4) | **Complete** | app/server split; 23505→409 / 23503→400; structured requestId logging; `/api/health` semantics documented. |
| WP-D3 (L5–L8) | **L5, L8 complete; L6/L7 awaiting approval** | Delete audit action `PATIENT_DELETED`; `.env.example` completed. Duplicate schema file and stray artifacts not deleted without approval. |

Verification snapshot (2026-12-19 final): backend 264 tests (259 pass, 0 fail, 5 skipped); root tests 122/122; lint 0 errors/0 warnings; build exit 0; disposable PostgreSQL targeted run 18 pass / 0 fail / 4 skipped (PaddleOCR), transaction rollback verified; PGlite↔PostgreSQL schema parity OK (392 columns / 129 indexes / 367 constraints); MVI full pytest 167/167; targeted MVI API/auth/patient isolation 34/34; checkpoint preserved. Cleanup approval request: `MODULE_1_CLEANUP_APPROVAL_REQUEST.md`; architecture exception review: `MODULE_1_ARCHITECTURE_EXCEPTIONS.md`. Formal acceptance gate NOT PASSED (strict criteria score 80%: 6 fully met, 4 partial; estimated remediation completion ~94%, not unqualified 100%). Full detail in `MODULE_1_FINAL_REMEDIATION_REPORT.md`.
