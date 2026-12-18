# MediCare Pro — Phase 1.3E MVI Reliability & Concurrency Report

**Environment:** Python `3.11.9` on 13th Gen Intel Core i7-13650HX (23.7 GB RAM).  
**Scope Note:** `STTService` (`faster_whisper`) and `mvi/api.py` HTTP route profiling could not run in this environment because `faster_whisper` is not installed in system Python 3.11. Results below cover `DialogueManager`, `intent_engine`, and SQLite WAL `SQLiteStateDB` concurrency.

---

## 1. Measured Concurrency & Memory (`25` Concurrent Sessions)
- **Startup + Lifespan-Equivalent Warmup:** `82.05 ms`
- **25 Concurrent 2-Turn Booking Sessions + SQLite WAL `BEGIN IMMEDIATE` Persist:**
  - Total wall time: `7139.23 ms`
  - Per-session latency: `p50 = 11.080 ms`, `p95 = 17.739 ms`
  - Traced peak memory (`tracemalloc`): `75,004.9 KiB` (`~73.2 MiB`)
- **Behavior Under Contention:** `db.lock` (`threading.Lock`) + SQLite `BEGIN IMMEDIATE` serialized all 25 concurrent writers cleanly with zero lock errors or lost state.

---

## 2. Assessment
- NLU + `DialogueManager` + SQLite WAL persistence is fast and reliable per turn (`11.08 ms` p50), though SQLite single-writer serialization becomes the throughput ceiling under heavy concurrent session writes.
- Full end-to-end MVI `/transcribe` + `/converse` latency profiling remains **conditional** on running in an environment with `faster_whisper` installed.
