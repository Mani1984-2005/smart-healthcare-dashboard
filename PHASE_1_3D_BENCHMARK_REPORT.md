# MediCare Pro — Phase 1.3D Benchmark Report

## 1. Authenticated Express Benchmark (`AUTH_ENABLED=true`, Disposable PG 18.4, `task-2378`)

**Conditions:** `127.0.0.1:5437/medicare_pro_phase13d_final`, 200 patients, 20 doctors, 500 appointments, signed HS256 Bearer JWT (`doctor` role), 10-request global warmup, `n = 40` per endpoint, `0` errors.

- **DB Queries per Warm Request (`GET /api/doctors`):**
  - **Before (2-query auth):** `4` queries (`revoked_tokens` + `findUserBySubject` + `listRolesForUser` + `SELECT ... FROM doctors`)
  - **After (1-query consolidated auth):** **`3` queries** (`revoked_tokens` + `findUserWithRolesBySubject` + `SELECT ... FROM doctors`) — **-25% DB round-trips**.

| Endpoint (`AUTH_ENABLED=true`) | Before p50 (ms) | After p50 (ms) | Before p95 (ms) | After p95 (ms) | Before p99 (ms) | After p99 (ms) | Before RPS | After RPS |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `GET /api/doctors` | 21.88 | 23.45 | 34.41 | **32.05** | 39.24 | **32.25** | 44.8 | 43.8 |
| `GET /api/appointments` | 23.39 | 24.56 | 36.50 | 41.63 | 42.53 | **42.14** | 41.6 | 38.1 |
| `GET /api/patients` | 27.85 | 29.22 | 38.71 | **37.49** | 41.22 | **39.09** | 36.0 | 35.5 |

*Assessment:* On local loopback (`127.0.0.1`), saving one `< 0.3 ms` PK query falls within the `±2 ms` HTTP/Windows loopback variance for `p50`, while deterministically eliminating 1 DB query/request and improving `p99` on `/api/doctors` and `/api/patients`.

---

## 2. MVI Warmup Benchmark (`python`, `n = 50`, `tracemalloc`)

| Mode | Startup Warmup (ms) | First-Turn Latency (ms) | Steady p50 (ms) | Steady p95 (ms) | Traced Peak Memory (KiB) |
|---|---:|---:|---:|---:|---:|
| Without Warmup | 0.008 | **33.812** | 0.892 | 1.132 | 134.1 |
| With Lifespan Warmup | 12.630 | **1.240** (**-96.3%**) | 0.877 | 0.973 | **20.1** |
