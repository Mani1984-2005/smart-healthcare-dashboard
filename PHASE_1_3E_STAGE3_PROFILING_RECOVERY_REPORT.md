# MediCare Pro — Phase 1.3E Stage 3: Profiling Recovery & Benchmark Re-execution Report

**Project:** MediCare Pro (`E:\MediCare-Pro\smart-healthcare-dashboard`)  
**Branch / Baseline HEAD:** `feat/medicare-voice-intelligence-integration` (`08c54794c84c8ba9194d38fd78e0c164dfc423fe`)  
**Staged Deletions Preserved:** `70` `backend/.pgdata/*` index deletions  
**Verdict:** **PASS**

---

## 1. Original Failure & Root Cause (`task-2435`)

- **Failure:** Earlier Stage 3 profiling run `task-2435` threw an uncaught exception at `2026-12-18T15:39:03.365Z` during seed-data insertion:
  `error: column "hospital_id" is of type uuid but expression is of type text`
- **Root Cause 1 (SQL parameter inference):** Passing untyped `$1` / `$2` parameters into `CASE WHEN g <= 4500 THEN $1 ELSE $2 END` inside `INSERT INTO patients ... SELECT ...` caused PostgreSQL to infer the `CASE` expression as `text`, conflicting with the `uuid` column `hospital_id`.
- **Root Cause 2 (Orphaned listener on error):** `backend/src/server.js:207-220` unconditionally calls `start()` (`app.listen(env.port)`) on import and registers a non-exiting `process.on('uncaughtException', ...)` handler. When `pg_prof_13e.mjs` crashed before `server.close()`, the Express listener on port `5000` kept `node.exe` (`PID 13864`) alive indefinitely.
- **Baseline Note:** `task-2435` produced **zero** benchmark measurements (documented and cleaned up in [TASK_2435_CLEANUP_REPORT.md](file:///E:/MediCare-Pro/smart-healthcare-dashboard/TASK_2435_CLEANUP_REPORT.md)).

## 2. Files Modified & Exact Repair

- **Application / Git files modified:** **None** (`0` source files modified; `0` live `medicare_pro` changes).
- **Profiling Harness Repair (`task-2728`):**
  1. Added explicit `::uuid` casts (`CASE WHEN g <= 4500 THEN $1::uuid ELSE $2::uuid END`) for both `patients` and `prescriptions` seed queries.
  2. Set `$env:PORT = "5599"` in the isolated benchmark process so importing `backend/src/server.js` never binds port `5000` (note: `PORT=0` is rejected by `validateProductionConfig()`).
  3. Wrapped execution in `try / catch / finally` with `process.exitCode = 1` on error, `server.closeAllConnections?.()`, `pool.end()`, `appPool.end()`, explicit `process.exit(process.exitCode || 0)`, and PowerShell `finally` stopping `pg_ctl -m immediate` and deleting `%TEMP%\pg18_stage3_recovery` and `%TEMP%\pg_prof_stage3_recovery.mjs`.

## 3. Isolated Benchmark Environment

- **Database:** Disposable PostgreSQL `18.4` (`127.0.0.1:5440/medicare_pro_stage3_recovery`), migrated via `backend/src/db/migrate.js`.
- **Runtime:** Node.js `v24.17.0`, `20` logical CPUs, `AUTH_ENABLED=true`, `NODE_ENV=test`.
- **Seeded Dataset (`SEED_COUNTS`):** `patients: 5000`, `prescriptions: 5000`, `audit_logs: 5000` across 2 hospitals (`4,500` primary tenant + `500` other tenant), `ANALYZE` executed.
- **Workload:** 3 warmup + `n = 40` authenticated (`doctor` role) requests per endpoint.

## 4. Measured Results (`task-2728`, exit code `0`)

### 4.1 Security & Integrity Checks
- `SEED_COUNTS`: `{ patients: 5000, prescriptions: 5000, audit_logs: 5000 }`
- `SECURITY_CHECKS`: `{ unauthenticated_status: 401, cross_tenant_status: 403 }`

### 4.2 Authenticated Endpoint Latency & Throughput

| Endpoint | `n` | Errors | RPS | Mean (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Payload (bytes) | Warm DB Queries / Req |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `GET /api/patients` | 40 | 0 | 29.9 | 33.39 | **32.41** | 48.37 | 48.60 | 9,392 | 4 |
| `GET /api/prescriptions` | 40 | 0 | 29.9 | 33.45 | **33.20** | 44.14 | 51.60 | 12,654 | 5 |
| `GET /api/search?q=Metformin` | 40 | 0 | 31.8 | 31.44 | **30.49** | 41.03 | 42.38 | 86 | 5 |
| `GET /api/analytics/dashboard` | 40 | 0 | 28.9 | 34.64 | **32.93** | 51.75 | 92.17 | 343 | **8** |

### 4.3 `EXPLAIN (ANALYZE, BUFFERS)` Summary

| Query | Plan | Buffers (`shared hit`) | Planning (ms) | Execution (ms) |
|---|---|---:|---:|---:|
| `patientsList` | `Index Scan using idx_patients_hospital_created_at` | 3 | 0.248 | **0.051** |
| `prescriptionsList` | `Index Scan using idx_prescriptions_created_at` + `Filter (hospital_id)` | 4 | 0.219 | **0.055** |
| `searchIlike` | `Index Scan using idx_prescriptions_created_at` + `Filter` | 3 | 0.306 | **0.068** |
| `analyticsCounts` | `HashAggregate` → `Seq Scan on prescriptions` (`Rows Removed by Filter: 500`) | 161 | 0.192 | **2.295** |

### 4.4 Resource & Connection Pool Metrics
- `RESOURCE_METRICS`: `cpu_user_ms: 1015`, `cpu_system_ms: 532`, `rss_mb: 108.4`, `heap_used_mb: 30.2`, `cpus: 20`, `node_version: v24.17.0`
- `POOL_METRICS`: `totalCount: 5`, `idleCount: 5`, `waitingCount: 0` (zero leaks or queued waiters).

### 4.5 Comparison with Earlier Stage 3 Reports
- `task-2435` failed at seeding and produced **no** baseline measurements.
- Compared with `task-2439` ([PHASE_1_3E_API_PERFORMANCE_REPORT.md](file:///E:/MediCare-Pro/smart-healthcare-dashboard/PHASE_1_3E_API_PERFORMANCE_REPORT.md)), `/api/analytics/dashboard` warm DB queries dropped from `9` (pre-Stage 4) to `8` (post-Stage 4A), while `patients` (`4` queries), `prescriptions` (`5` queries), and `search` (`5` queries) remain consistent (`p50` ~`30.5`–`33.2 ms`, `0` errors).

## 5. Regression Results (`task-2735`)

- Command: `npm --prefix backend test` (`node --import ./tests/helpers/testEnv.js --test tests/*.test.js`)
- Result: **`250` tests, `49` suites, `245` passed, `0` failed, `0` cancelled, `5` skipped** (`21,191.95 ms`; 5 skipped tests require `TEST_DATABASE_URL`, e.g., disposable PostgreSQL appointment integration test).

## 6. Cleanup Verification

- `PG_DIR_EXISTS:False` (`%TEMP%\pg18_stage3_recovery` removed).
- `SCRIPT_EXISTS:False` (`%TEMP%\pg_prof_stage3_recovery.mjs` removed).
- `netstat -ano | Select-String ":5440|:5599|:5000"` returned empty output (no orphan listeners).
- `task-2435.log` and `TASK_2435_CLEANUP_REPORT.md` remain intact.

## 7. Remaining Performance Bottlenecks

1. **`analyticsCounts` sequential scan (`2.295 ms`):** `GROUP BY status` performs a `Seq Scan on prescriptions` (`161` shared buffers) without a composite `(hospital_id, status)` index.
2. **`prescriptionsList` & `searchIlike` tenant filtering:** Both scan `idx_prescriptions_created_at` and filter `hospital_id` post-index; small tenants in a large multi-tenant table would benefit from `(hospital_id, created_at DESC)` and `pg_trgm`/FTS for sparse `ILIKE` searches.
3. **Analytics query count (`8` warm DB queries):** Still the highest per-request query count among the four profiled endpoints.
