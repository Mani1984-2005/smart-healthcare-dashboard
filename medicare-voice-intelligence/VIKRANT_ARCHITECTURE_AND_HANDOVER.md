# VIKRANT — Phase 0 Architecture & Handover Audit

**Date:** December 11, 2026  
**Repositories Audited (Read-Only):**
- **MVI:** `E:\MediCare-Voice-Intelligence`
- **MediCare Pro:** `E:\MediCare-Pro\smart-healthcare-dashboard` (branch `feat/medicare-voice-intelligence-integration`, commit `cc64189`, PR #1 targeting `main` `f59b62c`)

---

## 1. Current-State Audit

### 1.1 MediCare Voice Intelligence (`E:\MediCare-Voice-Intelligence`)
Verified via source inspection and automated test suite (**124 passed, 0 failed, 0 skipped** via `pytest -q`):

| Module | Verified Capabilities | Status |
|---|---|---|
| `mvi/audio.py` | WASAPI/WDM-KS device ranking (`HOST_API_PRIORITY`), callback-based `sd.InputStream` (WDM-KS compatible), adaptive VAD with 0.4s pre-roll, `validate_recording()`, `calibrate_noise_profile()` (1.5s explicit background calibration). | **Reusable** |
| `mvi/noise_suppression.py` | Optional offline CPU STFT spectral subtraction (`suppress_background_noise`, `enhance_audio`, `is_valid_noise_profile`). Disabled by default (`MVI_NOISE_SUPPRESSION=false`); automatic fallback on invalid calibration, clipping, or exception. | **Reusable (Keep Optional)** |
| `mvi/stt.py` | `STTService` wrapping `faster-whisper==1.2.1` (`small` on RTX 4060 `cuda/float16` with automatic `cpu/int8` fallback), segment timestamps, normalized confidence, `low_confidence` flag, local Hugging Face cache check. | **Reusable** |
| `mvi/intent_engine.py` | Hybrid NLU: local `joblib` classifier (`mvi/models/intent_classifier.joblib`) + multilingual (`en`, `hi`, `kn`) rules/synonyms, dynamic date/time normalization (`YYYY-MM-DD`), specialty & query-topic extraction, medical safety guardrails. | **Reusable** |
| `mvi/dialogue_manager.py` | Explicit 8-state FSM (`IDLE` → `WAITING_FOR_*` → `COMPLETED`/`CANCELLED`), multi-turn slot filling, explicit confirmation for consequential intents (`book_appointment`, `cancel_appointment`, `reschedule_appointment`), `process_turn_with_backend()`. | **Reusable** |
| `mvi/tts.py` | Modular `BaseTTSEngine`, `NullTTSEngine`, `WindowsSAPITTSEngine` (PowerShell `System.Speech`), and non-blocking `TTSService` worker queue with graceful shutdown. | **Reusable (Desktop); Needs byte-synthesis for Web** |
| `mvi/security.py` | RS256/JWKS (`JWKSVerifier`) + HS256 dev fallback, `AuthPrincipal`, RBAC (`STAFF_ROLES` vs `patient`), tenant & patient ownership guards, PHI/JWT redacting logger (`get_phi_safe_logger`). | **Reusable** |
| `mvi/medicare_client.py` | Async `httpx` client for `/api/health`, `/api/doctors`, `/api/appointments/availability`, `/api/appointments` (with idempotency key), `PATCH .../reschedule`, `DELETE .../{id}`. | **Reusable** |
| `mvi/api.py` | FastAPI service (`create_app`) with `/health`, `/ready`, `POST /api/v1/voice/converse`, `POST /api/v1/voice/transcribe` (base64 WAV, 10 MB guard), `DELETE /api/v1/voice/sessions/{session_id}`. | **Reusable Foundation** |
| `mvi/config.py` | Centralized `MVIConfig` dataclass + `load_config()` with strict validation and `ConfigurationError`. | **Reusable** |

### 1.2 MediCare Pro (`E:\MediCare-Pro\smart-healthcare-dashboard`)
Verified via source inspection:
- **React Frontend (`src/App.jsx`):** React + Vite SPA with 20+ routes (`/dashboard`, `/patients`, `/doctors`, `/pharmacy`, `/laboratory`, `/billing`, `/staff`, `/prescription-ocr`, `/clinical-assistant`, `/clinical-ai`, `/geo-intelligence`). **No voice assistant UI or `/api/v1/voice` integration exists yet** (`BarcodeScanner.jsx` uses `getUserMedia` only for camera barcode scanning).
- **Express Backend (`backend/src/server.js`):** Hardened with `helmet`, `requestContextMiddleware`, tiered rate limiters, private prescription document streaming, `geoRoutes`, `medgemmaRoutes`, `doctorsRoutes` (`/api/doctors`), and `appointmentsRoutes` (`/api/appointments`).
- **Authentication & Authorization (`backend/src/middleware/auth.js`, `keycloakAdapter.service.js`):** RS256/JWKS verification via `jose`, token revocation (`isTokenRevoked`), tenant boundary enforcement (`enforceTenantBoundary`), RBAC provisioning (`getOrProvisionUser`), and fail-closed `503 AUTH_REQUIRED` in production.
- **OCR (`backend/src/routes/prescriptionUploads.routes.js`):** Isolated `/api/prescription-uploads` workflow with `ocrAccess` middleware, RBAC permissions, and private disk storage.
- **Live Infrastructure Blockers:** PostgreSQL credentials (`backend/.env`) and a live Keycloak RS256/JWKS realm are not provisioned in the local environment (`appointments.test.js` passes 6/6 against a simulated pool; `vite build` currently requires `@deck.gl/core` sync from `main`).

---

## 2. Reusable vs. Missing Components for VIKRANT

### Reusable
- Local audio capture + WDM-KS callback + adaptive VAD + optional noise suppression (`mvi/audio.py`, `mvi/noise_suppression.py`)
- Local GPU/CPU Whisper STT (`mvi/stt.py`)
- Medical NLU + multi-turn FSM + confirmation safety (`mvi/intent_engine.py`, `mvi/dialogue_manager.py`)
- JWT/JWKS + RBAC/tenant/patient security + PHI-safe logging (`mvi/security.py`)
- FastAPI voice API & MediCare Pro async client (`mvi/api.py`, `mvi/medicare_client.py`)

### Missing Components
1. **Wake-word engine** for `"Hey VIKRANT"` (offline, low-CPU continuous listener).
2. **Speaker enrollment, verification, guest mode, and anti-replay protection**.
3. **Encrypted local voiceprint storage** (Windows DPAPI / OS-protected key).
4. **Web-compatible TTS synthesis endpoint** (`POST /api/v1/voice/speak` returning WAV/PCM bytes, plus CORS config in `mvi/api.py`).
5. **Persistent / TTL-bounded session store** (replacing unbounded in-memory `app.state.sessions`).
6. **Windows desktop companion** (tray/overlay app with push-to-talk + wake-word states) and **React web voice widget**.
7. **Optional online intelligence router** (disabled by default; strict PHI redaction before any external call).

---

## 3. Shared VIKRANT Architecture

```text
+-----------------------------------+      +-----------------------------------+
|   Windows Desktop Companion       |      |   MediCare Pro React Web Client   |
|  - Wake Word ("Hey VIKRANT")      |      |  - Web Audio API (getUserMedia)   |
|  - Local Mic (sounddevice/WDM-KS) |      |  - Push-to-Talk / Mic Button      |
|  - Local SAPI / Audio Playback    |      |  - HTML5 AudioContext Playback    |
+-----------------+-----------------+      +-----------------+-----------------+
                  |  HTTPS / Localhost + Bearer JWT          |
                  v                                          v
+------------------------------------------------------------------------------+
|                  VIKRANT Shared Voice Service (FastAPI :8000)                |
|  - Auth & RBAC (JWKSVerifier / Principal) + Speaker Verification Gate        |
|  - /api/v1/voice/transcribe  (STTService: Faster-Whisper CUDA/CPU)           |
|  - /api/v1/voice/converse    (DialogueManager + Session Store w/ TTL)        |
|  - /api/v1/voice/speak       (Offline TTS -> WAV bytes for Web/Desktop)      |
|  - Optional Online Intelligence Adapter (Opt-in, PHI-Redacted Only)          |
+--------------------------------------+---------------------------------------+
                                       | Async httpx + Forwarded Bearer JWT
                                       v
+------------------------------------------------------------------------------+
|                 MediCare Pro Express Backend (:5000) + PostgreSQL            |
|  - /api/doctors, /api/appointments, /api/patients, /api/prescription-uploads |
+------------------------------------------------------------------------------+
```

### 3.1 API Contract Proposal (Extending `mvi/api.py`)
- Existing endpoints preserved: `GET /health`, `GET /ready`, `POST /api/v1/voice/converse`, `POST /api/v1/voice/transcribe`, `DELETE /api/v1/voice/sessions/{session_id}`.
- New endpoints to add:
  - `POST /api/v1/voice/speak` (`SpeakRequest { text: str, voice?: str, rate?: int }` -> `audio/wav` stream/bytes using offline SAPI `SetOutputToWaveStream` or Piper).
  - `POST /api/v1/speaker/enroll` (`{ audio_base64, label }` -> creates encrypted embedding for authenticated owner).
  - `POST /api/v1/speaker/verify` (`{ audio_base64 }` -> `{ verified: bool, score: float, mode: "owner" | "guest" }`).
  - `DELETE /api/v1/speaker/profile` (revokes/deletes local voiceprint).
- **Session Handling:** Key sessions by `(principal.subject, session_id)` with configurable idle TTL (e.g., 30 min) and background eviction to prevent memory leaks.
- **Error Handling & Reconnection:** Clients use exponential backoff on `503`/network errors, refresh expired JWTs on `401`, and speak honest fallback messages when MediCare Pro or STT is unavailable.
- **Local vs. Optional Online Processing:** Audio capture, wake word, speaker verification, noise suppression, STT, NLU, and TTS remain **100% local**. Any future online intelligence adapter must be opt-in (`VIKRANT_ONLINE_LLM_ENABLED=false` default), never receive raw audio, and pass `mvi/security.py` PHI redaction before outbound requests.

---

## 4. Owner Voice Recognition & Wake Word (Design Only)

| Capability | Recommended Offline Option | License | Notes |
|---|---|---|---|
| Wake Word (`"Hey VIKRANT"`) | **openWakeWord** + ONNX Runtime (CPU) | Apache 2.0 | Free, offline, no API key/subscription, supports custom phrase training; avoids Porcupine's commercial access-key requirement. |
| Speaker Verification | **SpeechBrain ECAPA-TDNN** (`spkrec-ecapa-voxceleb`) or ONNX export | Apache 2.0 | Generates compact 192-D speaker embeddings on CPU/GPU; compare via cosine similarity against enrolled owner embedding. |
| Guest Mode | Explicit `mode="guest"` state | Built-in | Unrecognized speakers or unauthenticated guests can access general hospital info/capabilities only; personal appointments, PHI, and booking/cancel/reschedule are **blocked**. |
| Replay-Attack Resistance | Randomized challenge phrases + acoustic/hash checks | Built-in | Require randomized 4-digit/word challenge on sensitive actions; reject identical audio hashes/embeddings replayed within a sliding window and rate-limit failed attempts. |
| Voiceprint Storage | Encrypted local embeddings only | Windows DPAPI / AES-256-GCM | Never store raw enrollment `.wav` files after embedding extraction; encrypt embedding vectors at rest with Windows DPAPI (`CryptProtectData`) bound to the local OS user. |

---

## 5. Dual-Client Integration (Windows & React Web)
- **Windows Companion:** Runs locally, captures 16 kHz mono frames via `sounddevice` callback, runs `"Hey VIKRANT"` wake-word detection continuously in low-CPU ring buffer, then calls local `STTService` / FastAPI (`127.0.0.1:8000`) with user's OIDC token and plays responses via `WindowsSAPITTSEngine`.
- **React Web Client:** Uses `navigator.mediaDevices.getUserMedia({ audio: true })` + `AudioWorklet` (downsampled to 16 kHz mono WAV) on user click (Push-to-Talk), sends base64 WAV to FastAPI `/api/v1/voice/transcribe` → `/api/v1/voice/converse` → `/api/v1/voice/speak` using the same Keycloak Bearer JWT, and plays returned WAV via `AudioContext`.
- **Privacy & Audio Transport:** Audio stays on `127.0.0.1` / TLS; raw audio buffers are never logged or written to disk during normal operation.

---

## 6. Phased Implementation Plan & Risks

| Phase | Scope | Key Risks / Dependencies |
|---|---|---|
| **Phase 1 (Recommended First)** | **Shared Voice API & Session Hardening:** Add `/api/v1/voice/speak` (offline WAV synthesis), CORS allowlist for MediCare Pro Vite origin, and session TTL eviction in `mvi/api.py`. | SAPI WAV stream synthesis on Windows; preserve all 124 MVI tests. |
| **Phase 2** | **MediCare Pro React Voice Widget:** Add Push-to-Talk voice panel in React (`src/components/voice/`) calling MVI FastAPI + playing WAV responses. | Requires `@deck.gl/core` dependency sync on `main` for `vite build`. |
| **Phase 3** | **Offline Wake Word & Speaker Verification:** Integrate `openWakeWord` ("Hey VIKRANT"), ECAPA-TDNN speaker verification, DPAPI-encrypted embeddings, guest mode, and replay protection. | Custom `"Hey VIKRANT"` wake-word training data quality & false-accept tuning. |
| **Phase 4** | **Windows Desktop Companion & Live End-to-End Verification:** System-tray companion + live PostgreSQL & Keycloak RS256/JWKS validation. | Blocked until PostgreSQL credentials and Keycloak realm are provisioned. |

---

## 7. Recommended First Implementation Task
**Implement VIKRANT Phase 1 (Shared Voice API & Session Hardening)** in `E:\MediCare-Voice-Intelligence`:
1. Add offline WAV byte synthesis to `mvi/tts.py` (`synthesize_wav_bytes()`) and expose `POST /api/v1/voice/speak` in `mvi/api.py`.
2. Add configurable CORS origins (`MVI_CORS_ORIGINS`) and session idle-TTL cleanup in `mvi/api.py`.
3. Add unit/API tests in `tests/test_api_and_integration.py` without breaking any of the 124 existing tests.
