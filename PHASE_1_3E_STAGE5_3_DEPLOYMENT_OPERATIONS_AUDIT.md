# MediCare Pro — Phase 1.3E Stage 5.3F: Deployment & Operations Audit

**Project:** MediCare Pro (`E:\MediCare-Pro\smart-healthcare-dashboard`)  
**Component:** MediCare Voice Intelligence (`medicare-voice-intelligence/`, `docker-compose.yml`)  
**Baseline Commit:** `08c54794c84c8ba9194d38fd78e0c164dfc423fe` (`feat/medicare-voice-intelligence-integration`)  
**Verdict:** **FAIL (Production Deployment Blocker)**

---

## 1. Inspected Deployment Artifacts

- **`docker-compose.yml`:** Defines `postgres`, `migrate`, `backend`, and `frontend`. **No MVI service is defined.**
- **`medicare-voice-intelligence/`:** Contains **no `Dockerfile`**.
- **Runtime entry point (`mvi/api.py:1079-1088`):** `run_api()` invokes `uvicorn.run(create_app(active_config), host=active_config.api_host, port=active_config.api_port)` with default `127.0.0.1:8000` and implicit single-worker default.

## 2. Findings & Production Blockers

| Severity | Finding | Impact |
|---|---|---|
| **Blocker** | **No `Dockerfile` for MVI and no `mvi` service in `docker-compose.yml`.** | MVI cannot be built, orchestrated, or deployed alongside `backend` and `frontend` via Docker Compose. |
| **Blocker** | **No explicit `--workers 1` / GPU reservation / resource limits in deployment manifests.** | Without an enforced `workers = 1` + NVIDIA GPU reservation (`deploy.resources.reservations.devices`), accidental multi-worker scaling on a single GPU will exhaust VRAM (Stage 5.2D). |
| **High** | **No container `healthcheck`, `restart: unless-stopped`, or `stop_grace_period` configured for MVI.** | Orchestrator cannot detect readiness failures or grant grace time for `stt_executor.shutdown(wait=True)`. |
| **Medium** | **No `/metrics` endpoint or structured alerting thresholds** for `503` saturation rate, `504` timeout count, GPU fallback-to-CPU events, or p95 transcription latency. | Operators lack automated alerts if MVI silently degrades to CPU or saturates. |

## 3. Required Remediation
1. Add `medicare-voice-intelligence/Dockerfile` (CUDA-enabled base, non-root user, explicit `uvicorn ... --workers 1`).
2. Add the `mvi` service to `docker-compose.yml` with `restart: unless-stopped`, `healthcheck` on `/ready`, `stop_grace_period`, `MVI_STT_PRELOAD=true`, `MVI_STT_MAX_CONCURRENT=4`, `MVI_STT_TIMEOUT_SECONDS=30`, and NVIDIA GPU reservation.
3. Expose Prometheus/JSON operational metrics (saturation `503`s, timeouts `504`s, active STT device `cuda`/`cpu`).
