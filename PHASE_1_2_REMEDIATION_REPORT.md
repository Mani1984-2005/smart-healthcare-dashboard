# MediCare Pro — Phase 1.2 Remediation Report

**Branch:** `feat/medicare-voice-intelligence-integration`  
**Base HEAD:** `08c54794c84c8ba9194d38fd78e0c164dfc423fe`  
**Scope:** Narrow remediation of the three non-blocking observations from `PHASE_1_1_INDEPENDENT_REVIEW.md`.

---

## Observation 1 — Idempotency Record Retention & Cleanup

### Retention Policy & Expiry Enforcement
- `public.appointment_reschedule_idempotency` stores idempotency snapshots with `expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '24 hours')`.
- Updated `findRescheduleIdempotencyRecord` in `backend/src/services/appointments.service.js` to enforce `AND expires_at > now()`, ensuring expired records are never returned as cached replays or payload-mismatch conflicts even prior to batch pruning.

### Bounded Cleanup Mechanism
- Added `cleanupExpiredRescheduleIdempotency(dbPool = defaultPool, { batchSize = 500 } = {})` in `backend/src/services/appointments.service.js`.
- Executes a bounded delete using the `idx_appt_resched_idem_expires` index:
  - Deletes only rows where `expires_at <= now()` ordered by `expires_at ASC` up to `LIMIT $1` (clamped between `1` and `5000`, default `500`).
  - Returns `{ deletedCount, remainingExpired }`.
  - Never locks or deletes active unexpired records (`expires_at > now()`), allowing safe execution concurrently with active `rescheduleAppointment` transactions.
- Created `scripts/cleanup-idempotency.mjs` using `resolveMigrationCredentials` (supports `MIGRATOR_ENV_FILE`, `E:\MediCare-Secrets\.medicare_migrator.env`, or `DATABASE_URL`; never falls back to `medicare_app`, which holds `SELECT, INSERT` only).
- Documented the 24-hour retention period and bounded maintenance command (`node scripts/cleanup-idempotency.mjs`) in `docs/OPERATIONS.md`.

---

## Observation 2 — MVI Operation-Key Crash & Retry Recovery

### Root-Cause Analysis
- `MediCareClient._request()` (`medicare-voice-intelligence/mvi/medicare_client.py`) executes a single HTTP request per call with no automatic retry loop; transient timeouts/5xx failures raise `MediCareConnectionError`.
- Previously, `DialogueManager._execute_backend_action()` did not retain the generated `mvi-resched-<uuid4>` key across transient failures or `SessionStore` persistence.

### Remediation
- Updated `DialogueManager` (`medicare-voice-intelligence/mvi/dialogue_manager.py`) to maintain `_pending_reschedule_op`:
  - Scoped strictly to `{"appointment_id", "date", "time", "idempotency_key"}` using normalized `(date, canonical_time)` — **no PHI or transcripts** are stored.
  - Serialized and validated in `DialogueManager.to_state_dict()` and `DialogueManager.from_state_dict()` (backward-compatible optional field defaulting to `None`) so `SessionStore` (SQLite) preserves the operation key across process restarts.
  - On retry of the exact same `(appointment_id, date, time)` after `MediCareConnectionError`, `DialogueManager` reuses the persisted `idempotency_key`.
  - Automatically clears `_pending_reschedule_op` upon definitive success or definitive 4xx backend errors (`MediCareConflictError`, `MediCareAuthError`, `MediCareNotFoundError`, `MediCareAPIError`), and replaces the key if the user changes appointment ID, date, or time.

---

## Observation 3 — Cancellation Audit Visibility

- Updated `cancelAppointment` in `backend/src/controllers/appointments.controller.js` to capture `const auditOk = await recordAudit(...)`.
- Response now includes `...(auditOk === false ? { auditWarning: 'Audit log persistence failed.' } : {})`, matching `bookAppointment` and `rescheduleAppointment` consistently without swallowing unexpected non-DB errors or leaking internal details.
