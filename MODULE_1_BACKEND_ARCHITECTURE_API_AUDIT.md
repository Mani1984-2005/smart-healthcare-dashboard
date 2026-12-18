# Module 1 — Backend Architecture & APIs
## Phase 1 Comprehensive Architecture Audit (Audit-Only)

**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`
**Branch:** `feat/medicare-voice-intelligence-integration`
**HEAD:** `491dbfb783f9af402bf4921ffd03b9a41dd0696d`
**Audit date:** 2026-12-18
**Mode:** Audit only — no application code, schema, migration, configuration, or production resources were modified.

---

## 1. Executive Summary

The live backend is an Express 5 / Node.js ESM service in `backend/src/` backed by PostgreSQL (or embedded PGlite in non-production), with 22 route modules, 20 controllers, 38 services, 12 repositories, 12 middleware modules and 10 SQL schema/migration files.

**Verified live API surface:** 99 route definitions under `/api` (plus `GET /` on the app root). Because `billing.routes.js` is mounted on two prefixes (`/api/invoices`, `/api/billing`) and `rbac.routes.js` on two prefixes (`/api/auth`, `/api/rbac`), these map to **108 distinct method+URL endpoint instances** under `/api` (109 including `GET /`). An additional 4 legacy queue routes exist in `backend/routes/queue.js` but are **never mounted** by `backend/src/server.js` — they are not part of the live API.

**Audited completion estimate: ~78%** (not 80%). The core architecture, auth/RBAC, validation, error envelope and tests are substantial and the test suite is green (246 pass / 5 skipped / 0 fail). However, confirmed defects remain that block 100%:

- **2 Critical integration defects:** frontend Clinical Assistant query payload field mismatch (`query` vs `question`), and frontend billing API calls to non-existent `/api/billing/invoices` and `/api/billing/summary` routes.
- **6 High-severity defects:** cross-tenant analytics aggregation, multiple missing tenant/patient ownership checks on sensitive endpoints, patient-role over-broad record access, MVI `patientId` filter silently ignored, dead/duplicate legacy backend auth stack, and stale/incomplete API documentation.
- **Multiple Medium/Low issues:** repository layer bypass (55 direct `pool.query` calls in controllers/services), duplicate route mounts, migration-set drift between PGlite and `migrate.js`, synchronous OCR in request path, validation inconsistencies, and 5 skipped live-PostgreSQL tests.

---

## 2. Git Verification

| Check | Result | Evidence |
|---|---|---|
| Branch | `feat/medicare-voice-intelligence-integration` | `git branch --show-current` |
| HEAD | `491dbfb783f9af402bf4921ffd03b9a41dd0696d` | `git rev-parse HEAD` |
| Working tree | Clean (no tracked/untracked changes at start) | `git status --porcelain=v1 --branch` |
| Remote branch | `origin/feat/medicare-voice-intelligence-integration` = `491dbfb783f9af402bf4921ffd03b9a41dd0696d` | `git rev-parse origin/...` |
| Ahead/behind | `0 0` | `git rev-list --left-right --count HEAD...origin/...` |
| Expected checkpoint is ancestor of HEAD | Yes (exit 0) | `git merge-base --is-ancestor 491dbfb... HEAD` |
| `.env` handling | Not tracked; ignored by `.gitignore:30` | `git ls-files .env` empty; `git check-ignore -v .env` |

**Conclusion:** Repository exactly matches the expected checkpoint. No history rewrite, reset, or rebase performed.

---

## 3. Complete Backend Architecture Inventory

### 3.1 Entry points and startup sequence

- **Main entry:** `backend/src/server.js` (`package.json` `main`, `start`: `node src/server.js`).
- **Startup order in `server.js`:**
  1. Imports all route modules and `bootstrapWorkflow()`.
  2. Creates Express app; disables `x-powered-by`; sets `trust proxy = 1`.
  3. Global middleware: `requestContextMiddleware` (request ID + timeout + metrics), `helmet` (CSP, HSTS in prod), `Permissions-Policy` header, `cors` (allowlist from `CLIENT_ORIGIN`), `compression`, JSON/urlencoded parsers (2 MB), `morgan`.
  4. Tiered rate limits: `apiLimiter` on `/api`, `authLimiter` on `/api/auth`, `biometricVerifyLimiter`, `searchLimiter`, `exportLimiter`, `uploadLimiter`.
  5. Mounts 22 route modules under `/api/*` (see §4).
  6. Calls `bootstrapWorkflow()` — registers approval handlers for `invoice:void_invoice`, `invoice:refund_invoice`, `dispensation:approve_dispense`.
  7. Defines `GET /` service banner.
  8. Registers `notFoundHandler` then `errorHandler` (must be last).
  9. `start()` validates production config via `validateProductionConfig()`, checks DB connection (failure logs warning but server still starts), starts HTTP listener and sets `requestTimeout` from `REQUEST_TIMEOUT_MS` (default 30 s).
  10. Registers `SIGTERM`/`SIGINT` graceful shutdown (10 s hard timeout) and `unhandledRejection`/`uncaughtException` logging.
- **Note:** `start()` runs unconditionally at module import (`server.js:207`), so importing `app` also opens a listener and installs process handlers (testability concern, Low).
- **Dev script:** root `npm run dev` → `scripts/dev.mjs`; backend `npm run dev` → `node --watch src/server.js`.

### 3.2 Express configuration (`backend/src/server.js`)

- Express `5.0.1` (async handler rejections are auto-forwarded, but code also wraps with `asyncHandler`).
- Security headers via `helmet`; CSP `default-src 'none'`, frame deny; HSTS only in production.
- CORS allowlist from `env.clientOrigin`; `credentials: true`; exposed headers `X-Request-Id`, `Content-Disposition`.
- Body limits: 2 MB JSON/urlencoded; upload size from `MAX_FILE_SIZE_MB` (default 15 MB).
- No static serving of uploads (`/uploads` intentionally not mounted); documents served only via authenticated API endpoints.
- No OpenAPI/Swagger route or machine-readable spec.

### 3.3 Configuration

| File | Responsibility |
|---|---|
| `backend/src/config/env.js` | Deterministic root `.env` loading, port/DB/OCR/upload env, `validateProductionConfig()` (production requires `AUTH_ENABLED=true`, `KEYCLOAK_JWKS_URI`, non-default `PGPASSWORD`, explicit `CLIENT_ORIGIN`, forbids `DB_MODE=pglite`). |
| `backend/src/config/authEnv.js` | Dynamic auth/RBAC env (`AUTH_ENABLED`, Keycloak issuer/audience/JWKS/role claim paths, dev JWT secret with ephemeral fallback). |
| `backend/src/config/db.js` | DB backend selection (`DATABASE_URL` > `PG*` > embedded PGlite fallback in non-prod), Pool (max 20), test safety guard forbidding `medicare_pro` in test mode, PGlite compatibility adapter with single-connection mutex, connection check helper, DB error wrapping. |
| `backend/src/config/roles.js` | Role vocabulary (14 roles) and permission vocabulary (17 permissions) plus `DEFAULT_ROLE_PERMISSIONS` fallback. |

- **Config observation:** `env.db.password` defaults to `postgres` in non-production; production validator rejects default password. `validateProductionConfig()` warns on missing `KEYCLOAK_ISSUER` and missing `PRIVATE_STORAGE_DIR`.

### 3.4 Routes and registration (`backend/src/routes/` — 22 files)

Mounted in `backend/src/server.js:113-137`:

| Mount path | Route file | Notes |
|---|---|---|
| `/api/health` | `health.routes.js` | 4 endpoints |
| `/api/prescriptions` | `prescriptions.routes.js` | 7 endpoints |
| `/api/prescriptions` | `aiAnalysis.routes.js` | 2 endpoints, same base path |
| `/api/prescriptions` | `prescriptionIntegration.routes.js` | 5 endpoints, same base path |
| `/api/prescription-uploads` | `prescriptionUploads.routes.js` | 10 endpoints, isolated OCR namespace |
| `/api/search` | `search.routes.js` | 1 endpoint |
| `/api/analytics` | `analytics.routes.js` | 1 endpoint |
| `/api/patients` | `patients.routes.js` | 9 endpoints incl. cross-module views |
| `/api/pharmacy` | `pharmacy.routes.js` | 2 endpoints |
| `/api/lab-reports` | `labReports.routes.js` | 2 endpoints |
| `/api/invoices` and `/api/billing` | `billing.routes.js` | Same router mounted twice (2 defs × 2 = 4 URL endpoints) |
| `/api/auth` and `/api/rbac` | `rbac.routes.js` | Same router mounted twice (7 defs × 2 = 14 URL endpoints) |
| `/api/scanner` | `scanner.routes.js` | 5 endpoints |
| `/api/biometric` | `biometric.routes.js` | 6 endpoints |
| `/api/clinical-assistant` | `clinicalAssistant.routes.js` | 4 endpoints |
| `/api/notifications` | `notification.routes.js` | 5 endpoints |
| `/api/approvals` | `approval.routes.js` | 5 endpoints |
| `/api/versions` | `versioning.routes.js` | 4 endpoints |
| `/api/doctors` | `doctors.routes.js` | 2 endpoints |
| `/api/appointments` | `appointments.routes.js` | 6 endpoints |
| `/api/geo` | `geo.routes.js` | 5 endpoints, own rate limiter |
| `/api/medgemma` | `medgemma.routes.js` | 5 endpoints, own inference limiter |

**Unmounted / dead route surface:** `backend/routes/queue.js` (4 routes: `GET /`, `POST /checkin`, `GET /:id`, `PUT /:id/status`) is never imported by `server.js`. It depends on `backend/middleware/authMiddleware.js` (Firebase ID token verification) and `backend/services/queueService.js` (Prisma-based). Neither `firebase-admin` nor Prisma client is in `backend/package.json`. Two test files (`backend/tests/queueHttp.test.js`, `backend/tests/queueWorkflow.test.js`) exercise this unmounted legacy stack and pass, masking that it is dead code.

### 3.5 Controllers (20 files in `backend/src/controllers/`)

`aiAnalysis`, `analytics`, `appointments`, `approval`, `billing`, `biometric`, `clinicalAssistant`, `geo`, `labReports`, `medgemma`, `notification`, `patients`, `pharmacy`, `prescriptions`, `prescriptionUploads`, `rbac`, `scanner`, `timeline`, `versioning`. (`doctors.routes.js` reuses `appointments.controller.js`; `health.routes.js` has inline handlers.)

- Almost all handlers use `asyncHandler`.
- `geo.controller.js` and `health.routes.js` use manual `try/catch` / promise handling (works, but inconsistent with `asyncHandler`).
- `prescriptionUploads.controller.js` is very large (~41 KB) and embeds orchestration/transaction logic that belongs in services; `prescriptions.controller.js` (~18 KB) also contains direct SQL and OCR orchestration.
- No unused controller files detected by reference scan.
- `backend/controllers/queueController.js` is legacy/unmounted.

### 3.6 Services (38 files in `backend/src/services/` + 4 notification channel files)

- Domain/service modules include: `patients`, `appointments` (38 KB, supports dual Prisma PascalCase `"Doctor"`/`"Appointment"` and snake_case schemas), `billing`, `pharmacy`, `labReports`, `approval`, `notification`, `rbac`, `biometric`, `scanner`, `timeline`, `versioning`, `audit`, `tenantGuard`, `tokenRevocation`, `keycloakAdapter`, `aiAnalysis`, `clinicalAssistant`, `medgemma` (5 files), `geo` (3 files), OCR/preprocessing (`ocr`, `imagePreprocess`, `prescriptionExtraction`, `prescriptionUploads`, `privateStorage`, `storage`, `medicineLookup`, `medicineMatching`, `nlpExtraction`, `confidenceEngine`, `drugSafety`, `clinicalAiSafety`, `summary`).
- `notificationChannels/{email,inApp,push,sms}Channel.js` exist; `notification.service.js` imports/uses them.
- No obvious dead service in `backend/src/services` (reference scan found all referenced), though `geoAccessibility`, `geoDistance`, `geoFacilities` are specific to geo module.
- Legacy unmounted `backend/services/queueService.js` uses Prisma-style DI (`getPrismaClient`) and is not wired.

### 3.7 Repositories (12 files in `backend/src/repositories/`) and DB access

Repositories exist for: `approval`, `billing`, `biometric`, `clinicalAssistant`, `labReports`, `notification`, `patients`, `pharmacy`, `rbac`, `scanner`, `timeline`, `versioning`.

**Layering violation (confirmed):** 55 direct `pool.query` calls exist in controllers/services outside repositories:

- `backend/src/controllers/aiAnalysis.controller.js` (8)
- `backend/src/controllers/analytics.controller.js` (5)
- `backend/src/controllers/prescriptions.controller.js` (15)
- `backend/src/controllers/search.controller.js` (2)
- `backend/src/services/appointments.service.js` (16)
- `backend/src/services/audit.service.js` (1)
- `backend/src/services/billing.service.js` (1)
- `backend/src/services/tenantGuard.service.js` (1)
- `backend/src/services/tokenRevocation.service.js` (6)

Core modules (`prescriptions`, `prescriptionUploads`, `aiAnalysis`, `analytics`, `search`, `appointments`) therefore bypass the repository layer advertised in `README.md`.

**Transaction handling:**
- Explicit `BEGIN`/`COMMIT`/`ROLLBACK` in `appointments.service.js` (3 sites), `billing.service.js`, `patients.service.js`, `aiAnalysis.controller.js`, `prescriptionUploads.service.js` (`withTransaction` helper) and `prescriptions.controller.js` upload path.
- PGlite adapter serializes all access through a single mutex (`createEmbeddedPglitePool` in `backend/src/config/db.js`); a transaction holds the sole connection until release, so any nested `pool.query` inside a PGlite transaction would deadlock. Current transaction paths use the checked-out `client`, but this is a latent risk.

### 3.8 Middleware and shared utilities

| File | Purpose |
|---|---|
| `middleware/auth.js` | `authenticate` (Bearer JWT via Keycloak adapter; dev SYSTEM_USER when disabled in non-prod; fails closed 503 in prod), `authenticateOptional`. Enforces tenant boundary and patient-identity consistency. |
| `middleware/authorize.js` | `requireRole`, `requirePermission`, `requireAnyPermission`, `requireSelfOrRole`; all fail closed in production when auth disabled. |
| `middleware/ocrAccess.js` | OCR-specific gate: delegates to OIDC when enabled, 503 fail-closed in prod, dev-mode warning otherwise. |
| `middleware/errorHandler.js` | Central error formatter, Multer/PG constraint normalization, production-safe 5xx messages, stack only non-prod. |
| `middleware/validate.js` | UUID/entity-ID/pagination/patient/dispense/lab/invoice/link validators. |
| `middleware/validateWorkflow.js` | Barcode/QR/approval/notification/biometric/clinical-assistant/entity-type validators. |
| `middleware/requestContext.js` | Request ID, per-route-group metrics, timeout 504 (90 s for OCR routes). |
| `middleware/rateLimiters.js` | 6 configurable rate limiters. |
| `middleware/upload.js` | Multer disk storage in legacy upload root, MIME allowlist. |
| `middleware/ocrAccess.js` | see above |
| `utils/AppError.js`, `utils/asyncHandler.js`, `utils/dbError.js`, `utils/logger.js`, `utils/dataExport.js` | Shared error type, async wrapper, DB connectivity error classification, redacting logger, CSV/JSON export helpers. |

### 3.9 Validation and sanitization

- Hand-written validators in `validate.js` / `validateWorkflow.js` plus service-level validation (geo, medgemma, appointments). No schema library (Zod/Joi/express-validator) used.
- **Gaps:** `validatePagination` silently coerces invalid values to defaults; `search.controller.js` silently ignores invalid `riskLevel` and unparseable dates; `validateInvoiceStatusUpdate` allows empty body; `validateEntityTypeParam` only checks non-empty string (no allowlist); `PATCH /api/pharmacy/dispensations/:dispensationId` has no body validator; `POST /api/approvals/:id/escalate` has no body validator; `DELETE /api/biometric/credentials/:credentialId` does not UUID-validate `credentialId`; appointments ID accepts arbitrary `SAFE_TEXT_ID_RE` (by design for `APT-*` ids).
- File upload sanitization is strong: magic-byte sniffing (`sniffFileContent`), PDF trailer check, private storage outside public upload root, server-generated filenames, path containment (`resolvePrivatePath`).

### 3.10 Error handling and response formatting

- `errorHandler.js` returns `{ success: false, error: { code, message, details?, requestId?, stack? (non-prod) } }`. `success: true` responses are mostly `{ success: true, data, ... }`.
- Rate limiters and geo limiter return same envelope with `success:false, error.code`.
- **Inconsistencies:** PG unique violation `23505` maps to HTTP 400 (`BAD_REQUEST`) instead of 409; `docs/API.md` documents only `{ error: { message, code } }` (missing `success`, `details`, `requestId`, `stack`). `requestContextMiddleware` timeout sends 504 without cancelling the underlying handler; handler may continue work or attempt a second response (Low/Medium).
- `morgan` request logs are separate from structured `logger` and do not include `requestId`.

### 3.11 Authentication and authorization integration points

- **Auth provider:** Keycloak/OIDC RS256+ JWKS (`jose`), with HS256 dev token fallback only outside production when no JWKS URI is configured (`keycloakAdapter.service.js`). Token revocation checked via `isTokenRevoked`.
- **Identity provisioning:** `getOrProvisionUser` + `resolvePermissions` from `rbac.service.js` using DB `role_permissions` with `DEFAULT_ROLE_PERMISSIONS` fallback.
- **Modes:** `AUTH_ENABLED=true` enforced; `AUTH_ENABLED=false` in production fails closed with 503; non-production auth-disabled attaches synthetic `system` user.
- **Tenant guard:** `enforceTenantBoundary` blocks `X-Hospital-Id`/query/body tenant tampering; `assertTenantOwnership` / `resolveTenantListContext` applied inconsistently across modules (see findings).
- **Frontend auth:** `src/auth/oidcClient.js` (PKCE) and `src/context/AuthContext.jsx` (OIDC + Firebase demo fallback). Token kept in memory via `src/api/client.js`.
- **Legacy conflict:** `backend/middleware/authMiddleware.js` uses Firebase ID tokens and test-token shortcut; it is unmounted dead code but contradicts the OIDC architecture.

### 3.12 Database connection and schema files

- `backend/src/config/db.js`: external `pg.Pool` (max 20) when configured; otherwise TCP probe to local PG, then embedded PGlite fallback (non-prod).
- Schema files (`backend/src/db/`): `schema.sql`, `schema_ai.sql`, `schema_enterprise.sql`, `schema_workflow.sql`, `ocr_schema.sql`, `schema_multitenant.sql`, `schema_appointments.sql`, `migration_reschedule_idempotency.sql`, `migration_perf_indexes.sql`, `migration_prescriptions_perf_indexes.sql`, plus `reconcile_medicare_pro.sql` (legacy integer-patient reconciliation, 33 KB).
- **Drift:** `migrate.js` `STANDARD_SCHEMA_FILES` lists 10 files; `db.js` PGlite `SCHEMA_FILES` lists only the first 7, omitting the 3 migration files (idempotency + perf indexes). Embedded PGlite therefore has a different schema/index state than migrated PostgreSQL.
- `backend/schema_enterprise.sql` is a duplicate copy of `backend/src/db/schema_enterprise.sql` (same 12,284 bytes).

### 3.13 External service integrations

- **PostgreSQL / PGlite:** above.
- **Medicare Voice Intelligence (`medicare-voice-intelligence/mvi/medicare_client.py`):** calls `/api/health`, `/api/auth/me`, `/api/patients/{id}`, `/api/patients/{id}/lab-reports`, `/api/patients/{id}/invoices`, `/api/patients/{id}/timeline`, `/api/prescriptions?patientId=...`, `/api/search`, `/api/doctors`, `/api/doctors/specialties`, `/api/appointments/availability`, `/api/appointments`, `GET/DELETE /api/appointments/{id}`, `PATCH /api/appointments/{id}/reschedule`. **Mismatches:** backend ignores `patientId` query param on `GET /api/prescriptions`; MVI error parser expects `payload["message"]` or string `error`, but backend returns `error` object → error messages become `"{'code': ..., 'message': ...}"`/`[object Object]`-style text.
- **Legacy `voice-intelligence/` directory:** explicitly documented as deprecated in `docs/ARCHITECTURE_CONSOLIDATION.md`; still in tree with overlapping files (duplication).
- **Keycloak/OIDC:** backend verification and frontend PKCE flow implemented; production requires `KEYCLOAK_JWKS_URI`; issuer validation optional with warning.
- **Firebase:** frontend AuthContext retains Firebase demo fallback and root `firebase-applet-config.json`; backend legacy Firebase admin exists only in unmounted dead code. No backend Firebase integration in the live server.
- **External geo providers:** Nominatim and Overpass via `geoFacilities.service.js` (configurable URLs/timeouts/cache TTL/user agent); protected by dedicated rate limiter.
- **MedGemma/clinical AI provider:** configurable external HTTP endpoint with safety/de-identification layers; no API keys exposed to client.
- **Storage:** local filesystem for legacy uploads (`uploads/`) and private OCR storage (`private-prescription-uploads/`); no object-storage adapter.
- **Backup/operational services:** `database-backups/`, `scripts/` and deployment manifests exist; not modified or executed in this audit.

### 3.14 Background jobs and scheduled tasks

- **None found** in backend runtime (`server.js` has no scheduler/cron/queue worker). OCR runs synchronously inside upload HTTP requests (timeout extended to 90 s for OCR routes). Token revocation table cleanup not scheduled. This is a scalability/reliability limitation, not a functional bug.

### 3.15 Logging and observability

- `utils/logger.js`: level from `LOG_LEVEL` (captured at import time), JSON in production, redacts sensitive keys and Bearer/JWT substrings.
- `requestContext.js`: in-memory per-route-group counts, p95/max latency, 4xx/5xx totals exposed at admin-only `GET /api/health/metrics`.
- `morgan` HTTP access logs.
- Health endpoints: `/api/health` (unauthenticated, always 200 even if DB down), `/live` (process liveness), `/ready` (503 if DB unreachable; reports auth/OCR/AI readiness), `/metrics` (authenticated admin only + DB pool + token revocation stats).
- No OpenTelemetry/tracing or external log shipping integration configured.

### 3.16 API documentation

- `docs/API.md` is manual and **incomplete/stale**: omits `GET /api/health/live`, `/ready`, `/metrics`; the entire `/api/prescription-uploads/*` namespace (10 endpoints); `/api/prescriptions/:id/document`, `/api/prescriptions/export`; `/api/patients/export`, `DELETE /api/patients/:id`; `/api/doctors`, `/api/appointments`, `/api/geo`, `/api/medgemma`, `/api/clinical-assistant/status`, `/api/notifications/read-all`, `/api/auth/logout`, both mount aliases, and documents a different error envelope.
- Root `README.md` references layered architecture (`repositories`) that core modules do not follow.

---

## 4. Complete Endpoint Inventory (99 route definitions → 108 `/api` endpoint instances + `GET /`)

Legend: Auth column shows middleware chain; "Tenant/ownership" describes tenant and patient checks actually present in code. All file paths are relative to `backend/src/`.

### 4.1 Health (`routes/health.routes.js`) — 4 endpoints

| Method + URL | Handler / Service | Auth / Authz | Tenant/ownership | Validation | DB ops | Response | Error handling | Tests | Risks / gaps |
|---|---|---|---|---|---|---|---|---|---|
| GET `/api/health` | inline; `checkDbConnection` | Public | n/a | none | `SELECT 1` | `{success,service,status,database,timestamp}` | try/catch → disconnected | enterpriseSecurity | Always 200 even when DB down |
| GET `/api/health/live` | inline | Public | n/a | none | none | liveness + memory | n/a | enterpriseSecurity | none |
| GET `/api/health/ready` | inline; `getMedGemmaConfig` | Public | n/a | none | `SELECT 1` | readiness checks, 503 if DB down | try/catch | enterpriseSecurity | Exposes provider readiness (non-sensitive) |
| GET `/api/health/metrics` | inline; `getOperationalMetrics`, `getRevocationStats` | authenticate + `requireRole(admin,hospital_admin,platform_admin)` | n/a (global ops) | none | token revocation SELECT | metrics | `next(err)` | enterpriseSecurity | none |
| GET `/` (root) | inline | Public | n/a | none | none | service/version banner | n/a | none | none |

### 4.2 Prescriptions — legacy namespace mounted at `/api/prescriptions` (`routes/prescriptions.routes.js`) — 7 endpoints

| Method + URL | Handler / Service | Auth / Authz | Tenant/ownership | Validation | DB ops | Response | Error handling | Tests | Risks / gaps |
|---|---|---|---|---|---|---|---|---|---|
| POST `/api/prescriptions/upload` | `uploadPrescription` / `imagePreprocess`, `ocr`, `storage`, `audit` | authenticate + `PRESCRIPTION_WRITE` | tenant context on insert; no patient ownership | multer + `validateUploadRequest` + magic-byte sniff | INSERT/UPDATE `prescriptions`; audit | 201 detail | `asyncHandler` | limited indirect tests | Synchronous OCR under request; no per-upload idempotency; legacy duplicate of `/api/prescription-uploads` |
| GET `/api/prescriptions/export` | `exportPrescriptions` | authenticate + `PRESCRIPTION_READ` | tenant filter + patient self-scope | `format` CSV/JSON | SELECT | file/CSV/JSON | `asyncHandler` | `dataExport`, `tenantIsolationClosure`, `patientIdorClosure` | capped by `MAX_EXPORT_RECORDS` |
| GET `/api/prescriptions` | `listPrescriptions` | authenticate + `PRESCRIPTION_READ` | tenant filter + patient self-scope; **ignores `patientId` query param** | `validatePagination` | SELECT + COUNT | `{data,pagination}` | `asyncHandler` | `tenantIsolationClosure`, `securityAndIntegration` | **H3:** MVI `patientId` filter ignored |
| GET `/api/prescriptions/:id/document` | `getPrescriptionDocument` | authenticate + `PRESCRIPTION_READ` | patient self-scope + tenant | `validateUuidParam` | SELECT + private file stream | binary | `asyncHandler` | partial (`prescriptionUploads.unit`/http) | legacy root path vs OCR private root |
| GET `/api/prescriptions/:id/audit` | `getPrescriptionAuditTrail` | authenticate + `PRESCRIPTION_READ` | patient self-scope + tenant | `validateUuidParam` | SELECT `audit_logs` | `{success,data}` | `asyncHandler` | partial | none |
| GET `/api/prescriptions/:id` | `getPrescription` | authenticate + `PRESCRIPTION_READ` | patient self-scope + tenant | `validateUuidParam` | SELECT | `{success,data}` | `asyncHandler` | `patientIdorClosure` partial | none |
| DELETE `/api/prescriptions/:id` | `deletePrescription` | authenticate + `PRESCRIPTION_WRITE` | tenant (patient role lacks write) | `validateUuidParam` | soft/delete + audit | `{success,data}` | `asyncHandler` | `patientIdorClosure` partial | no explicit patient ownership check for staff |

### 4.3 AI Analysis (`routes/aiAnalysis.routes.js`, mounted `/api/prescriptions`) — 2 endpoints

| Method + URL | Handler / Service | Auth / Authz | Tenant/ownership | Validation | DB ops | Response | Error handling | Tests | Risks / gaps |
|---|---|---|---|---|---|---|---|---|---|
| POST `/api/prescriptions/:id/analyze` | `analyzePrescription` / `aiAnalysis.service` | authenticate + `PRESCRIPTION_WRITE` | `assertTenantOwnership` only (no patient self-scope) | `validateUuidParam`, `validateAnalyzeRequest` | transaction over `ai_analyses` + 5 child tables | 201 full analysis | `asyncHandler`; manual BEGIN/ROLLBACK, releases client | none direct found | Role permissions limit `PRESCRIPTION_WRITE` to staff; transaction logic in controller not service |
| GET `/api/prescriptions/:id/analysis` | `getPrescriptionAnalysis` | authenticate + `PRESCRIPTION_READ` | `assertPrescriptionAccess` (patient + tenant) | `validateUuidParam` | SELECT analysis + children | 200 full analysis | `asyncHandler` | none direct found | none |

### 4.4 Prescription Integration (`routes/prescriptionIntegration.routes.js`, mounted `/api/prescriptions`) — 5 endpoints

| Method + URL | Handler / Service | Auth / Authz | Tenant/ownership | Validation | DB ops | Response | Error handling | Tests | Risks / gaps |
|---|---|---|---|---|---|---|---|---|---|
| POST `/api/prescriptions/:id/link-patient` | `linkPrescriptionToPatient` / `patients.service` | authenticate + `PRESCRIPTION_WRITE` | **Missing tenant + patient existence/ownership checks** | `validateUuidParam`, `validateLinkPatientRequest` | UPDATE `prescriptions.patient_id` | `{success,data}` | `asyncHandler` | none found | **H2:** cross-tenant/cross-patient linking |
| POST `/api/prescriptions/:id/dispense` | `dispenseMedicine` / `pharmacy.service` | authenticate + `PHARMACY_DISPENSE` | **Missing tenant/prescription access check** | `validateUuidParam`, `validateDispenseRequest` | INSERT dispensation | 201 + warnings | `asyncHandler` | none found | **H2:** can dispense any prescription id |
| GET `/api/prescriptions/:id/dispensations` | `listDispensationsForPrescription` | authenticate + `PRESCRIPTION_READ` | `assertPrescriptionAccess` | `validateUuidParam` | SELECT | `{success,data}` | `asyncHandler` | none found | none |
| GET `/api/prescriptions/:id/lab-reports` | `listPrescriptionLabReports` | authenticate + `PRESCRIPTION_READ` | `assertPrescriptionAccess` | `validateUuidParam` | SELECT | `{success,data}` | `asyncHandler` | none found | none |
| POST `/api/prescriptions/:id/invoice` | `generateInvoice` / `billing.service` | authenticate + `BILLING_WRITE` | **Missing tenant/prescription ownership check** | `validateUuidParam` (body untrusted coercion) | transaction invoices/lines | 200/201 | `asyncHandler` | none found | **H2** |

### 4.5 Prescription Uploads (isolated OCR) (`routes/prescriptionUploads.routes.js`) — 10 endpoints

All routes: `ocrAccess` then `requireRole(platform_admin, hospital_admin, admin, doctor, nurse, pharmacist, radiologist, receptionist, auditor, system)` (patients denied).

| Method + URL | Handler / Service | Auth / Authz | Tenant/ownership | Validation | DB ops | Response | Error handling | Tests | Risks / gaps |
|---|---|---|---|---|---|---|---|---|---|
| POST `/api/prescription-uploads` | `createUpload` / upload service, OCR, medicine matching, confidence, safety | ocrAccess + any `PRESCRIPTION_WRITE`/`PHARMACY_DISPENSE` | tenant context on insert; no patient linkage (patient_id null) | multer filter + sniff + trailer + controller checks | private file + tx insert/audit + status updates | 201 upload | `asyncHandler` | `prescriptionUploads.http/unit/live/access/dbFailure`, `prescriptionOcrPhase1`, `prescriptionIntelligence`, `phase10IntegrationSecurity` | synchronous OCR; live DB test skipped without `TEST_DATABASE_URL` |
| GET `/api/prescription-uploads/catalogue` | `searchCatalogueHandler` | + `PRESCRIPTION_READ` | n/a (formulary catalogue) | controller query parsing | in-memory medicine DB | 200 | `asyncHandler` | `prescriptionIntelligence` | none |
| GET `/api/prescription-uploads/export` | `exportUploads` | + `PRESCRIPTION_READ` | tenant filter | `format` | SELECT + audit | CSV/JSON with disclaimer | `asyncHandler` | `dataExport`, `tenantIsolationClosure`, `phase10IntegrationSecurity` | none |
| GET `/api/prescription-uploads` | `listUploadsHandler` | + `PRESCRIPTION_READ` | tenant filter | `validatePagination` + filter params | SELECT + count | `{data,pagination}` | `asyncHandler` | same | none |
| GET `/api/prescription-uploads/:id/document` | `getUploadDocument` | + `PRESCRIPTION_READ` | `assertTenantOwnership` | `validateUuidParam` | SELECT + private storage resolve | file stream | `asyncHandler` | `prescriptionUploads.*` | none |
| GET `/api/prescription-uploads/:id/audit` | `getUploadAudit` | + `PRESCRIPTION_READ` | `assertTenantOwnership` | `validateUuidParam` | SELECT audit | 200 | `asyncHandler` | `prescriptionUploads.http` | none |
| GET `/api/prescription-uploads/:id` | `getUpload` | + `PRESCRIPTION_READ` | `assertTenantOwnership` | `validateUuidParam` | SELECT | 200 | `asyncHandler` | `prescriptionUploads.*` | none |
| POST `/api/prescription-uploads/:id/match` | `rematchMedicinesHandler` | + any `PRESCRIPTION_WRITE`/`PHARMACY_DISPENSE` | `assertTenantOwnership` | `validateUuidParam` + controller body checks | audit/update metadata | 200 | `asyncHandler` | `prescriptionIntelligence`, `prescriptionUploads.http` | none |
| POST `/api/prescription-uploads/:id/review` | `submitReview` | + any `PRESCRIPTION_WRITE`/`PHARMACY_DISPENSE` | `assertTenantOwnership` | `validateUuidParam` + controller body checks | tx audit insert/update | 200 | `asyncHandler` | `prescriptionUploads.http`, `prescriptionIntelligence` | none |
| DELETE `/api/prescription-uploads/:id` | `deleteUpload` | + `PRESCRIPTION_WRITE` | `assertTenantOwnership` | `validateUuidParam` | soft delete + audit | 200 | `asyncHandler` | `prescriptionUploads.http` | none |

### 4.6 Search & Analytics — 2 endpoints

| Method + URL | Handler / Service | Auth / Authz | Tenant/ownership | Validation | DB ops | Response | Error handling | Tests | Risks / gaps |
|---|---|---|---|---|---|---|---|---|---|
| GET `/api/search` | `advancedSearch` / direct SQL | authenticate + `PRESCRIPTION_READ` | tenant filter (strict/non-strict) + patient self-scope | inline parsing; invalid `riskLevel`/dates silently ignored | SELECT + COUNT with union strategies | `{data,pagination}` | `asyncHandler` | `searchTenantIsolation`, `securityAndIntegration` | query validation inconsistency |
| GET `/api/analytics/dashboard` | `getAnalyticsDashboard` / direct SQL | authenticate + `PATIENT_READ` | **NO tenant filter, NO patient scope — global cross-tenant aggregation** | none | 5 aggregate SELECTs across all tenants | dashboard data | `asyncHandler` | `analyticsOptimization`, `securityAndIntegration` (does not test tenant scoping) | **H1:** cross-tenant PHI/aggregate exposure |

### 4.7 Patients (`routes/patients.routes.js`) — 9 endpoints

| Method + URL | Handler / Service | Auth / Authz | Tenant/ownership | Validation | DB ops | Response | Error handling | Tests | Risks / gaps |
|---|---|---|---|---|---|---|---|---|---|
| POST `/api/patients` | `createPatient` / `patients.service` | authenticate + `PATIENT_WRITE` | tenant enforced; platform admin may set hospitalId | `validatePatientCreate` | INSERT tx + audit | 201 | `asyncHandler` | partial (`migrationAndTenantSafety`) | none |
| GET `/api/patients/export` | `exportPatients` | authenticate + `PATIENT_READ` | tenant filter; **no patient self-scope** | `format` CSV/JSON | SELECT + audit | CSV/JSON | `asyncHandler` | `dataExport`, `tenantIsolationClosure` | **H2:** patient role can export all tenant patients |
| GET `/api/patients` | `listPatients` | authenticate + `PATIENT_READ` | tenant filter; **no patient self-scope** | `validatePagination` | SELECT + COUNT | `{data,pagination}` | `asyncHandler` | partial | **H2:** patient role can list all tenant patients |
| GET `/api/patients/:id` | `getPatient` | authenticate + `PATIENT_READ` | `assertTenantOwnership` only; **no patient self-check** | `validateEntityIdParam` | SELECT + audit | 200 | `asyncHandler` | `patientIdorClosure` partial | **H2:** patient role can read other patients in same tenant |
| PATCH `/api/patients/:id` | `updatePatient` | authenticate + `PATIENT_WRITE` | `assertTenantOwnership` | id + `validatePatientUpdate` | UPDATE + audit | 200 | `asyncHandler` | partial | none |
| DELETE `/api/patients/:id` | `deletePatient` | authenticate + `PATIENT_WRITE` | `assertTenantOwnership` | id | UPDATE deactivate + audit | 200 | `asyncHandler` | partial | soft-deactivate, action logged as `PATIENT_UPDATED` (audit clarity) |
| GET `/api/patients/:patientId/lab-reports` | `listPatientLabReports` | authenticate + `PATIENT_READ` | `assertPatientTenantAccess` (no patient self check) | id + `validatePagination` | SELECT | `{success,data}` | `asyncHandler` | `tenantIsolationClosure` | patient role same-tenant access (see H2) |
| GET `/api/patients/:patientId/invoices` | `listPatientInvoices` | authenticate + `BILLING_READ` | patient self check (if patient-scoped) + `assertPatientTenantAccess` | id | SELECT | `{success,data}` | `asyncHandler` | `patientIdorClosure`, `tenantIsolationClosure` | none |
| GET `/api/patients/:patientId/timeline` | `getPatientTimeline` | authenticate + `PATIENT_READ` | `assertPatientTenantAccess` (no patient self check) | id; `types` query unvalidated list | multi-SELECT timeline + audit | `{success,data}` | `asyncHandler` | `tenantIsolationClosure` | patient role same-tenant access; `types` not allowlisted |

### 4.8 Pharmacy (`routes/pharmacy.routes.js`) — 2 endpoints

| Method + URL | Handler / Service | Auth / Authz | Tenant/ownership | Validation | DB ops | Response | Error handling | Tests | Risks / gaps |
|---|---|---|---|---|---|---|---|---|---|
| GET `/api/pharmacy` | `listPharmacies` / `pharmacy.service` | authenticate + `PRESCRIPTION_READ` | no tenant column/scope (global directory) | none | SELECT pharmacies | `{success,data}` | `asyncHandler` | none found | global listing; pagination absent |
| PATCH `/api/pharmacy/dispensations/:dispensationId` | `updateDispensation` / `pharmacy.service` | authenticate + `PHARMACY_DISPENSE` | **Missing tenant/ownership lookup** | `validateUuidParam` only; **no body validator** | UPDATE dispensation + audit | 200 | `asyncHandler` | none found | **H2** + validation gap |

### 4.9 Lab Reports (`routes/labReports.routes.js`) — 2 endpoints

| Method + URL | Handler / Service | Auth / Authz | Tenant/ownership | Validation | DB ops | Response | Error handling | Tests | Risks / gaps |
|---|---|---|---|---|---|---|---|---|---|
| POST `/api/lab-reports` | `createLabReport` / `labReports.service` | authenticate + `LAB_WRITE` | **No tenant/patient access check on `patientId`/`prescriptionId`** | `validateLabReportCreate` | INSERT report + safety flags + audit | 201 | `asyncHandler` | none direct found | **H2:** can attach lab reports to other tenants' patients |
| GET `/api/lab-reports/:id` | `getLabReport` | authenticate + `PATIENT_READ` | `assertTenantOwnership` only; **no patient self check** | `validateUuidParam` | SELECT + audit | 200 | `asyncHandler` | none direct found | **H2:** patient role can read any same-tenant lab report |

### 4.10 Billing (`routes/billing.routes.js`, mounted `/api/invoices` and `/api/billing`) — 4 endpoint instances

| Method + URL | Handler / Service | Auth / Authz | Tenant/ownership | Validation | DB ops | Response | Error handling | Tests | Risks / gaps |
|---|---|---|---|---|---|---|---|---|---|
| GET `/api/invoices/:invoiceId` and `/api/billing/:invoiceId` | `getInvoice` / `billing.service` | authenticate + `BILLING_READ` | patient self check + `assertTenantOwnership` | `validateUuidParam` | SELECT invoice + lines + audit | 200 | `asyncHandler` | `patientIdorClosure` | duplicate alias undocumented |
| PATCH `/api/invoices/:invoiceId/status` and `/api/billing/:invoiceId/status` | `updateInvoiceStatus` / `billing.service` | authenticate + `BILLING_WRITE` | `assertTenantOwnership` | UUID + `validateInvoiceStatusUpdate` (status/amount optional) | UPDATE + audit | 200 | `asyncHandler` | none direct found | empty-body no-op allowed; duplicate alias |

### 4.11 RBAC / Auth (`routes/rbac.routes.js`, mounted `/api/auth` and `/api/rbac`) — 14 endpoint instances

| Method + URL (both prefixes) | Handler / Service | Auth / Authz | Tenant/ownership | Validation | DB ops | Response | Error handling | Tests | Risks / gaps |
|---|---|---|---|---|---|---|---|---|---|
| POST `.../dev-token` | `issueDevToken` / `keycloakAdapter` | Public; disabled in prod or when JWKS configured | n/a | inline role allowlist + defaults | none (mint JWT) | 200 accessToken | `asyncHandler` | `securityAndIntegration` | `/api/auth/dev-token` inherits `authLimiter`; documented only under `/api/rbac` |
| GET `.../me` | `whoAmI` | authenticate | returns own identity/tenant | none | none | 200 | `asyncHandler` | `enterpriseSecurity`, `rbacConsolidation`, `productionHardening` | none |
| POST `.../logout` | `logout` / `tokenRevocation.service` | authenticate | own token | none | INSERT revocation + audit | 200 | `asyncHandler` | `rbacConsolidation`, `enterpriseSecurity` | none |
| GET `.../roles` | `listRoles` / `rbac.service` | authenticate + admin roles | n/a | none | SELECT roles | 200 | `asyncHandler` | none found | none |
| GET `.../users/:userId/roles` | `listUserRoles` | authenticate + admin roles + `assertTenantOwnership(target)` | tenant target check | `validateUuidParam` | SELECT user + roles | 200 | `asyncHandler` | `productionHardening` | none |
| POST `.../users/:userId/roles` | `assignRole` | authenticate + admin roles + privileged-role guard | tenant target check | UUID + `roleName` inline check | INSERT user_role + audit | 201 | `asyncHandler` | none found | roleName existence validated in service? |
| DELETE `.../users/:userId/roles/:roleName` | `revokeRole` | authenticate + admin roles + privileged-role guard | tenant target check | UUID `userId`; `roleName` unvalidated | DELETE user_role + audit | 200 | `asyncHandler` | none found | `roleName` not allowlisted |

### 4.12 Scanner (`routes/scanner.routes.js`) — 5 endpoints

| Method + URL | Handler / Service | Auth / Authz | Tenant/ownership | Validation | DB ops | Response | Error handling | Tests | Risks / gaps |
|---|---|---|---|---|---|---|---|---|---|
| POST `/api/scanner/barcode/lookup` | `lookupBarcode` / `scanner.service` | authenticate (no permission) | none (global medicine catalog) | `validateBarcodeLookup` | SELECT catalog + INSERT scan event | 200 | `asyncHandler` | none found | any authenticated role can scan |
| POST `/api/scanner/barcode/register` | `registerBarcode` | authenticate + `PHARMACY_DISPENSE` | none | `validateBarcodeRegister` | UPSERT barcode | 201 | `asyncHandler` | none found | global barcode registry |
| POST `/api/scanner/qr/lookup` | `lookupQr` | authenticate (no permission) | **none — resolves any tenant's patient/prescription** | `validateQrLookup` | SELECT patient/prescription + scan event | 200 | `asyncHandler` | none found | **H2:** cross-tenant disclosure via opaque token |
| POST `/api/scanner/qr/patients/:patientId` | `generatePatientQr` | authenticate + `PATIENT_WRITE` | **No tenant check; only existence** | `validateUuidParam` | UPDATE patient QR token + audit | 201 | `asyncHandler` | none found | **H2** |
| POST `/api/scanner/qr/prescriptions/:id` | `generatePrescriptionQr` | authenticate + `PRESCRIPTION_WRITE` | **No tenant/ownership check** | `validateUuidParam` | UPDATE prescription QR token + audit | 201 | `asyncHandler` | none found | **H2** |

### 4.13 Biometric (`routes/biometric.routes.js`) — 6 endpoints

| Method + URL | Handler / Service | Auth / Authz | Tenant/ownership | Validation | DB ops | Response | Error handling | Tests | Risks / gaps |
|---|---|---|---|---|---|---|---|---|---|
| POST `/api/biometric/register/options` | `getRegistrationChallenge` | authenticate | user self | none | INSERT challenge | 200 | `asyncHandler` | none found | none |
| POST `/api/biometric/register/verify` | `verifyRegistration` | authenticate | user self | `validateBiometricRegisterVerify` | INSERT credential + audit | 201 | `asyncHandler` | none found | none |
| POST `/api/biometric/auth/options` | `getAuthChallenge` | authenticate | user self | none | INSERT challenge | 200 | `asyncHandler` | none found | none |
| POST `/api/biometric/auth/verify` | `verifyAuth` | **Pre-auth (login step)** + `biometricVerifyLimiter` | credential owner | `validateBiometricAuthVerify` | challenge/credential update + audit | 200 | `asyncHandler` | none found | returns `{verified,...result}` — verify result contract; no UUID validation of ids |
| GET `/api/biometric/credentials` | `listCredentials` | authenticate | user self | none | SELECT credentials | 200 | `asyncHandler` | none found | none |
| DELETE `/api/biometric/credentials/:credentialId` | `revokeCredential` | authenticate | user self | **none** | UPDATE credential + audit | 200 | `asyncHandler` | none found | no UUID/format validation |

### 4.14 Clinical Assistant (`routes/clinicalAssistant.routes.js`) — 4 endpoints

| Method + URL | Handler / Service | Auth / Authz | Tenant/ownership | Validation | DB ops | Response | Error handling | Tests | Risks / gaps |
|---|---|---|---|---|---|---|---|---|---|
| GET `/api/clinical-assistant/status` | `getAssistantStatus` | authenticate + `CLINICAL_ASSISTANT_USE` | n/a | none | none | provider status + disclaimer | `asyncHandler` | `enterpriseSecurity`, `securityAndIntegration` | none |
| POST `/api/clinical-assistant/query` | `askAssistant` / `clinicalAssistant.service` | authenticate + `CLINICAL_ASSISTANT_USE` | context patient/prescription IDs not ownership-checked | `validateClinicalAssistantQuery` requires **`question`** | INSERT session/message + audit | 201 | `asyncHandler` | `securityAndIntegration` (likely sends `question`) | **C1:** frontend sends `query` → always 400; no ownership check on context IDs |
| GET `/api/clinical-assistant/sessions/:sessionId` | `getSessionHistory` | authenticate + `CLINICAL_ASSISTANT_USE` | owner or privileged role **only when `authMode==='keycloak'`**; no tenant check | `validateUuidParam` | SELECT session/messages | 200 | `asyncHandler` | none found | non-keycloak mode bypass; no tenant check |
| GET `/api/clinical-assistant/prescriptions/:id` | `getPrescriptionSessionHistory` | authenticate + `CLINICAL_ASSISTANT_USE` | **No ownership/tenant check at all** | `validateUuidParam` | SELECT history | 200 | `asyncHandler` | none found | **H2:** cross-tenant prescription session history |

### 4.15 Notifications (`routes/notification.routes.js`) — 5 endpoints

| Method + URL | Handler / Service | Auth / Authz | Tenant/ownership | Validation | DB ops | Response | Error handling | Tests | Risks / gaps |
|---|---|---|---|---|---|---|---|---|---|
| GET `/api/notifications` | `listMyNotifications` | authenticate | `req.user.id` self | `validatePagination` | SELECT + unread count | `{data,meta}` | `asyncHandler` | none found | none |
| PATCH `/api/notifications/:id/read` | `markRead` | authenticate | service scopes by userId + id | `validateUuidParam` | UPDATE | 200 | `asyncHandler` | none found | none |
| POST `/api/notifications/read-all` | `markAllRead` | authenticate | self | none | UPDATE | 200 | `asyncHandler` | none found | none |
| GET `/api/notifications/preferences` | `getPreferences` | authenticate | self | none | SELECT/insert defaults | 200 | `asyncHandler` | none found | none |
| PUT `/api/notifications/preferences` | `updatePreferences` | authenticate | self | `validateNotificationPreferences` | UPSERT | 200 | `asyncHandler` | none found | none |

### 4.16 Approvals (`routes/approval.routes.js`) — 5 endpoints

| Method + URL | Handler / Service | Auth / Authz | Tenant/ownership | Validation | DB ops | Response | Error handling | Tests | Risks / gaps |
|---|---|---|---|---|---|---|---|---|---|
| POST `/api/approvals` | `createRequest` / `approval.service` | authenticate + staff roles | **No tenant scoping; entity existence/ownership not verified** | `validateApprovalCreate` | INSERT request + audit | 201 | `asyncHandler` | `enterpriseSecurity` (client test) | **H2** |
| GET `/api/approvals` | `getQueue` | authenticate + `APPROVAL_DECIDE` | **No tenant filter**; filters by `req.roles[0]` only | `validatePagination`; status/entityType unvalidated | SELECT | `{data}` (no pagination meta) | `asyncHandler` | none found | **H2**; multi-role visibility bug |
| GET `/api/approvals/:id` | `getRequest` | authenticate (+ UUID) | **No tenant check**; privileged/owner check only when `authMode==='keycloak'` | `validateUuidParam` | SELECT request | 200 | `asyncHandler` | none found | **H2** |
| POST `/api/approvals/:id/decide` | `decide` | authenticate + `APPROVAL_DECIDE` | **No tenant check**; self-approval separation only in keycloak mode | UUID + `validateApprovalDecision` | UPDATE request (+ handler execution) + audit | 200 | `asyncHandler` | none found | **H2** |
| POST `/api/approvals/:id/escalate` | `escalate` | authenticate + `APPROVAL_DECIDE` | **No tenant check** | UUID only; **no body validator** | UPDATE request + audit | 200 | `asyncHandler` | none found | **H2** + validation gap |

### 4.17 Versioning (`routes/versioning.routes.js`) — 4 endpoints

| Method + URL | Handler / Service | Auth / Authz | Tenant/ownership | Validation | DB ops | Response | Error handling | Tests | Risks / gaps |
|---|---|---|---|---|---|---|---|---|---|
| GET `/api/versions/:entityType/:entityId` | `getHistory` / `versioning.service` | authenticate + `VERSION_HISTORY_READ` | **No tenant/ownership checks** | entityType non-empty string + UUID entityId (no allowlist) | SELECT versions via repository | 200 | `asyncHandler` | none found | **H2** |
| GET `/api/versions/:entityType/:entityId/diff` | `diff` | authenticate + `VERSION_HISTORY_READ` | **No tenant/ownership checks** | `from`/`to` presence only, not numeric | SELECT two versions | 200 | `asyncHandler` | none found | **H2** |
| GET `/api/versions/:entityType/:entityId/:versionNumber` | `getVersion` | authenticate + `VERSION_HISTORY_READ` | **No tenant/ownership checks** | `versionNumber` unvalidated | SELECT version | 200 | `asyncHandler` | none found | **H2** |
| POST `/api/versions/:entityType/:entityId/:versionNumber/restore` | `restore` | authenticate + `VERSION_HISTORY_RESTORE` | **No tenant/ownership checks** | `versionNumber` unvalidated | SELECT + snapshot insert + audit (does not apply payload) | 200 with meta note | `asyncHandler` | none found | **H2**; partially implemented feature (prepares payload only) |

### 4.18 Doctors (`routes/doctors.routes.js`) — 2 endpoints

| Method + URL | Handler / Service | Auth / Authz | Tenant/ownership | Validation | DB ops | Response | Error handling | Tests | Risks / gaps |
|---|---|---|---|---|---|---|---|---|---|
| GET `/api/doctors` | `listDoctors` / appointments service | authenticate + roles(admin,doctor,nurse,receptionist,patient,system) | tenant filter via `actor.tenantId` (DEFAULT tenant fallback) | query passed to service | SELECT doctors (dual schema support) | 200 | `asyncHandler` | `appointments` tests | `DEFAULT_TENANT_ID` fallback when claims lack tenant |
| GET `/api/doctors/specialties` | `listSpecialties` | same | same | none | SELECT distinct specialties | 200 | `asyncHandler` | `appointments` tests | none |

### 4.19 Appointments (`routes/appointments.routes.js`) — 6 endpoints

All routes: `authenticate` + `requireRole(admin,doctor,nurse,receptionist,patient,system)`.

| Method + URL | Handler / Service | Auth / Authz | Tenant/ownership | Validation | DB ops | Response | Error handling | Tests | Risks / gaps |
|---|---|---|---|---|---|---|---|---|---|
| GET `/api/appointments/availability` | `checkAvailability` / appointments service | + role | tenant passed; service checks doctor/slot | service-level validation | SELECT doctors/appointments | 200 | `asyncHandler` | `appointments`, `phase1IntegrationHardening` | none |
| GET `/api/appointments` | `listAppointments` | + role | service scopes patient to own, staff to tenant | query `patientId` handled in service | SELECT appointments | 200 | `asyncHandler` | `appointments`, `phase1IntegrationHardening`, `phase10IntegrationSecurity` | none |
| POST `/api/appointments` | `bookAppointment` | + role | patient self check; staff may book with `patientId` | service-level field/date/slot validation | tx appointment + idempotency table | 201/200 replay | `asyncHandler`; audit warning field | `appointments` (incl. skipped real-PG test) | real PG idempotency test skipped without `TEST_DATABASE_URL` |
| GET `/api/appointments/:id` | `getAppointment` | + role | service scopes actor | `validateEntityIdParam` (uuid/int/text) | SELECT via listAppointments | **200 `{data: array}`** even for single record | `asyncHandler` | `appointments`, `phase1IntegrationHardening` | contract quirk: single-record GET returns array |
| DELETE `/api/appointments/:id` | `cancelAppointment` | + role | service scopes actor | id + reason type/length (body/query) | UPDATE cancel + audit | 200 | `asyncHandler` | `appointments`, `phase1IntegrationHardening` | none |
| PATCH `/api/appointments/:id/reschedule` | `rescheduleAppointment` | + role | service scopes actor | id; body/service validation; `Idempotency-Key` | tx reschedule + idempotency + audit | 200 | `asyncHandler` | `appointments`, `phase1IntegrationHardening`, skipped real-PG test | body date/time validated in service |

### 4.20 Geo Intelligence (`routes/geo.routes.js`) — 5 endpoints

All routes: dedicated `geoRateLimiter` (80 req / 5 min) + `authenticate` + `requireAnyPermission(patient:read, prescription:read, pharmacy:dispense, clinical_assistant:use)`.

| Method + URL | Handler / Service | Auth / Authz | Tenant/ownership | Validation | DB ops | Response | Error handling | Tests | Risks / gaps |
|---|---|---|---|---|---|---|---|---|---|
| GET `/api/geo/facilities` | `getGeoFacilities` / geo services | geo guard | n/a (public facility data) | service coordinate/radius/category/query validation | none (external Nominatim/Overpass with cache) | 200 + GeoJSON boundary | manual try/catch → `next` | `geoIntelligence` | external provider dependency; demo mode |
| GET `/api/geo/nearby` | `getNearbyFacilities` | geo guard | n/a | same | same | 200 sorted | same | `geoIntelligence` | none |
| GET `/api/geo/search` | `searchGeo` | geo guard | n/a | mode switch; `validateSearchQuery` | geocode or facilities | 200 | same | `geoIntelligence` | none |
| GET `/api/geo/accessibility` | `getGeoAccessibility` | geo guard | n/a | service validation | facilities + metrics | 200 | same | `geoIntelligence` | none |
| GET `/api/geo/density` | `getGeoDensity` | geo guard | n/a | service validation | facilities + density payload | 200 | same | `geoIntelligence` | none |

### 4.21 MedGemma (`routes/medgemma.routes.js`) — 5 endpoints

All routes: `authenticate`.

| Method + URL | Handler / Service | Auth / Authz | Tenant/ownership | Validation | DB ops | Response | Error handling | Tests | Risks / gaps |
|---|---|---|---|---|---|---|---|---|---|
| GET `/api/medgemma/status` | `getStatus` / `medgemma.service` | + any clinical AI entry permission | n/a | none | none | 200 status + capabilities | `asyncHandler` | `medgemmaPhase3` | none |
| GET `/api/medgemma/evidence` | `lookupEvidence` / `medgemmaEvidence.service` | + any entry permission | n/a | query truncation/limits in controller | in-memory curated evidence | 200 | `asyncHandler` | `medgemmaPhase3`, `medgemmaClinicalAssistant` | none |
| POST `/api/medgemma/query` | `queryMedGemma` / `medgemma.service` | inference limiter + any entry perm | context not ownership-scoped | validation inside service | optional audit/log | 200 | `asyncHandler` + abort on client close | `medgemmaPhase3`, `medgemmaClinicalAssistant` | large/safety architecture is substantial; no tenant ownership check for context patient/prescription IDs |
| POST `/api/medgemma/analyze-document` | `analyzeDocument` | inference limiter + any of clinical_assistant/pharmacy/lab perms | context not ownership-scoped | validation inside service | none (read-only) | 200 | `asyncHandler` | `medgemmaPhase3` | same |
| POST `/api/medgemma/analyze-ocr/:uploadId` | `analyzeOcrUpload` / `analyzeExistingOcrUpload` | inference limiter + clinical_assistant/pharmacy permissions + UUID | **No tenant ownership check on uploadId** (fetches upload directly) | UUID only; body partially sanitized | reads upload + audit entries | 200 | `asyncHandler` | none found for tenant scope | **H2:** cross-tenant OCR upload read/analysis |

---

## 5. API Architecture & Correctness Evaluation

### 5.1 What is sound
- Consistent `success/data` and centralized error envelope for almost all routes.
- Async error propagation via Express 5 + `asyncHandler`, plus centralized error handler with production-safe 5xx redaction and PG error normalization.
- Strong upload security (MIME allowlist + magic-byte sniffing + private storage path containment + server-generated names).
- Keycloak/OIDC verification with algorithm allowlist, revocation check, tenant boundary middleware, fail-closed production behavior when auth disabled.
- Rate limiting across API, auth, upload, export, search, geo, MedGemma.
- Comprehensive audit logging (`recordAudit`) and entity versioning tables.
- Appointments module has transactional booking/reschedule with idempotency keys (verified in unit/PGlite tests) and patient/staff scoping.
- Search tenant isolation strategies and closure tests exist.
- Health/readiness/metrics endpoints for operations.

### 5.2 Confirmed defects (evidence-based)

| ID | Severity | Finding | Evidence | Type |
|---|---|---|---|---|
| C1 | **Critical** | Frontend Clinical Assistant sends `{ query }` but backend requires `question`; `POST /api/clinical-assistant/query` returns 400 for the shipped client. | `src/api/clinicalAssistant.js` payload `{ query: ... }`; `backend/src/middleware/validateWorkflow.js` `validateClinicalAssistantQuery` requires `question` (`!question` → badRequest). | Confirmed defect |
| C2 | **Critical** | Frontend billing API targets non-existent endpoints `GET/POST /api/billing/invoices` and `GET /api/billing/summary`; backend only has `/:invoiceId` and `/:invoiceId/status`. Requests hit `/:invoiceId` with `invoiceId="invoices"`/`"summary"` and fail UUID validation (400). Also uses raw `fetch` without auth token and ignores response envelope. | `src/api/billingApi.js`; `backend/src/routes/billing.routes.js`; `src/hooks/useBilling.js`; `backend/src/middleware/validate.js` `validateUuidParam`. | Confirmed defect |
| H1 | **High** | `GET /api/analytics/dashboard` aggregates all prescriptions, analyses, medicines, interactions and recent high-risk analyses with no `hospital_id`/tenant filter and no patient scoping; any role holding `patient:read` (incl. patient, receptionist, etc.) sees cross-tenant clinical aggregates and patient names. | `backend/src/controllers/analytics.controller.js` all 5 queries; `backend/src/routes/analytics.routes.js`. | Confirmed defect |
| H2 | **High** | Missing tenant/patient ownership enforcement on multiple sensitive endpoints: `POST /api/prescriptions/:id/link-patient`, `POST /api/prescriptions/:id/dispense`, `PATCH /api/pharmacy/dispensations/:dispensationId`, `POST /api/lab-reports`, `POST /api/prescriptions/:id/invoice`, all `/api/approvals/*`, all `/api/versions/*`, `GET /api/clinical-assistant/prescriptions/:id`, `/api/scanner/qr/*`, `POST /api/medgemma/analyze-ocr/:uploadId`. Several checks exist only when `req.authMode === 'keycloak'` or are absent entirely. | Controller/service code cited in §4 rows and §5.3 list. | Confirmed defect |
| H3 | **High** | Patient-role over-broad access: `GET /api/patients`, `GET /api/patients/export`, `GET /api/patients/:id`, `GET /api/patients/:patientId/lab-reports`, `GET /api/patients/:patientId/timeline`, `GET /api/lab-reports/:id` perform tenant checks but no patient-self-scope check; default `PATIENT` role has `PATIENT_READ`, so a patient can read/export other patients in the same hospital tenant. | `backend/src/controllers/patients.controller.js`; `backend/src/config/roles.js` (`PATIENT` has `PATIENT_READ`); `backend/src/controllers/labReports.controller.js`. | Confirmed defect |
| H4 | **High** | MVI contract mismatch: `MediCareClient.list_prescriptions` sends `GET /api/prescriptions?patientId=...`, but `listPrescriptions` ignores `patientId` and returns all tenant prescriptions (and errors for patient-scoped callers without verified id). MVI error parser expects string `error`/`message` but backend returns structured `error: {code,message}`. | `medicare-voice-intelligence/mvi/medicare_client.py` (`list_prescriptions`, `_request`); `backend/src/controllers/prescriptions.controller.js:285-335`; `backend/src/middleware/errorHandler.js`. | Confirmed defect |
| H5 | **High** | Dead/duplicate legacy backend stack: `backend/routes/queue.js`, `backend/controllers/queueController.js`, `backend/services/queueService.js`, `backend/middleware/authMiddleware.js`, `backend/config/firebaseAdmin.js` are not mounted/used by the live server, rely on undeclared dependencies (`firebase-admin`, Prisma client), use a conflicting Firebase auth model, and are covered by passing tests (`queueHttp.test.js`, `queueWorkflow.test.js`) that create false confidence in unreachable endpoints. Deprecated `voice-intelligence/` and part1–part3 extraction folders are also retained. | `backend/src/server.js` imports only `./routes/*` from `src`; package.json has no firebase-admin/Prisma; `docs/ARCHITECTURE_CONSOLIDATION.md`. | Confirmed defect |
| H6 | **High** | API documentation (`docs/API.md`) is materially incomplete and inaccurate: missing ~40 live endpoint instances (prescription-uploads namespace, health probes/metrics, geo, medgemma, appointments, doctors, notifications read-all, auth logout, mount aliases, document/export endpoints), wrong error envelope, no auth/permission/tenant matrix. | `docs/API.md` vs `backend/src/routes/*.js` and `server.js`. | Confirmed defect |

### 5.3 Medium-severity findings (confirmed unless marked)

| ID | Severity | Finding | Evidence |
|---|---|---|---|
| M1 | Medium | Repository layer bypassed: 55 direct `pool.query` calls in controllers/services for core modules; README claims route→controller→service→repository layering. | §3.7 counts; `README.md` architecture section. |
| M2 | Medium | Duplicate route mounts create undocumented aliases (`/api/invoices` + `/api/billing`; `/api/auth` + `/api/rbac`), ambiguous API contracts and unintended rate-limit placement (`/api/auth/dev-token` under auth limiter). | `backend/src/server.js:124-127`. |
| M3 | Medium | Validation inconsistencies: silent pagination coercion; invalid search `riskLevel`/dates ignored; optional invoice status allows no-op PATCH; no body validators on dispense-status update, approval escalate; `entityType` and `versionNumber` not allowlisted/numeric; `credentialId` and `roleName` not validated. | `validate.js`, `validateWorkflow.js`, `search.controller.js`, `billing.controller.js`, `versioning.controller.js`, `biometric.routes.js`, `rbac.routes.js`. |
| M4 | Medium | Migration drift: `migrate.js` applies 10 schema/migration files; embedded PGlite applies only 7 (`SCHEMA_FILES` in `db.js` omits reschedule idempotency and both perf-index migrations), so embedded tests do not exercise production-equivalent indexes/constraints. | `backend/src/config/db.js:15-23`; `backend/src/db/migrate.js:16-27`. |
| M5 | Medium | No background job/worker; OCR extraction and AI analysis run synchronously within HTTP requests (extended 90 s timeout), limiting concurrency and reliability. PGlite single-connection mutex further serializes all DB work in dev/test. | `prescriptions.controller.js` upload flow; `prescriptionUploads.controller.js`; `db.js` `createEmbeddedPglitePool`. |
| M6 | Medium | Request timeout middleware sends 504 but does not cancel in-flight handler/DB work; possible continued processing and write-after-timeout. | `backend/src/middleware/requestContext.js`. |
| M7 | Medium | Frontend API duplication/inconsistency: legacy `src/api/prescriptions.js` manually sets `Content-Type: multipart/form-data` on FormData and passes ignored `onUploadProgress`; `src/services/api.js` defaults to `/api/v1` (backend has no `/api/v1`) and reads token from `localStorage` contrary to in-memory token design; `src/api/pharmacyOcr.js` `searchMedicineCatalogueApi` returns `res.data` envelope rather than `res.data.data` list. | Files cited; need verify runtime usage of `services/api.js` (unverified consumer impact). |
| M8 | Medium | `GET /api/appointments/:id` returns an array in `data` via `listAppointments` rather than a single resource object; asymmetric REST contract. | `backend/src/controllers/appointments.controller.js` `getAppointment`. |
| M9 | Medium | `approval.service` queue visibility filters by `requiredRole: req.roles?.[0]`, so multi-role users may miss items; queue response has no pagination metadata despite `validatePagination`. | `backend/src/controllers/approval.controller.js` `getQueue`. |
| M10 | Medium | Live-PostgreSQL integration tests are skipped by default (5 skipped); production-specific Prisma appointment tables and PostgreSQL constraint/transaction behavior are only partially verified in baseline. | Test output (`TEST_DATABASE_URL not configured`). |

### 5.4 Low-severity findings / recommendations

| ID | Severity | Finding | Evidence |
|---|---|---|---|
| L1 | Low | Importing `backend/src/server.js` starts the HTTP server and process-level handlers (no separated `app.js`/`server.js`). | `server.js:207-220`. |
| L2 | Low | PostgreSQL `23505` duplicate mapped to HTTP 400 instead of 409; `23503` FK violation mapped to 400. | `errorHandler.js`. |
| L3 | Low | `morgan` access logs separate from structured logger and omit request ID; logger level captured at import. | `server.js:92`; `logger.js`. |
| L4 | Low | `/api/health` always returns HTTP 200 even when DB is disconnected (status field only); readiness is separate. | `health.routes.js`. |
| L5 | Low | `DELETE /api/patients/:id` audit action recorded as `PATIENT_UPDATED` with `deactivated: true`. | `patients.controller.js`. |
| L6 | Low | Duplicate file `backend/schema_enterprise.sql` mirrors `backend/src/db/schema_enterprise.sql`; part1–part3 zip/archived source trees duplicate the project; `voice-intelligence/` deprecated copy remains. | Directory listing; `docs/ARCHITECTURE_CONSOLIDATION.md`. |
| L7 | Low | WordPress-style stray artifacts in repo root (`patch.zlib.b64`, `0001-*.patch`, `navigation-sync-*.bundle`, `part*-tree.txt`, `redeploy.txt`) unrelated to backend runtime. | Repo root listing. |
| L8 | Low | `.env.example` has empty values and lacks some runtime vars now used (`DB_MODE`, `PGLITE_DATA_DIR`, `TEST_DATABASE_URL`, `STRICT_TENANT_ISOLATION` present; `RATE_LIMIT_*`, `SEARCH_*`, `PRIVATE_STORAGE_DIR` present partially; `PORT`, `CLIENT_ORIGIN` yes; missing `RATE_LIMIT_*`, `SEARCH_STRATEGY/UNION*`, `MVI_*` documented elsewhere). | `.env.example`. |

### 5.5 Unverified assumptions
- Actual production PostgreSQL schema/index state and Prisma tables were **not** inspected or modified (no DB connection made by this audit; all tests used in-memory PGlite).
- Frontend runtime behavior of `src/services/api.js` and `src/api/billingApi.js` against a deployed backend was inferred from code, not exercised in a browser session.
- MVI pytest suite was not executed in this baseline (not part of backend `npm test`).
- Real Keycloak token verification against a live realm was not executed (unit tests use HS256 dev tokens / mocks).

---

## 6. Baseline Verification Results

All baseline commands were run from the repository without modifying tests or source.

### 6.1 Backend automated tests
Command: `cd backend && npm test` (`node --import ./tests/helpers/testEnv.js --test tests/*.test.js`)

| Metric | Result |
|---|---|
| Exit code | 0 |
| Total tests | **251** |
| Passed | **246** |
| Failed | **0** |
| Skipped | **5** |
| Cancelled / Todo | 0 / 0 |
| Suites | 50 |
| Duration | ~20.2 s |
| DB mode | In-memory PGlite (`DB_MODE=pglite`, `PGLITE_DATA_DIR=memory://`), live `medicare_pro` untouched |

Skipped tests require a disposable PostgreSQL `TEST_DATABASE_URL` (e.g., real PostgreSQL appointment idempotency/concurrency and live prescription-upload HTTP/DB test). Test environment guard (`backend/tests/helpers/testEnv.js`) explicitly rejects `medicare_pro`.

### 6.2 Lint
Command: `npm run lint` (root `eslint .`)

- Exit code: 0; **0 errors, 1 warning** — unused eslint-disable directive in `src/components/common/SmartFilterBar.jsx:31`.
- No backend-specific lint script configured.

### 6.3 Frontend build
Command: `npm run build` (Vite)

- Exit code: 0; built in ~4.8 s; PWA precache 58 entries.
- Warnings: chunk > 500 kB after minification; Vite plugin timing warning for `vite-plugin-pwa` closeBundle; no build failure.

### 6.4 Coverage gaps (by endpoint/module)
- **No direct automated tests found** for: `/api/analytics` tenant scoping (only performance), `/api/prescriptions/:id/analyze` & `/analysis`, prescription integration endpoints (`link-patient`, `dispense`, `dispensations`, `lab-reports` list, `invoice`), `GET/PATCH /api/invoices/:id(+status)`, `GET /api/pharmacy`, `PATCH /api/pharmacy/dispensations/:id`, lab reports create/get, notifications (all), approvals decide/escalate/get detail/get queue tenant scope, versioning (all), scanner (all), biometric (all), `GET /api/clinical-assistant/sessions/:id` & `/prescriptions/:id`, `GET /api/doctors/specialties` indirect, `GET /api/health/live|ready` partially in enterpriseSecurity, `POST /api/prescriptions/upload` legacy path, clinical assistant query contract with frontend payload, MVI client contract against real backend error envelope.
- **Test-distribution imbalance:** heavy coverage on appointment hardening, prescription-upload OCR, error handler, config integrity, MedGemma safety; sparse coverage on workflow modules (approvals, versioning, notifications, scanner, biometric).

---

## 7. Measurable Completion Matrix

| Area | Current status | Evidence | Gap | Required remediation | Acceptance test |
|---|---|---|---|---|---|
| Architecture | ~80% — layered Express app, clear mounts, bootstrap; but repository bypass, dead legacy stack, duplicate mounts, no worker | `server.js`, `README.md`, 55 direct `pool.query`, `backend/routes/queue.js` unreferenced, 2× mounts | H5, M1, M2, M5, L1, L6, L7 | Remove/unmount-or-isolate dead legacy stack; consolidate route aliases or document; move SQL in controllers into repositories/services; split `app.js`/`server.js`; decide async job strategy | Architecture review checklist + no unmounted backend modules/tests; route table matches docs |
| API coverage | ~80% — 99 route defs / 108 `/api` instances inventoried; integration breaks C1, C2; MVI H4; docs H6 | §4 inventory; `src/api/clinicalAssistant.js`; `src/api/billingApi.js`; `medicare-voice-intelligence/mvi/medicare_client.py` | C1, C2, H4, H6, M8 | Align frontend payloads/routes with backend (or add contract-compatible endpoints); implement `patientId` filter or fix MVI; publish full API contract | Contract tests for every frontend/MVI call path; all discovered endpoints documented |
| Controllers | ~75% — consistent `asyncHandler` in most; missing authz/tenant checks in multiple controllers; heavy controllers embed SQL/tx | §4 rows; `prescriptionUploads.controller.js` (41 KB), `analytics.controller.js`, `billing.controller.js`, `pharmacy.controller.js`, `labReports.controller.js` | H1, H2, H3, M3 | Add tenant/patient ownership guards; move orchestration to services; uniform validators | Negative tests: cross-tenant and cross-patient requests return 403/404 for every scoped endpoint |
| Services | ~85% — 38 services with substantial domain logic, transactions, safety; but missing tenancy in some services (& approval/versioning/billing/pharmacy/lab), duplicate/legacy queue service | §3.6, §4, `approval.service.js`, `versioning.service.js`, `prescriptions.controller.js` | H2, M5, M9 | Centralize authorization/tenant checks in services; transactional boundaries audited; remove legacy queue service | Unit + integration tests per service; tenant isolation suite covers all modules |
| Repositories | ~60% — 12 repos exist for workflow modules; core modules bypass with 55 direct queries | §3.7 | M1 | Route all persistence through repositories or explicitly document exception; keep parameterized SQL | Static check/lint guard for direct `pool.query` outside repositories/allowlist |
| Validation | ~75% — hand-written validators + strong upload sniffing; gaps in query/body/id/numeric validation, silent coercion | `validate.js`, `validateWorkflow.js`, `search.controller.js`, route files | M3, C1 | Standardize per-endpoint validators (param/query/body, enums, dates, UUIDs); reject invalid input with 400; share schemas | Endpoint validation test matrix (valid/invalid/missing/oversized) |
| Error handling | ~90% — centralized envelope, production-safe 5xx, DB unavailable mapping; minor status-code/contract caveats; timeout non-cancellation | `errorHandler.js`, `requestContext.js` | M6, L2, L3 | Map 23505→409; document/verify envelope; abort handler on timeout or mark clearly; include requestId in morgan | Error contract tests incl. status codes and production redaction |
| Integrations | ~65% — Keycloak/OIDC, PostgreSQL, MedGemma, geo, OCR wired; frontend breaks C1/C2; MVI H4; Firebase legacy dead code; MVI pytest not run | §3.13, §5.2, §6 | C1, C2, H4, H5, M7, M10 | Fix frontend clients; fix MVI client error handling + patientId contract; verify live PG + Keycloak; remove/isolate Firebase legacy; run MVI tests | End-to-end contract tests frontend↔backend, MVI↔backend, Keycloak build; disposable PG integration tests green |
| Testing | ~80% — 251 tests, 246 pass, 5 skipped, exit 0; large untested surface (workflow modules, analytics tenancy, integration endpoints) | §6 | C1, C2, H1–H4, M10; coverage gaps | Add tests per endpoint matrix above; run disposable PostgreSQL integration suite; add contract tests for frontend/MVI; keep skips documented | 0 failures, 0 unexplained skips; every endpoint has positive + authz + validation + error-path coverage |
| Documentation | ~55% — README + partial `docs/API.md`; ~40 missing endpoint instances; wrong error format; stale architecture claims | `docs/API.md`, `README.md` | H6, L8 | Update `docs/API.md` to full inventory with auth/permission/tenant/error/pagination contracts; update README layering and `.env.example` | Doc-to-route automated diff shows 0 missing/extra endpoints; sample requests verified |

**Estimated completion: 78%** (weighted: architecture 15%, API coverage 20%, controllers 10%, services 10%, repositories 5%, validation 10%, error handling 5%, integrations 15%, testing 5%, documentation 5% — rounded from component ranges).

---

## 8. 100% Completion Acceptance Criteria

Module 1 may be declared 100% **only when all of the following are evidenced**:

1. **Endpoint accounting:** Every discovered endpoint (all 108 `/api` instances + `GET /`, or their approved consolidated replacement) appears in `docs/API.md` and the audit inventory with method, URL, handler, auth, authorization, tenant/ownership rule, validation, DB operations, response/error contract and tests; documentation-vs-route automated diff is zero.
2. **No unresolved Critical/High defects:** C1, C2, H1–H6 are fixed or explicitly documented as justified exceptions approved by the user, with residual risk stated (no hidden 100%).
3. **Tenant and patient isolation:** Every tenant-scoped and patient-scoped endpoint has explicit enforcement; negative automated tests prove cross-tenant and cross-patient access returns 403/404 for all roles including patient-role self-access rules. No regression in RBAC (no weakening of `requireRole`/`requirePermission`).
4. **Consistent API contracts:** Frontend (`src/api/*`, `src/hooks/useBilling.js`), MVI (`medicare-voice-intelligence/mvi/medicare_client.py`), and backend agree on paths, HTTP methods, request fields (`question` vs `query`, `patientId` filtering), response envelopes, error shape and status codes. Contract tests cover each call path.
5. **Validation & error handling verified:** Every endpoint validates params/query/body with consistent 400 responses on invalid input; centralized error envelope documented and tested, including 409 conflict semantics and production redaction; timeouts do not leave uncancelled/double-response behavior unaddressed.
6. **Architecture hygiene:** Dead/unmounted legacy backend code (`backend/routes/queue.js` stack, unused Firebase admin, deprecated duplicate backend schema) is either removed or explicitly quarantined and excluded from test/CI signals; duplicate route mounts resolved or documented; repository layering decision documented and enforced for new code; PGlite and `migrate.js` schema sets reconciled.
7. **Test baseline:** Backend `npm test` exits 0 with 0 failures and 0 **unexplained** skips; disposable-PostgreSQL integration tests (when `TEST_DATABASE_URL` is provisioned) pass; frontend lint 0 errors (warnings resolved or accepted); build succeeds; new tests cover all previously untested endpoints' positive, authorization, validation and error paths.
8. **Integration verification:** Keycloak/OIDC flow, PostgreSQL migrations on disposable DB, frontend↔backend critical flows (patients, prescriptions, prescription-uploads, appointments, clinical assistant, billing), and MVI↔backend critical flows have reproducible passing evidence; MVI test suite result recorded.
9. **Documentation updated:** `README.md` architecture layer statement matches reality; `docs/API.md` complete; `.env.example` covers all runtime variables without secrets; audit/remediation/acceptance docs updated with before/after evidence.
10. **No regressions:** No existing functionality removed, no RBAC weakened, no paid dependency introduced, no duplicate implementation added, no live `medicare_pro` database modified during verification.

**Explicit exception policy:** Any criterion not met must be listed as an approved exception with owner, rationale, risk, compensating control and expiry/review date; an exception prevents an unqualified "100%".

---

## 9. Final Audit Disposition

- Git checkpoint verified exactly at `491dbfb783f9af402bf4921ffd03b9a41dd0696d`; working tree clean; no source/config/schema/production changes made.
- Live backend architecture fully inventoried; 99 route definitions (108 `/api` endpoint instances + root) documented.
- Confirmed findings: **2 Critical, 6 High, 10 Medium, 8 Low** (plus unverified assumptions listed in §5.5).
- Baseline: backend tests 251 total / 246 pass / 5 skipped / 0 fail; lint 0 errors / 1 warning; build success with non-fatal warnings.
- Audited completion: **~78%**.
- Awaiting approval before any implementation. Remediation order is defined in `MODULE_1_BACKEND_ARCHITECTURE_API_REMEDIATION_PLAN.md`; acceptance definition is in `MODULE_1_BACKEND_ARCHITECTURE_API_ACCEPTANCE_CRITERIA.md`.

---

## 10. Remediation Addendum (2026-12-19)

This addendum records the post-remediation state. The baseline sections above are
retained unchanged as historical evidence. Full evidence and exceptions are in
`MODULE_1_FINAL_REMEDIATION_REPORT.md`.

### 10.1 Finding closure

| ID | Status | Evidence summary |
|---|---|---|
| C1 | **Closed** | Backend canonical field remains `question`; frontend `src/api/clinicalAssistant.js` sends `question`; legacy `query`-only is rejected with 400; backend + root contract tests pass. |
| C2 | **Closed** | Added tenant/patient-scoped `GET /api/billing/invoices`, `GET /api/billing/summary`, `POST /api/billing/invoices` (registered before `/:invoiceId`); `src/api/billingApi.js` uses shared `apiClient`; tests cover auth/tenant/validation/contract. |
| H1 | **Closed** | New `analytics.repository.js` + `analytics.controller.js` use `resolveTenantListContext` with tenant and patient self-scope; cross-tenant/patient tests pass. |
| H2 | **Closed** | Tenant/ownership/patient guards added across prescription integration, pharmacy, lab reports, approvals, versioning, clinical assistant history, scanner, MedGemma; nullable `hospital_id` added to tenant-aware tables via `schema_multitenant.sql`; negative tests pass. |
| H3 | **Closed** | Shared `isPatientScopedCaller`/`requireVerifiedPatientId`/`assertPatientSelfScope` applied to patients, exports, lab reports, timeline/invoices; cross-patient tests pass. |
| H4 | **Closed** | `GET /api/prescriptions?patientId=<uuid>` validated and tenant/patient-scoped; MVI client sends/parses structured error envelopes; MVI unit tests updated. |
| H5 | **Open — awaiting owner decision** | Legacy queue/Firebase stack and deprecated directories remain untouched because destructive deletion may affect references/tests and requires explicit approval. Documented as deprecated in `docs/ARCHITECTURE_CONSOLIDATION.md`; not mounted by live server. |
| H6 | **Closed** | `docs/API.md` rebuilt with complete endpoint inventory, aliases, auth/RBAC, tenant/patient rules, validation, error envelope, pagination, timeout/rate limits, and M1 persistence policy. |

### 10.2 Medium/Low closure

- **Closed:** M1 (repository extraction + static policy guard), M2 (both aliases mounted and rate-limited, documented), M3 (validators + table-driven matrix), M4 (shared schema file list; PGlite/PostgreSQL parity verified), M6 (timeout single-response guard + regression test), M7 (frontend API consistency + tests), M8 (`GET /api/appointments/:id` returns single object, verified by test), M9 (approval queue multi-role + pagination), L1–L5, L8.
- **Recorded limitation / agreed engineering decision:** M5 keeps synchronous OCR/AI in the request path with documented operational limits and 90 s upload timeout; no worker/job queue was added (would require explicit architecture approval). Underlying work is not cancelled on timeout.
- **Partially verified / external dependency:** M10 — disposable PostgreSQL cluster was provisioned locally (PostgreSQL 18.4, database `medicare_module1_test`, never `medicare_pro`): real-PostgreSQL appointment idempotency test and `phase1IntegrationHardening` PG branch pass; transaction rollback verified on real PostgreSQL; PGlite vs PostgreSQL schema parity matched 392 columns / 129 indexes / 367 constraints. Four live PaddleOCR tests remain skipped because no PaddleOCR service implementation/startup command exists in the repository, the `paddleocr` package is not installed, port `8001` is closed, and `PADDLEOCR_API_TOKEN` is empty in `.env`. Per instructions no new OCR implementation was introduced.
- **Open — awaiting owner decision:** H5 (legacy queue/Firebase stack and deprecated directories via `MODULE_1_CLEANUP_APPROVAL_REQUEST.md`), L6 (duplicate `backend/schema_enterprise.sql`) and L7 (stray root artifacts) were not deleted without approval.
- **Architecture exception requiring acceptance:** M5 synchronous OCR/AI retained; full review in `MODULE_1_ARCHITECTURE_EXCEPTIONS.md`.

### 10.3 Final verification snapshot

- Backend `npm test`: **264 tests, 259 pass, 0 fail, 5 skipped** (exit 0; 1 real-PG test skipped without `TEST_DATABASE_URL`, 4 PaddleOCR live tests skipped because no service exists/is running). With disposable `TEST_DATABASE_URL`: targeted integration run 22 tests, 18 pass, 0 fail, 4 skipped (PaddleOCR only); real-PG transaction rollback verified (`inside=1`, `afterRollback=0`).
- Root `npm test`: **122 tests, 122 pass, 0 fail, 0 skipped** (exit 0).
- Root `npm run lint`: **0 errors, 0 warnings** (exit 0).
- Root `npm run build`: **success** (exit 0).
- MVI environment: project virtual environment `medicare-voice-intelligence/.venv` (Python 3.11.9) created; installed exactly `requirements.txt` (faster-whisper 1.2.1, ctranslate2 4.9.2, onnxruntime 1.32.0, numpy 2.4.6, etc.); CUDA device count 1 with RTX 4060 Laptop GPU driver 581.86, ctranslate2 CUDA compute types available; no unrelated upgrades. Full MVI pytest: **167 passed, 0 failed, 0 errors, 0 skipped** (exit 0). Targeted API/auth/patient-isolation suite (including `test_medicare_client.py`): **34 passed** (exit 0).
- Git checkpoint `491dbfb783f9af402bf4921ffd03b9a41dd0696d` remains ancestor of HEAD (exit 0); history not rewritten; no commits created; live `medicare_pro` untouched; disposable PG stopped and removed.

### 10.4 Revised disposition

Remediation code, contracts, isolation, architecture hygiene, MVI validation, and documentation are complete and verified. It is **not** an unqualified 100%: H5/L6/L7 are owner approval decisions (documented in `MODULE_1_CLEANUP_APPROVAL_REQUEST.md`), M5 is an architecture exception awaiting acceptance (`MODULE_1_ARCHITECTURE_EXCEPTIONS.md`), and 4 PaddleOCR live tests remain environment-blocked (no in-repo service implementation/startup command, package absent, port closed, token empty). Formal acceptance gate: **NOT PASSED**; strict equal-weight criteria score **80%** (6 of 10 acceptance criteria fully met, 4 partial), estimated remediation completion **~94%**.
