# MediCare Pro — Phase 1.3E Database Performance Report

**Hardware & Environment:** 13th Gen Intel Core i7-13650HX (14 cores / 20 logical), 23.7 GB RAM, Node.js `v24.17.0`, PostgreSQL `18.4` (`127.0.0.1:5439/medicare_pro_phase13e_prof3`, isolated disposable instance).  
**Dataset:** 2 hospitals (`4,500` primary-tenant + `500` other-tenant rows), `5,000` patients, `5,000` prescriptions, `5,000` audit logs (`ANALYZE` executed).

---

## 1. `EXPLAIN (ANALYZE, BUFFERS)` Results

| Query | Plan | Buffers (`shared hit`) | Planning (ms) | Execution (ms) | Assessment |
|---|---|---:|---:|---:|---|
| `patientsList` (`WHERE hospital_id = $1 ORDER BY created_at DESC LIMIT 50`) | `Index Scan using idx_patients_hospital_created_at` | 3 | 0.622 | **0.038** | **Optimal** — Phase 1.3B index eliminates sort & scan |
| `prescriptionsList` (`WHERE hospital_id = $1 ORDER BY created_at DESC LIMIT 50`) | `Index Scan using idx_prescriptions_created_at` + `Filter: (hospital_id = ...)` | 4 | 0.540 | **0.032** | Works when tenant is 90% of table; small tenants in multi-tenant DB will scan extra index entries without `(hospital_id, created_at DESC)` |
| `searchIlike` (`ILIKE '%rx_49%' OR ILIKE '%Metformin%' LIMIT 25`) | `Index Scan using idx_prescriptions_created_at` + `Filter` | 3 | 0.157 | **0.037** | Fast when matches are dense (`Metformin` in every row); sparse/no-match queries scan all tenant rows without `pg_trgm` / FTS |
| `analyticsCounts` (`SELECT status, COUNT(*) ... GROUP BY status`) | `HashAggregate` -> `Seq Scan on prescriptions` | 161 | 0.110 | **1.216** | Scans all 5,000 rows (`Rows Removed by Filter: 500`); could use `(hospital_id, status)` index at higher scale |

---

## 2. Connection Pool Utilization (`pg.Pool`)
- Configured `max: 20`, `idleTimeoutMillis: 30000`, `connectionTimeoutMillis: 5000`.
- Post-profiling snapshot (`POOL_METRICS`): `totalCount: 6`, `idleCount: 6`, `waitingCount: 0` (no connection leaks or queue stalls).
