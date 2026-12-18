# MediCare Pro — Phase 1.3A Performance Baseline

**Branch:** `feat/medicare-voice-intelligence-integration`  
**Mode:** Strict Read-Only Audit (no application source code modified; live `medicare_pro` untouched)

---

## A. Express Backend (Isolated PostgreSQL 18.4 Benchmark)

**Environment:** Isolated disposable PostgreSQL 18.4 (`127.0.0.1:5433/medicare_pro_perf_audit`), seeded with 500 patients, 50 doctors, 2,000 appointments, and 500 idempotency rows (`ANALYZE` executed). `pg.Pool` configured with `max: 20`, `idleTimeoutMillis: 30000`, `connectionTimeoutMillis: 5000`.

| Endpoint | Samples (`n`) | Mean (ms) | p50 (ms) | p95 (ms) | p99 (ms) |
|---|---:|---:|---:|---:|---:|
| `GET /api/health` | 50 | 29.99 | 29.31 | 40.63 | 45.47 |
| `GET /api/doctors` | 50 | 29.63 | 29.77 | 39.84 | 43.19 |
| `GET /api/appointments/availability` | 50 | 33.18 | 33.54 | 43.83 | 45.68 |
| `GET /api/appointments` | 50 | 31.71 | 32.55 | 39.59 | 43.59 |
| `GET /api/patients` | 50 | 30.11 | 30.18 | 39.43 | 40.62 |

- **20-Concurrent `GET /api/doctors` Burst:** `177.24 ms` total wall-clock duration (~99.9–111.6 ms per-request server time in `morgan` logs); `pg_stat_activity` showed `total_conns: 21`, `active_conns: 1`.
- **Synchronous Blocking Scan:** Zero `readFileSync`, `writeFileSync`, `execSync`, `pbkdf2Sync`, or `scryptSync` calls on Express request paths (only `db.js:279` PGlite bootstrap and `migrate.js` CLI/startup).

---

## B. PostgreSQL 18.4 Query Plans (`EXPLAIN (ANALYZE, BUFFERS)`)

| Query | Plan Summary | Planning (ms) | Execution (ms) |
|---|---|---:|---:|
| `listDoctors` (tenant + active + specialty) | `Seq Scan on doctors` (50 rows) | 0.325 | 0.027 |
| `listAppointmentsByPatient` | `Index Scan using idx_appointments_tenant_patient` + `Sort` | 0.650 | 0.053 |
| `availabilityCheck` | Indexed slot/doctor-date lookup | 0.080 | 0.012 |
| `idempotencyLookup` | `Index Scan using uq_appt_resched_idem_key` | 0.404 | 0.012 |
| `patientsList` (`hospital_id IS NULL ORDER BY created_at DESC LIMIT 50`) | `Seq Scan on patients` (500 rows) + `top-N heapsort` | 0.399 | 0.125 |

---

## C. MediCare Voice Intelligence (MVI)

| Component / Flow | Samples (`n`) | Min (ms) | Mean (ms) | p50 (ms) | p95 (ms) | p99 (ms) |
|---|---:|---:|---:|---:|---:|---:|
| NLU (`classify_intent` + `extract_entities`) | 200 | 0.138 | 0.479 | 0.373 | 0.883 | 3.608 |
| `DialogueManager.process_turn` (2 turns) | 100 | 1.149 | 19.959 | 2.336 | 4.981 | 1706.093 |
| `DialogueManager.process_turn_with_backend` (mock client, 2 turns) | 50 | 1.167 | 1.273 | 1.235 | 1.461 | 1.874 |
| `DialogueManager.to_state_dict` + `json.dumps` | 100 | 0.003 | 0.005 | 0.004 | 0.007 | — |
| SQLite WAL `INSERT/UPDATE` (`mvi_sessions`) | 100 | 0.013 | 0.030 | 0.015 | 0.060 | — |
| SQLite WAL `SELECT` + `from_state_dict` | 100 | 0.010 | 0.013 | 0.011 | 0.020 | — |
| `STTService` (`faster_whisper` inference) | — | **NOT MEASURED** (`faster_whisper` not installed in system Python 3.11) | — | — | — | — |

---

## D. React Frontend Production Bundle (`vite build`)

- **Build Duration:** `1.79 s` (`52` PWA precache entries totaling `3589.03 KiB`).
- **Largest JavaScript Chunks (`vite build` / `dist/assets`):**
  - `Geo3DVisualization-Dcg6NPHl.js`: `1,047.67 kB` (`288.65 kB` gzip; `1,023.12 KiB` on disk)
  - `index-CEkacyYP.js` (initial entry): `815.47 kB` (`248.42 kB` gzip; `796.36 KiB` on disk)
  - `jspdf.es.min-D5Xf7HzM.js`: `398.43 kB`
  - `PharmacyPage-C59VTHk9.js`: `210.51 kB`
  - `GeoIntelligencePage-BjDwcrAd.js`: `208.62 kB`
  - `html2canvas-BKh0uXx3.js`: `199.21 kB`
  - `index.es-DiGNEANO.js`: `151.30 kB`
- **Largest Static Image Assets (`dist/assets`):** 5 JPEG assets (`533.97 KiB` to `656.35 KiB` each, ~`3.0 MiB` combined).
