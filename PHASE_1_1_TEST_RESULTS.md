# PHASE 1.1 — Test Results

**Date:** 2026-12-18

| Suite | Command | Passed | Failed | Skipped | Notes |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **1. MVI Python Suite** | `E:\MediCare-Voice-Intelligence\.venv\Scripts\python.exe -m pytest -q` (in `medicare-voice-intelligence/`) | **161** | **0** | **0** | Includes `X -> Y -> X` UUID uniqueness & retry preservation in `tests/test_phase1_hardening.py`. |
| **2. Express Backend Suite** | `npm --prefix backend test` | **241** | **0** | **5** | `46` suites (`246` total). Skips: `2` `TEST_DATABASE_URL` (`appointments.test.js:648`, `prescriptionUploads.live.test.js:176`), `3` `PaddleOCR` (`prescriptionUploads.live.test.js:130,144,159`). |
| **3. Disposable PG 18.4 Migration & Multi-Connection Concurrency** | `TEST_DATABASE_URL=... node --import ./backend/tests/helpers/testEnv.js --test backend/tests/appointments.test.js backend/tests/phase1IntegrationHardening.test.js backend/tests/migrationAndTenantSafety.test.js` | **23** | **0** | **0** | Verified `runMigrations` (standard + integer-schema + replay), concurrent two-pool same-slot race, concurrent same-key/same-payload, restart simulation (`poolB`), `409` mismatch, and `X -> Y -> X`. |
| **4. Migration Repeatability & Rollback (PG 18.4)** | `psql -f migration_reschedule_idempotency.sql` + `DROP TABLE IF EXISTS public.appointment_reschedule_idempotency` | **PASS** | **0** | **0** | `MIG_REPEAT_EXIT=0`, `MIG_ROLLBACK_EXIT=0`, `P11_PG_CLEAN=True`. |
| **5. Frontend Suite & Production Build** | `npm test` + `npm run build` | **116** | **0** | **0** | `26` suites; Vite production build exit `0` (`2.50s`, `52` PWA entries). |

**Limitation noted:** On live `medicare_pro`, `migration_reschedule_idempotency.sql` has **not** been executed yet (by design, awaiting separate `medicare_migrator` maintenance approval).
