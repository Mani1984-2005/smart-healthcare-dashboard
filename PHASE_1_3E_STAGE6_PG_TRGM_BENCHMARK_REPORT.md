# MediCare Pro — Phase 1.3E Stage 6: `pg_trgm` Benchmark Validation Report

**Project:** MediCare Pro (`E:\MediCare-Pro\smart-healthcare-dashboard`)  
**Branch / Baseline HEAD:** `feat/medicare-voice-intelligence-integration` (`08c54794c84c8ba9194d38fd78e0c164dfc423fe`)  
**Staged Deletions Preserved:** `70` `backend/.pgdata/*` index deletions  
**Mode:** Benchmark Only (no application, schema, migration, Git, or live `medicare_pro` modifications)

---

## 1. Benchmark Environment & Methodology

- **PostgreSQL:** Disposable `PostgreSQL 18.4 on x86_64-windows` (`127.0.0.1:5441/medicare_pro_stage6_trgm`), `pg_trgm` extension enabled only in the disposable DB.
- **Host:** `20` logical CPUs, Node.js `v24.17.0`.
- **Dataset Generation:** `5,000`, `50,000`, and `100,000` `ai_analyses` rows (with `2x` `extracted_medicines` rows: `10k`, `100k`, `200k`), `10%` primary tenant (`h1`) / `90%` secondary tenant (`h2`), distinct `created_at` timestamps, `ANALYZE` executed after each seed and index build.
- **Workload:** `3` warmup + `20` measured trials per query; `EXPLAIN (ANALYZE, BUFFERS)`; `assert.deepStrictEqual` verifying identical result IDs before vs. after indexing; tenant isolation check (`h2` receives `0` rows for `h1`-only `RarePatient`); `500`-row bulk `INSERT` (`500` prescriptions + `500` `ai_analyses` + `1,000` `extracted_medicines`) before and after all 5 GIN indexes.

## 2. Raw & Summarized Latency Measurements (`p50` / `p95` in ms)

### 2.1 `5,000` `ai_analyses` / `10,000` `extracted_medicines`

| Query | Baseline p50 / p95 (ms) | Baseline Buffers | Complete GIN Set p50 / p95 (ms) | GIN Set Buffers | Uses GIN? | Delta (p50) |
|---|---:|---:|---:|---:|:---:|---:|
| `patient_selective` (`%RarePatient%`) | 3.300 / 3.681 | 123 | **0.842 / 0.992** | 28 | Yes | **-74.5%** |
| `doctor_selective` (`%Ananya Rao%`) | 3.589 / 4.025 | 135 | **0.835 / 1.135** | 71 | Yes | **-76.7%** |
| `diagnosis_selective` (`%Pericarditis%`) | 3.521 / 4.340 | 120 | **0.696 / 0.927** | 22 | Yes | **-80.2%** |
| `med_generic_selective` (`%Zolpidem%`) | 5.028 / 6.148 | 195 | **1.079 / 1.558** | 14 | Yes | **-78.5%** |
| `med_matched_selective` (`%Ambien%`) | 4.463 / 6.400 | 195 | **1.510 / 1.783** | 12 | Yes | **-66.2%** |
| `q_selective` (`%Pericarditis%`) | 11.682 / 13.246 | 324 | 7.801 / 8.665 | 147 | Partial (`em`) | -33.2% |
| `q_common` (`%Metformin%`) | 7.256 / 8.066 | 252 | 7.506 / 8.488 | 269 | No | +3.4% |
| `q_short` (`%Zol%`) | 8.139 / 12.056 | 327 | 4.946 / 7.329 | 142 | Partial (`em`) | -39.2% |
| `q_nomatch` (`%NonExistentDrugXYZ%`) | 9.927 / 13.743 | 324 | 6.115 / 7.595 | 153 | Partial (`em`) | -38.4% |

### 2.2 `50,000` `ai_analyses` / `100,000` `extracted_medicines`

| Query | Baseline p50 / p95 (ms) | Baseline Buffers | Complete GIN Set p50 / p95 (ms) | GIN Set Buffers | Uses GIN? | Delta (p50) |
|---|---:|---:|---:|---:|:---:|---:|
| `patient_selective` | 15.039 / 24.243 | 1,218 | **0.942 / 1.206** | 33 | Yes | **-93.7%** |
| `doctor_selective` | 16.419 / 23.144 | 1,342 | **1.654 / 1.957** | 408 | Yes | **-89.9%** |
| `diagnosis_selective` | 18.345 / 27.198 | 1,215 | **0.726 / 0.928** | 13 | Yes | **-96.0%** |
| `med_generic_selective` | 40.538 / 46.377 | 1,893 | **1.093 / 1.278** | 14 | Yes | **-97.3%** |
| `med_matched_selective` | 35.079 / 46.361 | 1,893 | **1.131 / 1.363** | 12 | Yes | **-96.8%** |
| `q_selective` | 86.457 / 104.984 | 3,240 | 55.851 / 64.556 | 1,365 | Partial (`em`) | -35.4% |
| `q_common` | 39.493 / 57.127 | 1,950 | 38.996 / 54.051 | 2,050 | Partial (`em`) | -1.3% |
| `q_short` | 79.447 / 101.650 | 3,243 | 54.776 / 64.179 | 1,360 | Partial (`em`) | -31.1% |
| `q_nomatch` | 96.237 / 111.072 | 3,240 | 56.455 / 73.176 | 1,371 | Partial (`em`) | -41.3% |

### 2.3 `100,000` `ai_analyses` / `200,000` `extracted_medicines`

| Query | Baseline p50 / p95 (ms) | Baseline Buffers | Complete GIN Set p50 / p95 (ms) | GIN Set Buffers | Uses GIN? | Delta (p50) |
|---|---:|---:|---:|---:|:---:|---:|
| `patient_selective` | 32.149 / 45.156 | 2,439 | **0.950 / 1.371** | 34 | Yes | **-97.0%** |
| `doctor_selective` | 2.185 / 2.583 | 188 | 2.396 / 3.548 | 189 | No (`created_at`) | +9.7% |
| `diagnosis_selective` | 47.225 / 53.733 | 2,435 | **0.758 / 1.104** | 13 | Yes | **-98.4%** |
| `med_generic_selective` | 54.608 / 163.691 | 3,782 | **0.834 / 1.046** | 16 | Yes | **-98.5%** |
| `med_matched_selective` | 56.918 / 153.604 | 3,782 | **0.777 / 1.054** | 14 | Yes | **-98.6%** |
| `q_selective` | 163.616 / 277.785 | 6,484 | 113.733 / 150.895 | 2,722 | Partial (`em`) | -30.5% |
| `q_common` | 96.526 / 121.530 | 3,857 | 100.630 / 123.300 | 4,048 | Partial (`em`) | +4.2% |
| `q_short` | 151.544 / 196.359 | 6,488 | 109.230 / 129.238 | 2,718 | Partial (`em`) | -27.9% |
| `q_nomatch` | 162.246 / 292.592 | 6,484 | 125.951 / 155.358 | 2,728 | Partial (`em`) | -22.4% |

*(Note: In all runs, `p99 == p95` for `n = 20` trials because `Math.floor(20 * 0.95) == Math.floor(20 * 0.99) == 19`.)*

## 3. Individual Index Storage & Build Overhead

| Candidate Index | 5k Size / Build | 50k Size / Build | 100k Size / Build | Recommendation |
|---|---|---|---|---|
| `idx_ai_analyses_patient_name_trgm` | 224 kB / 19.4 ms | 1.38 MB / 187.0 ms | **2.50 MB** / 264.8 ms | **Retain candidate** (`-97.0%` p50 at 100k) |
| `idx_ai_analyses_doctor_name_trgm` | 120 kB / 18.6 ms | 832 kB / 105.1 ms | **1.77 MB** / 178.6 ms | **Retain (conditional)** — helps `5k`/`50k`; bypassed at `100k` when `created_at DESC LIMIT 20` hits early |
| `idx_ai_analyses_diagnosis_trgm` | 240 kB / 32.3 ms | 1.84 MB / 180.2 ms | **2.95 MB** / 314.7 ms | **Retain candidate** (`-98.4%` p50 at 100k) |
| `idx_extracted_medicines_generic_name_trgm` | 208 kB / 21.8 ms | 1.45 MB / 167.9 ms | **2.70 MB** / 381.9 ms | **Retain candidate** (`-98.5%` p50 at 100k) |
| `idx_extracted_medicines_matched_as_trgm` | 168 kB / 19.3 ms | 1.20 MB / 159.7 ms | **2.24 MB** / 278.8 ms | **Retain candidate** (`-98.6%` p50 at 100k) |
| **Total (5 Indexes)** | **960 kB** | **6.68 MB** | **12.15 MB** (`12,738,560 B`) | — |

### 500-Row Bulk `INSERT` Overhead (`prescriptions` + `ai_analyses` + `1,000` `extracted_medicines`)
- `5k`: `48.82 ms` → `122.77 ms` (`+73.95 ms`)
- `50k`: `66.02 ms` → `93.47 ms` (`+27.45 ms`)
- `100k`: `105.87 ms` → `90.01 ms` (`-15.86 ms`, within run-to-run variance; GIN `fastupdate=on` pending list absorbs batch inserts).

## 4. Key Architectural Finding (`q` Free-Text `OR + EXISTS`) & Limitations

1. **Why `q` free-text search only improved 22%–35% (and +4.2% on common `Metformin`):**
   - `search.controller.js:77-80` combines `a.patient_name ILIKE $1 OR a.doctor_name ILIKE $1 OR a.diagnosis ILIKE $1 OR EXISTS (SELECT 1 FROM extracted_medicines em WHERE ... em.generic_name ILIKE $1)`.
   - PostgreSQL cannot combine `OR` across `ai_analyses` GIN indexes with an `EXISTS` subquery into one `BitmapOr`. Instead, it scans `idx_ai_analyses_created_at` and probes `idx_extracted_medicines_generic_name_trgm` inside a nested loop.
   - **Limitation:** GIN indexes alone deliver **sub-2 ms** performance for single-field filters (`patientName`, `diagnosis`, `medicineName`), but **do not** eliminate `created_at` scanning on the combined `q` query unless `search.controller.js` is rewritten to use `UNION` branches (each branch independently hitting its GIN index).
2. **Correctness & Tenant Isolation:** `assert.deepStrictEqual` passed on every query across `5k`, `50k`, and `100k`, and `TENANT_ISOLATION` passed (`0` rows leaked to `h2`).

## 5. Cleanup Verification

- `PG_DIR_EXISTS:False` (`%TEMP%\pg18_stage6_trgm` removed).
- `SCRIPT_EXISTS:False` (`%TEMP%\pg_stage6_trgm.mjs` removed).
- `netstat -ano | Select-String ":5441"` returned empty output.
- Zero application files, schemas, migrations, Git state, or live `medicare_pro` objects modified.

## 6. Recommendation

- **Proceed with the 5 `pg_trgm` GIN indexes** (with `patient_name`, `diagnosis`, `generic_name`, `matched_as` delivering `-97%` to `-98.6%` p50 at `100k` rows and `12.15 MB` total footprint), **and** consider a follow-up `UNION` rewrite for the `q` free-text branch in `search.controller.js` if `q` latency at `50k+` rows must also drop below `5 ms`.

Awaiting your separate explicit approval before any implementation.
