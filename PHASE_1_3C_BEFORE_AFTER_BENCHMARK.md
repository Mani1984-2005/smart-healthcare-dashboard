# MediCare Pro — Phase 1.3C Before/After Benchmark

**Environment:** Isolated disposable PostgreSQL 18.4 (`127.0.0.1:5435/medicare_pro_phase13c_bench`), seeded with 500 patients, 50 doctors, 2,000 appointments (`ANALYZE` executed). `pg.Pool` `max: 20`.

---

## 1. Serial Endpoint Latency (`n = 50` per endpoint, `0` HTTP errors)

| Endpoint | 1.3A p50 (ms) | 1.3B p50 (ms) | 1.3C p50 (ms) | 1.3A → 1.3C p50 | 1.3C p95 (ms) | 1.3C p99 (ms) | 1.3C RPS |
|---|---:|---:|---:|---:|---:|---:|---:|
| `GET /api/health` | 29.31 | 21.64 | **19.05** | -35.0% | 31.29 | 41.22 | 50.0 |
| `GET /api/doctors` | 29.77 | 23.31 | **19.32** | **-35.1%** | 31.25 | 33.33 | 49.8 |
| `GET /api/appointments/availability` | 33.54 | 22.18 | **18.36** | **-45.3%** | 32.69 | 34.87 | 47.4 |
| `GET /api/appointments` | 32.55 | 20.69 | **20.28** | **-37.7%** | 31.43 | 38.07 | 45.7 |
| `GET /api/patients` | 30.18 | 22.11 | **22.61** | **-25.1%** | 32.20 | 35.14 | 44.7 |

---

## 2. Concurrency, DB Queries & Process Resources

- **20-Concurrent `GET /api/doctors` Burst:** `124.73 ms` wall time (**`160.3 req/s`**, `0` errors), vs `177.24 ms` in Phase 1.3A (`-29.6%`).
- **50-Concurrent `GET /api/appointments/availability` Burst:** `504.95 ms` (`99.0 req/s`); `13` succeeded (`200`) and `37` returned `429 RATE_LIMIT_EXCEEDED` after hitting `apiLimiter` (`300 req / 15 min` cumulative across the benchmark), confirming rate limiting remains enforced.
- **Warm DB Queries / Request:** `availability` (with `doctorId`): `2` queries; `doctors`: `3` queries (schema probe & `role_permissions` eliminated).
- **Pool Acquisition Wait (20 concurrent `pool.connect()`):** p50 `0.28 ms`, max `0.29 ms`.
- **Node.js Process Resources:** Event-loop delay p50 `12.73 ms`, p99 `22.87 ms`, max `27.56 ms`; CPU user `797 ms` / system `516 ms`; RSS `113.7 MB`, Heap used `35.7 MB`.
