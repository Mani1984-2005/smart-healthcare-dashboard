# PHASE 1 — Critical Edge-Case Audit (Read-Only)

**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Date:** 2026-12-18  
**Mode:** STRICTLY READ-ONLY (No source, test, DB, or Git index changes)

---

## Summary Matrix

| # | Scenario | Severity | Reproducible Failure? | Key Finding |
| :-: | :--- | :---: | :---: | :--- |
| **1** | Multi-Instance Idempotency | **High** | **Yes** | `rescheduleIdempotencyCache` is process-local (`Map`); Server B lacks Server A's keys and overwrites instead of returning `409`. |
| **2** | Process Restart | **High** | **Yes** | Restart wipes `rescheduleIdempotencyCache`; same-key/different-payload retry after restart overwrites instead of returning `409`. |
| **3** | Deterministic Key Reuse | **Medium** | **Yes** | MVI hashes `(appointment_id, new_date, canonical_time)` (`medicare_client.py:331-355`). Rescheduling `X -> Y -> X` reuses `key_X`, causing Express (`appointments.service.js:802-807`) to return stale `existing` (`Y`) as a replay instead of updating to `X`. |
| **4** | Audit Failure | **Low** | **Partial** | `recordAudit()` (`audit.service.js:18-26`) catches errors silently (audit gap on DB error, no retry); replays also emit a second `APPOINTMENT_RESCHEDULED` / `APPOINTMENT_BOOKED` audit row tagged `idempotentReplay: true`. |
| **5** | Slot Booking Concurrency | **Low** | **No (PG)** | Protected by `uq_prisma_appointment_doctor_slot_active` (`reconcile_medicare_pro.sql:345`) and `uq_appointments_doctor_slot_active` (`schema_appointments.sql:65`) + `23505` -> `409` rollback. |
| **6** | Cache Safety | **High** | **Yes** | `recordRescheduleIdempotency()` runs *before* `await client.query('COMMIT')` (`appointments.service.js:840,900`); failed `COMMIT` leaves poisoned cache entry. Also FIFO eviction at 10,000 entries and no cross-worker sharing. |

---

## 1. Multi-Instance Idempotency (`High`)
- **References:** `backend/src/services/appointments.service.js:747-756, 800-820, 858-878`.
- **Behaviour:** `rescheduleIdempotencyCache` is an in-memory `Map()`. If Request 1 succeeds on Server A and Request 2 (same `Idempotency-Key`, different payload) hits Server B, Server B has no record of `cacheKey`, misses the DB-state check (payload differs), and executes the second `UPDATE` instead of returning `409`.
- **Tests:** `phase1IntegrationHardening.test.js` tests single-process only.
- **Recommendation:** Persist `reschedule_idempotency_key` and payload hash in PostgreSQL (within the transaction).

## 2. Process Restart (`High`)
- **References:** `backend/src/services/appointments.service.js:747-756, 800-820, 858-878`.
- **Behaviour:**
  - *Same key + same payload after restart:* Replays `200` (`idempotentReplay: true`) via DB-state fallback (`status === 'RESCHEDULED' && existingDate === normalizedDate && existingTime === normalizedTime`).
  - *Same key + different payload after restart:* In-memory `Map` is empty; Express fails to return `409` and overwrites the appointment.
- **Recommendation:** Store reschedule idempotency key + payload hash in PostgreSQL.

## 3. Deterministic Key Reuse (`Medium`)
- **References:** `medicare-voice-intelligence/mvi/medicare_client.py:331-355`, `backend/src/services/appointments.service.js:801-808, 859-866`.
- **Behaviour:** MVI generates `mvi-resched-${sha256("reschedule|appointment_id|new_date|canonical_time")[:24]}`. Rescheduling `A -> date X` (caches `key_X`), then `A -> date Y`, then legitimately `A -> date X` reuses `key_X`. Express finds `prev` in `rescheduleIdempotencyCache` (`prev.date === X`), skips `UPDATE`, and returns `serializeAppointment(existing)` — **which still holds `date Y`!**
- **Tests:** `test_phase1_hardening.py` tests header presence only, not `X -> Y -> X` round-trip.
- **Recommendation:** Generate a per-operation UUID/nonce key for retries of a single logical request (not derived solely from target slot), and only treat a cache hit as replay if it matches the latest committed state or stored response snapshot.

## 4. Audit Failure (`Low`)
- **References:** `backend/src/controllers/appointments.controller.js:77-87, 120-125, 137-146`, `backend/src/services/audit.service.js:10-27`.
- **Behaviour:** `recordAudit()` logs and swallows DB errors (`audit.service.js:24-26`). If `audit_logs` fails after `COMMIT`, the API returns `200`/`201` (client does not retry, leaving an audit gap). On valid `idempotentReplay: true` retries, `controller.js:77,137` writes an additional audit row tagged `idempotentReplay: true`.
- **Recommendation:** Skip `recordAudit` on `idempotentReplay: true` (or log replay separately); if strict audit atomicity is required, write audit rows inside the DB transaction.

## 5. Slot Booking Concurrency (`Low`)
- **References:** `backend/src/services/appointments.service.js:422-432, 513-523, 563-595, 821-832, 880-891`, `backend/src/db/reconcile_medicare_pro.sql:345`, `backend/src/db/schema_appointments.sql:65`.
- **Behaviour:** Double-booking is **blocked at the database level** by `uq_prisma_appointment_doctor_slot_active` and `uq_appointments_doctor_slot_active` (partial unique indexes on active doctor/date/time), backed by `23505` -> `ROLLBACK` -> `409 Conflict`.
- **Tests:** `appointments.test.js` (`14/14` pass on real PG `18.4` including concurrent `23505` tests).

## 6. Cache Safety (`High`)
- **References:** `backend/src/services/appointments.service.js:747-756, 840, 900`.
- **Behaviour:** `recordRescheduleIdempotency()` is called *before* `await client.query('COMMIT')`. If `COMMIT` fails, PostgreSQL rolls back while `rescheduleIdempotencyCache` retains the key, causing a retry to falsely replay a rolled-back mutation. Additionally, `10,000`-entry FIFO eviction drops conflict history, and multi-worker Node deployments do not share `Map`.
- **Recommendation:** Replace `rescheduleIdempotencyCache` with transactional PostgreSQL persistence so idempotency commits and rolls back atomically with the appointment update.
