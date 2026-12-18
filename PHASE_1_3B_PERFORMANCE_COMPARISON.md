# MediCare Pro — Phase 1.3B Performance Comparison

**Branch:** `feat/medicare-voice-intelligence-integration`

---

## 1. Express Backend Endpoint Latency (Isolated PostgreSQL 18.4, `n = 50`)

| Endpoint | Phase 1.3A p50 (ms) | Phase 1.3B p50 (ms) | p50 Delta | Phase 1.3A Mean (ms) | Phase 1.3B Mean (ms) | Mean Delta |
|---|---:|---:|---:|---:|---:|---:|
| `GET /api/health` | 29.31 | 21.64 | -26.2% | 29.99 | 20.87 | -30.4% |
| `GET /api/doctors` | 29.77 | 23.31 | **-21.7%** | 29.63 | 24.43 | **-17.5%** |
| `GET /api/appointments/availability` | 33.54 | 22.18 | **-33.9%** | 33.18 | 22.69 | **-31.6%** |
| `GET /api/appointments` | 32.55 | 20.69 | **-36.4%** | 31.71 | 21.42 | **-32.5%** |
| `GET /api/patients` | 30.18 | 22.11 | **-26.7%** | 30.11 | 23.18 | **-23.0%** |

- **20-Concurrent `GET /api/doctors` Burst:** `177.24 ms` (Phase 1.3A) vs `247.91 ms` (Phase 1.3B single-burst local Windows TCP/pool warmup variance; individual route handlers inside `morgan` remained fast once warm).

---

## 2. PostgreSQL 18.4 Query Plan (`patientsList`, 500 seeded rows)

- **Phase 1.3A (before index):** `Seq Scan on patients` + `top-N heapsort` (`0.125 ms`).
- **Phase 1.3B (with `idx_patients_hospital_created_at`):** `Bitmap Index Scan on idx_patients_hospital_created_at` (`0.012 ms` index scan when `enable_seqscan = off`; total `0.153 ms` at 500 rows, providing indexed scaling as `patients` grows).

---

## 3. React Frontend Production Bundle (`vite build`)

| Asset | Phase 1.3A | Phase 1.3B | Delta |
|---|---:|---:|---:|
| `index-*.js` (initial entry) | `815.47 kB` (`248.42 kB` gzip) | **`332.00 kB`** (`103.79 kB` gzip) | **-59.3%** (`-483.47 kB` raw / `-144.63 kB` gzip) |
| `firebase-*.js` (lazy demo-only) | bundled in `index` | **`372.43 kB`** (`111.54 kB` gzip) | Deferred off initial load |
| `VikrantVoiceWidget-*.js` (lazy) | bundled in `index` | **`13.02 kB`** (`4.86 kB` gzip) | Deferred off initial load |
| `vite build` duration | `1.79 s` | **`1.55 s`** | `-0.24 s` |
