# MediCare Pro — Phase 1.3E Stage 5.1 Regression Report

**Python Environment:** `E:\MediCare-Voice-Intelligence\.venv\Scripts\python.exe` (Python `3.11.9`, `faster-whisper 1.2.1`, `ctranslate2 4.9.2`, `torch 2.14.1+cu130`)

---

## 1. Complete MVI Test Suite (`task-2582`)
- **Command:** `pytest tests -q` (all 18 test files)
- **Result:** **166 passed, 0 failed in 21.90s**

## 2. Stage 5.1 Regression Coverage (`tests/test_stt_reliability.py` & `tests/test_stt.py`)
- **Invalid Audio (stays on `cuda`, raises `InvalidAudioError`):**
  - Missing file, unsupported `.txt` extension, empty `.wav` file, empty `np.ndarray`, `NaN` array, corrupted stream (`ValueError`).
- **GPU Failures & Concurrency:**
  - Simulated CUDA init failure → CPU `int8` fallback (`test_stt.py`).
  - Simulated CUDA runtime failure (`cublas64_12.dll` / `CUDA out of memory`) across 4 concurrent threads → fallback loads CPU model **once** (`cpu_loads == 1`) and all 4 requests succeed.
- **API Workload Protection:**
  - Lifespan preload (`load_calls == 1`), multilingual/clinical contract (`Metformin 500 mg prescribed`, `hi`), saturation (`503` + `Retry-After: 1`), and timeout (`504`) while semaphore permit remains held until worker completion.
