# MediCare Pro — Canonical vs. Legacy Module Ownership (Phase 1 Gap 5)

**Canonical Voice Intelligence:** `medicare-voice-intelligence/`  
**Legacy Voice Intelligence (DEPRECATED):** `voice-intelligence/`  
**Archived Course/Phase Snapshots (DEPRECATED):** `part1/`, `part2/`, `part3a/`, `part3b/`, `part3c/`

---

## 1. Voice Intelligence Ownership

- **Active runtime & tests:** `medicare-voice-intelligence/` is the sole canonical Voice Intelligence service (Stage 1 integration correctness, Stage 2 SQLite persistence, RS256/JWKS fail-closed security, query-param + body cancellation reason, reschedule `Idempotency-Key`).
- **Legacy `voice-intelligence/`:** Retained in-tree temporarily for historical reference only; **do not start or route production traffic to `voice-intelligence/`**. No files were deleted during Module 1 remediation because destructive removal of potentially referenced legacy trees requires explicit owner approval (documented as an open decision in `MODULE_1_FINAL_REMEDIATION_REPORT.md`).

## 2. Dual Doctor & Appointment Schema Compatibility (`backend/src/services/appointments.service.js`)

- **Production PostgreSQL (`medicare_pro`):** Uses Prisma PascalCase tables `"Doctor"` and `"Appointment"` (integer `patientId`, text `id`, `hospital_id` tenant column).
- **Embedded PGlite / Legacy SQL Schema (`schema_appointments.sql`):** Uses snake_case `doctors` and `appointments` tables (UUID `id`, `tenant_id`).
- `appointments.repository.js` detects `"Doctor"` / `"Appointment"` via `usesPrismaAppointmentTables(dbPool)`; `appointments.service.js` is pure orchestration/authorization/serialization. Both branches are preserved so production PostgreSQL and PGlite test suites operate safely without destructive migrations.

## 3. Backend Layering (Module 1 Enforcement)

- **Canonical flow:** `src/server.js` (startup, config validation, listen, graceful shutdown) starts `src/app.js` (middleware, routes, error handlers).
- **Data access:** domain SQL lives only in `backend/src/repositories/`. Controllers/services are SQL-free; a static policy test enforces the allowlist (`config/db.js`, `db/migrate.js`, `utils/dbError.js`, `services/audit.service.js`, `services/tenantGuard.service.js`, `services/tokenRevocation.service.js`).
- **Transactions:** shared `beginTransaction` / `commitTransaction` / `rollbackTransaction` helpers in `backend/src/db/transaction.js`.
- **Schema migrations:** `backend/src/db/schemaFiles.js` is the single ordered source shared by `db/migrate.js` (external PostgreSQL) and the embedded PGlite bootstrap. A PGlite vs. disposable PostgreSQL parity check matched 392 columns, 129 indexes, and 367 constraints.
- **API prefixes:** canonical billing prefix `/api/billing` with `/api/invoices` retained as a documented alias; canonical identity prefix `/api/rbac` with `/api/auth` retained as a documented alias. Both alias pairs are mounted and rate-limited.
- **Duplicate/legacy artifacts:** Duplicate `backend/schema_enterprise.sql` has been removed (L6; canonical `backend/src/db/schema_enterprise.sql` preserved). Legacy stack (H5) and `metadata.json`/`firebase-blueprint.json`/`firestore.rules` remain retained per owner decision (see `MODULE_1_APPROVED_IMPLEMENTATION_PLANS.md`).

## 4. Contract Summary

- Clinical assistant canonical field is `question`; legacy `query`-only payloads are rejected with `400` (C1).
- Billing frontend (`src/api/billingApi.js`) uses shared `apiClient` against `/api/billing/invoices` and `/api/billing/summary` (C2).
- All API contracts, aliases, auth/tenant/error/pagination behavior and the complete endpoint inventory are documented in [`docs/API.md`](API.md).
- Module 1 remediation state, verification evidence, and explicit exceptions are in [`MODULE_1_FINAL_REMEDIATION_REPORT.md`](../MODULE_1_FINAL_REMEDIATION_REPORT.md).
