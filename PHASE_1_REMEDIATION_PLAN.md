# PHASE 1 — Remediation Plan

**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Status:** PROPOSED FOR APPROVAL (No code modified in Stage 1)

---

## Recommended Implementation Order

1. **Gap 4 (Low — Transport Hardening):**
   - **Root cause:** `medicare_client.py:324` sends cancellation `reason` only in the `DELETE` JSON body, which some reverse proxies strip; `dialogue_manager.py` does not prompt for an optional reason.
   - **Files likely to change:** `medicare-voice-intelligence/mvi/medicare_client.py`.
   - **Implementation:** Pass `reason` via query parameter (`params={"reason": reason}`) in addition to `json_body` (already supported by `appointments.controller.js:112`).
   - **Regression risks:** Low (controller already reads `req.body?.reason ?? req.query?.reason`).
   - **Required tests:** `test_live_express_bridge.py` test verifying `DELETE` reason survival even when body is omitted.
   - **Acceptance criteria:** Cancellation reason persists in `cancellation_reason` and `audit_logs` via query param and body.

2. **Gap 2 (Low — Express Ambiguity Guard):**
   - **Root cause:** Direct non-MVI callers omitting `doctorId` trigger `LIMIT 1` lookup in `appointments.service.js:406-413,496-502`.
   - **Files likely to change:** `backend/src/services/appointments.service.js`.
   - **Implementation:** Fetch `LIMIT 2` on `doctorName`/`specialty` fallback; if `> 1` doctor matches, throw `409 AMBIGUOUS_DOCTOR` instead of guessing.
   - **Regression risks:** Low (MVI already resolves `doctorId` before booking).
   - **Required tests:** `backend/tests/appointments.test.js` ambiguous `doctorName` without `doctorId`.
   - **Acceptance criteria:** Ambiguous doctor name without `doctorId` returns `409` instead of silent selection.

3. **Gap 3 (Low — Reschedule Idempotency):**
   - **Root cause:** `POST /api/appointments` is idempotent, while `PATCH /api/appointments/:id/reschedule` has no `Idempotency-Key` support.
   - **Files likely to change:** `backend/src/controllers/appointments.controller.js`, `backend/src/services/appointments.service.js`.
   - **Implementation:** Accept optional `Idempotency-Key` on `rescheduleAppointment` (or treat identical `(id, date, time)` reschedule retry as idempotent replay).
   - **Regression risks:** Low.
   - **Required tests:** `appointments.test.js` retry of identical reschedule.
   - **Acceptance criteria:** Retrying an identical reschedule returns `200` without spurious conflict.

4. **Gap 5 (Medium — Legacy Cleanup Governance):**
   - **Root cause:** Legacy `voice-intelligence/` and `part1/`–`part3c/` remain alongside canonical `medicare-voice-intelligence/` and `backend/`.
   - **Files likely to change:** Documentation / archive policy (do **not** drop `"Doctor"` or `doctors` tables).
   - **Implementation:** Mark `voice-intelligence/` deprecated in `README.md` or archive separately after Rose's sign-off.
   - **Acceptance criteria:** Single canonical MVI startup path documented.
