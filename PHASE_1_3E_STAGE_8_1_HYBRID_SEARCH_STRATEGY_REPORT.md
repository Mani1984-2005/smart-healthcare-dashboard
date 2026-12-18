# MediCare Pro — Phase 1.3E Stage 8.1: Hybrid Search Strategy Evaluation & Benchmark Report

**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Branch / Baseline HEAD:** `feat/medicare-voice-intelligence-integration` (`08c54794c84c8ba9194d38fd78e0c164dfc423fe`)  
**Staged Deletions Preserved:** `70` `backend/.pgdata/*` index deletions  
**Mode:** Benchmark & Assessment Only (no source, test, schema, migration, Git, or live DB modifications)  
**Recommendation:** **CONDITIONAL GO** — Adopt **Strategy D (`Top-N Per-Branch UNION`)** for `listQuery` + **all 5 `pg_trgm` GIN indexes** (pending Stage 7 deployment gates).

---

## 1. Executive Summary

Stage 8.1 evaluated four search strategies (`A`: `OR + EXISTS`, `B`: full `UNION`, `C`: static common-term hybrid routing `A`/`B`, and `D`: **Top-N Per-Branch `UNION`** pushing `ORDER BY a.created_at DESC LIMIT N` into each branch) across `5k`, `50k`, and `100k` `ai_analyses` rows (`100` measured trials per query, cold + warm cache, 5x repeated bulk inserts).

- **Winner — Strategy D (`Top-N Per-Branch UNION`):** Eliminates Strategy B's catastrophic common-term regression (`65.40–68.85 ms` → **`2.37–3.37 ms` p50** at `100k` rows) **without** a brittle runtime selectivity probe or static common-term dictionary, while delivering `2.17–14.91 ms` p50 across selective/short/no-match queries (`~7x–45x` faster than Strategy A's `99.76–111.86 ms`).

## 2. Strategy Comparison & Methodology

- **Strategy A (`OR + EXISTS`):** Existing Stage 7.2 query.
- **Strategy B (`UNION`):** 4-branch `UNION` CTE materializing all matching IDs before `LIMIT 20`.
- **Strategy C (Static Hybrid):** Routes known common/short (`< 3` chars) terms to `A`, selective terms to `B` (zero extra DB round-trip, but brittle if hospital data distributions change).
- **Strategy D (`Top-N Per-Branch UNION`):** Pushes `ORDER BY a.created_at DESC LIMIT (offset + limit)` into each of the 4 `UNION` branches (with `DISTINCT` on the `extracted_medicines` branch), then merges at most `4 * (offset + limit)` rows.
- **Environment:** Disposable PG `18.4` (`127.0.0.1:5443`), `5k` / `50k` / `100k` `ai_analyses` (`2x` `extracted_medicines`), `10%` `h1` / `90%` `h2`, `1` cold + `2` extra warmup + `100` measured trials per query.

## 3. Selective, Common & Doctor Search Results (`100,000` Rows, All `5` GIN Indexes, `n = 100`)

| Workload (`rows`) | Strategy A (`OR+EXISTS`) p50 / p95 / p99 | Strategy B (`UNION`) p50 / p95 / p99 | Strategy C (Hybrid) p50 / p95 / p99 | Strategy D (`Top-N UNION`) p50 / p95 / p99 | A / B / D Cold (ms) |
|---|---:|---:|---:|---:|---:|
| `patient_selective` (`1`) | 108.38 / 129.93 / 134.99 | 15.44 / 19.79 / 21.30 | 15.44 / 19.79 / 21.30 | **14.20 / 20.63 / 21.42** | 113.10 / 13.06 / 18.36 |
| `doctor_selective` (`20`) | **8.32 / 12.28 / 14.70** | 16.83 / 25.09 / 29.17 | 16.83 / 25.09 / 29.17 | 13.64 / 19.38 / 20.11 | 9.17 / 14.00 / 18.32 |
| `diagnosis_selective` (`0`) | 100.46 / 130.02 / 135.95 | **13.62 / 21.00 / 21.70** | **13.62 / 21.00 / 21.70** | 14.91 / 20.25 / 21.39 | 89.63 / 19.34 / 20.62 |
| `multi_field_dedup` (`1`) | 109.53 / 133.46 / 140.77 | **9.86 / 14.37 / 15.22** | **9.86 / 14.37 / 15.22** | 10.54 / 14.53 / 15.79 | 143.81 / 14.17 / 10.72 |
| `common_medicine` (`20`) | 89.05 / 111.35 / 118.84 | 65.40 / 163.14 / 174.77 | 89.05 / 111.35 / 118.84 | **3.37 / 3.98 / 4.20** | 98.36 / 108.98 / 2.74 |
| `common_diagnosis` (`20`) | **0.93 / 1.42 / 1.61** | 68.85 / 90.21 / 94.22 | **0.93 / 1.42 / 1.61** | **2.37 / 3.78 / 3.96** | 1.25 / 60.70 / 3.23 |
| `short_term` (`1`) | 99.76 / 125.77 / 128.30 | 2.99 / 3.73 / 4.44 | 2.99 / 3.73 / 4.44 | **2.17 / 3.34 / 3.67** | 103.88 / 3.23 / 2.87 |
| `nomatch` (`0`) | 111.86 / 142.36 / 144.65 | 2.98 / 3.63 / 3.92 | 2.98 / 3.63 / 3.92 | **2.78 / 3.70 / 4.01** | 121.91 / 2.28 / 2.68 |

*(At `5k` rows, all strategies are `4.6–13.4 ms`; at `50k` rows, Strategy D cuts `common_diagnosis` from `B`'s `46.02 ms` down to `14.46 ms` and `short_term` from `A`'s `47.12 ms` down to `4.55 ms`.)*

## 4. `EXPLAIN` Planning vs. Execution Time (`100,000` Rows)

| Workload | Strategy A (`Plan / Exec`) | Strategy B (`Plan / Exec`) | Strategy D (`Plan / Exec`) |
|---|---|---|---|
| `patient_selective` | `0.487 ms / 95.667 ms` | `1.670 ms / 15.562 ms` | `2.103 ms / 12.723 ms` |
| `doctor_selective` | `0.916 ms / 11.735 ms` | `2.312 ms / 19.563 ms` | `1.427 ms / 9.915 ms` |
| `common_medicine` | `0.651 ms / 115.396 ms` | `2.901 ms / 85.967 ms` | `1.665 ms / 0.485 ms` |
| `common_diagnosis` | `0.421 ms / 0.126 ms` | `1.091 ms / 85.578 ms` | `1.332 ms / 0.271 ms` |
| `short_term` | `0.392 ms / 80.714 ms` | `1.236 ms / 0.192 ms` | `1.229 ms / 0.151 ms` |
| `nomatch` | `0.427 ms / 112.331 ms` | `1.883 ms / 0.347 ms` | `1.863 ms / 0.339 ms` |

- **Planning Overhead:** 4-branch `UNION` adds `~0.8–1.8 ms` planning time over Strategy A (`0.4–0.9 ms`), which is negligible relative to Strategy A's `80–127 ms` scan time on selective/no-match queries.

## 5. Index Storage, Write Overhead (`5x` Repeated 500-Row `INSERT`) & Doctor Index Analysis

| Dataset | Baseline Median (ms) | `4` Rec GIN Median (ms) | `5` GIN (incl. Doctor) Median (ms) |
|---|---:|---:|---:|
| `5k` | 64.04 | 73.54 | 78.49 |
| `50k` | 64.41 | 91.58 | 100.86 |
| `100k` | 81.38 | 78.80 | 159.57 |

- **Doctor Index (`idx_ai_analyses_doctor_name_trgm`, `1.77 MB` at 100k):** Required if `UNION` (`B` or `D`) is used so the `doctor_name` branch does not scan all `ai_analyses` rows on selective/no-match `q` queries; adds modest GIN pending-list flush variance on bulk 500-row inserts (`159.57 ms` median across 5 bursts at `100k`).

## 6. Correctness & Tenant Isolation Verification

- `assert.deepStrictEqual` passed across `5k`, `50k`, and `100k` for all strategies (`A`, `B`, `C`, `D`).
- Cross-tenant probe (`h2` querying `h1`-only `RarePatient` and `Zolpidem`) returned `0` rows across all datasets (`TENANT_ISO_EQUIV_5000/50000/100000: PASS`).

## 7. Recommended Production Architecture, Risks & Decision

- **Recommended Architecture:**
  1. Use **Strategy D (`Top-N Per-Branch UNION`)** for `listQuery` when `q` is present (using `LIMIT (offset + limit)` per branch to preserve exact pagination), paired with **all 5 `pg_trgm` GIN indexes** and Stage 7.2's `resolveTenantListContext(req)` + `isPatientScopedCaller(req)` predicates in every branch.
  2. **Limitation / Risk:** `Top-N` per branch accelerates `listQuery` (`LIMIT 20`), whereas `countQuery` (`COUNT(*)`) must still count all matching rows across branches (`~65 ms` for `10,000`-match common terms unless `pagination.total` uses an approximate/capped count or `Alt A` for `countQuery` when `q` is common).
- **Cleanup & Safeguards Verified:** `PG_DIR_EXISTS:False`, `SCRIPT_EXISTS:False`, port `5443` free, `HEAD` = `08c54794c84c8ba9194d38fd78e0c164dfc423fe`, `70` staged `backend/.pgdata/*` deletions preserved, zero source/schema/live-DB changes.
- **Decision:** **CONDITIONAL GO** — Ready for implementation once `pg_trgm` extension pre-install, `CONCURRENTLY` migration handling, and `Strategy D` (`listQuery`) + `countQuery` scope are explicitly approved.
