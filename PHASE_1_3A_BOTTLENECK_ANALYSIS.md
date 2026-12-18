# MediCare Pro — Phase 1.3A Bottleneck Analysis

**Branch:** `feat/medicare-voice-intelligence-integration`

---

## 1. [HIGH] Per-Request RBAC & User Lookup Queries in Auth Middleware
- **Area:** Express Backend (`backend/src/middleware/auth.js`, `backend/src/services/rbac.service.js`)
- **Measured Result:** `GET /api/doctors` mean `29.63 ms` serially degraded to `~105 ms` per request under 20x concurrency (`177.24 ms` burst), with `authenticate` calling `resolvePermissions(['system'])` -> `rbacRepo.listPermissionsForRoles()` on every request even when `AUTH_ENABLED=false` (`auth.js:37`). Under `AUTH_ENABLED=true`, `authenticate` executes `verifyAccessToken()` (including `revoked_tokens` DB check), `getOrProvisionUser()` (`findUserBySubject` + `listRolesForUser`), and `resolvePermissions()` — **3 to 4 PostgreSQL queries per HTTP request** before route handlers run.
- **Reproduction:** Inspect `backend/src/middleware/auth.js:23-56` and `backend/src/services/rbac.service.js:18-65`; run the 20-concurrent `GET /api/doctors` burst in the Phase 1.3A benchmark.
- **Recommended Optimization:** Add a short-TTL (e.g., 30–60s) in-memory cache with explicit invalidation on RBAC role/permission writes for `resolvePermissions(roles)` (and optional short-TTL read cache for `user` metadata while keeping `revoked_tokens` and `is_active` security-critical checks authoritative or event-invalidated).
- **Expected Impact:** Eliminates 1–2 redundant PostgreSQL queries per request, cutting auth-middleware DB contention by ~30–50% under concurrency.
- **Regression Risks:** Stale role permissions for up to TTL if an admin modifies `role_permissions` without invalidating the local cache (mitigated by explicit cache clear on RBAC mutation routes).

## 2. [HIGH] Oversized Initial Entry Bundle (`815.47 kB`) & Eager Firebase Import
- **Area:** React Frontend (`src/App.jsx`, `src/context/AuthContext.jsx`, `dist/assets/index-CEkacyYP.js`)
- **Measured Result:** Initial entry chunk `index-CEkacyYP.js` is `815.47 kB` (`248.42 kB` gzipped), triggering Vite's `> 500 kB` chunk-size warning.
- **Evidence:** `src/App.jsx:44-45` and `src/context/AuthContext.jsx:2-3` eagerly import `firebase/auth` and `./firebase` at module load even when `demoEnabled` is `false` (OIDC production mode). `src/App.jsx:22` also eagerly imports `VikrantVoiceWidget`.
- **Reproduction:** Run `npm run build` and inspect `src/App.jsx:22,44-45` and `src/context/AuthContext.jsx:2-3`.
- **Recommended Optimization:** Dynamically `import("firebase/auth")` and `import("./firebase")` only when `demoEnabled` is `true` / user initiates demo Google sign-in; lazy-load `VikrantVoiceWidget` via `React.lazy`.
- **Expected Impact:** Reduces initial entry JS download/parse cost for all OIDC/unauthenticated users by ~100–200 kB+.
- **Regression Risks:** Minor async delay on first click of demo Google login; OIDC and existing unit tests unaffected if `AuthContext` API stays identical.

## 3. [MEDIUM] `Geo3DVisualization` Chunk Size (`1,047.67 kB`) & Large Unoptimized JPEGs (`~3.0 MiB`)
- **Area:** React Frontend (`dist/assets/Geo3DVisualization-Dcg6NPHl.js`, `dist/assets/*.jpg`, PWA precache `3589.03 KiB`)
- **Measured Result:** `Geo3DVisualization-Dcg6NPHl.js` is `1,047.67 kB` (`288.65 kB` gzipped); 5 JPEG assets range from `533.97 KiB` to `656.35 KiB` each and are precached by Workbox (`52 entries`, `3589.03 KiB`).
- **Reproduction:** Run `npm run build` and sort `dist/assets` by size.
- **Recommended Optimization:** Split 3D/deck.gl/three vendor dependencies via `manualChunks` / dynamic sub-imports and re-encode/resize static JPEGs to WebP or lower resolution (`<= 150 KiB` each).
- **Expected Impact:** Cuts PWA precache payload by ~2+ MiB and improves `/geo-intelligence` cold-load TTI.
- **Regression Risks:** Visual quality check needed if images are compressed; `GeoIntelligencePage` lazy boundary must remain intact.

## 4. [MEDIUM] Missing Composite Index on `patients (hospital_id, created_at DESC)`
- **Area:** PostgreSQL (`patients` table, `patientsList` query)
- **Measured Result:** `EXPLAIN (ANALYZE, BUFFERS)` on 500 seeded patients showed `Seq Scan on patients` + `Sort Method: top-N heapsort` (`0.125 ms`).
- **Reproduction:** Run `EXPLAIN (ANALYZE, BUFFERS) SELECT id, mrn, full_name, phone FROM patients WHERE hospital_id IS NULL ORDER BY created_at DESC LIMIT 50` on PG 18.4.
- **Recommended Optimization:** Add additive partial/composite index `CREATE INDEX IF NOT EXISTS idx_patients_hospital_created_at ON patients (hospital_id, created_at DESC);` in a new additive migration (preserving `reconcile_medicare_pro.sql`).
- **Expected Impact:** Converts `Seq Scan + Sort` into an `Index Scan` as patient volume scales from 500 to 50k+ rows.
- **Regression Risks:** Minimal write overhead on `INSERT`/`UPDATE` to `patients`.

## 5. [LOW] MVI First-Turn Tail Spike (`p99 = 1706.093 ms` vs `p50 = 2.336 ms`) & Unmeasured `STTService`
- **Area:** MVI (`mvi/dialogue_manager.py`, `mvi/stt.py`)
- **Measured Result:** `DialogueManager.process_turn` p50 is `2.336 ms` (p95 `4.981 ms`), but p99 spiked to `1706.093 ms` in 100 runs; `STTService` (`faster_whisper`) could not be benchmarked because `faster_whisper` is not installed in system Python 3.11.
- **Reproduction:** Run the Phase 1.3A MVI benchmark script (`python -c ...`) in `medicare-voice-intelligence/`.
- **Recommended Optimization:** Warm up `DialogueManager` / regex & model caches during FastAPI lifespan startup and run full STT latency profiling on the target GPU/CPU runtime with `faster_whisper` installed.
- **Expected Impact:** Eliminates first-request tail spike and establishes baseline STT RTF (Real-Time Factor).
- **Regression Risks:** None when warming read-only regex/NLU patterns at startup.
