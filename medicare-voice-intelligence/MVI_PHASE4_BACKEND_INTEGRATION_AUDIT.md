# MediCare Pro Voice Intelligence — Phase 4.0 Backend Integration Audit

**Audit Date:** December 10, 2026  
**Audit Mode:** Strictly Read-Only (zero source files modified, zero migrations executed, zero services started)  
**MVI Project:** `E:\MediCare-Voice-Intelligence`  
**MediCare Pro Repository:** `https://github.com/Mani1984-2005/smart-healthcare-dashboard.git`  
**Local Clone Inspected:** `E:\MediCare-Pro\smart-healthcare-dashboard` (branch `integration/medicare-complete`, commit `a6cc00b`, checkpoint tag `mvi-sprint-checkpoint`)

---

## 1. Existing Backend Architecture & Relevant File Paths

MediCare Pro (`backend/`) is a **Node.js (ESM, Node v24.17.0) + Express 5 + PostgreSQL (`pg` pool)** service listening on port `5000` by default (`E:\MediCare-Pro\smart-healthcare-dashboard\backend\src\server.js`).

### Verified Backend File Paths
- **Server & Route Registration:** `backend/src/server.js` (mounts `/api/doctors` and `/api/appointments` alongside `/api/health`, `/api/auth`, `/api/patients`, `/api/prescriptions`, `/api/search`)
- **Routes:** `backend/src/routes/appointments.routes.js`, `backend/src/routes/doctors.routes.js`
- **Controllers:** `backend/src/controllers/appointments.controller.js`
- **Services:** `backend/src/services/appointments.service.js`, `backend/src/services/keycloakAdapter.service.js`, `backend/src/services/rbac.service.js`, `backend/src/services/audit.service.js`
- **Auth & RBAC Middleware:** `backend/src/middleware/auth.js`, `backend/src/middleware/authorize.js`, `backend/src/middleware/validate.js`, `backend/src/config/roles.js`, `backend/src/config/authEnv.js`
- **Database & Migrations:** `backend/src/config/db.js`, `backend/src/config/env.js`, `backend/src/db/migrate.js`, `backend/src/db/schema.sql`, `backend/src/db/schema_enterprise.sql`, `backend/src/db/schema_workflow.sql`, `backend/src/db/schema_appointments.sql`

> **Fact vs. Gap Note:** The `/api/doctors` and `/api/appointments` routes, controllers, services, and `schema_appointments.sql` exist in the local `integration/medicare-complete` working tree (added during the earlier sprint and uncommitted relative to `origin/main` at `a6cc00b`), whereas `origin/main` alone did not have them.

---

## 2. Verified Appointment & Doctor API Contracts

All `/api/doctors` and `/api/appointments` endpoints require `authenticate` + `requireRole(ADMIN, DOCTOR, NURSE, RECEPTIONIST, PATIENT, SYSTEM)`.

### 2.1 Appointment Creation (`POST /api/appointments`)
- **HTTP Method & Route:** `POST /api/appointments` (`appointments.routes.js:18`, `appointments.controller.js:42-77`)
- **Headers:**
  - `Authorization: Bearer <jwt>` (required when `AUTH_ENABLED=true`)
  - `Idempotency-Key: <string>` (optional header; enforced at DB level via `uq_appointments_idempotency` on `(tenant_id, patient_id, idempotency_key)`)
- **Request Body Fields:**
  - `patientId` (UUID; **ignored/rejected with `403 FORBIDDEN` if a `patient` role attempts to pass another patient's UUID**; staff roles may specify `patientId`; patients are scoped to `actor.patientId`)
  - `doctorId` (UUID, optional if `doctorName` or `specialty` is provided)
  - `doctorName` (string, optional)
  - `specialty` (string, optional; used to resolve active doctor in `tenant_id` if `doctorId`/`doctorName` omitted)
  - `date` (required string: `YYYY-MM-DD`, `today`, `tomorrow`, or parseable date; validated by `normalizeAppointmentDate()`)
  - `time` (required non-empty string, e.g. `"10:00 AM"`)
  - `reason` (optional string)
- **Conflict Prevention & Transactions (`appointments.service.js:132-240`):**
  - Executed inside `BEGIN ... COMMIT` with `ROLLBACK` on error.
  - Row-level lock (`SELECT id FROM appointments ... FOR UPDATE`) checks active slots (`status IN ('scheduled', 'confirmed', 'rescheduled')`).
  - PostgreSQL partial unique index `uq_appointments_doctor_slot_active` prevents concurrent double-bookings (`23505` mapped to `409 Conflict`).
- **Response Structure & Error Codes:**
  - `201 Created` (new booking) or `200 OK` (`idempotentReplay: true`):
    `{ "success": true, "idempotentReplay": boolean, "data": { "id", "tenantId", "patientId", "doctorId", "doctorName", "specialty", "date", "time", "status", "reason", "createdAt", "updatedAt" } }`
  - `400 Bad Request`: missing `patientId`/`time`, invalid `date` format, invalid UUID param.
  - `401 Unauthorized`: missing/malformed/expired/invalid Bearer JWT.
  - `403 Forbidden`: cross-patient booking/read/cancel/reschedule or unauthorized role.
  - `404 Not Found`: doctor/specialty/appointment not found in `tenant_id`.
  - `409 Conflict`: slot already booked or appointment already cancelled.

### 2.2 Supporting Verified Endpoints
- `GET /api/doctors?specialty=&name=` & `GET /api/doctors/specialties`
- `GET /api/appointments/availability?specialty=&doctorId=&date=` (filters out active booked slots from `doctors.slot_times`)
- `GET /api/appointments?patientId=` & `GET /api/appointments/:id` (UUID-validated, patient-ownership enforced)
- `DELETE /api/appointments/:id` (transactional `FOR UPDATE`, ownership enforced, sets `status = 'cancelled'`)
- `PATCH /api/appointments/:id/reschedule` (body `{ date, time }`, transactional `FOR UPDATE`, slot conflict check, sets `status = 'rescheduled'`)

---

## 3. Database & Authentication Readiness

### Database Status (Verified Facts)
- **PostgreSQL Service:** `postgresql-x64-18` is **Running** on Windows (`localhost:5432`).
- **Missing Configuration:** `E:\MediCare-Pro\smart-healthcare-dashboard\backend\.env` **does not exist** (`False`). Default `pg` connection in `backend/src/config/env.js` fails with `password authentication failed for user "postgres"`.
- **Migration Status:** `schema_appointments.sql` is registered in `backend/src/db/migrate.js`, **not yet applied** to PostgreSQL.
- **Data Prerequisite (Missing Information):** `appointments.patient_id` has foreign key `REFERENCES patients(id) ON DELETE CASCADE` and `appointments.doctor_id` has `REFERENCES doctors(id) ON DELETE CASCADE`. Synthetic test rows in `patients` and `doctors` must exist (or be seeded after migration) before live booking can succeed.

### Authentication Readiness (Verified Facts)
- **MediCare Pro Auth (`auth.js`, `keycloakAdapter.service.js`):**
  - When `AUTH_ENABLED=true` and `KEYCLOAK_JWKS_URI` is set: verifies `RS256` JWT via JWKS (`jose`), validates `iss` and `aud`, extracts `sub`, `email`, `tenant_id`, `patient_id`, `realm_access.roles`, and provisions/loads user via `getOrProvisionUser()` in PostgreSQL.
  - When `AUTH_ENABLED=true` and `KEYCLOAK_JWKS_URI` is empty: verifies `HS256` JWT using `DEV_JWT_SECRET`.
- **MVI Auth (`mvi/security.py`):** Supports both `RS256/JWKS` (`JWKSVerifier` with `PyJWT` + `cryptography`, no silent HS256 fallback) and `HS256` (`MVI_JWT_SECRET`).
- **Missing Information:** No live Keycloak realm is provisioned or configured locally (`MVI_KEYCLOAK_JWKS_URI` and `KEYCLOAK_JWKS_URI` are unset), and `E:\MediCare-Voice-Intelligence\.env` does not exist yet.

---

## 4. MVI Integration-Point Analysis (`action_ready`)

- **Current CLI Path (`mvi/main.py:94-101`):** `run_voice_session()` calls `active_dialogue.process_turn(transcription.text, low_confidence=transcription.low_confidence)`. When `turn.action_ready` becomes `True` (strictly after `DialogueState.WAITING_FOR_CONFIRMATION` receives explicit `"yes"`/`"confirm"`), it currently prints/speaks `_format_pending_backend_action()` and does **not** call `MediCareClient`.
- **Current FastAPI Path (`mvi/api.py:194-200`):** `POST /api/v1/voice/converse` already invokes `DialogueManager.process_turn_with_backend(...)` (`mvi/dialogue_manager.py:457-660`), which:
  1. Enforces `authorize_patient_access(principal, ...)` (rejects spoken cross-patient IDs).
  2. Queries `client.check_availability(...)` once `specialty` + `date` are known.
  3. Waits for `turn.action_ready == True` (explicit confirmation).
  4. Executes `client.book_appointment(...)` with `Idempotency-Key` and reports success **only** when the backend returns `id`/`appointmentId` or `success: true`.
- **Gap Found in `process_turn_with_backend()` (`mvi/dialogue_manager.py:479`):** `process_turn_with_backend()` accepts `text` without a `low_confidence: bool = False` parameter, so `self.process_turn(text)` does not yet forward Whisper `low_confidence` if used from a live voice loop.
- **Safest Integration Point:**
  - Keep `DialogueManager.process_turn_with_backend()` as the single authoritative backend execution boundary (for both FastAPI and optional authenticated CLI mode), passing `low_confidence` through to `self.process_turn(text, low_confidence=low_confidence)`.
  - In `mvi/main.py`, keep offline/unauthenticated CLI safe by default, and enable backend execution only when `MVI_ACCESS_TOKEN` (a real Bearer JWT) + `MVI_MEDICARE_BASE_URL` are explicitly configured and validated.

---

## 5. Security & Privacy Risks

1. **Identity & UUID Mapping Risk:** `appointments.patient_id` requires a `patients(id)` UUID. If a Keycloak/dev JWT's `sub` does not carry a valid `patient_id` UUID matching `patients.id`, `POST /api/appointments` will fail with a foreign-key violation (`23503`) unless mapped server-side.
2. **Dev Auth Misconfiguration Risk:** `AUTH_ENABLED` defaults to `'false'` in MediCare Pro `authEnv.js`. Integration testing **must** explicitly set `AUTH_ENABLED=true` so authorization is never bypassed.
3. **PHI in CLI Stdout:** `mvi/main.py:89-99` prints transcripts and responses to the local console for the interactive user, whereas `mvi/api.py` and `mvi/medicare_client.py` use `PHISanitizingFilter`. Backend error responses must be sanitized before speaking.
4. **Duplicate Booking Protection:** `MediCareClient.book_appointment()` uses an in-memory idempotency cache + `Idempotency-Key` header, backed by PostgreSQL `uq_appointments_idempotency` and `uq_appointments_doctor_slot_active`.

---

## 6. Required Environment Variable Names (No Secret Values)

### MediCare Pro (`E:\MediCare-Pro\smart-healthcare-dashboard\backend\.env`)
- `PORT`, `NODE_ENV`, `CLIENT_ORIGIN`
- `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`
- `AUTH_ENABLED` (`true`), `DEV_JWT_SECRET` (local dev only)
- `KEYCLOAK_JWKS_URI`, `KEYCLOAK_ISSUER`, `KEYCLOAK_AUDIENCE`, `KEYCLOAK_ROLES_CLAIM`, `KEYCLOAK_CLIENT_ROLES_CLAIM`

### MVI (`E:\MediCare-Voice-Intelligence\.env`)
- `MVI_WHISPER_MODEL` (`small.en`), `MVI_WHISPER_LANGUAGE` (`en`), `MVI_WHISPER_DEVICE` (`cuda`), `MVI_WHISPER_COMPUTE_TYPE` (`float16`)
- `MVI_MEDICARE_BASE_URL`, `MVI_MEDICARE_TIMEOUT_SECONDS`
- `MVI_MEDICARE_APPOINTMENTS_PATH`, `MVI_MEDICARE_DOCTORS_PATH`, `MVI_MEDICARE_AVAILABILITY_PATH`
- `MVI_AUTH_ENABLED` (`true`), `MVI_JWT_SECRET` (local dev only), `MVI_KEYCLOAK_JWKS_URI`, `MVI_JWT_ISSUER`, `MVI_JWT_AUDIENCE`
- `MVI_ACCESS_TOKEN` (optional, for authenticated live CLI session)

---

## 7. Ordered Implementation Plan (For Phase 4.1 Execution)

1. **Provision Local `.env` & Apply Safe Migration:** Populate `backend/.env` with local PostgreSQL credentials (`AUTH_ENABLED=true`), run `npm run migrate` (applying `schema_appointments.sql`), and seed synthetic test doctor/patient rows (no real patient data).
2. **Harden `process_turn_with_backend` & `mvi/main.py`:** Forward `low_confidence` into `process_turn_with_backend()`, ensure `MediCareClient` handles `23503`/doctor-slot selection cleanly, and wire authenticated `DialogueManager.process_turn_with_backend()` into `mvi/main.py` when `MVI_ACCESS_TOKEN` is configured.
3. **Start MediCare Pro Express + MVI FastAPI Locally:** Start Express (`5000`) and MVI FastAPI (`8000`) with matching JWT config.
4. **Execute End-to-End Integration & Regression Tests:** Verify doctor search, availability lookup, explicit confirmation, PostgreSQL booking persistence, idempotency replay, cancellation, rescheduling, cross-patient `403`, and spoken TTS output.

---

## 8. Test Strategy & Acceptance Criteria

- **Unit & Contract Tests (Existing + New):** Preserve all `103` MVI pytest tests and `64` MediCare Pro backend tests; add tests for `low_confidence` forwarding in `process_turn_with_backend()`.
- **Live Integration Acceptance Criteria:**
  1. `GET /ready` on MVI FastAPI returns `200` with `database=connected`.
  2. `POST /api/appointments` without token returns `401`; cross-patient `patientId` returns `403`.
  3. Multi-turn voice/FastAPI booking queries real `doctors`, requires explicit confirmation, persists 1 row in PostgreSQL `appointments`, and rejects duplicate/conflicting slot with `409`.
  4. Cancellation and rescheduling update the persisted PostgreSQL row and speak the verified result.

---

## 9. Explicit Blockers

1. **Missing PostgreSQL Credentials (`backend/.env` absent):** Host `postgresql-x64-18` is running, but `postgres` password is not configured, preventing `npm run migrate` and live SQL queries.
2. **Unapplied `schema_appointments.sql` & No Seeded Synthetic `doctors`/`patients` Rows:** Blocked until Blocker #1 is resolved.
3. **No Live Keycloak Realm:** `KEYCLOAK_JWKS_URI` is unconfigured; live testing must use either a provisioned Keycloak realm or explicit local `AUTH_ENABLED=true` + `DEV_JWT_SECRET` (HS256) with synthetic test tokens.

---

## 10. Final Recommendation

**READY WITH BLOCKERS**

**Evidence:** Both codebases already have the required architecture, contracts, security controls, and tests (`103/103` MVI pytest passing; `64/64` non-skipped MediCare Pro tests passing; cross-process FastAPI↔Express bridge verified). Only the three environment/infrastructure blockers above (PostgreSQL credentials in `backend/.env`, running `npm run migrate` + synthetic seed data, and Keycloak/dev JWT configuration) prevent immediate live end-to-end execution.
