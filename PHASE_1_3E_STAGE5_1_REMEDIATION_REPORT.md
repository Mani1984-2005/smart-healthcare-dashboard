# MediCare Pro — Phase 1.3E Stage 5.1 MVI Reliability Remediation Report

**Branch:** `feat/medicare-voice-intelligence-integration`  
**HEAD:** `08c54794c84c8ba9194d38fd78e0c164dfc423fe`  
**Final Decision:** **GO**

---

## 1. Files Changed
- `medicare-voice-intelligence/mvi/stt.py`:
  - Added `InvalidAudioError(STTError)` and `_validate_audio_input()` (rejects missing files, unsupported extensions, empty files/arrays, wrong dimensions, and `NaN`/`Inf` arrays).
  - Added `_is_recoverable_gpu_error(exc)` so only genuine CUDA/cuBLAS/cuDNN/CTranslate2 runtime errors can initiate GPU→CPU fallback; caller/input errors never downgrade CUDA.
  - Added `self._lifecycle_lock = threading.RLock()` around `load()` and `_load_fallback(cause, failed_model=...)` with double-checked locking so concurrent requests cannot race or reload fallback multiple times, while keeping `_run_transcribe()` lock-free for concurrent CTranslate2 inference.
  - Replaced `print(...)` fallback warnings with PHI-free `logger.warning(...)`.
- `medicare-voice-intelligence/mvi/config.py`:
  - Added `stt_preload_on_startup: bool = False` (`MVI_STT_PRELOAD`), `stt_max_concurrent: int = 4` (`MVI_STT_MAX_CONCURRENT >= 1`), and `stt_timeout_seconds: float = 30.0` (`MVI_STT_TIMEOUT_SECONDS > 0`).
- `medicare-voice-intelligence/mvi/api.py`:
  - Added `ThreadPoolExecutor(max_workers=stt_max_concurrent)`, `asyncio.Semaphore(stt_max_concurrent)`, `stt_init_lock`, `shutting_down` flag, and optional `stt_preload_on_startup` in `lifespan`, plus graceful `stt_executor.shutdown(wait=True, cancel_futures=True)`.
  - Updated `/api/v1/voice/transcribe` to fail fast with HTTP `503` (`Retry-After: 1`) when saturated, return HTTP `504` on timeout while holding the semaphore permit until the underlying worker thread finishes (`fut.add_done_callback(...)`), and map `InvalidAudioError` → `400` and `STTError` → `503`.
- `medicare-voice-intelligence/tests/test_stt_reliability.py`: Added targeted regression tests for invalid audio, concurrent GPU fallback, lifespan preload, saturation (`503`), timeout (`504`), and multilingual/clinical contracts.

---

## 2. Thread-Safety & Timeout Limitations
- **CTranslate2 Inference:** `WhisperModel.transcribe` runs outside `_lifecycle_lock` on `stt_executor` (`max_workers = stt_max_concurrent`).
- **Thread Cancellation Limitation:** `asyncio.wait_for(asyncio.shield(fut), ...)` returns HTTP `504` to the caller on timeout without force-killing native C++ CTranslate2 execution; holding the `stt_semaphore` permit until `fut` completes prevents unbounded background GPU pileups. Hard process-level cancellation would require a separate worker process pool (not warranted given `~0.25 s` warm GPU inference).
