# MediCare Pro — Phase 1.3A Optimization Plan

**Branch:** `feat/medicare-voice-intelligence-integration`  
**Recommendation for Phase 1.3B:** **GO**

---

## Prioritized Implementation Roadmap (Phase 1.3B)

| Priority | Target | Optimization | Expected Impact | Guardrails |
|---:|---|---|---|---|
| **P1** | `backend/src/services/rbac.service.js` | Add short-TTL (30–60s) in-memory cache for `resolvePermissions(roles)` with explicit invalidation on RBAC role/permission updates | Removes 1 DB round-trip per HTTP request (`AUTH_ENABLED=false` and `true`) | Never cache `revoked_tokens` or bypass `is_active` / tenant checks |
| **P2** | `src/App.jsx`, `src/context/AuthContext.jsx` | Dynamically import `firebase/auth` & `./firebase` only when demo mode is active; lazy-load `VikrantVoiceWidget` | Shrinks `index` entry chunk (`815.47 kB`) by ~100–200 kB+ | Preserve OIDC PKCE flow and all existing frontend unit tests |
| **P3** | `backend/src/db/` (new additive migration) | Add `idx_patients_hospital_created_at ON patients(hospital_id, created_at DESC)` | Eliminates `Seq Scan + Sort` on paginated patient lists at scale | Never edit `reconcile_medicare_pro.sql`; test repeatability on disposable PG 18.4 |
| **P4** | `vite.config.js` & `src/assets/` | Configure `manualChunks` for `three`/`deck.gl` and compress/WebP-convert 5 static JPEGs (`~3.0 MiB`) | Cuts PWA precache size (`3589 KiB`) and `/geo-intelligence` load time | Verify `vite build` and all 116 frontend tests pass |
| **P5** | `medicare-voice-intelligence/mvi/api.py` | Warm NLU/dialogue regex paths at FastAPI startup; benchmark `STTService` in an environment with `faster_whisper` installed | Eliminates `1.7s` cold-turn p99 spike and completes STT baseline | Preserve PHI-free logging and SQLite `SessionStore` semantics |

---

## Phase 1.3B Readiness Verdict: **GO**

All four audit areas (Express, PostgreSQL 18.4, MVI, React) have reproducible baselines, verified bottlenecks, and bounded, low-risk optimizations that preserve RBAC, tenant isolation, idempotency, and audit logging.
