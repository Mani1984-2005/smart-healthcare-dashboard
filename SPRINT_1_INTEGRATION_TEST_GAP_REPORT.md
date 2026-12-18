# SPRINT 1 — Integration Test Coverage Gap Report (Task 5)

**Suite:** `npm --prefix backend test` (`242` tests, `237` passed, `0` failed, **`5` skipped**)  
**Verdict:** **PASS (All 5 skips are explicit environment-gated integration tests; 0 GCS skips exist)**

---

## 1. Exact Inventory of the 5 Skipped Backend Tests

| # | Test File & Line | Skip Reason | Local Execution Requirement (No Paid Services) |
| :-: | :--- | :--- | :--- |
| **1** | `backend/tests/appointments.test.js:648` | `TEST_DATABASE_URL not configured` | Create disposable PG DB (e.g., `medicare_pro_test`) and set `TEST_DATABASE_URL=postgresql://<user>:<pw>@127.0.0.1:5432/medicare_pro_test`. |
| **2–4** | `backend/tests/prescriptionUploads.live.test.js:130, 144, 159` | `PaddleOCR service not reachable` | Start local Python PaddleOCR microservice on `127.0.0.1:8001` (`PADDLEOCR_URL`). |
| **5** | `backend/tests/prescriptionUploads.live.test.js:176` | `TEST_DATABASE_URL not configured` | Set `TEST_DATABASE_URL` pointing to disposable PG DB (never `medicare_pro`). |

*(Note: No Google Cloud Storage tests exist or are skipped in `backend/tests/`. Ghostscript PDF tests in `prescriptionOcrPhase1.test.js` passed using installed `gswin64c`.)*

## 2. Isolated Integration-Test Execution Plan
1. Provision disposable `medicare_pro_test` database on `127.0.0.1:5432` (never `medicare_pro` — guarded by `backend/tests/helpers/testEnv.js`).
2. Start local PaddleOCR worker on `127.0.0.1:8001`.
3. Run `TEST_DATABASE_URL=... npm --prefix backend test` to exercise all `242 / 242` tests (`0` skips), then drop `medicare_pro_test`.
