# MediCare Pro — Phase 1.3E Stage 7: Production Index Implementation Readiness Assessment

**Project:** MediCare Pro  
**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Branch / Baseline HEAD:** `feat/medicare-voice-intelligence-integration` (`08c54794c84c8ba9194d38fd78e0c164dfc423fe`)  
**Staged Deletions Preserved:** `70` `backend/.pgdata/*` index deletions  
**Mode:** Assessment & Planning Only (no code, schema, index, Git, or live DB modifications)

---

## 1. Executive Summary

Stage 6 validated that `pg_trgm` GIN indexes cut single-field `ILIKE '%...%'` search latency by **97.0%–98.6%** at `100,000` rows (`~12.15 MB` total index footprint, negligible bulk `INSERT` impact). However, Stage 7 schema and deployment inspection uncovered **three production readiness gates** that must be addressed before rolling out indexes to `medicare_pro`:
1. `backend/src/db/migrate.js:83-87` wraps every SQL file in `BEGIN` / `COMMIT`, which **forbids `CREATE INDEX CONCURRENTLY`**.
2. `medicare_migrator` is `NOSUPERUSER`; `CREATE EXTENSION IF NOT EXISTS pg_trgm` requires admin pre-installation or verified database `CREATE` privilege.
3. `backend/src/controllers/search.controller.js` joins `prescriptions p` **without** filtering `p.hospital_id` (unlike the tenant-scoped Stage 6 benchmark).

**Recommendation:** **NO-GO** for immediate unguarded `migrate.js` execution; **CONDITIONAL GO** for controlled implementation once the deployment sequence, extension privilege, and `n >= 100` benchmark/tenant-scoping plan below are approved.

---

## 2. Production Schema Findings

### 2.1 `ai_analyses` & `extracted_medicines` (`backend/src/db/schema_ai.sql:31-99`)
- **`ai_analyses`:**
  - `patient_name`: `VARCHAR(150)`, nullable. Existing B-tree: `idx_ai_analyses_patient_name (LOWER(patient_name))`.
  - `doctor_name`: `VARCHAR(150)`, nullable. Existing B-tree: `idx_ai_analyses_doctor_name (LOWER(doctor_name))`.
  - `diagnosis`: `VARCHAR(300)`, nullable. **No existing index.**
  - Constraints/Keys: `id UUID PK`, `prescription_id UUID NOT NULL UNIQUE REFERENCES prescriptions(id) ON DELETE CASCADE`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `idx_ai_analyses_created_at (created_at DESC)`, `idx_ai_analyses_risk_level (risk_level)`.
- **`extracted_medicines`:**
  - `generic_name`: `VARCHAR(150) NOT NULL`. Existing B-tree: `idx_extracted_medicines_generic_name (LOWER(generic_name))`.
  - `matched_as`: `VARCHAR(150)`, nullable. **No existing index.**
  - Constraints/Keys: `id UUID PK`, `analysis_id UUID NOT NULL REFERENCES ai_analyses(id) ON DELETE CASCADE`, `idx_extracted_medicines_analysis_id`, `idx_extracted_medicines_medicine_key`.
- **Naming & Migration Conventions:** Existing performance migrations (`migration_perf_indexes.sql`, `migration_prescriptions_perf_indexes.sql`) use `idx_<table>_<column_summary>` with `CREATE INDEX IF NOT EXISTS`.
- **Tenant Isolation Gap Identified (`search.controller.js:41-104`):** `advancedSearch` joins `prescriptions p ON p.id = a.prescription_id`, but `conditions` contains **no** `p.hospital_id = $...` predicate (and `search.routes.js:9` only enforces `authenticate` + `requirePermission(PERMISSIONS.PRESCRIPTION_READ)`).

---

## 3. Five-Index Decision Matrix

| Index Name | Table & Column | Stage 6 Size (100k) | Stage 6 Latency Impact (100k) | Plan Choice | Classification | Rationale |
|---|---|---:|---:|---|---|---|
| `idx_ai_analyses_patient_name_trgm` | `ai_analyses(patient_name gin_trgm_ops)` | 2.50 MB | `32.15 → 0.95 ms` (`-97.0%`) | `Bitmap Index Scan` | **Recommended** | Directly accelerates `patientName` `ILIKE '%...%'` (`2,439 → 34` buffers). |
| `idx_ai_analyses_diagnosis_trgm` | `ai_analyses(diagnosis gin_trgm_ops)` | 2.95 MB | `47.23 → 0.76 ms` (`-98.4%`) | `Bitmap Index Scan` | **Recommended** | `diagnosis` has zero existing indexes; eliminates full-table scan. |
| `idx_extracted_medicines_generic_name_trgm` | `extracted_medicines(generic_name gin_trgm_ops)` | 2.70 MB | `54.61 → 0.83 ms` (`-98.5%`) | `Bitmap Index Scan` | **Recommended** | Accelerates both `medicineName` and nested `EXISTS` in `q`. |
| `idx_extracted_medicines_matched_as_trgm` | `extracted_medicines(matched_as gin_trgm_ops)` | 2.24 MB | `56.92 → 0.78 ms` (`-98.6%`) | `Bitmap Index Scan` | **Recommended** | `matched_as` has zero existing indexes; required for brand-name `medicineName` search. |
| `idx_ai_analyses_doctor_name_trgm` | `ai_analyses(doctor_name gin_trgm_ops)` | 1.77 MB | `16.42 → 1.65 ms` (50k); `2.19 → 2.40 ms` (100k) | GIN at 5k/50k; `created_at` at 100k | **Conditional** | Valuable for rare/selective doctor names or deep pagination; bypassed at 100k when 20 recent matches exist via `idx_ai_analyses_created_at`. |

---

## 4. Combined Search (`q`) Optimization Assessment (Design Only — Not Implemented)

- **Why `q` Still Scanned `created_at` in Stage 6:** `a.patient_name ILIKE $1 OR a.doctor_name ILIKE $1 OR a.diagnosis ILIKE $1 OR EXISTS (... em.generic_name ILIKE $1)` prevents PostgreSQL from combining `ai_analyses` GIN indexes and `extracted_medicines` GIN indexes in one `BitmapOr`.
- **Proposed `UNION` Architecture (when `q` is present):**
  1. Compute matching `analysis_id`s via a CTE of 4 parameterized `UNION` branches (`a.patient_name ILIKE $q`, `a.doctor_name ILIKE $q`, `a.diagnosis ILIKE $q`, and `JOIN extracted_medicines em ON em.analysis_id = a.id WHERE em.generic_name ILIKE $q`), applying all other active filters (`riskLevel`, `dateFrom`, `dateTo`, `patientName`, `doctorName`, `diagnosis`, `medicineName`, and `p.hospital_id = $tenantId` if tenant scoping is enabled).
  2. `UNION` automatically deduplicates `a.id`s before joining back to `ai_analyses a` + `prescriptions p` for `ORDER BY a.created_at DESC, a.id DESC LIMIT $limit OFFSET $offset` and `COUNT(*)::int` (via `COUNT(*) OVER()` or a second query over the deduplicated CTE).
  3. Preserves exact `search.controller.js` JSON shape, `pagination` object, parameterization, and tie-breaking determinism.
- **Comparative Benchmark Design (OR + EXISTS vs. UNION):**
  - Run on `50k` and `100k` disposable PG 18.4 with all 5 GIN indexes present.
  - Verify `assert.deepStrictEqual` on full ordered `analysisId` lists and `pagination.total` across `q` selective, common, short (`3`-char), no-match, and combined `q + riskLevel + dateFrom` filters.
  - Measure `EXPLAIN (ANALYZE, BUFFERS)` + `p50`/`p95`/`p99` (`n >= 100` trials).

---

## 5. Benchmark Reliability Assessment

Stage 6 (`n = 20` trials, warm cache) proved order-of-magnitude gains, **but** had two statistical limitations that a final pre-production validation should close:
1. **`n >= 100` trials per query:** With `n = 20`, `Math.floor(20 * 0.95) == Math.floor(20 * 0.99) == 19`, so `p95` and `p99` collapsed to the same sample. Increasing to `n >= 100` separates `p95` (95th) from `p99` (99th).
2. **Cold-cache vs. warm-cache & repeated inserts:** Measure first-run cold-buffer execution (`shared read` vs `shared hit`) alongside warmed runs, run `>= 5` repeated `500`-row `INSERT` iterations to smooth GIN pending-list (`fastupdate`) variance, and test both `10%` and `50%` tenant distributions.

---

## 6. Deployment & Rollback Strategy

### 6.1 Deployment Strategy
1. **Extension Prerequisite:** Admin (`postgres`) runs `CREATE EXTENSION IF NOT EXISTS pg_trgm;` once on `medicare_pro` (or verifies `medicare_migrator` `CREATE` privilege on `medicare_pro`).
2. **Locking & Transaction Handling:**
   - `migrate.js` executes each file inside `BEGIN ... COMMIT`, which blocks `CREATE INDEX CONCURRENTLY`.
   - **Option A (Zero-downtime, recommended for large live tables):** Add non-transactional support (e.g., `-- no-transaction`) to `migrate.js` or execute `CREATE INDEX CONCURRENTLY IF NOT EXISTS ...` during a maintenance window outside `BEGIN/COMMIT`, then record checksum in `custom_sql_migrations`.
   - **Option B (Low-row-count window):** Current live `medicare_pro` has `15` patients / `9` appointments / minimal `ai_analyses` rows, so standard `CREATE INDEX IF NOT EXISTS` takes `< 50 ms` `SHARE` lock if executed during a brief maintenance window.
3. **Disk Space:** `~12.15 MB` at `100k` `ai_analyses` (`< 1 MB` at `5k` rows); require `>= 100 MB` free disk headroom for WAL + index build.
4. **Post-Deployment Verification:** Run read-only `EXPLAIN (ANALYZE, BUFFERS)` on selective predicates (`patient_name`, `diagnosis`, `generic_name`, `matched_as`), verify `pg_stat_user_indexes.idx_scan > 0` over time, and confirm `pg_indexes` shows all 5 indexes `valid` (`indisvalid = true` in `pg_index`).

### 6.2 Rollback Strategy
```sql
DROP INDEX CONCURRENTLY IF EXISTS idx_ai_analyses_patient_name_trgm;
DROP INDEX CONCURRENTLY IF EXISTS idx_ai_analyses_doctor_name_trgm;
DROP INDEX CONCURRENTLY IF EXISTS idx_ai_analyses_diagnosis_trgm;
DROP INDEX CONCURRENTLY IF EXISTS idx_extracted_medicines_generic_name_trgm;
DROP INDEX CONCURRENTLY IF EXISTS idx_extracted_medicines_matched_as_trgm;
```
Zero schema, row, or application-code rollback is required; existing B-tree `LOWER(...)` indexes remain untouched.

---

## 7. Risks, Unresolved Questions & Final Decision

- **Risks:**
  - `CREATE INDEX CONCURRENTLY` leaves an `INVALID` index if interrupted (must check `indisvalid` and `DROP INDEX CONCURRENTLY` before retrying).
  - Missing `p.hospital_id` filter in `search.controller.js` means `/api/search` currently returns cross-hospital `ai_analyses` unless scoped separately.
- **Unresolved Questions:**
  1. Should `idx_ai_analyses_doctor_name_trgm` be included now (`1.77 MB` at `100k`) or deferred?
  2. Should `search.controller.js` tenant scoping (`p.hospital_id`) and the `UNION` rewrite be approved in the same or a separate change?
- **Final Decision:**
  - **NO-GO** for unguarded `migrate.js` execution as-is.
  - **CONDITIONAL GO** for controlled implementation once `pg_trgm` privilege/pre-install, `CONCURRENTLY` vs. maintenance-window locking, and `search.controller.js` tenant-scoping/UNION scope are explicitly approved.

---

## 8. Safeguard Verification

- `HEAD` unchanged: `08c54794c84c8ba9194d38fd78e0c164dfc423fe`
- Staged deletions preserved: `70` `backend/.pgdata/*` deletions (`0` other staged changes)
- Application files modified: `0`
- Live `medicare_pro` objects modified: `0`
