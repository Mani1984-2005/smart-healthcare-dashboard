# MediCare Pro — Phase 1.3E Stage 5.3A: Startup & Readiness Audit

**Project:** MediCare Pro (`E:\MediCare-Pro\smart-healthcare-dashboard`)  
**Component:** MediCare Voice Intelligence (`medicare-voice-intelligence/mvi/api.py`, `mvi/stt.py`, `mvi/config.py`)  
**Baseline Commit:** `08c54794c84c8ba9194d38fd78e0c164dfc423fe` (`feat/medicare-voice-intelligence-integration`)  
**Verdict:** **CONDITIONAL PASS**

---

## 1. Inspected Behavior

### 1.1 FastAPI Lifespan & Model Preload (`mvi/api.py:688-732`)
- `lifespan` initializes `app.state.config`, `app.state.session_store`, `app.state.stt_init_lock`, `app.state.stt_semaphore` (`asyncio.Semaphore(active_config.stt_max_concurrent)`), `app.state.stt_executor` (`ThreadPoolExecutor(max_workers=active_config.stt_max_concurrent)`), `app.state.shutting_down = False`, `app.state.jwks_verifier`, and `app.state.medicare_client`.
- When `active_config.stt_preload_on_startup` (`MVI_STT_PRELOAD=true`) is set, `lifespan` instantiates `STTService(active_config)` and runs `await asyncio.to_thread(preloaded.load)` before yielding.
- Lightweight NLU/dialogue warmup (`classify_intent`, `extract_entities`, `DialogueManager().process_turn`) runs during startup (`mvi/api.py:718-721`).

### 1.2 GPU / Model Load Failure Behavior (`mvi/stt.py:160-188`)
- `STTService.load()` attempts primary device loading (`cuda` / `float16`).
- On a recoverable GPU error (`_is_recoverable_gpu_error`), it logs a warning and falls back to `cpu` (`int8`) via `_load_fallback()`.
- If both primary and fallback fail (or a non-recoverable error occurs), `STTService.load()` raises `STTError`, which aborts FastAPI `lifespan` startup (fail-fast).

### 1.3 Liveness vs. Readiness (`mvi/api.py:772-795`)
- **Liveness (`GET /health`):** Returns `200 OK` (`HealthResponse(status="ok", service="medicare-voice-intelligence", version=__version__)`) with no external dependency calls.
- **Readiness (`GET /ready`):** Calls `await client.health_check()` against Express `/api/health` and returns `503 Service Unavailable` if `MediCareBackendError` is raised.

## 2. Findings & Gaps

| Severity | Finding | Evidence |
|---|---|---|
| **Medium** | `/ready` does not check `app.state.shutting_down`, so it continues returning `200` during graceful drain. | `mvi/api.py:780-795` |
| **Medium** | `/ready` does not verify `app.state.stt_service` load state (or warn if STT degraded to CPU), `SQLiteStateDB` availability, or `keycloak_jwks_uri` reachability. | `mvi/api.py:780-795` |
| **Low** | `MVI_STT_PRELOAD` defaults to `False` in `mvi/config.py:405`, so omitting it in deployment causes cold-start latency on the first `/transcribe` call. | `mvi/config.py:405` |
| **Low** | `await asyncio.to_thread(preloaded.load)` has no explicit startup timeout guard. | `mvi/api.py:702` |

## 3. Required Remediation Before General Production
1. Update `/ready` to return `503` when `app.state.shutting_down` is `True`, when `stt_preload_on_startup=True` and `app.state.stt_service` is unloaded, or when `SQLiteStateDB` fails a lightweight check.
2. Enforce `MVI_STT_PRELOAD=true` in production deployment manifests.
