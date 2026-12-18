# MediCare Pro — Phase 1.3E Stage 5.3D: API & Audio Input Hardening Audit

**Project:** MediCare Pro (`E:\MediCare-Pro\smart-healthcare-dashboard`)  
**Component:** MediCare Voice Intelligence (`medicare-voice-intelligence/mvi/api.py`, `mvi/stt.py`)  
**Baseline Commit:** `08c54794c84c8ba9194d38fd78e0c164dfc423fe` (`feat/medicare-voice-intelligence-integration`)  
**Verdict:** **CONDITIONAL PASS**

---

## 1. Inspected Hardening Controls

- **Payload size bounds:**
  - `AudioTranscribeRequest.audio_base64`: `min_length=16`, `max_length=10 * 1024 * 1024` (`10 MB`) (`mvi/api.py:54,99`).
  - `VoiceConverseRequest.text`: `1..2000` chars; `session_id` rejects blank strings and control characters (`mvi/api.py:70-84`).
  - `SpeakRequest.text`: `1..1000` chars, rejects whitespace-only (`mvi/api.py:117-128`).
- **Audio format & numerical validation:**
  - `/api/v1/voice/transcribe` uses `base64.b64decode(..., validate=True)`, `scipy.io.wavfile.read`, and rejects `sample_rate <= 0` or `audio.size == 0` (`mvi/api.py:930-938`).
  - `STTService._validate_audio_input` (`mvi/stt.py:220-239`) rejects empty arrays, non-1D/2D arrays, `NaN`/`Inf` values, unsupported extensions, missing files, and 0-byte files with `InvalidAudioError` → HTTP `400`.
- **Timeout & overload responses:**
  - Bounded `stt_semaphore` (`timeout=0.05s`) returns HTTP `503` with `Retry-After: 1` (`mvi/api.py:947-953`).
  - Inference timeout (`stt_timeout_seconds=30.0`) returns HTTP `504` (`mvi/api.py:959-967`) while holding the permit until the worker completes.
- **CORS & Rate Limiting:**
  - `CORSMiddleware` explicitly lists origins (`cors_origins`, wildcard `*` forbidden) and methods `["GET", "POST", "DELETE", "OPTIONS"]` (`mvi/api.py:739-745`).
  - Per-subject SQLite sliding-window rate limiters (`speak`: 30/min, `converse`: 60/min, `transcribe`: 30/min) fail closed with `503` on SQLite errors (`mvi/api.py:558-560`).

## 2. Findings & Gaps

| Severity | Finding | Evidence |
|---|---|---|
| **Low** | WAV parsing error handler returns `detail=f"Invalid WAV payload: {exc}"`, exposing raw Python/SciPy exception text to callers. | `mvi/api.py:939-943` |
| **Low** | No explicit maximum audio duration check (e.g., `duration_sec <= 120`) before submitting decoded PCM to Whisper; relies on `stt_timeout_seconds=30`. | `mvi/api.py:931-938` |

## 3. Required Remediation Before General Production
1. Replace `detail=f"Invalid WAV payload: {exc}"` with a generic client-safe message and log only `type(exc).__name__`.
2. Enforce a maximum decoded audio duration (e.g., `<= 120 s`) prior to GPU inference.
