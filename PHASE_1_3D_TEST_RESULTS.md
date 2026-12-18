# MediCare Pro — Phase 1.3D Test Results

**Branch:** `feat/medicare-voice-intelligence-integration`  
**Base HEAD:** `08c54794c84c8ba9194d38fd78e0c164dfc423fe`

---

## Verification Matrix

| Suite | Command / Scope | Result |
|---|---|---|
| Express Backend Full Suite (PGlite) | `npm --prefix backend test` | **244 passed, 0 failed, 5 skipped** |
| Disposable PostgreSQL 18.4 Suite (`task-2378`) | `appointments.test.js`, `phase1IntegrationHardening.test.js`, `migrationAndTenantSafety.test.js`, `rbacCache.test.js`, `rbacConsolidation.test.js` (`127.0.0.1:5437/medicare_pro_phase13d_final`) | **26 passed, 0 failed, 0 skipped** |
| MVI Python Tests (non-STT modules) | `python -m pytest tests/test_audio.py tests/test_config.py tests/test_intent_engine.py tests/test_medicare_client.py tests/test_nlu_and_dialogue.py tests/test_phase1_hardening.py tests/test_security.py -q` | **76 passed, 0 failed** |
| MVI Full Discovery Note | `python -m pytest tests -q` (from Phase 1.2) | **11 STT-importing files skipped/errored collection** (`faster_whisper` not installed in system Python 3.11) |

---

## New Phase 1.3D Regression Coverage (`backend/tests/rbacConsolidation.test.js`)
- Verified `getOrProvisionUser` executes **1 SQL query** (`LEFT JOIN user_roles`) for existing provisioned users.
- Verified deduplicated, sorted multi-role resolution (`doctor`, `nurse`) with no duplicate `user_roles` rows.
- Verified 0-role user fallback to `[ROLES.PATIENT]` and missing-user `upsertUserFromToken` provisioning.
- Verified under `AUTH_ENABLED=true`: valid Bearer token (`200`), cross-patient query (`403`), immediate role revocation (`revokeRole` reflected on next `/api/auth/me` call), inactive user (`is_active = false` -> `403 USER_DISABLED`), and revoked token (`POST /api/auth/logout` -> `401 TOKEN_REVOKED`).
- Note on skipped tests: the 5 skipped tests in `npm --prefix backend test` are `TEST_DATABASE_URL`/live-PostgreSQL gated tests when `TEST_DATABASE_URL` is unset; the real-PG appointment test ran and passed (`26/26`) in `task-2378`.
