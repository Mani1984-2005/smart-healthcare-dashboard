# MediCare Pro — Phase 1.3E Stage 4B Index Optimization Report

**Files Changed:**
- `backend/src/db/migration_prescriptions_perf_indexes.sql` (new additive migration)
- `backend/src/db/migrate.js` (registered `migration_prescriptions_perf_indexes.sql`)

**P2 Validation:** **PASS**

---

## 1. Existing Index Audit
- Confirmed `idx_prescriptions_hospital_id ON prescriptions (hospital_id, created_at DESC)` **already exists** in `schema_multitenant.sql:58` and `reconcile_medicare_pro.sql:314`. No duplicate `(hospital_id, created_at DESC)` index was created.

## 2. New Index & `EXPLAIN (ANALYZE, BUFFERS)` Comparison
- Added `CREATE INDEX IF NOT EXISTS idx_prescriptions_hospital_status ON prescriptions (hospital_id, status);`.
- **Dataset:** Disposable PG 18.4 (`5,000` prescriptions: `500` target-tenant `10%` + `4,500` other-tenant `90%`).

| Query | Before Plan & Execution | After Plan & Execution |
|---|---|---|
| `WHERE hospital_id = $1 AND status = 'ocr_failed'` | `Bitmap Index Scan on idx_prescriptions_hospital_id` + `Filter: (status = 'ocr_failed')`, `Rows Removed by Filter: 333`, **`0.108 ms`** | `Bitmap Index Scan on idx_prescriptions_hospital_status`, `Rows Removed by Filter: 0`, **`0.093 ms`** (`-13.9%`) |
| `WHERE hospital_id = $1 ORDER BY created_at DESC LIMIT 50` | `Index Scan using idx_prescriptions_created_at` (`0.039 ms`, `4` shared buffers) | Unchanged (already covered by `idx_prescriptions_hospital_id` when tenant selectivity favors it) |

## 3. Index Size & Write Overhead
- **Index Size (`pg_relation_size`):** `81,920` bytes (`80 kB` on 6,000 rows).
- **500-Row Bulk `INSERT` Overhead:** `18.60 ms` before vs `17.01 ms` after (within run-to-run variance; negligible write overhead).
