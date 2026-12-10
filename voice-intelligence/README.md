# MediCare Pro Voice Intelligence (`voice-intelligence/`)

Local-first Python 3.11 voice assistant service for MediCare Pro:
- **Audio Capture (`mvi/audio.py`):** Callback-based `sounddevice.InputStream` with adaptive VAD, DC-offset preprocessing, and Windows WASAPI/WDM-KS prioritization.
- **Speech-to-Text (`mvi/stt.py`):** Local `faster-whisper` (CUDA FP16 on RTX 4060 with automatic CPU `int8` fallback).
- **Medical NLU & Dialogue (`mvi/intent_engine.py`, `mvi/dialogue_manager.py`):** Hybrid rule + TF-IDF/LogisticRegression intent classifier, ISO `YYYY-MM-DD` date normalization, explicit `DialogueState` machine, and two-step confirmation safety.
- **Offline TTS (`mvi/tts.py`):** Non-blocking Windows `System.Speech` SAPI5 worker.
- **FastAPI & Backend Client (`mvi/api.py`, `mvi/medicare_client.py`, `mvi/security.py`):** RS256/JWKS & HS256 JWT validation, tenant/patient isolation, PHI-safe logging, and `Idempotency-Key` protection against MediCare Pro Express APIs.

## Setup & Commands

```powershell
cd voice-intelligence
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
Copy-Item .env.example .env

# Optional: generate synthetic training data and local NLU model
.\.venv\Scripts\python.exe scripts\generate_dataset.py
.\.venv\Scripts\python.exe scripts\train_intent_model.py

# Run test suite
.\.venv\Scripts\python.exe -m pytest -v

# Start FastAPI service
.\.venv\Scripts\python.exe -m uvicorn mvi.api:create_app --factory --host 127.0.0.1 --port 8000

# Start interactive voice CLI
.\.venv\Scripts\python.exe -m mvi.main
```
