# MediCare Pro — Module 1 C12: Recommended Local Staging Architecture

**Date:** 2026-12-19  
**Recommended Option:** Dedicated local Python `3.11.9` FastAPI + PaddleOCR (CPU) staging service bound strictly to **`127.0.0.1:8001`**, running in its own isolated virtual environment (zero conflict with Express, PostgreSQL, or MVI's RTX 4060 VRAM).

## 1. Exact HTTP Contract (Derived from `ocr.service.js` & `prescriptionUploads.live.test.js`)
- **`GET /health`** (unauthenticated loopback health check):
  - Returns HTTP `200`: `{ "success": true, "status": "running", "engine_initialized": true }`
- **`POST /ocr`** (requires header `X-API-Key: <PADDLEOCR_API_TOKEN>`):
  - Uses constant-time token comparison (`hmac.compare_digest`); missing/invalid key returns HTTP **`401`**.
  - Accepts `multipart/form-data` field `file` (`image/jpeg`, `image/png`, `image/webp`).
  - Validates magic bytes/content type, enforces upload size cap (`<= 15 MB`), processes in memory or ephemeral temp file (cleaned in `finally`), never logs raw text or PHI.
  - Returns HTTP `200`: `{ "success": true, "text": "<string>", "confidence": <0..100>, "line_count": <int> }`.

## 2. Security Boundaries
- Bound strictly to `127.0.0.1:8001` (never `0.0.0.0`).
- Separate Python venv (no global package pollution, no Express dependency changes).
- Token generated locally via CSPRNG and injected via ephemeral shell env var during tests (never committed to Git or reports).
- Optional GPU upgrade later once CUDA/VRAM budget alongside MVI faster-whisper is verified.

## 3. Estimated Requirements & Deployment Steps (Pending Owner Authorization)
- **Disk:** ~1.5–2.5 GB (isolated venv + `paddlepaddle` CPU + `paddleocr` + English models).
- **RAM:** ~1–2.5 GB during inference (well within `23.71 GB`).
- **Steps once approved:**
  1. Owner approves isolated service directory, package installs, and English model downloads.
  2. Create venv, install pinned `fastapi`, `uvicorn`, `python-multipart`, `pillow`, `paddlepaddle`, `paddleocr`.
  3. Implement minimal `GET /health` + `POST /ocr` FastAPI app enforcing `X-API-Key` + content-type checks.
  4. Start bound to `127.0.0.1:8001` with ephemeral `PADDLEOCR_API_TOKEN`.
  5. Spin up disposable PostgreSQL 18.4 (`TEST_DATABASE_URL` on `127.0.0.1:55433`) and run `prescriptionUploads.live.test.js`.
  6. Stop disposable PG and clean up temp dir; record sanitized `4/4` PASS evidence.
- **Remaining owner approvals:** (a) authorize creating the PaddleOCR service code & installing Python packages/models, (b) authorize running live tests with ephemeral local token, (c) separately approve K8s manifest updates for production/cluster rollout.
