# MediCare Pro — Module 1 C12: Local PaddleOCR Implementation Report

**Date:** 2026-12-19  
**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Branch:** `feat/medicare-voice-intelligence-integration`  
**HEAD:** `0ce4380a6a7d0658cfccfa53306d497262c5219b` (no commits or pushes performed)  
**C12 Status:** **`BLOCKED`** *(Stopped safely at Stage 1 — `pip` TLS certificate verification failure prevents installing `paddlepaddle` / `paddleocr` / `fastapi` / `uvicorn` without bypassing TLS verification.)*  
**Strict 12-Criterion Score:** **Unchanged at `75%` (`9 / 12` — `9 PASS`, `3 BLOCKED`, `0 FAIL`)**.

---

## 1. Completed Work
- **Isolated venv created:** `E:\MediCare-Pro\smart-healthcare-dashboard\paddleocr-service\.venv` (Python `3.11.9`; already ignored by `.gitignore` `**/.venv/`).
- **Stage 2 — FastAPI service implemented (ready to run):**
  - [paddleocr-service/app.py](file:///E:/MediCare-Pro/smart-healthcare-dashboard/paddleocr-service/app.py): binds exclusively to `127.0.0.1:8001` (`workers=1`, CPU mode), implements `GET /health` (`{ success, status, engine_initialized }`) and `POST /ocr` (`X-API-Key` verified with `hmac.compare_digest`, fails closed with `503` if unset or `401` if missing/invalid, magic-byte + MIME + `15 MB` cap, bounded inference lock, PHI-safe logging, supports both PaddleOCR v2 and v3 APIs).
  - [paddleocr-service/README.md](file:///E:/MediCare-Pro/smart-healthcare-dashboard/paddleocr-service/README.md): startup and security documentation.
- **No changes made to:** Express source, `.env`, `AUTH_ENABLED`, production secrets, K8s manifests, live `medicare_pro`, MVI venv, or Git history.

## 2. Exact Blocker Encountered (Stage 1)
`.\.venv\Scripts\python.exe -m pip install fastapi uvicorn python-multipart pillow numpy paddlepaddle paddleocr` exited with code **`1`**:
```text
SSLError(SSLCertVerificationError(1, '[SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed: unable to get local issuer certificate (_ssl.c:1006)'))
ERROR: Could not find a version that satisfies the requirement fastapi (from versions: none)
```
- Checked existing local venvs (`medicare-voice-intelligence\.venv` and `E:\MediCare-Voice-Intelligence\.venv`): neither has `paddle` or `paddleocr` installed.
- Per security rules, TLS certificate verification was **NOT** bypassed (`--trusted-host` / SSL disabling was **NOT** used).

## 3. Safe Remediation Options to Unblock C12
1. **Configure trusted CA bundle (recommended):** Export the corporate/local root CA PEM and set `SSL_CERT_FILE` / `PIP_CERT` to that trusted CA file, then re-run `pip install` in `paddleocr-service\.venv`.
2. **Offline wheelhouse:** Download pinned wheels for `fastapi`, `uvicorn`, `python-multipart`, `pillow`, `numpy`, `paddlepaddle`, and `paddleocr` (plus English OCR model files) on an approved host, verify integrity, and install locally with `pip install --no-index --find-links=<wheelhouse>`.
3. Once installed, start `app.py` bound to `127.0.0.1:8001` with an ephemeral CSPRNG `PADDLEOCR_API_TOKEN`, spin up disposable PostgreSQL 18.4 (`TEST_DATABASE_URL` on `127.0.0.1:55433`), and execute `backend/tests/prescriptionUploads.live.test.js` until **`4 passed, 0 failed, 0 skipped`**.
