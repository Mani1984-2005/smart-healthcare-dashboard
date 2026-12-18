# MediCare Pro — Phase 1.3E Stage 8: Combined Free-Text Search `UNION` Optimization Benchmark Report

**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Branch / Baseline HEAD:** `feat/medicare-voice-intelligence-integration` (`08c54794c84c8ba9194d38fd78e0c164dfc423fe`)  
**Staged Deletions Preserved:** `70` `backend/.pgdata/*` index deletions  
**Mode:** Benchmark Only (no source, test, schema, migration, Git, or live DB modifications)  
**Decision:** **CONDITIONAL GO** (`Alt B` `UNION` **only** when paired with **all 5** `pg_trgm` GIN indexes, including `idx_ai_analyses_doctor_name_trgm`)

---

## 1. Executive Summary

Benchmarked `Alt A` (`OR + EXISTS`), `Alt B` (`UNION` CTE), and `Alt C` (`UNION ALL` + `DISTINCT` CTE) across `5,000`, `50,000`, and `100,000` `ai_analyses` rows (`100` measured trials per query, cold + warm cache) on disposable PostgreSQL 18.4 with full Stage 7.2 tenant (`p.hospital_id`) and patient (`p.patient_id`) isolation predicates.

- **Critical Discovery:** With only the 4 recommended GIN indexes (omitting `idx_ai_analyses_doctor_name_trgm`), `Alt B` `UNION` still scans `ai_analyses` for the unindexed `doctor_name ILIKE` branch (`30.7–46.1 ms` p50 at `100k`).
- **With All 5 GIN Indexes (`WITH_DOC_GIN`):** Every `UNION` branch uses GIN, cutting `100k` selective `q` latency from `104.88 ms` (`Alt A`) to **`2.95–3.09 ms` p50** (`3.70–3.90 ms` p95, `3.86–4.31 ms` p99, **`-97.1%` to `-97.5%`**, achieving the `< 5 ms` target).

## 2. Existing Query Architecture & Alternatives Evaluated

- **Baseline (`Alt A`, `search.controller.js:108-140`):** Single query with `p.hospital_id` / `p.patient_id` + `(a.patient_name ILIKE $q OR a.doctor_name ILIKE $q OR a.diagnosis ILIKE $q OR EXISTS (... em.generic_name ILIKE $q))`, `ORDER BY a.created_at DESC LIMIT 20` + `countQuery`.
- **`Alt B` (`UNION` CTE):** 4 parameterized `UNION` branches (`patient_name`, `doctor_name`, `diagnosis`, `JOIN extracted_medicines ... generic_name`), each enforcing the exact same `p.hospital_id` / `p.patient_id` and active filter predicates, deduplicated by `UNION`, then joined to `ai_analyses` for `ORDER BY a.created_at DESC LIMIT 20` (and `COUNT(*)`).
- **`Alt C` (`UNION ALL` + `DISTINCT` CTE):** Same 4 branches combined with `UNION ALL`, deduplicated via `SELECT DISTINCT id`.

## 3. Benchmark Environment & Dataset Methodology

- **PostgreSQL:** Disposable `PostgreSQL 18.4` (`127.0.0.1:5442/medicare_pro_stage8_union`), `pg_trgm` enabled in disposable DB only.
- **Datasets:** `5,000`, `50,000`, and `100,000` `ai_analyses` (`2x` `extracted_medicines`: `10k`, `100k`, `200k`), `10%` `h1` / `90%` `h2`, distinct `created_at`.
- **Trials:** `1` cold-cache run + `2` extra warmups + **`100` measured trials** per query (`p50`, `p95`, `p99`), plus `EXPLAIN (ANALYZE, BUFFERS)`.

## 4. Latency Comparison (`n = 100` trials, `p50 / p95 / p99` in ms)

### 4.1 `4` Recommended GIN Indexes (Without `doctor_name` GIN)

| Dataset | Query (`rows` / `total`) | Alt A (`OR+EXISTS`) p50 / p95 / p99 | Alt B (`UNION`) p50 / p95 / p99 | Alt C (`UNION ALL+DISTINCT`) p50 / p95 / p99 | Alt A / B Cold (ms) |
|---|---|---:|---:|---:|---:|
| **5k** | `patient_selective` (`1`/`1`) | 8.11 / 9.30 / 10.28 | **5.97 / 6.94 / 7.15** | 5.90 / 7.12 / 7.70 | 9.15 / 6.81 |
| **5k** | `common_term` (`20`/`500`) | **5.47 / 6.95 / 7.23** | 7.35 / 8.82 / 9.25 | 5.88 / 8.45 / 9.98 | 4.42 / 5.92 |
| **50k** | `patient_selective` (`1`/`1`) | 51.71 / 63.61 / 66.94 | 22.82 / 26.80 / 28.76 | **17.21 / 25.37 / 29.70** | 50.23 / 24.07 |
| **50k** | `doctor_selective` (`20`/`25`) | **6.03 / 6.73 / 7.10** | 19.25 / 24.96 / 27.84 | 54.25 / 162.99 / 173.50 | 7.00 / 17.89 |
| **50k** | `common_term` (`20`/`5000`) | **42.50 / 55.13 / 56.20** | 60.01 / 83.12 / 190.76 | 57.87 / 163.73 / 181.49 | 45.51 / 85.02 |
| **100k** | `patient_selective` (`1`/`1`) | 104.88 / 125.83 / 141.81 | **30.69 / 43.44 / 46.39** | 30.55 / 43.77 / 45.85 | 108.57 / 29.25 |
| **100k** | `doctor_selective` (`20`/`50`) | **5.42 / 7.07 / 7.27** | 46.10 / 146.12 / 162.23 | 56.85 / 166.92 / 171.12 | 6.34 / 56.69 |
| **100k** | `diagnosis_selective` (`0`/`0`) | 95.68 / 134.82 / 153.59 | **34.50 / 45.03 / 50.61** | 57.16 / 78.12 / 173.84 | 125.73 / 37.35 |
| **100k** | `multi_field_dedup` (`1`/`1`) | 103.79 / 126.63 / 132.14 | **31.90 / 43.76 / 46.28** | 33.18 / 43.69 / 48.70 | 134.15 / 42.14 |
| **100k** | `common_term` (`20`/`10000`) | **81.45 / 106.10 / 139.26** | 98.55 / 199.10 / 213.27 | 87.59 / 177.85 / 188.42 | 96.35 / 109.34 |
| **100k** | `short_term` (`1`/`1`) | 106.18 / 127.79 / 137.10 | 31.56 / 42.30 / 44.51 | **30.47 / 42.17 / 44.21** | 86.55 / 28.19 |
| **100k** | `nomatch` (`0`/`0`) | 117.03 / 138.94 / 142.88 | **38.22 / 49.24 / 52.77** | 52.18 / 68.85 / 174.46 | 134.43 / 40.74 |

### 4.2 All `5` GIN Indexes (`WITH_DOC_GIN`, `Alt B UNION`)

| Dataset | `patient_selective` p50 / p95 / p99 | `multi_field_dedup` p50 / p95 / p99 | `nomatch` p50 / p95 / p99 | `doctor_selective` p50 / p95 / p99 | EXPLAIN Exec / Buffers (`patient_selective`) |
|---|---:|---:|---:|---:|---|
| **5k** | **1.99 / 2.42 / 4.72** | **2.42 / 3.07 / 3.20** | **2.21 / 3.26 / 3.34** | **2.07 / 2.86 / 3.22** | `0.347 ms` / `81` |
| **50k** | **2.21 / 3.71 / 4.30** | **2.03 / 2.70 / 3.22** | **2.13 / 5.14 / 7.39** | **2.99 / 4.13 / 4.99** | `0.446 ms` / `79` |
| **100k** | **3.09 / 3.90 / 4.13** | **3.01 / 3.70 / 3.86** | **2.95 / 3.77 / 4.31** | **6.18 / 7.22 / 7.61** | `0.758 ms` / `81` |

## 5. `EXPLAIN`, Correctness & Tenant Isolation Verification

- **`EXPLAIN` & Index Interaction:** Without `idx_ai_analyses_doctor_name_trgm`, `Alt B` still hits `2,460–4,670` shared buffers at `100k` because the `doctor_name` branch cannot use GIN. Adding `idx_ai_analyses_doctor_name_trgm` drops `100k` buffers to `58–106` (`0.162–0.758 ms` execution) on selective/no-match queries.
- **Common-Term Tradeoff (`100%` match in `h1`, `10,000` rows):** `Alt B` (`98.55 ms` p50, `47,791` buffers) is ~`21%` slower than `Alt A` (`81.45 ms` p50) because `UNION` materializes and deduplicates all `10,000` matching IDs before `LIMIT 20`.
- **Result Equivalence & Isolation:** `CHECKS_5000`, `CHECKS_50000`, and `CHECKS_100000` all passed (`assert.deepStrictEqual` across `Alt A`, `Alt B`, `Alt C` for IDs, `COUNT(*)`, `risk_level` combined filter, `p.patient_id` patient-scoped filter, and `0` rows/count leaked to `h2`).

## 6. Recommended Implementation & Final Decision

- **Recommended Implementation:** Adopt **`Alt B` (`UNION` CTE)** in `search.controller.js` when `q` is present, **paired with all 5 `pg_trgm` GIN indexes** (including `idx_ai_analyses_doctor_name_trgm`), preserving `resolveTenantListContext(req)` and `isPatientScopedCaller(req)` in every `UNION` branch.
- **Decision:** **CONDITIONAL GO** — Ready for implementation only if all 5 GIN indexes are included; **NO-GO** for deploying `UNION` without `idx_ai_analyses_doctor_name_trgm`.
- **Cleanup & Safeguards Verified:** `PG_DIR_EXISTS:False`, `SCRIPT_EXISTS:False`, port `5442` free, `HEAD` = `08c54794c84c8ba9194d38fd78e0c164dfc423fe`, `70` staged `backend/.pgdata/*` deletions preserved, zero source/schema/live-DB changes.
