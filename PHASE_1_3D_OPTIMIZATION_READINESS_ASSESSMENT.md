# MediCare Pro — Phase 1.3D Optimization Planning & Readiness Assessment

**Branch:** `feat/medicare-voice-intelligence-integration`  
**HEAD:** `08c54794c84c8ba9194d38fd78e0c164dfc423fe`  
**Mode:** Read-Only Planning & Readiness Assessment (no source code modified, no commits/pushes)  
**Readiness Decision:** **GO** (for the bounded Phase 1.3D scope defined in Section 7)

---

## 1. Summary of Completed Phases (1.3A → 1.3C)

- **Phase 1.3A (Baseline):** Measured Express serial p50 latencies (`29.31–33.54 ms`), 20-concurrent `/api/doctors` (`177.24 ms`), PG 18.4 `EXPLAIN` plans, MVI NLU (`0.373 ms` p50) and `DialogueManager` (`2.336 ms` p50, `1706.093 ms` p99 cold spike), and React entry bundle (`815.47 kB` / `248.42 kB` gzip).
- **Phase 1.3B:** Implemented 30s TTL `resolvePermissions()` cache + invalidation, added `idx_patients_hospital_created_at`, and lazy-loaded `firebase` + `VikrantVoiceWidget` (cutting entry JS by **59.3%** to `332.00 kB` / `103.79 kB` gzip).
- **Phase 1.3C:** Cached `usesPrismaAppointmentTables(dbPool)` (`WeakMap` 60s TTL), parallelized `checkAvailability` queries when `doctorId` is supplied, and added `RBAC_PERMISSION_CACHE_TTL_MS` clamping (`0..60_000`). Reduced serial p50 latencies by **25.1%–45.3%** (`18.36–22.61 ms`) and 20-concurrent `/api/doctors` burst to `124.73 ms` (`160.3 req/s`, `0` errors).

---

## 2. Genuine Bottlenecks vs. Small-Table Scans & Benchmark Artefacts

### Genuine Remaining Bottlenecks (Evidence-Backed)
1. **Sequential User + Role Queries in `AUTH_ENABLED=true` Path (`backend/src/services/rbac.service.js`, `backend/src/repositories/rbac.repository.js`):**
   - `getOrProvisionUser()` executes `findUserBySubject(subject)` and then `listRolesForUser(user.id)` sequentially on every authenticated request (in addition to `verifyAccessToken()`'s `revoked_tokens` check).
   - **Impact:** Adds 1 unnecessary PostgreSQL round-trip on every `AUTH_ENABLED=true` request without any security justification (both tables can be joined in one read query).
2. **Multi-Instance RBAC Matrix Cache Staleness Risk (`rbac.service.js`):**
   - `invalidatePermissionsCache()` clears only the local Node.js worker's `Map`; across multiple workers/pods, `role_permissions` changes can lag up to `RBAC_PERMISSION_CACHE_TTL_MS` (default `30s`) unless `RBAC_PERMISSION_CACHE_TTL_MS=0` is set.
3. **MVI Cold-Turn Tail Latency (`mvi/dialogue_manager.py`, `mvi/api.py`) & Unmeasured `STTService`:**
   - `DialogueManager.process_turn` showed `p50 = 2.336 ms` / `p95 = 4.981 ms`, but `p99 = 1706.093 ms` on cold initialization. `STTService` (`faster_whisper`) remains unmeasured in this environment.
4. **Frontend Secondary Media & 3D Route Assets (Deferred from 1.3B):**
   - `Geo3DVisualization-*.js` (`1,047.71 kB` / `288.67 kB` gzip) and 5 static JPEGs (`533–656 KiB` each, `~3.0 MiB` in PWA precache) affect `/geo-intelligence` and Workbox install size, though not initial entry JS (`332.00 kB`).

### Non-Bottlenecks & Benchmark Artefacts (Do Not Over-Optimize)
- **Small-Table `Seq Scan`s:** `listDoctors` (`0.027 ms` on 50 rows) and `patientsList` default planner choice (`0.125 ms` on 500 rows) are normal PostgreSQL cost-based choices; `idx_patients_hospital_created_at` is already present for larger tables (`Bitmap Index Scan` `0.012 ms` verified).
- **50-Request `availability` Burst (`37` HTTP `429`s in `task-2291`):** Triggered by `apiLimiter`'s `300 req / 15 min` cumulative cap across the benchmark run—not a database or event-loop failure.
- **Event-Loop Delay `p50 = 12.73 ms`:** Reflects `monitorEventLoopDelay({ resolution: 10 })` timer granularity (`>= 10 ms`) rather than CPU saturation (`cpu_user_ms: 797`, `heap_used_mb: 35.7 MB`).
- **Connection Pool (`max: 20`):** `pool.connect()` wait under 20 concurrent requests was `0.28 ms` p50 / `0.29 ms` max—no pool-size increase needed.

---

## 3. Security & Correctness Guardrails (Non-Negotiable)

Any Phase 1.3D change **must preserve**:
- Uncached, authoritative `verifyAccessToken()` (`revoked_tokens` DB check), `is_active`, `users.patient_id` DB mapping, and immediate user-role revocation.
- Fail-closed authorization (`401` / `403`) and hospital tenant isolation (`enforceTenantBoundary`).
- Booking conflict protection, `FOR UPDATE` locking, idempotency payload-hash validation, and `auditWarning` surfacing.
- PHI-free logging and SQLite `SessionStore` `(subject, session_id)` isolation in MVI.

---

## 4. Proposed Measurable Acceptance Criteria

| Target | Baseline / Current | Phase 1.3D Target | Verification Method |
|---|---|---|---|
| `AUTH_ENABLED=true` DB queries in `getOrProvisionUser` | 2 sequential queries (`findUserBySubject` + `listRolesForUser`) | **1 query** for existing provisioned users (`LEFT JOIN` user+roles) | Unit/mocked pool query counter + disposable PG 18.4 benchmark |
| Auth-enabled `GET /api/doctors` & `/api/appointments` p50 | Not yet benchmarked under `AUTH_ENABLED=true` | Measure baseline & achieve **>= 15% p50 reduction** vs 2-query path | Disposable PG 18.4 + signed test JWTs |
| MVI `DialogueManager` cold-turn `p99` | `1706.093 ms` (first-turn init) | **< 25 ms** after lifespan warmup | MVI Python latency script (`n = 100`) |
| Regression Suites | 242 Express, 24 PG 18.4, 116 Frontend, 76 MVI non-STT | **0 regressions** across all suites | `npm --prefix backend test`, disposable PG 18.4, `npm test`, `pytest` |

---

## 5. Recommended Phase 1.3D Implementation Scope

**Scope (Bounded, Low-Risk, Zero Paid Dependencies):**
1. **Single-Query User+Role Resolution (`backend/src/repositories/rbac.repository.js`, `backend/src/services/rbac.service.js`):**
   - Add `findUserWithRolesBySubject(subject)` using a single `LEFT JOIN user_roles` + `LEFT JOIN roles` query (`ARRAY_AGG`), eliminating 1 sequential DB round-trip per `AUTH_ENABLED=true` request while keeping user role assignments, `is_active`, and `patient_id` completely uncached and immediately revocable.
   - Preserve `findUserByEmail` fallback for legacy Part-1 users and `upsertUserFromToken` for first-login provisioning.
2. **Auth-Enabled Benchmark & RBAC Regression Tests (`backend/tests/`):**
   - Verify immediate role revocation, disabled-user (`is_active = false`) rejection, `patient_id` mapping, and `RBAC_PERMISSION_CACHE_TTL_MS=0` behavior.
3. **MVI Lifespan Warmup (`medicare-voice-intelligence/mvi/api.py`):**
   - Perform a lightweight read-only NLU/dialogue warmup (`classify_intent` + `extract_entities` + `DialogueManager()`) during FastAPI startup so the first patient request avoids the `1.7s` cold-init spike.

*(Frontend `Geo3DVisualization` chunk splitting and JPEG/WebP re-encoding remain cleanly separated as an optional frontend media optimization task outside this backend/MVI scope.)*

**Estimated Effort & Testing:** ~3 files modified + 1–2 targeted test additions; verified with `npm --prefix backend test`, disposable PG 18.4 (`appointments.test.js`, `phase1IntegrationHardening.test.js`, `migrationAndTenantSafety.test.js`, `rbacCache.test.js`), `npm test`, and MVI `pytest`.

---

## Implementation Readiness Verdict: **GO** (awaiting explicit approval before Phase 1.3D implementation)
