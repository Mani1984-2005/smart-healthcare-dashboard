# MediCare Pro — Phase 1.3E Stage 5: MVI Concurrency Report

**Test Conditions (`task-2510`):** Warm `STTService` (`small`, `cuda`, `float16`), `3.97 s` medical audio (`Book a cardiology appointment tomorrow at three p m.`), `ThreadPoolExecutor(max_workers=N)` matching `anyio.to_thread.run_sync(stt.transcribe, audio)` in `mvi/api.py:921`.

---

## Measured Concurrency Results (`1, 2, 5, 10` Simultaneous Requests)

| Concurrency (`N`) | OK / Fail | Wall Time (ms) | Throughput (req/s) | p50 (ms) | p95 (ms) | Max (ms) | VRAM (MiB) | GPU Util (%) | RSS (MiB) |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **1** | 1 / 0 | 256.1 | 3.90 | 255.3 | 255.3 | 255.3 | 948.0 | 63.0 | 696.0 |
| **2** | 2 / 0 | 573.2 | 3.49 | 572.2 | 572.2 | 572.2 | 944.0 | 23.0 | 700.6 |
| **5** | 5 / 0 | 1,146.2 | 4.36 | 900.5 | 1,140.5 | 1,140.5 | 944.0 | 33.0 | 693.8 |
| **10** | 10 / 0 | 2,287.9 | 4.37 | 1,802.0 | 2,277.1 | 2,277.1 | 944.0 | 28.0 | 700.7 |

---

## Key Observations
- **Acceptance Criteria (`p95 < 4.0 s` at `N=5`, VRAM `< 4,096 MiB`, `0` failures):** **PASS** (`1,140.5 ms` p95 at `N=5`, `944.0 MiB` VRAM = 11.5% of 8 GB).
- **Queueing Behavior:** Throughput plateaus at **`~4.37 req/s`** as `N` scales from 5 to 10; latency scales linearly (`~255 ms` per request serialized on the single GPU), with zero VRAM spikes or OOM errors.
- **Unprotected API Surface (`mvi/api.py`):** `/api/v1/voice/transcribe` currently has no bounded inference semaphore or per-request inference timeout; unbounded concurrent bursts above 10–20 callers would queue indefinitely in `anyio` worker threads.
