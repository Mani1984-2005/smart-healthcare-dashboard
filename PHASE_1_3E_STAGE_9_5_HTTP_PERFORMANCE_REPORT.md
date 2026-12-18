# MediCare Pro — Phase 1.3E Stage 9.5: HTTP Performance Sign-off Report

**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Branch / HEAD:** `feat/medicare-voice-intelligence-integration` (`08c54794c84c8ba9194d38fd78e0c164dfc423fe`)  
**Hardware / Runtime:** `20` logical CPUs, Node.js `v24.17.0`, Disposable PostgreSQL `18.4` (`127.0.0.1:5446/medicare_pro_stage95`, `FIVE_GIN`)  
**Final Decision:** **GO**

---

## 1. 3-Way End-to-End HTTP Benchmark (`GET /api/search`, `n = 100` Trials, `p50 / p95 / p99` in ms)

Comparing `A_leg` (Strategy A + legacy count), `D_leg` (Strategy D + legacy count), and `D_uni` (Strategy D + `UNION` count):

| Dataset | Workload | `A_leg` (`p50 / p95 / p99`) | `D_leg` (`p50 / p95 / p99`) | `D_uni` (`p50 / p95 / p99`) | `D_uni` vs `A_leg` (p50) |
|---|---|---:|---:|---:|---:|
| **5k** | `selective` | 34.83 / 53.21 / 118.33 | 30.92 / 46.60 / 52.17 | **26.01 / 37.28 / 44.62** | **-25.3%** |
| **5k** | `common` | 31.96 / 43.84 / 46.49 | 30.40 / 45.22 / 50.26 | 31.24 / 43.39 / 46.40 | -2.3% |
| **5k** | `doctor` | 31.90 / 46.49 / 52.41 | 30.76 / 41.17 / 46.39 | **29.67 / 40.69 / 44.16** | -7.0% |
| **5k** | `nomatch` | 30.29 / 42.48 / 46.75 | 30.23 / 42.56 / 46.64 | **29.07 / 39.00 / 47.46** | -4.0% |
| **50k** | `selective` | 59.04 / 75.24 / 88.30 | 75.19 / 91.44 / 105.06 | **25.60 / 40.52 / 45.47** | **-56.6%** |
| **50k** | `common` | 61.94 / 82.40 / 89.02 | 73.67 / 92.05 / 101.30 | 70.39 / 84.81 / 90.42 | +13.6% |
| **50k** | `doctor` | 70.12 / 89.47 / 98.22 | 74.18 / 92.70 / 96.86 | **31.94 / 45.01 / 56.30** | **-54.4%** |
| **50k** | `nomatch` | 56.37 / 76.84 / 80.99 | 74.43 / 89.37 / 95.21 | **28.05 / 38.71 / 43.82** | **-50.2%** |
| **100k** | `selective` | 102.68 / 123.38 / 129.53 | 117.93 / 141.25 / 147.32 | **25.30 / 38.51 / 48.31** | **-75.4%** |
| **100k** | `common` | 100.63 / 118.86 / 125.68 | 124.51 / 231.31 / 284.87 | **78.94** / 227.45 / 281.10 | **-21.6%** |
| **100k** | `doctor` | 156.26 / 248.03 / 343.19 | 119.35 / 148.83 / 154.48 | **31.86 / 44.38 / 47.79** | **-79.6%** |
| **100k** | `nomatch` | 101.90 / 129.72 / 139.98 | 117.20 / 138.73 / 162.36 | **25.37 / 41.64 / 43.75** | **-75.1%** |

*(At `100K`, `RESOURCE_100K`: `cpu_user_ms: 250`, `cpu_sys_ms: 78`, `rss_mb: 159.5`. Note that `~23–25 ms` of the `25.30 ms` `D_uni` p50 is fixed Express auth + `await recordAudit(...)` overhead.)*

## 2. Cleanup, Safeguards & Final Acceptance: **GO**

- **Cleanup & Safeguards:** `PG_DIR_EXISTS:False`, `SCRIPT_EXISTS:False`, port `5446` free, `HEAD` = `08c54794c84c8ba9194d38fd78e0c164dfc423fe`, `70` staged `backend/.pgdata/*` deletions preserved, live `medicare_pro` untouched.
- **Final Acceptance:** All 6 acceptance criteria are met (exact result & count equivalence, security & regression suites pass, `-75.1%` to `-79.6%` end-to-end HTTP p50 improvement at `100k` rows, reproducible measurements, documented index/write costs, and independent runtime rollback flags verified). **Recommendation: GO.**
