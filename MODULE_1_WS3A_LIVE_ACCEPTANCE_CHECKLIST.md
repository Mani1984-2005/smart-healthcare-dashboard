# MediCare Pro — Module 1 WS3A: Live PaddleOCR Acceptance Checklist

**Date:** 2026-12-19  
**Test File:** `backend/tests/prescriptionUploads.live.test.js`  
**Fixture:** `backend/tests/fixtures/synthetic_prescription.png` (synthetic, non-patient only)

## Pre-Execution Prerequisites
- [ ] Approved internal staging `PADDLEOCR_URL` provisioned and reachable.
- [ ] `GET {PADDLEOCR_URL}/health` returns HTTP `200` with `{ "success": true, "status": "running", "engine_initialized": true }`.
- [ ] `PADDLEOCR_API_TOKEN` delivered via out-of-band secret storage (never Git, chat, logs, or reports).
- [ ] Dedicated disposable PostgreSQL database configured via `TEST_DATABASE_URL` (never live `medicare_pro`).
- [ ] Owner authorization obtained for updating `deploy/k8s/00-namespace-config.yaml` and `20-backend.yaml`.

## Four Required Live Tests
- [ ] **Test 1 (line 128):** `service /health reports a running engine`
- [ ] **Test 2 (line 142):** `unauthorized OCR request is rejected with 401`
- [ ] **Test 3 (line 157):** `runImageOcr extracts real text from the synthetic fixture` (`/PARACETAMOL/`, `0 < confidence <= 100`)
- [ ] **Test 4 (line 174):** `full HTTP pipeline with the REAL service persists OCR + audit` (`201`, `status: 'ocr_complete'`, `ocrEngine: 'PaddleOCR'`, `OCR_COMPLETED` audit row; requires disposable `TEST_DATABASE_URL`)

## Execution Command
```powershell
$env:TEST_DATABASE_URL = '<disposable-pg-url>'
$env:PADDLEOCR_URL = '<approved-staging-url>'
$env:PADDLEOCR_API_TOKEN = '<out-of-band-token>'
node --import ./backend/tests/helpers/testEnv.js --test backend/tests/prescriptionUploads.live.test.js
```

## Acceptance Gate
WS3A moves from **`BLOCKED`** → **`PASS`** only when the command above exits `0` with **`4 passed, 0 failed, 0 skipped`**.
