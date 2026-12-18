# MediCare Pro — Phase 1.3E Stage 5.3B: Configuration Security Audit

**Project:** MediCare Pro (`E:\MediCare-Pro\smart-healthcare-dashboard`)  
**Component:** MediCare Voice Intelligence (`medicare-voice-intelligence/mvi/config.py`, `.env.example`)  
**Baseline Commit:** `08c54794c84c8ba9194d38fd78e0c164dfc423fe` (`feat/medicare-voice-intelligence-integration`)  
**Verdict:** **CONDITIONAL PASS**

---

## 1. Inspected Controls (`mvi/config.py`)

- **Strict typed parsing:** `_parse_int`, `_parse_float`, `_parse_bool`, `_parse_optional_int`, `_parse_cors_origins` raise `ConfigurationError` on malformed inputs.
- **Range & enum validation (`MVIConfig.validate`, `mvi/config.py:195-324`):**
  - `whisper_device` & `whisper_fallback_device` ∈ `{"cuda", "cpu", "auto"}`.
  - `whisper_compute_type` & `whisper_fallback_compute_type` ∈ `{"float16", "int8", "int8_float16", "float32"}`.
  - `stt_max_concurrent >= 1`, `stt_timeout_seconds > 0`, `medicare_timeout_seconds > 0`, `session_idle_ttl_seconds > 0`, `api_port` in `1..65535`, rate limits `>= 1`.
  - `cors_origins` rejects wildcard `"*"` and requires `http://` or `https://`.
- **Environment consistency:** `MVIConfig.from_env` (`mvi/config.py:347-350`) rejects conflicting `MVI_ENV` vs `NODE_ENV` production settings.
- **Secret redaction:** `jwt_secret` is never logged at startup; `SENSITIVE_KEYS` in `mvi/security.py:55-57` includes `jwt_secret`, `secret`, `password`, `authorization`, `access_token`, and `token`.

## 2. Findings & Gaps

| Severity | Finding | Evidence |
|---|---|---|
| **Medium** | `MVIConfig.validate()` does not fail at startup when `is_production` is `True` and `keycloak_jwks_uri`, `jwt_issuer`, or `auth_enabled=True` is missing (deferred to per-request `401`/`503`). | `mvi/config.py:195-324`, `mvi/security.py:339` |
| **Medium** | `stt_max_concurrent` has a lower bound (`>= 1`) but no upper bound, allowing misconfiguration (e.g., `64`) to exhaust 8 GB VRAM. | `mvi/config.py:267-270` |
| **Low** | Setting `MVI_STATE_DB_PATH=none` silently disables durable SQLite session/rate-limit persistence (`state_db_path = None`). | `mvi/config.py:354-355` |
| **Low** | `.env.example` omits `MVI_STT_PRELOAD`, `MVI_STT_MAX_CONCURRENT`, and `MVI_STT_TIMEOUT_SECONDS` operational defaults. | `medicare-voice-intelligence/.env.example` |

## 3. Required Remediation Before General Production
1. Fail fast in `MVIConfig.validate()` when `is_production` is `True` and `auth_enabled` is `False`, `keycloak_jwks_uri` is unset, or `jwt_issuer` is unset.
2. Add a sensible upper bound (or VRAM-aware warning) on `stt_max_concurrent` and document `MVI_STT_*` variables in `.env.example`.
