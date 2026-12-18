# MediCare Pro — Phase 1.3E Stage 5: MVI Stability Report

**Test Conditions (`task-2510`):** 25 sequential warm transcriptions of `3.97 s` medical audio on RTX 4060 (`small`, `cuda`, `float16`), followed by an error-recovery probe (`nonexistent_audio_file_12345.wav` → valid audio).

---

## 1. 25-Cycle Repeated Inference Stability
- **Latency:** `p50 = 255.4 ms`, `p95 = 279.6 ms` (consistent, zero drift).
- **VRAM Growth:** `944.0 MiB` → `946.0 MiB` (**`+2.0 MiB`** — well within `< 100 MiB` target; zero GPU memory leak).
- **Process RSS Growth:** `700.7 MiB` → `703.7 MiB` (**`+3.0 MiB`** — zero host RAM leak).

---

## 2. Error & Recovery Behavior (Defect Identified)
- **Observed Behavior:** Passing an invalid file (`FileNotFoundError`) triggered `except Exception as err:` in `mvi/stt.py:181`, which printed:
  `MVI Warning: GPU inference failed ([Errno 2] No such file or directory: ...). Switching to cpu...`
  and permanently switched `self.device_used` from `'cuda'` to `'cpu'` (`ERROR_RECOVERY: {'caught': 'FileNotFoundError', 'recovered_ok': True, 'device_used': 'cpu'}`).
- **Impact:**
  1. Non-CUDA/caller errors (`FileNotFoundError`, `ValueError`, malformed input) permanently downgrade the shared `STTService` singleton from GPU to CPU `int8` for all subsequent requests.
  2. `_load_fallback()` mutates `self.model` and `self.device_used` without a `threading.Lock`, creating a race condition under concurrent `/transcribe` requests.
- **Timeout / Cancellation:** `mvi/api.py:921` (`await anyio.to_thread.run_sync(stt.transcribe, audio)`) has no `asyncio.wait_for` / `anyio.fail_after` timeout wrapper.
