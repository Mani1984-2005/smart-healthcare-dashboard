# API Reference

MediCare Pro backend REST API (Express 5, mounted under `/api`). This document
is the canonical endpoint inventory and request/response contract. It reflects
the Module 1 backend remediation (findings C1–C2, H1–H6, M1–M10, L1–L8).

## Conventions

### Base URL and aliases

- Base URL: `/api`
- `VITE_API_BASE_URL` (frontend) may override the origin; paths remain `/api/...`.
- **Billing aliases:** canonical `/api/billing`, backward-compatible alias
  `/api/invoices`. Both mount the same router (`GET /invoices`,
  `GET /summary`, `POST /invoices`, `GET /:invoiceId`,
  `PATCH /:invoiceId/status`).
- **Identity/RBAC aliases:** canonical `/api/rbac`, backward-compatible alias
  `/api/auth`. Both mount the same router and share the auth rate limiter.
- Both aliases are supported and rate-limited; new clients should use the
  canonical prefixes.

### Authentication

`authenticate` middleware (`backend/src/middleware/auth.js`):

- `AUTH_ENABLED=true`: requires a valid `Authorization: Bearer <JWT>` verified
  against Keycloak JWKS or the dev-token adapter (non-production only). Missing,
  invalid, expired, or revoked tokens return `401`.
- `AUTH_ENABLED=false` + `NODE_ENV=production`: fails closed with `503
  AUTH_REQUIRED`.
- `AUTH_ENABLED=false` + non-production: development compatibility mode attaches
  a system user. Individual services still enforce approval authorization and
  owner/privileged separation-of-duties in every auth mode.

Endpoints marked **Public** do not require a Bearer token. Endpoints marked
**Auth** require a verified caller. Permission columns list required
`requirePermission` / `requireRole` gates; `—` means authenticated caller only.
See `backend/src/config/roles.js` for the permission matrix.

### Tenant and patient isolation

- Staff tokens carry `hospitalId` (tenant). Requests are scoped to the caller's
  hospital; cross-tenant record access returns `403 CROSS_TENANT_ACCESS`.
- With `STRICT_TENANT_ISOLATION=true`, a missing/invalid hospital context is
  rejected; in the default non-strict mode legacy rows with `NULL hospital_id`
  remain readable where explicitly documented.
- Patient-scoped callers (`patient` role) are restricted to their own verified
  `patientId`. Access to another patient's record or filter returns `403`; an
  invalid UUID filter returns `400`.
- `GET /api/prescriptions` accepts `patientId=<uuid>`; patient callers may only
  pass their own verified id.
- New tenant-aware tables (`clinical_assistant_sessions`, `approval_requests`,
  `entity_versions`) have a nullable `hospital_id` for legacy rows; new rows
  persist the caller's verified tenant.
- Approval queue filtering matches `required_role = ANY(callerRoles)` (or
  `required_role IS NULL`), so multi-role callers see all applicable items.

### Error envelope

Centralized in `backend/src/middleware/errorHandler.js`:

```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Human-readable message",
    "details": [],
    "requestId": "correlation-id",
    "stack": "... (non-production only)"
  }
}
```

- `requestId` matches the `X-Request-Id` response header.
- PostgreSQL error mapping (`backend/src/utils/dbError.js`):
  - `23505` unique violation -> `409 CONFLICT` (`Duplicate record detected`)
  - `23503` foreign-key violation -> `400` (`Referenced record does not exist`)
  - `22P02` invalid text representation -> `400`
- Unknown server errors return `500` with a production-safe message (stack only
  outside production).
- `404` unknown routes use `NOT_FOUND`.

### Pagination

Paginated endpoints accept `page` (integer >= 1, default 1) and `limit`
(integer 1–100, default 20) via `validatePagination`. Response shape:

```json
{
  "success": true,
  "data": [],
  "pagination": { "page": 1, "limit": 20, "total": 0, "totalPages": 0 }
}
```

Invalid/fractional/out-of-range values return `400`.

### Request timeout, request ID, and rate limits

- `requestContextMiddleware` assigns/propagates `X-Request-Id`, records metrics,
  and enforces `REQUEST_TIMEOUT_MS` (default 30000 ms; minimum 2000 ms;
  prescription upload/OCR routes use at least 90000 ms). On timeout it returns
  a single `504 GATEWAY_TIMEOUT`; later handler writes are ignored. Underlying
  work is not forcibly cancelled (see M5 limitation below).
- Rate limiters (`backend/src/middleware/rateLimiters.js`) return `429` with
  `Retry-After` and the standard error envelope including `requestId`.
  `authLimiter` is mounted on both `/api/auth` and `/api/rbac`.
  Additional limiters apply to uploads, exports, search, biometric verify, geo,
  and MedGemma inference.

### Validation

Request validation is centralized in `backend/src/middleware/validate.js` and
`backend/src/middleware/validateWorkflow.js`: UUID/entity IDs, pagination,
dates (invalid/impossible/reversed ranges), enums, payload sizes, and body
requirements fail fast with `400`.

### Persistence policy (M1)

Controllers and services do not issue SQL directly. All domain SQL lives in
`backend/src/repositories/`. Documented infrastructure exceptions that may use
the database client directly:

- `backend/src/config/db.js`
- `backend/src/db/migrate.js`
- `backend/src/utils/dbError.js`
- `backend/src/services/audit.service.js`
- `backend/src/services/tenantGuard.service.js`
- `backend/src/services/tokenRevocation.service.js`

Transactions use shared helpers in `backend/src/db/transaction.js`.

---

## Health

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/health` | Public | Backward-compatible summary; always `200` with `database: connected\|disconnected` |
| GET | `/api/health/live` | Public | Liveness probe (event loop, uptime, memory) |
| GET | `/api/health/ready` | Public | Readiness probe; `200` when DB reachable, `503` otherwise with dependency checks |
| GET | `/api/health/metrics` | Auth + role `admin`/`hospital_admin`/`platform_admin` | HTTP latency/error metrics, DB pool, token revocation stats (no PHI) |
| GET | `/` | Public | Service name/version |

## Prescriptions

All routes require authentication. Patient callers are scoped to their own
records.

| Method | Path | Permission | Description |
|---|---|---|---|
| POST | `/api/prescriptions/upload` | `prescription:write` | Upload image/PDF (multipart field `prescription`), triggers OCR/AI synchronously |
| GET | `/api/prescriptions/export` | `prescription:read` | Export prescriptions (`?format=json`) |
| GET | `/api/prescriptions` | `prescription:read` | Paginated list; supports validated filters incl. `patientId` UUID (tenant + patient isolation) |
| GET | `/api/prescriptions/:id/document` | `prescription:read` | Authenticated document retrieval (never public `/uploads`) |
| GET | `/api/prescriptions/:id/audit` | `prescription:read` | Audit trail |
| GET | `/api/prescriptions/:id` | `prescription:read` | Detail + OCR text |
| DELETE | `/api/prescriptions/:id` | `prescription:write` | Delete |
| POST | `/api/prescriptions/:id/analyze` | `prescription:write` | Run AI analysis |
| GET | `/api/prescriptions/:id/analysis` | `prescription:read` | Retrieve stored analysis |
| POST | `/api/prescriptions/:id/link-patient` | `prescription:write` | Link prescription to a patient (tenant/patient checked) |
| POST | `/api/prescriptions/:id/dispense` | `pharmacy:dispense` | Record dispensation |
| GET | `/api/prescriptions/:id/dispensations` | `prescription:read` | List dispensations |
| GET | `/api/prescriptions/:id/lab-reports` | `prescription:read` | Linked lab reports |
| POST | `/api/prescriptions/:id/invoice` | `billing:write` | Generate invoice |

### Prescription upload workflow (`/api/prescription-uploads`)

Staff-only (`ocrAccess` gate + staff role allowlist; patient role denied).
OCR runs synchronously in the request path (M5 documented limitation: no
worker/job queue; long routes get a 90 s timeout envelope, and timeout does not
cancel underlying OCR/AI work).

| Method | Path | Permission | Description |
|---|---|---|---|
| POST | `/api/prescription-uploads` | `prescription:write` **or** `pharmacy:dispense` | Upload + OCR + medicine matching; multipart field `prescription` |
| GET | `/api/prescription-uploads/catalogue` | `prescription:read` | Formulary medicine catalogue search |
| GET | `/api/prescription-uploads/export` | `prescription:read` | Export uploads (`?format=json`) |
| GET | `/api/prescription-uploads` | `prescription:read` | Paginated upload list |
| GET | `/api/prescription-uploads/:id/document` | `prescription:read` | Private document download |
| GET | `/api/prescription-uploads/:id/audit` | `prescription:read` | Upload audit trail |
| GET | `/api/prescription-uploads/:id` | `prescription:read` | Upload detail |
| POST | `/api/prescription-uploads/:id/match` | `prescription:write` **or** `pharmacy:dispense` | Re-run medicine matching |
| POST | `/api/prescription-uploads/:id/review` | `prescription:write` **or** `pharmacy:dispense` | Submit pharmacist review |
| DELETE | `/api/prescription-uploads/:id` | `prescription:write` | Delete upload |

## Patients

| Method | Path | Permission | Description |
|---|---|---|---|
| POST | `/api/patients` | `patient:write` | Create patient |
| GET | `/api/patients/export` | `patient:read` | Export patients |
| GET | `/api/patients` | `patient:read` | Paginated list |
| GET | `/api/patients/:id` | `patient:read` | Detail (UUID or integer id) |
| PATCH | `/api/patients/:id` | `patient:write` | Update |
| DELETE | `/api/patients/:id` | `patient:write` | Delete |
| GET | `/api/patients/:patientId/lab-reports` | `patient:read` | Patient-scoped lab reports (paginated) |
| GET | `/api/patients/:patientId/invoices` | `billing:read` | Patient-scoped invoices |
| GET | `/api/patients/:patientId/timeline` | `patient:read` | Unified clinical timeline (validated `types`, date filters) |

## Search, analytics, and geo intelligence

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/api/search` | `prescription:read` | Cross-entity advanced search; validated `q`, `riskLevel`, `dateFrom`, `dateTo`, pagination |
| GET | `/api/analytics/dashboard` | `patient:read` | Tenant/patient-scoped aggregate metrics |
| GET | `/api/geo/facilities` | any of `patient:read`, `prescription:read`, `pharmacy:dispense`, `clinical_assistant:use` | Geo facilities |
| GET | `/api/geo/nearby` | same as above | Nearby facilities |
| GET | `/api/geo/search` | same as above | Geo search |
| GET | `/api/geo/accessibility` | same as above | Accessibility metrics |
| GET | `/api/geo/density` | same as above | Facility density |

Geo routes are additionally protected by a dedicated 80 requests / 5 min
`GEO_RATE_LIMIT_EXCEEDED` limiter.

## Pharmacy, lab reports, and billing

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/api/pharmacy` | `prescription:read` | List pharmacies |
| PATCH | `/api/pharmacy/dispensations/:dispensationId` | `pharmacy:dispense` | Update dispensation status (validated status/date) |
| POST | `/api/lab-reports` | `lab:write` | Create lab report (tenant/patient/prescription ownership checked) |
| GET | `/api/lab-reports/:id` | `patient:read` | Lab report detail (tenant scoped) |
| GET | `/api/billing/invoices` (alias `/api/invoices/invoices`) | `billing:read` | Paginated invoice list with validated filters |
| GET | `/api/billing/summary` (alias `/api/invoices/summary`) | `billing:read` | Billing summary with validated filters |
| POST | `/api/billing/invoices` (alias `/api/invoices/invoices`) | `billing:write` | Create invoice (validated line items, dates, currency) |
| GET | `/api/billing/:invoiceId` (alias `/api/invoices/:invoiceId`) | `billing:read` | Invoice detail |
| PATCH | `/api/billing/:invoiceId/status` (alias `/api/invoices/:invoiceId/status`) | `billing:write` | Update status (void/refund flow through approval engine) |

Note: `/api/billing/invoices` is registered before `/api/billing/:invoiceId`
(and likewise under the `/api/invoices` alias) so `invoices` and `summary`
are not captured as `:invoiceId`.

## Clinical assistant

Canonical request body field is `question` (C1); a legacy `query`-only body is
rejected with `400`.

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/api/clinical-assistant/status` | `clinical_assistant:use` | Assistant/model status |
| POST | `/api/clinical-assistant/query` | `clinical_assistant:use` | Ask `question` (optional `sessionId`, `prescriptionId`, `patientId`), session-scoped answer |
| GET | `/api/clinical-assistant/sessions/:sessionId` | `clinical_assistant:use` | Session history (owner or narrowed privileged roles `admin`, `hospital_admin`, `platform_admin`, `auditor`, `system`) |
| GET | `/api/clinical-assistant/prescriptions/:id` | `clinical_assistant:use` | History for a prescription (tenant/ownership checked) |

## MedGemma clinical AI

All routes require authentication; PHI redaction and prompt-injection checks are
applied in the controller/service.

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/api/medgemma/status` | any of `clinical_assistant:use`, `prescription:read`, `patient:read`, `lab:write`, `pharmacy:dispense` | Model/provider readiness |
| GET | `/api/medgemma/evidence` | same as above | Curated clinical references + drug safety check |
| POST | `/api/medgemma/query` | same as above | Clinical Q&A / medication safety / history summary; context patient/prescription IDs tenant-checked; inference limiter |
| POST | `/api/medgemma/analyze-document` | `clinical_assistant:use`, `pharmacy:dispense`, or `lab:write` | Analyze free text/document; inference limiter |
| POST | `/api/medgemma/analyze-ocr/:uploadId` | `prescription:read`, `prescription:write`, `clinical_assistant:use`, or `pharmacy:dispense` | Analyze existing OCR upload; UUID validated; tenant/ownership checked; inference limiter |

## Doctors and appointments

Mounted under `/api/doctors` and `/api/appointments`. Authenticated; roles
`admin`, `doctor`, `nurse`, `receptionist`, `patient`, `system`.

| Method | Path | Description |
|---|---|---|
| GET | `/api/doctors` | List active doctors (tenant scoped) |
| GET | `/api/doctors/specialties` | List specialties (tenant scoped) |
| GET | `/api/appointments/availability` | Check slot availability (`doctorId`, `date`) |
| GET | `/api/appointments` | List appointments (staff tenant-scoped; patient own only) |
| POST | `/api/appointments` | Book appointment; supports `Idempotency-Key`; patient self-book enforced |
| GET | `/api/appointments/:id` | **Single appointment object** (`data` is an object, not an array) |
| DELETE | `/api/appointments/:id` | Cancel (`reason` max 500 chars; body/query precedence; idempotent retry rules) |
| PATCH | `/api/appointments/:id/reschedule` | Reschedule (`Idempotency-Key`, validated date/time) |

## Identity & RBAC (canonical `/api/rbac`, alias `/api/auth`)

| Method | Path | Auth / Role | Description |
|---|---|---|---|
| POST | `/api/rbac/dev-token` | Public (non-production only, `ENABLE_DEV_TOKEN_ENDPOINT=true` opt-in) | Issue dev-mode token with safe role allowlist; blocked in production and when `KEYCLOAK_JWKS_URI` is configured; disabled by default |
| GET | `/api/rbac/me` | Auth | Current identity + roles/permissions |
| POST | `/api/rbac/logout` | Auth | Revoke current token/refresh entry |
| GET | `/api/rbac/roles` | Auth + admin roles | List roles |
| GET | `/api/rbac/users/:userId/roles` | Auth + admin roles, UUID param | List user's roles |
| POST | `/api/rbac/users/:userId/roles` | Auth + admin roles, UUID param, validated role | Assign role |
| DELETE | `/api/rbac/users/:userId/roles/:roleName` | Auth + admin roles, UUID param, validated role name | Revoke role |

Admin roles are defined in `rbac.routes.js` (`ADMIN_ROLES`).

## Approvals

Second-person-sign-off workflow. Handlers registered in
`backend/src/workflowBootstrap.js`.

| Method | Path | Auth / Permission | Description |
|---|---|---|---|
| POST | `/api/approvals` | Auth + staff role, validated create body | Submit request (`entityType`, `action`, `payload`, optional `requiredRole`) |
| GET | `/api/approvals` | Auth + `approval:decide`; validated pagination/query | Queue filtered by `status`, `entityType`, and **all** caller roles (`required_role = ANY(roles)` or NULL); returns `pagination` |
| GET | `/api/approvals/:id` | Auth, UUID param; owner or privileged/tenant scoped | Detail |
| POST | `/api/approvals/:id/decide` | Auth + `approval:decide`, UUID param, validated decision | Approve/reject; separation-of-duties (requester cannot decide own request) in all auth modes |
| POST | `/api/approvals/:id/escalate` | Auth + `approval:decide`, UUID param, validated escalation | Escalate to another role |

## Notifications

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/notifications` | Auth + pagination | Paginated list for current user |
| PATCH | `/api/notifications/:id/read` | Auth + UUID param | Mark one read |
| POST | `/api/notifications/read-all` | Auth | Mark all read |
| GET | `/api/notifications/preferences` | Auth | Per-channel preferences |
| PUT | `/api/notifications/preferences` | Auth + validated body | Update preferences |

## Entity versioning / audit

| Method | Path | Auth / Permission | Description |
|---|---|---|---|
| GET | `/api/versions/:entityType/:entityId` | Auth + `version_history:read`; validated entity type, UUID | Version history (tenant/ownership checked) |
| GET | `/api/versions/:entityType/:entityId/diff` | Auth + `version_history:read`; `from`/`to` validated | Diff between versions |
| GET | `/api/versions/:entityType/:entityId/:versionNumber` | Auth + `version_history:read`; version validated | Specific version |
| POST | `/api/versions/:entityType/:entityId/:versionNumber/restore` | Auth + `version_history:restore`; validated | Restore version |

## Scanner (barcode / QR)

| Method | Path | Auth / Permission | Description |
|---|---|---|---|
| POST | `/api/scanner/barcode/lookup` | Auth + validated payload | Look up medicine by barcode |
| POST | `/api/scanner/barcode/register` | Auth + `pharmacy:dispense` + validated payload | Register barcode |
| POST | `/api/scanner/qr/lookup` | Auth + validated payload | Resolve QR payload; authorization/tenant check precedes scan-event recording |
| POST | `/api/scanner/qr/patients/:patientId` | Auth + `patient:write`, UUID param | Generate patient QR (tenant scoped) |
| POST | `/api/scanner/qr/prescriptions/:id` | Auth + `prescription:write`, UUID param | Generate prescription QR (tenant scoped) |

## Biometric (WebAuthn)

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/api/biometric/register/options` | Auth | Registration challenge |
| POST | `/api/biometric/register/verify` | Auth + validated body | Complete registration |
| POST | `/api/biometric/auth/options` | Auth | Authentication challenge |
| POST | `/api/biometric/auth/verify` | Public (login step) + validated body + limiter | Verify assertion |
| GET | `/api/biometric/credentials` | Auth | List registered credentials |
| DELETE | `/api/biometric/credentials/:credentialId` | Auth + validated credential ID | Revoke credential |
