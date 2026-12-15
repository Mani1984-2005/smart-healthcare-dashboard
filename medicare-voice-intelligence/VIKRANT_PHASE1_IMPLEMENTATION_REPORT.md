# VIKRANT Phase 1 — Shared Voice API & Session Hardening Report

**Date:** December 11, 2026  
**Project:** `E:\MediCare-Voice-Intelligence`

---

## 1. Files Changed & Created
- **Modified:**
  - `mvi/tts.py`: Added `synthesize_wav_bytes()` (top-level helper and `WindowsSAPITTSEngine.synthesize_wav_bytes()` + `NullTTSEngine.synthesize_wav_bytes()`, with non-abstract default on `BaseTTSEngine` to preserve existing subclasses).
  - `mvi/config.py`: Added `cors_origins` (`MVI_CORS_ORIGINS`), `session_idle_ttl_seconds` (`MVI_SESSION_IDLE_TTL_SECONDS`), and `speak_rate_limit_per_minute` (`MVI_SPEAK_RATE_LIMIT_PER_MINUTE`) with strict validation.
  - `mvi/api.py`: Added `POST /api/v1/voice/speak`, `CORSMiddleware` with explicit origin allowlist, `SessionStore` with thread-safe idle-TTL eviction, and per-subject sliding-window rate limiting on `/speak`.
  - `.env.example`: Documented `MVI_CORS_ORIGINS`, `MVI_SESSION_IDLE_TTL_SECONDS`, and `MVI_SPEAK_RATE_LIMIT_PER_MINUTE`.
- **Created:**
  - `tests/test_vikrant_phase1.py`: 9 targeted tests for offline WAV synthesis, `/speak` validation/errors/rate-limiting, CORS allow/deny, and deterministic/concurrent session TTL.
  - `VIKRANT_PHASE1_IMPLEMENTATION_REPORT.md`

---

## 2. API Request / Response Schemas (`POST /api/v1/voice/speak`)
- **Authentication:** `Authorization: Bearer <JWT>` (`Depends(require_principal)`).
- **Request (`SpeakRequest`):**
  ```json
  {
    "text": "string (1..1000 chars, non-whitespace)",
    "rate": 0,
    "volume": 100,
    "voice": "optional SAPI voice name (max 120 chars)"
  }
  ```
- **Response (`200 OK`):**
  - `Content-Type: audio/wav`
  - `Cache-Control: no-store`
  - Body: RIFF/WAVE binary audio bytes synthesized offline.
- **Error Responses:**
  - `401 Unauthorized`: Missing/invalid/expired Bearer token.
  - `422 Unprocessable Entity`: Empty, whitespace-only, or oversized (`> 1000` chars) `text`, or out-of-range `rate`/`volume`.
  - `429 Too Many Requests`: Subject exceeded `MVI_SPEAK_RATE_LIMIT_PER_MINUTE` within 60s.
  - `503 Service Unavailable`: TTS disabled (`MVI_TTS_ENABLED=false`) or sanitized synthesis failure (`"Offline speech synthesis is currently unavailable."`, without exposing internal paths/exceptions).

---

## 3. Security Decisions
- **Authenticated Access Only:** `/api/v1/voice/speak` uses `require_principal` (fail-closed `401` / `503` when `auth_enabled=False`), preventing unintended public TTS abuse.
- **PHI-Safe Logging:** Logs record only `principal.subject`, byte count, or exception class name; `payload.text` is **never** logged or echoed in error responses.
- **CORS Hardening:** `CORSMiddleware` enforces explicit `MVI_CORS_ORIGINS` (defaulting to local Vite/React origins `localhost:3000`, `127.0.0.1:3000`, `localhost:5173`, `127.0.0.1:5173`) with `allow_credentials=True`; wildcard `"*"` is rejected at config load with `ConfigurationError`.
- **Rate Limiting:** Sliding-window per-subject limiter (`30/min` default) protects `/api/v1/voice/speak`.

---

## 4. TTS Verification & Session TTL Behavior
- **Offline WAV Synthesis (`mvi/tts.py`):** `WindowsSAPITTSEngine.synthesize_wav_bytes()` uses `tempfile.TemporaryDirectory()` so temporary WAV files are always removed immediately after reading bytes (even on errors/timeouts), and verifies `RIFF...WAVE` headers before returning. Verified against real Windows SAPI in `test_windows_sapi_synthesize_wav_bytes_real`.
- **Session Idle TTL (`mvi/api.py` -> `SessionStore`):** Thread-safe (`threading.Lock`) store keyed by `(principal.subject, session_id)` with injectable `clock` (`time.monotonic` in production). Every access evicts entries idle for `>= session_idle_ttl_seconds` (default `1800s`), resets their `DialogueManager` workflow state, and refreshes `last_active` on active sessions.

---

## 5. Exact Test Results
- **Targeted Phase 1 Suite:** `E:\MediCare-Voice-Intelligence\.venv\Scripts\python.exe -m pytest tests/test_vikrant_phase1.py -v` → **9 passed, 0 failed, 0 skipped** (`2.69s`)
- **Full Regression Suite:** `E:\MediCare-Voice-Intelligence\.venv\Scripts\python.exe -m pytest -q` → **133 passed, 0 failed, 0 skipped** (`16.77s`)
  - Baseline increased from `124 passed` to `133 passed` (+9 new Phase 1 tests, 0 regressions).

---

## 6. Known Limitations & How to Run
- **Limitations:** Session store is in-memory per FastAPI worker process; Windows SAPI WAV synthesis requires Windows (`powershell.exe` + `System.Speech`).
- **Run API locally:**
  ```powershell
  cd E:\MediCare-Voice-Intelligence
  .\.venv\Scripts\python.exe -m uvicorn mvi.api:create_app --factory --host 127.0.0.1 --port 8000
  ```
- **Run tests:**
  ```powershell
  .\.venv\Scripts\python.exe -m pytest -q
  ```

---

## 7. Phase 1 Completion Assessment
**COMPLETE** — Offline WAV synthesis (`synthesize_wav_bytes`), `POST /api/v1/voice/speak`, explicit CORS configuration (`MVI_CORS_ORIGINS`), thread-safe session idle TTL (`SessionStore`), rate limiting, and all 133 tests are implemented and verified.
