# MediCare Pro — Module 1 100% Acceptance Execution Plan

**Date:** 2026-12-19  
**Starting Point:** Verified **`85%`** (`8.5 / 10` — `559` unique automated tests: `555` verified PASS including disposable PG 18.4 `appointments.test.js`, `0` failed, `4` PaddleOCR live skips; `lint` clean; `build` PASS).

## Dependencies Between Workstreams
- **WS1 (`BLK-1`)** is fully independent — execute whenever an external drive/share is attached.
- **WS2 (`BLK-2`)** and **WS3A (`BLK-3`)** are independent of each other, except both touch `deploy/k8s/00-namespace-config.yaml` (sequence or combine in one reviewed K8s commit).
- **WS3A Test #4** requires disposable PostgreSQL (`TEST_DATABASE_URL`) — spin up temporary PG 18.4 on `127.0.0.1:55433` exactly as verified in WS3B.
- **Git delivery (`BLK-4`)** can run immediately for current verified work, and again after closing BLK-1/2/3.

## Ordered Execution Steps to 100%

| Step | Action | Score After | Gate |
|---:|---|---:|---|
| 1 | Close **BLK-1 (WS1):** Copy L7 `#10–#11` to approved independent storage; verify SHA-256 + `git bundle verify`; update `MODULE_1_WS1_EXTERNAL_ARCHIVE_ACCEPTANCE_REPORT.md` to `PASS`. | **`90%`** (`9.0 / 10`) | Both hashes match & bundle valid |
| 2 | Close **BLK-2 (WS2):** Update approved K8s staging config; run live OIDC discovery, JWKS, RS256 valid/expired/wrong-aud/invalid-sig, RBAC, revocation, tenant/patient isolation, and browser PKCE checks; update `MODULE_1_KEYCLOAK_STAGING_ACCEPTANCE_REPORT.md` to `PASS`. | **`90%`** *(Criterion `#8` waits on WS3A too)* | All live Keycloak checks pass |
| 3 | Close **BLK-3 (WS3A):** Update approved K8s OCR config; spin up disposable PG 18.4 (`TEST_DATABASE_URL`); run `prescriptionUploads.live.test.js` against authorized service; update `MODULE_1_PADDLEOCR_STAGING_ACCEPTANCE_REPORT.md` to `PASS`. | **`100%`** (`10.0 / 10`) | **`4 passed, 0 failed, 0 skipped`** |
| 4 | Final regression (`backend`, `frontend`, `lint`, `build`, `MVI pytest`), commit docs + approved K8s changes separately, push to `origin` (no force-push), and formally authorize **Module 2**. | **`100%` Closed** | `0` failed, `0` skipped, remote synced |
