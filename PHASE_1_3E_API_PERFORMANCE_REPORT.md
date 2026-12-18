# MediCare Pro — Phase 1.3E API Performance Report

**Conditions:** `AUTH_ENABLED=true`, signed HS256 Bearer JWT (`doctor` role, `hospitalId` tenant), 5,000-row disposable PostgreSQL 18.4 (`task-2439`), 3 warmup + `n = 40` measured requests per endpoint, `0` errors.

---

## 1. Authenticated Endpoint Metrics

| Endpoint | `n` | Errors | RPS | Mean (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Payload (bytes) | Warm DB Queries / Req |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `GET /api/patients` | 40 | 0 | 33.5 | 29.87 | **30.05** | 44.01 | 47.88 | 9,392 | 4 |
| `GET /api/prescriptions` | 40 | 0 | 35.7 | 27.99 | **28.07** | 38.59 | 41.06 | 12,654 | 5 |
| `GET /api/search?q=Metformin` | 40 | 0 | 35.5 | 28.17 | **29.67** | 38.07 | 39.49 | 86 | 5 |
| `GET /api/analytics/dashboard` | 40 | 0 | 39.0 | 25.67 | **24.94** | 36.64 | 37.67 | 343 | **9** |

---

## 2. RBAC & Tenant-Isolation Spot Checks (`task-2439`)
- Unauthenticated `GET /api/patients`: **HTTP `401`** (`UNAUTHORIZED`).
- Cross-tenant `GET /api/patients?hospitalId=<otherHospId>`: **HTTP `403`** (`CROSS_TENANT_ACCESS`).

---

## 3. Key Findings
- Auth middleware (`revoked_tokens` + `findUserWithRolesBySubject` + cached `resolvePermissions`) contributes `2` DB queries per request; `patients` adds `2` (`COUNT` + `SELECT`), `prescriptions` and `search` add `3`, and `analytics/dashboard` executes **`7` separate DB queries** (`9` total), making `analytics` the clearest backend query-consolidation/parallelization candidate.
- `patients` (`9.4 KB`) and `prescriptions` (`12.7 KB`) paginated responses are well-bounded (`LIMIT 50`).
