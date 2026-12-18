# PHASE 1 — Integration Correctness Audit

**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Canonical Voice Intelligence:** `medicare-voice-intelligence/`  
**Mode:** STRICTLY READ-ONLY  
**Date:** 2026-12-18

---

## 1. Summary Matrix

| Gap | Actual Finding | Affected Files | Severity | Evidence |
| :--- | :--- | :--- | :---: | :--- |
| **Time normalization** | **Partially Confirmed (Fixed in canonical MVI + Express; legacy `voice-intelligence/` unaligned)** | `medicare-voice-intelligence/mvi/dialogue_manager.py`, `medicare-voice-intelligence/mvi/medicare_client.py`, `backend/src/services/appointments.service.js`, `voice-intelligence/` (legacy) | **Low** | `appointments.service.js:296` (`formatCalendarDate`), `normalizeAppointmentTime`, `appointments.test.js` (`14/14` PG pass). |
| **Doctor ID propagation** | **Partially Confirmed (Fixed in MVI; Express non-MVI `LIMIT 1` fallback remains)** | `medicare-voice-intelligence/mvi/dialogue_manager.py:602-686`, `medicare-voice-intelligence/mvi/medicare_client.py:235-281`, `backend/src/services/appointments.service.js:399-413,490-502` | **Low** | MVI clarifies ambiguous doctors (`dialogue_manager.py:647-659`); Express falls back to `ORDER BY name ASC LIMIT 1` if `doctorId` is omitted by direct API callers. |
| **Idempotent booking** | **Partially Confirmed (Fixed for `POST /api/appointments`; `PATCH /reschedule` lacks idempotency)** | `medicare-voice-intelligence/mvi/medicare_client.py:246-295`, `backend/src/controllers/appointments.controller.js:62-87`, `backend/src/services/appointments.service.js:374,470,560` | **Low** | `Idempotency-Key` + `23505` replay + payload mismatch `409` verified in real PG; `PATCH /api/appointments/:id/reschedule` (`appointments.controller.js:128`) has no `Idempotency-Key`. |
| **Cancellation reason** | **Partially Confirmed (Fixed end-to-end; `DELETE` body proxy sensitivity & optional prompt)** | `medicare-voice-intelligence/mvi/dialogue_manager.py:769-773`, `medicare-voice-intelligence/mvi/medicare_client.py:317-324`, `backend/src/controllers/appointments.controller.js:110-126`, `backend/src/services/appointments.service.js:700,722,848` | **Low** | `cancellation_reason` persisted without overwriting `reason`; `medicare_client.py:324` sends `DELETE` JSON body (proxies may strip `DELETE` bodies; `controller.js:112` supports `req.query?.reason` fallback). |
| **Duplicate directory audit** | **Confirmed (Legacy `voice-intelligence/`, dual `"Doctor"`/`doctors` schema, `part1-3c/` archives)** | `voice-intelligence/`, `medicare-voice-intelligence/`, `backend/src/services/appointments.service.js:124,155`, `part1/`–`part3c/` | **Medium** | `medicare_pro` uses Prisma `"Doctor"`/`"Appointment"`, while `appointments.service.js` maintains dual PGlite/SQL branches (`doctors`/`appointments`), and legacy `voice-intelligence/` still exists. |

---

## 2. End-to-End Flow Traces

### Gap 1 — Time Normalization
`Voice input → stt.py → dialogue_manager.py (entity extraction & canonical HH:MM AM/PM) → medicare_client.py → VikrantVoiceWidget.jsx (audio/text proxy only) → POST /api/appointments (appointments.controller.js:64) → appointments.service.js (normalizeAppointmentTime + formatCalendarDate:296) → PostgreSQL "Appointment"`
- **Finding:** Canonical MVI and Express already normalize to `HH:MM AM/PM` and calendar `YYYY-MM-DD` (verified across `TZ=UTC` and `TZ=Asia/Kolkata`). Only legacy `voice-intelligence/` remains unaligned.

### Gap 2 — Doctor ID Propagation
`Voice input → dialogue_manager.py:_resolve_booking_doctor_id:602 → GET /api/doctors & /api/appointments/availability (medicare_client.py:235) → clarifies if >1 match → POST /api/appointments { doctorId } (appointments.controller.js:67) → appointments.service.js:399-413 → PostgreSQL "Appointment"."doctorId"`
- **Finding:** MVI always propagates exact `doctorId`. Express validates `doctorId` against `"Doctor"` (or `doctors`), but if a direct non-MVI API caller omits `doctorId`, `appointments.service.js:406-413` silently selects `LIMIT 1`.

### Gap 3 — Idempotent Booking
`dialogue_manager.py → medicare_client.py:build_booking_idempotency_key:246 (patient_id|doctor_id|specialty|date|canonical_time) → Header Idempotency-Key → appointments.controller.js:62 → appointments.service.js:374,470,560 → PostgreSQL unique index on (patientId, idempotency_key)`
- **Finding:** Identical retries return HTTP `200` (`idempotentReplay: true`); same-key/different-payload returns `409`; concurrent `23505` re-queries existing booking. `PATCH /:id/reschedule` has no `Idempotency-Key`.

### Gap 4 — Cancellation Reason
`Voice input → dialogue_manager.py:761-773 → medicare_client.py:317-324 (DELETE /api/appointments/:id, json_body={"reason": reason}) → appointments.controller.js:112 (req.body?.reason ?? req.query?.reason) → appointments.service.js:700,722 (SET cancellation_reason = COALESCE($2, cancellation_reason)) → PostgreSQL "Appointment".cancellation_reason + audit_logs`
- **Finding:** Original `Appointment.reason` is preserved; `cancellationReason` is serialized (`appointments.service.js:848`). Minor hardening: `medicare_client.py` can pass `reason` via query param (or fallback) so proxies that strip `DELETE` bodies cannot drop it.

### Gap 5 — Duplicate Directory Audit
- **Canonical MVI:** `medicare-voice-intelligence/` (`158` passing tests). **Legacy MVI:** `voice-intelligence/` (untracked/modified copy, not referenced by `vikrantVoice.js` runtime unless started manually).
- **Canonical Doctors/Appointments in `medicare_pro`:** `"Doctor"` (`4` rows) & `"Appointment"` (`9` rows) served via [`doctors.routes.js`](file:///E:/MediCare-Pro/smart-healthcare-dashboard/backend/src/routes/doctors.routes.js) and [`appointments.service.js`](file:///E:/MediCare-Pro/smart-healthcare-dashboard/backend/src/services/appointments.service.js). Dual `doctors`/`appointments` SQL branch exists for PGlite/legacy schema compatibility.
- **Archives:** `part1/`, `part2/`, `part3a/`, `part3b/`, `part3c/`.
