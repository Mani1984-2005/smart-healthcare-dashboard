# MediCare Voice Intelligence (MVI)

Local-first voice intelligence assistant for **MediCare Pro**, providing offline Speech-to-Text (Faster-Whisper), noise suppression, hybrid NLU intent classification, multi-turn appointment dialogue management, Windows SAPI5 Text-to-Speech, and a FastAPI HTTP service with JWT/JWKS security.

---

## Features

- **Local Speech-to-Text (`mvi/stt.py`)**: Multilingual transcription powered by `faster-whisper` (`ctranslate2`) with automatic CUDA GPU acceleration, CPU `int8` fallback, VAD filtering, and offline-only model loading (`MVI_WHISPER_LOCAL_ONLY=true`).
- **Audio Capture & Noise Suppression (`mvi/audio.py`, `mvi/noise_suppression.py`)**: Microphone auto-selection via `sounddevice`, VAD-based utterance segmentation, and spectral noise profile calibration/suppression.
- **Hybrid NLU & Date Normalization (`mvi/intent_engine.py`, `mvi/models/`)**: Intent classification (`intent_classifier.joblib`) combined with entity extraction (specialties, doctor names, appointment IDs, natural-language dates/times) and strict validation rejecting past or invalid calendar dates.
- **Multi-Turn Dialogue Manager (`mvi/dialogue_manager.py`)**: Stateful slot-filling and confirmation workflow for booking, rescheduling, canceling, and checking appointments, plus patient queries.
- **Offline Text-to-Speech (`mvi/tts.py`)**: Native Windows `System.Speech` (SAPI5) synthesis with no paid external TTS APIs.
- **FastAPI Voice Service (`mvi/api.py`)**:
  - `GET /health` and `GET /ready`
  - `POST /api/v1/voice/converse`
  - `POST /api/v1/voice/transcribe`
  - `POST /api/v1/voice/speak`
  - `DELETE /api/v1/voice/sessions/{session_id}`
- **Security & Backend Integration (`mvi/security.py`, `mvi/medicare_client.py`)**: RFC 7519 `HS256` JWT and `RS256`/JWKS (Keycloak) verification, patient/tenant authorization checks, PHI/token log redaction, per-endpoint rate limiting, and MediCare Pro Express API client.

---

## Requirements

- **OS**: Windows (required for native Windows SAPI5 TTS via `System.Speech`)
- **Python**: `>= 3.11` (see `pyproject.toml`)
- **GPU (optional, recommended for low-latency Whisper)**: NVIDIA GPU with CUDA 12 runtime support (`nvidia-cublas-cu12`, `nvidia-cuda-nvrtc-cu12`, `nvidia-cuda-runtime-cu12` are included in `requirements.txt`). Automatically falls back to CPU (`int8`) when CUDA is unavailable.

---

## Installation

1. Create and activate a Python 3.11+ virtual environment:

   ```powershell
   python -m venv .venv
   .\.venv\Scripts\Activate.ps1
   ```

2. Install dependencies:

   ```powershell
   pip install -r requirements.txt
   ```

3. Configure environment variables:

   ```powershell
   Copy-Item .env.example .env
   ```

   Edit `.env` to set your local configuration (never commit `.env` or real secrets):
   - **Whisper / Local Inference**: `MVI_WHISPER_MODEL`, `MVI_WHISPER_DEVICE` (`cuda` or `cpu`), `MVI_WHISPER_COMPUTE_TYPE` (`float16` or `int8`), `MVI_WHISPER_LOCAL_ONLY`
   - **MediCare Pro Backend**: `MVI_MEDICARE_BASE_URL` (default `http://127.0.0.1:5000`)
   - **Authentication**: `MVI_AUTH_ENABLED`, `MVI_JWT_SECRET`, `MVI_JWT_ISSUER`, `MVI_JWT_AUDIENCE`, `MVI_KEYCLOAK_JWKS_URI`
   - **FastAPI Server**: `MVI_API_HOST` (`127.0.0.1`), `MVI_API_PORT` (`8000`), `MVI_CORS_ORIGINS`

---

## Running Locally

- **CLI Voice Pipeline**:

  ```powershell
  python -m mvi.main
  ```

- **FastAPI HTTP Service**:

  ```powershell
  uvicorn mvi.api:create_app --factory --host 127.0.0.1 --port 8000
  ```

---

## Testing

Run the full test suite from the repository root:

```powershell
python -m pytest
```

Test configuration is defined in `pyproject.toml` (`testpaths = ["tests"]`, `pythonpath = ["."]`).

---

## Project Structure

```text
├── mvi/                     # Core voice intelligence package & trained NLU model
├── scripts/                 # Dataset generation, model training & evaluation scripts
├── data/                    # Synthetic NLU training/evaluation datasets & benchmarks
├── tests/                   # Unit & integration test suite
├── .env.example             # Environment variable template (no real secrets)
├── .gitignore               # Excludes .venv, caches, .env, and diagnostic WAV files
├── pyproject.toml           # Project metadata and pytest configuration
└── requirements.txt         # Pinned Python dependencies
```
