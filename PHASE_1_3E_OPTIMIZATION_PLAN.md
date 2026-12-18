# MediCare Pro — Phase 1.3E Optimization Plan

**Branch:** `feat/medicare-voice-intelligence-integration`  
**Recommendation:** **CONDITIONAL GO** *(no optimizations implemented yet; awaiting review)*

---

## Prioritized Candidate Optimizations (Evidence-Based)

| Priority | Target | Finding (Measured) | Proposed Optimization | Expected Impact | Risks / Guardrails |
|---:|---|---|---|---|---|
| **P1** | `analytics.controller.js` (`GET /api/analytics/dashboard`) | `9` warm DB queries per request (`7` analytics queries + `2` auth) | Parallelize independent tenant-scoped analytics queries (`Promise.all`) or combine summary counts into fewer round-trips | Cuts `analytics` DB round-trips & tail latency under concurrency | Preserve exact JSON response shape and tenant `hospital_id` filtering |
| **P2** | `backend/src/db/` (additive index migration) | `prescriptionsList` (`Filter: hospital_id`), `analyticsCounts` (`Seq Scan` `1.216 ms`), `searchIlike` (no trigram index) | Add `idx_prescriptions_hospital_created_at ON prescriptions (hospital_id, created_at DESC)` and `idx_prescriptions_hospital_status ON prescriptions (hospital_id, status)` | Prevents multi-tenant filter scans as `prescriptions` scales past 50k+ rows | Do not touch `reconcile_medicare_pro.sql` or live `medicare_pro`; verify on disposable PG 18.4 |
| **P3** | `medicare-voice-intelligence` STT profiling | `faster_whisper` missing in system Python 3.11 | Run MVI `/transcribe` + `/converse` load test in the target STT virtualenv/GPU host | Establishes real-world audio-to-booking RTF & concurrency limits | Required before production Voice rollout |

---

## Recommendation: **CONDITIONAL GO**
- **GO** for P1 (`analytics` query parallelization/consolidation) and P2 (additive `prescriptions` tenant indexes) on disposable PG 18.4, preserving all RBAC, tenant-isolation, and Git safeguards.
- **Conditional** on keeping live `medicare_pro` untouched and completing MVI `faster_whisper` STT profiling in a runtime with `faster_whisper` installed before production Voice sign-off.
