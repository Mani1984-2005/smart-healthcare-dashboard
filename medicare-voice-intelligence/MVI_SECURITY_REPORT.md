# MediCare Pro Voice Intelligence — Security & Privacy Report

**Report Date:** December 9, 2026  
**Project Root:** `E:\MediCare-Voice-Intelligence`  
**Related Backend:** `E:\MediCare-Pro\smart-healthcare-dashboard\backend`

---

## 1. Authentication Architecture

MediCare Pro's enterprise backend (`backend/src/middleware/auth.js`, `backend/src/services/keycloakAdapter.service.js`, `backend/src/config/authEnv.js`) authenticates callers via Bearer JWTs carrying `sub`, `email`, `realm_access.roles`, and `resource_access.<client>.roles`:
- **Production Mode:** Keycloak OIDC (`RS256` via JWKS).
- **Local/Dev Mode:** HS256 JWTs signed with `DEV_JWT_SECRET` (audience `medicare-pro-api`).

MVI's `mvi/security.py` implements **both** RS256/JWKS (`JWKSVerifier` using `PyJWT==2.15.1` + `cryptography==51.0.1`) and RFC 7519 HS256 (`verify_jwt_hs256`) validation:
1. **RS256/JWKS Mode (`MVI_KEYCLOAK_JWKS_URI` configured):** Strictly enforces `RS256` with **zero silent fallback to HS256**. Selects signing key by `kid`, caches JWKS keys, and automatically refreshes JWKS on unknown `kid` to handle key rotation.
2. **HS256 Dev Mode (only when `MVI_KEYCLOAK_JWKS_URI` is unset):** Constant-time HMAC-SHA256 (`hmac.compare_digest`) against `MVI_JWT_SECRET` (never hardcoded; empty secret fails closed with `401`).
3. **Claims Validated:** `exp`, `nbf`, `iss` (`MVI_JWT_ISSUER`), `aud` (`MVI_JWT_AUDIENCE`), `sub`, `roles` (`realm_access.roles`, `resource_access.*.roles`, `roles`), `patient_id`, and `tenant_id`.

> **Remaining Live Keycloak Validation:** A live Keycloak realm is not currently running locally. To validate against real Keycloak, set `MVI_KEYCLOAK_JWKS_URI`, `MVI_JWT_ISSUER`, and `MVI_JWT_AUDIENCE` in MVI, and matching `KEYCLOAK_*` + `AUTH_ENABLED=true` in MediCare Pro `backend/.env`.

---

## 2. Role-Based & Patient-Level Authorization

- **Never Trusts Voice-Supplied Patient IDs:** `DialogueManager.process_turn_with_backend()` and `POST /api/v1/voice/converse` always pass any `patient_id` (from request payload OR spoken in the voice transcript, e.g. `"for patient pat-999"`) through `authorize_patient_access(principal, requested_patient_id)`.
- **Patient Isolation:** Callers with role `patient` are strictly scoped to `principal.patient_id` (or `principal.subject`). Requesting or speaking a different `patient_id` raises `AuthorizationError` (`403 Forbidden` / `"forbidden"`).
- **Staff Access:** Verified staff roles (`admin`, `super_admin`, `hospital_admin`, `doctor`, `nurse`, `receptionist`, `system`) may access requested patient records per MediCare Pro's RBAC model (`backend/src/config/roles.js`).

---

## 3. PHI Protection & Log Sanitization

Implemented in `mvi/security.py`:
- **`redact_phi_text()`:** Strips `Bearer <token>`, raw JWTs (`eyJ...`), email addresses, phone numbers, and `MRN-*` identifiers.
- **`redact_phi_dict()`:** Recursively masks sensitive keys (`patient_name`, `full_name`, `phone`, `email`, `address`, `date_of_birth`, `mrn`, `diagnosis`, `prescriptions`, `lab_reports`, `invoices`, `authorization`, `access_token`, `jwt_secret`, `transcript`, `text`, `response`, `appointment_details`).
- **`PHISanitizingFilter`:** Attached to `get_phi_safe_logger()` used by `mvi/api.py` and `mvi/medicare_client.py`. API logs record only `subject`, `session_id`, `intent`, `action_ready`, and `language`—never transcripts, tokens, or patient records.
- **No Hardcoded Secrets & Audio DoS Guard:** `.env.example` contains empty placeholders only; `AudioTranscribeRequest` enforces a 10 MB base64 cap (`MAX_AUDIO_BASE64_BYTES`).

---

## 4. Action Safety & Medical Guardrails

- **Two-Step Confirmation:** `book_appointment`, `cancel_appointment`, and `reschedule_appointment` require explicit user confirmation (`awaiting_confirmation=True`) before any `POST`, `PATCH`, or `DELETE` request is sent to MediCare Pro.
- **Idempotency Protection:** `MediCareClient.book_appointment()` attaches a deterministic `Idempotency-Key` header and enforces an in-memory deduplication guard so duplicate submissions raise `MediCareConflictError` (409).
- **No Diagnosis or Prescribing:** `is_medical_safety_restricted()` blocks diagnosis and medication-prescribing requests and redirects the user to book a clinician appointment.

---

## 5. Security Verification Evidence

All security controls were verified in `tests/test_security.py` and `tests/test_api_and_integration.py` (100% passing):
- Valid HS256 JWT acceptance (`test_verify_valid_hs256_jwt`).
- Expired, tampered-signature, wrong-audience, missing-header, and malformed-Bearer rejections returning `401` (`test_verify_rejects_expired_and_tampered_tokens`, `test_auth_and_patient_authorization_enforced`).
- Cross-patient access rejection via both JSON `patient_id` (`403 Forbidden`) and voice transcript (`intent="forbidden"`).
- Valid RS256/JWKS verification, `kid` selection, automatic key rotation, and strict rejection of HS256 fallback when JWKS is configured (`test_rs256_jwks_verification_kid_selection_rotation_and_no_hs256_fallback`).
- Cross-tenant access rejection and JWT `iss` validation (`test_tenant_isolation_and_issuer_validation`).
- PHI/token/MRN/email/phone redaction across text, dicts, and `logging.LogRecord` (`test_phi_redaction_and_logging_filter`).
- Express `/api/doctors` and `/api/appointments` `401` enforcement (`backend/tests/appointments.test.js`) and cross-process FastAPI↔Express `401` enforcement (`tests/test_live_express_bridge.py`).
