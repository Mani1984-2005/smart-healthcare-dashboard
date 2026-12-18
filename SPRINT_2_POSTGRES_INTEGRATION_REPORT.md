# SPRINT 2 — Real PostgreSQL Integration Testing Report (Workstream B)

**Disposable Target:** `E:\pg_s2_b_verify` (`127.0.0.1:5433`, `medicare_pro_s2_test`)  
**Production Target:** `medicare_pro` (never referenced or touched)  
**Verdict:** **PASS (Appointments Real-PG Integration Resolved 14/14; Live Uploads DB Connected, Blocked Only on PaddleOCR Service)**

---

## 1. Executed Test Results (`TEST_DATABASE_URL` Configured)
- **`backend/tests/appointments.test.js`:** **`14 passed, 0 failed, 0 skipped`** (`APPT_PG_EXIT=0`):
  - Resolved the `TEST_DATABASE_URL` skip at `appointments.test.js:648`.
  - Applied all `7` SQL schema files via `runMigrations` on disposable PG `18.4` (`schema.sql` through `schema_appointments.sql`).
  - Verified unique idempotency, concurrent replay, slot conflict, and `cancellation_reason` persistence against real PostgreSQL.
- **`backend/tests/prescriptionUploads.live.test.js`:** **`0 passed, 0 failed, 4 skipped`** (`UPLOADS_LIVE_EXIT=0`):
  - Connected to external disposable PostgreSQL (`Database backend selected: PostgreSQL (external, via DATABASE_URL)`).
  - All 4 tests skipped because the external `PaddleOCR` service (`127.0.0.1:8001`) is not running locally.
- **Cleanup:** Disposable cluster stopped and removed (`S2_PG_CLEAN=True`).
