# MediCare Pro — Module 1 C12: Four-Test Live Acceptance Map

**Date:** 2026-12-19  
**Test File:** `backend/tests/prescriptionUploads.live.test.js`  
**Fixture:** `backend/tests/fixtures/synthetic_prescription.png` (synthetic, non-patient)

| # | Test (Line) | Exact Prerequisites | Required Service Behavior | Required DB State | Success Condition | Failure Condition | Evidence for PASS |
|---:|---|---|---|---|---|---|---|
| **1** | `service /health reports a running engine` (L128) | Reachable `PADDLEOCR_URL` | `GET /health` responds `200` within `5s` | None | `json.success === true`, `json.status === 'running'`, `json.engine_initialized === true` | Connection refused, timeout, non-200, or uninitialized engine | Sanitized `node --test` output: `pass` |
| **2** | `unauthorized OCR request is rejected with 401` (L142) | Reachable `PADDLEOCR_URL` | `POST /ocr` checks `X-API-Key` | None | HTTP **`401`** when token missing/invalid | HTTP `200`/`500` or bypassed auth | Sanitized `node --test` output: `pass` |
| **3** | `runImageOcr extracts real text from the synthetic fixture` (L157) | Reachable `PADDLEOCR_URL` + valid `PADDLEOCR_API_TOKEN` | `POST /ocr` runs real PaddleOCR on `synthetic_prescription.png` | None | `result.engine === 'PaddleOCR'`, `text` matches `/PARACETAMOL/`, `0 < confidence <= 100`, `durationMs >= 0` | Invalid JSON, missing token error, wrong text, or bad confidence range | Sanitized `node --test` output: `pass` |
| **4** | `full HTTP pipeline with the REAL service persists OCR + audit` (L174) | Reachable `PADDLEOCR_URL` + valid token + **disposable `TEST_DATABASE_URL`** (never `medicare_pro`) | Express route stores file privately, calls live PaddleOCR, commits upload + `OCR_COMPLETED` audit | Migrated schema w/ `prescription_uploads` & `prescription_upload_audit` | HTTP `201`, `status === 'ocr_complete'`, `ocrEngine === 'PaddleOCR'`, `rawOcrText` matches `/PARACETAMOL/`, `OCR_COMPLETED` audit row persisted & cleaned up | DB missing/rejected, OCR failure, missing audit row, or wrong status | Exit `0` with **`4 passed, 0 failed, 0 skipped`** |
