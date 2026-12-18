# MediCare Pro — Phase 1.3C Security & Regression Report

**Branch:** `feat/medicare-voice-intelligence-integration`  
**Base HEAD:** `08c54794c84c8ba9194d38fd78e0c164dfc423fe`

---

## 1. Security Controls Preserved
- **Authentication & Token Revocation:** `verifyAccessToken()` (`revoked_tokens` DB check), `getOrProvisionUser()`, `is_active`, and `users.patient_id` DB mapping remain uncached and authoritative.
- **RBAC Cache Multi-Instance Safety:**
  - User-level role assignment/revocation (`listRolesForUser`) is queried per authenticated request and takes effect immediately across all instances.
  - Matrix-level `role_permissions` cache defaults to `30s` TTL and can be disabled via `RBAC_PERMISSION_CACHE_TTL_MS=0` for strict multi-instance consistency; recommended production upgrade for multi-node clusters is PostgreSQL `LISTEN/NOTIFY` or Redis pub/sub invalidation.
- **Appointment Integrity:** Booking conflict protection, `FOR UPDATE` locking, idempotency payload-hash validation, ownership checks, and `auditWarning` surfacing remain intact.

---

## 2. Regression Test Results

| Suite | Result |
|---|---|
| Express Backend Full Suite (`npm --prefix backend test`, PGlite) | **242 passed, 0 failed, 5 skipped** (`TEST_DATABASE_URL`/live-DB gated) |
| Disposable PostgreSQL 18.4 (`appointments.test.js`, `phase1IntegrationHardening.test.js`, `migrationAndTenantSafety.test.js`, `rbacCache.test.js`) | **24 passed, 0 failed, 0 skipped** |
| Frontend Unit & Integration Tests (`npm test`) | **116 passed, 0 failed, 0 skipped** |
| MVI Python Tests (non-STT modules) | **76 passed, 0 failed** (`faster_whisper` not installed in system Python 3.11) |
