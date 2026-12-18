# MediCare Pro — Phase 1.3E Baseline & Initial Bottleneck Assessment

**Branch:** `feat/medicare-voice-intelligence-integration`  
**HEAD:** `08c54794c84c8ba9194d38fd78e0c164dfc423fe`  
**Mode:** Strict Read-Only Assessment (no source changes, no password resets, no live DB mutations, no commits/pushes)

---

## Stage 1 — Baseline Verification & Environment Findings

### 1. Git State & Phase 1.3D Reports
- **Branch & HEAD:** `feat/medicare-voice-intelligence-integration` at `08c54794c84c8ba9194d38fd78e0c164dfc423fe`.
- **Safeguards:** `70` staged `D` entries under `backend/.pgdata/*` preserved (`STAGED_PGDATA_D=70`); `reconcile_medicare_pro.sql` untouched (`RECONCILE_SQL_DIFF=0`).
- **Phase 1.3D Reports Verified:**
  - `PHASE_1_3D_OPTIMIZATION_READINESS_ASSESSMENT.md` (7,180 bytes)
  - `PHASE_1_3D_IMPLEMENTATION_REPORT.md` (2,247 bytes)
  - `PHASE_1_3D_TEST_RESULTS.md` (2,050 bytes)
  - `PHASE_1_3D_BENCHMARK_REPORT.md` (1,831 bytes)
  - `PHASE_1_3D_SECURITY_AND_DIFF_REVIEW.md` (1,868 bytes)

### 2. PostgreSQL 5432 & `medicare_app` Authentication Diagnosis
- **Service & Port:** `postgresql-x64-18` is `Running` and listening on `127.0.0.1:5432`.
- **Configured Connection Source:** Repository-root `.env` (`E:\MediCare-Pro\smart-healthcare-dashboard\.env`) sets `PGHOST=127.0.0.1`, `PGPORT=5432`, `PGDATABASE=medicare_pro`, `PGUSER=medicare_app` (with `PGPASSWORD` populated).
- **Read-Only Connectivity Verified:** Connecting via `backend/src/config/db.js` (`loadRootEnv()` in `backend/src/config/env.js`) succeeded read-only:
  - `current_user: 'medicare_app'`, `current_database: 'medicare_pro'`, `port: 5432`, `PostgreSQL 18.4`.
- **Why Manual CLI Authentication Failed:** `pg_hba.conf` requires password authentication on `127.0.0.1:5432`, `%APPDATA%\postgresql\pgpass.conf` is absent (`False`), and running `psql` without sourcing the repo-root `.env` leaves `PGPASSWORD` unset in the shell. (`backend/src/config/env.js` succeeds because `loadRootEnv()` explicitly loads `REPO_ROOT/.env`.)

### 3. Existing Performance Instrumentation & Reusable Test Infrastructure
- **In-Process Metrics (`backend/src/middleware/requestContext.js`):** Tracks `totalRequests`, `totalErrors5xx`, `totalErrors4xx`, and per-route-group `count`, `errors5xx`, `avgMs`, `p95Ms`, and `maxMs` (200-sample sliding window).
- **Health & Pool Telemetry (`backend/src/routes/health.routes.js`):**
  - `GET /api/health/live` (`uptimeSeconds`, `memoryRssMb`)
  - `GET /api/health/ready` (`pool.totalCount`, `idleCount`, `waitingCount`)
  - `GET /api/health/metrics` (admin-only operational metrics + token revocation stats)
- **Test Harness (`backend/package.json`, `backend/tests/helpers/testEnv.js`):** Supports isolated PGlite (`npm --prefix backend test`), unit subset (`npm --prefix backend run test:unit`), and disposable PostgreSQL 18.4 via `TEST_DATABASE_URL` (blocking `medicare_pro` in test mode).

---

## Stage 2 — Initial Bottleneck Assessment

| Area | Current State & Evidence | Remaining Gap / Consideration |
|---|---|---|
| **DB Query Patterns** | `resolvePermissions()` cached (30s TTL), `usesPrismaAppointmentTables()` cached (60s WeakMap), `findUserWithRolesBySubject()` consolidated to 1 `LEFT JOIN` query (`4 -> 3` warm queries/req on `/api/doctors`). `idx_patients_hospital_created_at` added. | `revoked_tokens` + `findUserWithRolesBySubject` remain uncached per authenticated request (required for immediate revocation/disablement). Non-appointment modules (`prescriptions`, `patients`, `analytics`) have not been load-profiled at large table scale. |
| **Connection Pool** | `pg.Pool` configured with `max: 20`, `idleTimeoutMillis: 30000`, `connectionTimeoutMillis: 5000`; `0.28 ms` p50 acquisition wait under 20 concurrent requests. | Adequate for single-instance; multi-worker deployments must budget total `workers * max <= PG max_connections`. |
| **RBAC & Auth Paths** | `AUTH_ENABLED=true` checks `revoked_tokens` + `findUserWithRolesBySubject` + cached `resolvePermissions`. | Multi-instance `role_permissions` cache invalidation is local-only unless `RBAC_PERMISSION_CACHE_TTL_MS=0` or shared pub/sub (`LISTEN/NOTIFY` / Redis) is used. |
| **API Response Processing** | `compression()` + `express.json({ limit: '2mb' })` + `morgan` + `express-rate-limit` (`MemoryStore`). | `express-rate-limit` `MemoryStore` is single-process; `morgan` writes synchronously per request. |
| **MVI Lifecycle** | FastAPI `lifespan` warmup reduced cold first-turn latency from `33.812 ms` to `1.240 ms` (`20.1 KiB` traced peak). | `STTService` (`faster_whisper`) remains unmeasured in this Python 3.11 environment (`faster_whisper` not installed). |

---

## Unresolved Issues & Recommended Next Steps

1. **Unresolved Environment Gaps (Out of Local Code Scope):**
   - `faster_whisper` is not installed in system Python 3.11, blocking live MVI STT latency profiling.
   - `AUTH_ENABLED=false` in local `.env` until Keycloak realm/JWKS provisioning is activated.
2. **Recommended Phase 1.3E Next Steps (Awaiting Approval):**
   - Profile non-appointment high-traffic endpoints (`patients`, `prescriptions`, `search`, `analytics`) on disposable PG 18.4 with larger synthetic datasets (e.g., 5k–10k rows) to verify index coverage and pagination efficiency.
   - Evaluate whether `requestContext.js` / `health/metrics` or response payload sizing (e.g., `patients` / `appointments` pagination defaults) has measurable optimization headroom without breaking frontend contracts.

Stopping here for your review before any Phase 1.3E implementation.
