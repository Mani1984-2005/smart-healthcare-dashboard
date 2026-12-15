# VIKRANT Phase 1 — Pre-Phase 2 Security Review

**Date:** December 11, 2026  
**Project:** `E:\MediCare-Voice-Intelligence`  
**Audit Type:** Read-Only Security Review (no source/config/test files modified)

---

## 1. Security Verification Matrix

| # | Security Check | Status | Summary |
|---|---|---|---|
| 1 | FastAPI binds to `127.0.0.1` by default | **NEEDS ATTENTION** | `mvi/api.py` has no `__main__` / `uvicorn.run` launcher; binding relies on CLI flags (`--host 127.0.0.1` in `VIKRANT_PHASE1_IMPLEMENTATION_REPORT.md`). |
| 2 | Cannot accidentally become publicly accessible | **PASS** | Protected endpoints fail closed (`503` if `auth_enabled=False`, `401` if token missing/invalid); `jwt_secret` defaults to `""` and empty secrets are rejected. |
| 3 | `POST /api/v1/voice/speak` access protection | **PASS** | Enforces `Depends(require_principal)`, `tts_enabled` check, per-subject rate limit, Pydantic validation, and `Cache-Control: no-store`. |
| 4 | CORS origins explicitly configured & secure | **PASS** | Explicit `DEFAULT_CORS_ORIGINS` (`localhost`/`127.0.0.1` `:3000`/`:5173`), `allow_credentials=True`, wildcard `'*'` rejected with `ConfigurationError`. |
| 5 | Rate limiting works correctly | **NEEDS ATTENTION** | Per-subject sliding-window limiter works on `/speak` (`429`), but `_hits` never prunes idle subjects and `/converse` + `/transcribe` lack rate limits. |
| 6 | Sessions isolated & protected | **PASS** | `SessionStore` keys by `(principal.subject, session_id)` from verified JWT `sub`; `converse` enforces `authorize_patient_access` and `authorize_tenant_access`. |
| 7 | Spoken text & PHI excluded from logs | **PASS** | `mvi/api.py` logs only metadata (`subject`, `intent`, `bytes`, exception class); `PHISanitizingFilter` redacts tokens, emails, phones, and MRNs. |
| 8 | Request size & text length limits enforced | **PASS** | `SpeakRequest.text` (`1..1000`), `VoiceConverseRequest.text` (`1..2000`), `AudioTranscribeRequest.audio_base64` (`10 MB`), and bounded `rate`/`volume`. |
| 9 | Secrets & sensitive config protected | **PASS** | Empty `jwt_secret` default, no secrets in `.env.example`, strict RS256/JWKS without HS256 fallback when JWKS is set, `Cache-Control: no-store` on `/speak`. |

---

## 2. Detailed Evidence & Findings

### Check 1 — Default `127.0.0.1` Binding: **NEEDS ATTENTION**
- **Evidence:** `mvi/api.py` exports `create_app()` (`mvi/api.py:199-489`) and does not define a `__main__` entrypoint or `api_host`/`api_port` fields in `mvi/config.py`. `VIKRANT_PHASE1_IMPLEMENTATION_REPORT.md:69` documents launching via `uvicorn mvi.api:create_app --factory --host 127.0.0.1 --port 8000`.
- **Gap:** If an operator runs `uvicorn` with `--host 0.0.0.0`, the service will listen on all interfaces.
- **Minimal Fix:** Add `api_host: str = "127.0.0.1"` / `api_port: int = 8000` in `mvi/config.py` and a guarded `if __name__ == "__main__":` launcher in `mvi/api.py`.

### Check 2 — Accidental Public Exposure Prevention: **PASS**
- **Evidence:** `require_principal` (`mvi/api.py:275-294`) rejects requests with `503` when `active_config.auth_enabled` is `False` and `401` when `authenticate_bearer_header` fails. `MVIConfig.jwt_secret` defaults to `""` (`mvi/config.py:144`), and `verify_jwt_hs256` raises `AuthenticationError("JWT verification secret is not configured.")` (`mvi/security.py:270-271`).
- **Note:** `/health` (`mvi/api.py:296-302`) and `/ready` (`mvi/api.py:304-319`) are intentionally unauthenticated probe endpoints returning only service status and database connectivity state.

### Check 3 — `POST /api/v1/voice/speak` Access Protection: **PASS**
- **Evidence:** `mvi/api.py:419-479` requires `principal: AuthPrincipal = Depends(require_principal)`, checks `active_config.tts_enabled` (`424-428`), enforces `speak_limiter.allow(principal.subject)` (`429-434`), catches `TTSError`/unexpected errors without exposing internal paths (`449-468`), and returns `Cache-Control: no-store` (`478`). Verified in `tests/test_vikrant_phase1.py::test_speak_endpoint_valid_wav_and_auth_required` and `test_speak_endpoint_handles_tts_failure_safely_and_phi_free`.

### Check 4 — CORS Configuration: **PASS**
- **Evidence:** `mvi/config.py:16-21` defines `DEFAULT_CORS_ORIGINS` (`http://localhost:3000`, `http://127.0.0.1:3000`, `http://localhost:5173`, `http://127.0.0.1:5173`). `MVIConfig.validate()` (`mvi/config.py:259-268`) rejects wildcard `'*'` and non-HTTP(S) schemes. `mvi/api.py:267-273` configures `CORSMiddleware` with `allow_credentials=True`, explicit `allow_methods=["GET", "POST", "DELETE", "OPTIONS"]`, and `allow_headers=["Authorization", "Content-Type"]`. Verified in `tests/test_vikrant_phase1.py::test_cors_allow_and_deny_and_wildcard_rejected`.

### Check 5 — Rate Limiting: **NEEDS ATTENTION**
- **Evidence:** `_SlidingWindowRateLimiter` (`mvi/api.py:173-197`) enforces `speak_rate_limit_per_minute` (default `30`, configurable via `MVI_SPEAK_RATE_LIMIT_PER_MINUTE`) per `principal.subject` with `threading.Lock()`. Verified in `tests/test_vikrant_phase1.py::test_speak_endpoint_rate_limit_enforced`.
- **Gaps:**
  1. `_hits` dictionary keys are never evicted when buckets become empty.
  2. `/api/v1/voice/converse` and `/api/v1/voice/transcribe` do not currently share a rate limiter.
- **Minimal Fix:** Prune empty `deque` keys in `_SlidingWindowRateLimiter.allow()` and apply a rate limiter to `/converse` and `/transcribe` (especially before exposing to browser clients).

### Check 6 — Session Isolation & Authorization: **PASS**
- **Evidence:** `SessionStore` (`mvi/api.py:106-170`) keys sessions by `(principal.subject, session_id)` (`mvi/api.py:138`), where `principal.subject` is derived strictly from the verified JWT `sub` claim. `converse` enforces `authorize_patient_access(principal, payload.patient_id)` and `authorize_tenant_access(principal, payload.tenant_id)` (`mvi/api.py:328-329`), and `delete_session` (`mvi/api.py:481-487`) scopes deletion to `(principal.subject, session_id)`.

### Check 7 — PHI & Spoken Text Exclusion from Logs: **PASS**
- **Evidence:** `mvi/api.py:355-361` logs only `subject`, `session`, `intent`, `action_ready`; `mvi/api.py:404-409` logs `subject`, `lang`, `dur`; `mvi/api.py:449-474` logs `subject`, `bytes`, or `type(exc).__name__`. Logger uses `get_phi_safe_logger(__name__)` (`mvi/api.py:34`, `mvi/security.py:419-449`) with `PHISanitizingFilter` and `SENSITIVE_KEYS`. Verified in `test_speak_endpoint_handles_tts_failure_safely_and_phi_free`.

### Check 8 — Request Size & Text Length Limits: **PASS**
- **Evidence:** `SpeakRequest` (`mvi/api.py:91-102`) enforces `text` `1..1000` non-whitespace, `rate` `-10..10`, `volume` `0..100`, `voice` `<= 120`. `VoiceConverseRequest` (`mvi/api.py:51-55`) enforces `text` `1..2000`, `session_id` `<= 100`, `patient_id`/`tenant_id` `<= 64`. `AudioTranscribeRequest` (`mvi/api.py:36, 69-70`) enforces `MAX_AUDIO_BASE64_BYTES = 10 * 1024 * 1024`.

### Check 9 — Secrets & Sensitive Configuration Protection: **PASS**
- **Evidence:** `.env.example:45-48` leaves `MVI_JWT_SECRET`, `MVI_JWT_ISSUER`, and `MVI_KEYCLOAK_JWKS_URI` blank. `authenticate_bearer_header` (`mvi/security.py:337-345`) strictly enforces RS256/JWKS with no HS256 fallback when `keycloak_jwks_uri` is configured.

---

## 3. Final Recommendation
**SAFE TO BEGIN PHASE 2**

All core authentication, authorization, CORS, session isolation, input validation, and PHI-safe logging controls pass. The two **NEEDS ATTENTION** items (explicit `127.0.0.1` `__main__` binding and adding rate limiting to `/transcribe` & `/converse` + pruning `_hits`) are minor hardening enhancements that can be folded cleanly into Phase 2 without blocking React Push-to-Talk integration.
