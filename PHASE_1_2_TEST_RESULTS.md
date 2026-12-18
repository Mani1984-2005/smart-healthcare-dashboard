# MediCare Pro — Phase 1.2 Test Results

**Branch:** `feat/medicare-voice-intelligence-integration`  
**Base HEAD:** `08c54794c84c8ba9194d38fd78e0c164dfc423fe`

---

## Summary Matrix

| Suite / Verification | Command / Target | Result |
|---|---|---|
| Express Backend (PGlite) | `npm --prefix backend test` | **241 passed, 0 failed, 5 skipped** |
| Disposable PostgreSQL 18.4 Integration | `appointments.test.js`, `phase1IntegrationHardening.test.js`, `migrationAndTenantSafety.test.js` (`127.0.0.1:5433/medicare_pro_phase12_verify`) | **23 passed, 0 failed, 0 skipped** |
| Migration Repeatability (PG 18.4) | `node backend/src/db/migrate.js` (run 1 + run 2) | **PASS** (all 8 SQL files applied, then skipped on run 2) |
| Idempotency Cleanup CLI (PG 18.4) | `node scripts/cleanup-idempotency.mjs --batch-size 100` | **PASS** (`{"success":true,"deletedCount":0,"remainingExpired":0}`) |
| MVI Python Tests (non-STT modules) | `python -m pytest tests/test_audio.py tests/test_config.py tests/test_intent_engine.py tests/test_medicare_client.py tests/test_nlu_and_dialogue.py tests/test_phase1_hardening.py tests/test_security.py -q` | **76 passed, 0 failed** (5/5 in `test_phase1_hardening.py`) |
| MVI Full Discovery Note | `python -m pytest tests -q` | **11 collection errors** (`ModuleNotFoundError: No module named 'faster_whisper'` in system Python 3.11) |
| Frontend Unit & Integration Tests | `npm test` | **116 passed, 0 failed, 0 skipped** |
| Frontend Production Build | `npm run build` | **PASS** (`vite build`, 1.79s) |

---

## New Phase 1.2 Test Coverage Verified

1. **Idempotency Expiry & Bounded Cleanup (`backend/tests/appointments.test.js` on PG 18.4):**
   - Verified expired idempotency rows (`expires_at <= now()`) are never returned as cached replays.
   - Verified `cleanupExpiredRescheduleIdempotency(pool, { batchSize: 2 })` deletes in bounded batches (`deletedCount: 2, remainingExpired: 1`, then `deletedCount: 1, remainingExpired: 0`), is idempotent on repeat (`deletedCount: 0, remainingExpired: 0`), preserves active unexpired rows, and runs safely concurrently with active `rescheduleAppointment` transactions on a second pool (`poolB`).
2. **MVI Crash/Retry Operation-Key Preservation (`medicare-voice-intelligence/tests/test_phase1_hardening.py`):**
   - Verified `DialogueManager` retains `_pending_reschedule_op` across `MediCareConnectionError` and `to_state_dict()` / `from_state_dict()` persistence, reusing the exact `Idempotency-Key` on retry of the same `(appointment_id, date, time)`.
   - Verified key replacement when rescheduling to a different slot, and automatic clearing after definitive success or `MediCareConflictError`.
3. **Cancellation Audit Visibility (`backend/tests/phase1IntegrationHardening.test.js`):**
   - Verified `403` patient authorization rejection, `200` cancellation without `auditWarning` when audit succeeds, `409` on retry of already-cancelled appointment, and `200` with `auditWarning: 'Audit log persistence failed.'` when `audit_logs` insert fails.
