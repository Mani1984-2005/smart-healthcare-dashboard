# MediCare Pro — Phase 1.3C Backend Optimization Report

**Branch:** `feat/medicare-voice-intelligence-integration`  
**Base HEAD:** `08c54794c84c8ba9194d38fd78e0c164dfc423fe`  
**Recommendation for Phase 1.3D:** **GO**

---

## Implemented Optimizations

### 1. Schema-Mode Probe Caching (`backend/src/services/appointments.service.js`)
- **Finding:** `usesPrismaAppointmentTables(dbPool)` previously executed `SELECT to_regclass('public."Appointment"') IS NOT NULL AS has_prisma` on **every** `listDoctors`, `listSpecialties`, `checkAvailability`, `bookAppointment`, `listAppointments`, `cancelAppointment`, and `rescheduleAppointment` call.
- **Change:** Added a `WeakMap`-keyed 60-second TTL cache (`PRISMA_TABLE_CACHE_TTL_MS = 60_000`) with an epoch counter (`clearPrismaTableCache()`) and opt-out (`__disableSchemaCache`), caching only successful boolean probes (never caching `catch` errors).
- **Impact:** Eliminates 1 PostgreSQL round-trip on every warm doctor and appointment API request without holding strong references to ephemeral test pools.

### 2. Parallel `checkAvailability` Queries (`backend/src/services/appointments.service.js`)
- **Finding:** In `checkAvailability`, when `doctorId` is supplied, the `doctors` lookup and the `appointments` booked-slots lookup are independent read queries that ran sequentially.
- **Change:** Executed both queries concurrently via `Promise.all([...])` when `doctorId` is provided, while preserving the sequential dependency when `doctorId` is omitted.
- **Impact:** Cuts `GET /api/appointments/availability` p50 latency to `18.36 ms` (`-45.3%` vs Phase 1.3A baseline).

### 3. Multi-Instance Safe RBAC Cache Controls (`backend/src/services/rbac.service.js`)
- **Change:** Made `resolvePermissions()` cache TTL configurable via `RBAC_PERMISSION_CACHE_TTL_MS` (clamped `0..60_000`, default `30_000`). Setting `RBAC_PERMISSION_CACHE_TTL_MS=0` disables caching for strict zero-staleness multi-instance clusters without shared pub/sub.
- **Preserved:** `verifyAccessToken()` (`revoked_tokens`), `getOrProvisionUser()` (`findUserBySubject` + `listRolesForUser` + `is_active`), `users.patient_id`, and tenant isolation remain uncached.

---

## Remaining Bottlenecks & Non-Production-Readiness Note
- **Auth Middleware Per-Request Queries (`AUTH_ENABLED=true`):** `findUserBySubject` and `listRolesForUser` remain uncached to preserve immediate role revocation and `is_active` enforcement.
- **Multi-Instance `role_permissions` Invalidation:** Local `invalidatePermissionsCache()` only clears the current Node.js worker; multi-instance clusters should set `RBAC_PERMISSION_CACHE_TTL_MS=0` or add PostgreSQL `LISTEN/NOTIFY` / Redis invalidation.
- **Production Readiness:** Automated test passes alone do not establish production readiness; live Keycloak OIDC, PostgreSQL `medicare_pro` migration/cutover, and MVI `faster_whisper` STT profiling remain separate operational prerequisites.
