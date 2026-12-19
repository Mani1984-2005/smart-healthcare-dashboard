# MediCare Pro — Module 1 WS3A: Remaining Blockers

**Date:** 2026-12-19  
**WS3A Status:** **`BLOCKED`**  
**Module 1 Score Impact:** Contributes to `#7` (`+0.5`) and `#8` (shared `+0.5` with WS2). Current score: **`85%` (`8.5 / 10`)**.

| ID | Blocker | Current Evidence | Owner Required | Resolution |
|---|---|---|---|---|
| **OCR-1** | No authorized PaddleOCR service deployed | `127.0.0.1:8001` closed; zero PaddleOCR server/Dockerfile files in repo; Docker daemon stopped. | OCR / Infra Owner | Designate canonical service owner and deploy staging HTTP endpoint implementing `/health` + `/ocr`. |
| **OCR-2** | `PADDLEOCR_API_TOKEN` empty | `.env` value is `EMPTY`; client rejects missing token prior to fetch. | OCR / Security Owner | Deliver token via approved secret manager (never Git/chat/reports). |
| **OCR-3** | Disposable `TEST_DATABASE_URL` required for Test #4 | Default test run has `TEST_DATABASE_URL` unset (1 of 4 live skips). | Execution step (already proven capable via PG 18.4 cluster) | Provide disposable PG 18.4 URL during the live acceptance run (never `medicare_pro`). |
| **OCR-4** | K8s manifest config pending approval | `deploy/k8s/00-namespace-config.yaml` defines only `OCR_LANG: "eng"`. | Owner / Ops | Authorize adding `OCR_ENGINE`, `OCR_FALLBACK_TO_TESSERACT`, `PADDLEOCR_URL`, and `PADDLEOCR_API_TOKEN` Secret ref. |
