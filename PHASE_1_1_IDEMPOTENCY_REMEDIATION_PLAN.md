# PHASE 1.1 — Idempotency Architecture Remediation Plan

**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Prerequisite Audit:** [`PHASE_1_CRITICAL_EDGE_CASE_AUDIT.md`](file:///E:/MediCare-Pro/smart-healthcare-dashboard/PHASE_1_CRITICAL_EDGE_CASE_AUDIT.md)  
**Mode:** STRICTLY READ-ONLY (Plan only; no files, schemas, migrations, or Git index modified)  
**Date:** 2026-12-18

---

## 1. Objectives & Scope
Eliminate the three **High/Medium** reschedule idempotency defects identified in `PHASE_1_CRITICAL_EDGE_CASE_AUDIT.md`:
1. Replace the process-local `rescheduleIdempotencyCache` (`Map`) in `backend/src/services/appointments.service.js` with transactional PostgreSQL storage (`public.appointment_reschedule_idempotency`) so multi-instance deployments and restarts enforce `200` replay and `409` payload-mismatch guarantees atomically with `COMMIT`/`ROLLBACK`.
2. Replace MVI's slot-deterministic `build_reschedule_idempotency_key` (`medicare_client.py`) with a per-operation UUID key preserved across retries of the same logical request, unblocking legitimate `X -> Y -> X` reschedules.
3. Prevent duplicate audit rows on `idempotentReplay: true`.

---

## 2. Proposed SQL Migration (`backend/src/db/migration_reschedule_idempotency.sql`)

```sql
-- Additive, idempotent migration (run as medicare_migrator)
CREATE TABLE IF NOT EXISTS public.appointment_reschedule_idempotency (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         TEXT NOT NULL,
  appointment_id    TEXT NOT NULL,
  idempotency_key   VARCHAR(255) NOT NULL,
  payload_hash      VARCHAR(64) NOT NULL,
  target_date       DATE NOT NULL,
  target_time       VARCHAR(32) NOT NULL,
  response_snapshot JSONB NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at        TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '24 hours')
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_appt_resched_idem_key
  ON public.appointment_reschedule_idempotency (tenant_id, appointment_id, idempotency_key);

CREATE INDEX IF NOT EXISTS idx_appt_resched_idem_expires
  ON public.appointment_reschedule_idempotency (expires_at);

REVOKE ALL ON TABLE public.appointment_reschedule_idempotency FROM PUBLIC;
GRANT SELECT, INSERT ON TABLE public.appointment_reschedule_idempotency TO medicare_app;
```

### Migration Strategy & Dual-Schema Compatibility
- **Do not alter `reconcile_medicare_pro.sql`** (preserves its recorded SHA-256 checksum in `custom_sql_migrations`).
- Add `migration_reschedule_idempotency.sql` to `migrate.js` (appended after `reconcile_medicare_pro.sql` for existing `medicare_pro` and after `schema_appointments.sql` for fresh DBs) and mirror the DDL in `schema_appointments.sql` for PGlite.
- `appointment_id TEXT NOT NULL` and `tenant_id TEXT NOT NULL` work identically for Prisma `"Appointment"` (`id TEXT`, `hospital_id UUID/TEXT`) and legacy SQL `appointments` (`id UUID`, `tenant_id UUID/TEXT`).
- Explicit `GRANT SELECT, INSERT ... TO medicare_app` ensures runtime works under least privilege without DDL or `DELETE` grants.

---

## 3. Proposed Transaction Sequence (`rescheduleAppointment`)

```text
1. Normalize & validate (date -> YYYY-MM-DD, time -> HH:MM AM/PM).
   Compute payloadHash = sha256("${normalizedDate}|${normalizedTime}").
2. BEGIN
3. SELECT * FROM "Appointment" (or appointments) WHERE id = $1 [AND tenant] FOR UPDATE
   - Missing -> ROLLBACK, 404
   - Unauthorized patient (!isStaffActor && owner mismatch) -> ROLLBACK, 403
   - Status is CANCELLED -> ROLLBACK, 409
4. If idempotencyKey is provided:
   SELECT payload_hash, response_snapshot
   FROM public.appointment_reschedule_idempotency
   WHERE tenant_id = $1 AND appointment_id = $2 AND idempotency_key = $3
   - Found & payload_hash === payloadHash:
       COMMIT; return attachReplayFlag(response_snapshot, true)  -- HTTP 200
   - Found & payload_hash !== payloadHash:
       ROLLBACK; throw AppError.conflict(409)
5. Check doctor slot conflict (SELECT ... FOR UPDATE):
   - Conflict -> ROLLBACK, 409
6. UPDATE "Appointment" (or appointments) SET date = $1, time = $2, status = 'RESCHEDULED' RETURNING *
7. If idempotencyKey is provided:
   INSERT INTO public.appointment_reschedule_idempotency (...) VALUES (...)
8. COMMIT
9. Return attachReplayFlag(serializeAppointment(updated), false)
```

### Concurrency, Restart & Multi-Instance Behaviour
- **Concurrent duplicates (Server A + Server B):** Step 3 (`FOR UPDATE` on the appointment row) serializes concurrent transactions at PostgreSQL. Server B waits for Server A's `COMMIT`, then Step 4 reads Server A's committed idempotency row and either replays `response_snapshot` (`200`) or rejects with `409`.
- **Failed `COMMIT`:** PostgreSQL rolls back both Step 6 (`UPDATE`) and Step 7 (`INSERT`), eliminating cache poisoning.
- **Process restart:** State is durable in PostgreSQL; identical retries replay `response_snapshot` (`200`), and different-payload retries with the same key reliably return `409`.

---

## 4. MVI Operation ID & Retry Preservation (`medicare_client.py`)
- Replace `build_reschedule_idempotency_key(appointment_id, new_date, canonical_time)` with per-operation UUID generation: `f"mvi-resched-{uuid.uuid4().hex}"` generated **once** per `reschedule_appointment()` call (or passed by `dialogue_manager.py` for a turn) and preserved across all transport retries inside `_request()`.
- Legitimate `X -> Y -> X` reschedules are separate operations with distinct `Idempotency-Key` values and never collide.

---

## 5. Audit Consistency (`appointments.controller.js`)
- Only call `recordAudit({ action: 'APPOINTMENT_RESCHEDULED', ... })` when `!data?.idempotentReplay` (and similarly skip duplicate `APPOINTMENT_BOOKED` audit rows on `result.idempotentReplay`), preventing duplicate audit entries on client retries.

---

## 6. Files Requiring Changes (Upon Approval)
1. `backend/src/db/migration_reschedule_idempotency.sql` *(New)*
2. `backend/src/db/schema_appointments.sql` (mirror table for PGlite)
3. `backend/src/db/migrate.js` (append `migration_reschedule_idempotency.sql`)
4. `backend/src/services/appointments.service.js` (remove `rescheduleIdempotencyCache` `Map`, use PostgreSQL table)
5. `backend/src/controllers/appointments.controller.js` (skip duplicate `recordAudit` on `idempotentReplay`)
6. `medicare-voice-intelligence/mvi/medicare_client.py` (per-operation UUID key preserved across retries)
7. `backend/tests/appointments.test.js` & `backend/tests/phase1IntegrationHardening.test.js` & `medicare-voice-intelligence/tests/test_phase1_hardening.py`

---

## 7. Required Test Cases
1. **Multi-connection PostgreSQL (`Promise.all` across two independent `pg.Pool`s):**
   - Concurrent identical reschedules -> one `idempotentReplay: false`, one `idempotentReplay: true`, single DB update.
   - Concurrent same-key/different-payload -> one succeeds, one returns `409`.
2. **Simulated restart:** Separate `appointments.service.js` / pool instance with same key + same payload (`200` replay) and same key + different payload (`409`).
3. **MVI `X -> Y -> X` round-trip:** Rescheduling `A -> X -> Y -> X` generates distinct keys per operation and updates DB back to `X`.
4. **Rollback safety:** Simulated error before/at `COMMIT` leaves zero rows in `appointment_reschedule_idempotency`.
5. **Audit deduplication:** Retried reschedule produces exactly `1` `APPOINTMENT_RESCHEDULED` audit record.

---

## 8. Rollback & Security Considerations
- **Rollback:** `DROP TABLE IF EXISTS public.appointment_reschedule_idempotency;` (plus reverting the 6 code files); zero destructive impact on `"Appointment"` or `appointments`.
- **Security & tenant isolation:** `tenant_id` is part of the unique key (`uq_appt_resched_idem_key`), and ownership/tenant checks (`403`/`404`) execute **before** idempotency lookup/replay so cross-tenant or unauthorized callers cannot probe another tenant's idempotency keys.

**Stopping here for Rose's approval before implementation.**
