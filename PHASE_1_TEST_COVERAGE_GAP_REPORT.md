# PHASE 1 — Test Coverage Gap Report

**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Mode:** STRICTLY READ-ONLY

---

## 1. Existing Coverage Verified
- **MVI (`medicare-voice-intelligence`):** `158 passed, 0 failed` (`test_phase2_conversation.py`, `test_live_express_bridge.py`, `test_state_persistence.py`, `test_security.py`). Covers time normalization, ambiguous doctor clarification, `Idempotency-Key` replay, cancellation reason propagation, and SQLite persistence.
- **Backend (`backend/tests/appointments.test.js`):** `14 passed, 0 failed` against real PG `18.4` (`TEST_DATABASE_URL`), covering `formatCalendarDate`, `normalizeAppointmentTime`, unique idempotency, concurrent `23505` replay, slot conflict, and `cancellation_reason`.

## 2. Missing Test Coverage Identified
1. **Timezone boundaries & date rollover:** Midnight rollover (`23:55` local vs UTC) tested for `formatCalendarDate` in `appointments.test.js`, but not yet in MVI `dialogue_manager.py` around `23:59` -> `00:00` date rollover.
2. **Unauthorized / ambiguous direct Express `doctorName` selection:** No test verifying Express `409 AMBIGUOUS_DOCTOR` when a non-MVI client omits `doctorId` and matches multiple doctors.
3. **Reschedule retry idempotency:** No test for retrying `PATCH /api/appointments/:id/reschedule` after a network timeout.
4. **Cancellation `DELETE` without body:** No test verifying `medicare_client.py` `DELETE` reason survival via query parameter when a proxy strips `DELETE` bodies.
5. **Cancellation with invalid/oversized reason:** `appointments.controller.js:113` slices to `500` chars; no boundary test for `>500`-char or whitespace-only cancellation reasons.
