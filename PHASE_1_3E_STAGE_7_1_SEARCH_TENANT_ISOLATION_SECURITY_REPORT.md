# MediCare Pro — Phase 1.3E Stage 7.1: Search Tenant-Isolation Security Verification Report

**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Branch / Baseline HEAD:** `feat/medicare-voice-intelligence-integration` (`08c54794c84c8ba9194d38fd78e0c164dfc423fe`)  
**Staged Deletions Preserved:** `70` `backend/.pgdata/*` index deletions  
**Mode:** Audit, Adversarial Reproduction & Remediation Proposal Only (no source, schema, migration, or live DB modifications)

---

## 1. Executive Summary

Adversarial testing against `GET /api/search` (`backend/src/controllers/search.controller.js`) **confirmed a High-severity cross-tenant data exposure (Broken Object/Tenant Level Authorization)** vulnerability.

While `authenticate` (`backend/src/middleware/auth.js`) and `enforceTenantBoundary` (`backend/src/services/tenantGuard.service.js`) populate `req.hospitalId` and block explicit `?hospitalId=` tampering with HTTP `403`, `advancedSearch` in `search.controller.js` joins `ai_analyses a JOIN prescriptions p ON p.id = a.prescription_id` **without** calling `resolveTenantListContext(req)` or filtering `p.hospital_id`. Consequently, any authenticated user with `prescription:read` in Hospital A can search, enumerate, and paginate Hospital B's patient names, doctor names, diagnoses, extracted medicines, and prescription filenames.

**Recommendation:** **NO-GO** for production rollout or Stage 7 `pg_trgm`/`UNION` search optimization until `search.controller.js` enforces `resolveTenantListContext(req)` (`p.hospital_id` scoping) and passes cross-tenant regression tests.

---

## 2. Architecture & Tenant-Context Tracing

1. **Route (`backend/src/routes/search.routes.js:9`):**
   `router.get('/', authenticate, requirePermission(PERMISSIONS.PRESCRIPTION_READ), advancedSearch);`
2. **Authentication & Boundary Middleware (`backend/src/middleware/auth.js:97, 181` & `tenantGuard.service.js:78-108`):**
   - `authenticate` extracts `req.hospitalId = claims.hospitalId || user?.hospital_id || null`.
   - `enforceTenantBoundary` rejects requests only if the client explicitly supplies a conflicting `X-Hospital-Id` header, `hospitalId` query param, or body field (`403 CROSS_TENANT_ACCESS`).
3. **Standard Enterprise Pattern (`backend/src/controllers/prescriptions.controller.js:287-303`):**
   - Calls `const { hospitalId, platformAdmin, strictMode } = resolveTenantListContext(req);` (`tenantGuard.service.js:146-163`), which throws `403 CROSS_TENANT_ACCESS` when `STRICT_TENANT_ISOLATION=true` and a non-admin authenticated user lacks `hospitalId`, and appends `p.hospital_id = $N` (or `(p.hospital_id = $N OR p.hospital_id IS NULL)` when `!strictMode`).
4. **Gap in `search.controller.js:22-108`:**
   - Never imports or calls `resolveTenantListContext(req)` (nor `isPatientScopedCaller` / `requireVerifiedPatientId`).
   - Both `listQuery` and `countQuery` join `prescriptions p ON p.id = a.prescription_id`, but `conditions` contains **zero** `p.hospital_id` predicates.

---

## 3. Vulnerability Verification Evidence (Isolated In-Memory PGlite)

Executed against live Express `app` (`AUTH_ENABLED=true`, `STRICT_TENANT_ISOLATION=true`) with synthetic Hospital A (`Alice-HospA`, `Dr-HospA`, `Asthma-HospA`, `Metformin-HospA`, `rx_hospA.png`) and Hospital B (`Bob-HospB`, `Dr-HospB`, `Pericarditis-HospB`, `Zolpidem-HospB` / `Ambien-HospB`, `rx_hospB.png`):

| # | Scenario | Caller | Request | Observed Response | Expected Secure Behavior | Result |
|---|---|---|---|---|---|---|
| 1 | Hospital A searches own patient | Doc A (`hA`) | `?patientName=Alice-HospA` | `200`, `count: 1`, `['Alice-HospA']` | `200`, `['Alice-HospA']` | **PASS** |
| 2 | Hospital B searches own patient | Doc B (`hB`) | `?patientName=Bob-HospB` | `200`, `count: 1`, `['Bob-HospB']` | `200`, `['Bob-HospB']` | **PASS** |
| 3a | Hospital A searches Hospital B patient (`patientName`) | Doc A (`hA`) | `?patientName=Bob-HospB` | `200`, `count: 1`, `['Bob-HospB']`, `['rx_hospB.png']` | `200`, `count: 0`, `[]` | **FAIL (LEAK)** |
| 3b | Hospital A searches Hospital B patient (`q`) | Doc A (`hA`) | `?q=Bob-HospB` | `200`, `count: 1`, `['Bob-HospB']`, `['rx_hospB.png']` | `200`, `count: 0`, `[]` | **FAIL (LEAK)** |
| 4a | Hospital A searches Hospital B doctor (`doctorName`) | Doc A (`hA`) | `?doctorName=Dr-HospB` | `200`, `count: 1`, `['Bob-HospB']` | `200`, `count: 0`, `[]` | **FAIL (LEAK)** |
| 4b | Hospital A searches Hospital B diagnosis (`diagnosis`) | Doc A (`hA`) | `?diagnosis=Pericarditis-HospB` | `200`, `count: 1`, `['Bob-HospB']` | `200`, `count: 0`, `[]` | **FAIL (LEAK)** |
| 5a | Cross-tenant medicine (`generic_name`) | Doc A (`hA`) | `?medicineName=Zolpidem-HospB` | `200`, `count: 1`, `['Bob-HospB']` | `200`, `count: 0`, `[]` | **FAIL (LEAK)** |
| 5b | Cross-tenant medicine (`matched_as`) | Doc A (`hA`) | `?medicineName=Ambien-HospB` | `200`, `count: 1`, `['Bob-HospB']` | `200`, `count: 0`, `[]` | **FAIL (LEAK)** |
| 6 | Missing tenant context (`hospitalId: null`, strict) | Doc NT (`null`) | `?q=Bob-HospB` | `200`, `count: 1`, `['Bob-HospB']` | `403 CROSS_TENANT_ACCESS` | **FAIL (OPEN)** |
| 7a | Unauthenticated request | None | `?q=Bob-HospB` | `401 UNAUTHORIZED` | `401` | **PASS** |
| 7b | Tampered `hospitalId` query param | Doc A (`hA`) | `?q=Bob-HospB&hospitalId=<hB>` | `403 CROSS_TENANT_ACCESS` | `403` | **PASS** |
| 7c | Empty query (enumerate all records) | Doc A (`hA`) | `GET /api/search` | `200`, `total: 2`, `['Bob-HospB', 'Alice-HospA']` | `200`, `total: 1`, `['Alice-HospA']` | **FAIL (LEAK)** |

---

## 4. Affected Query Inventory & Root-Cause Analysis

- **Affected Queries (`backend/src/controllers/search.controller.js`):**
  1. `listQuery` (`lines 87-102`): Returns `patient_name`, `doctor_name`, `diagnosis`, `original_filename`, `medicine_names` (`extracted_medicines`) across all tenants.
  2. `countQuery` (`line 103`): Returns `pagination.total` across all tenants (indirect existence/count disclosure).
- **Root Cause:** `search.controller.js` was implemented in Part 2 before `tenantGuard.service.js` multi-tenant scoping was added, and unlike `prescriptions.controller.js`, was never updated to call `resolveTenantListContext(req)` and constrain `p.hospital_id`.

---

## 5. Proposed Remediation (Not Yet Implemented)

1. **Enforce `resolveTenantListContext(req)` in `advancedSearch` (`backend/src/controllers/search.controller.js`):**
   ```js
   const { hospitalId, platformAdmin, strictMode } = resolveTenantListContext(req);
   if (!platformAdmin && hospitalId) {
     values.push(hospitalId);
     conditions.push(
       strictMode
         ? `p.hospital_id = $${idx}`
         : `(p.hospital_id = $${idx} OR p.hospital_id IS NULL)`
     );
     idx++;
   }
   ```
   - Also check `isPatientScopedCaller(req)` / `requireVerifiedPatientId(req)` so if a `patient` role ever holds `prescription:read`, results are additionally restricted to `p.patient_id = $<patientIdx>` (fail-closed `403` if unmapped).
2. **Preserve API Contract:** Exact same `res.json({ success: true, data, pagination })` structure and same-tenant / `platform_admin` behavior.
3. **Regression Test Strategy:** Add a dedicated test suite covering all 12 scenarios above (Hospital A own, Hospital B own, Hospital A → Hospital B across `patientName`, `doctorName`, `diagnosis`, `medicineName` generic/matched, `q`, empty search, missing tenant under `STRICT_TENANT_ISOLATION=true`, patient-scoped isolation, `401`, `403` tampered param) and assert `pagination.total` leaks zero cross-tenant counts.
4. **Security Acceptance Criteria:** `0` cross-tenant rows or counts returned across all search branches; `403 CROSS_TENANT_ACCESS` for missing tenant context when `STRICT_TENANT_ISOLATION=true`; full `npm --prefix backend test` passes (`0` failures).

---

## 6. Final Safeguard Verification & Decision

- `HEAD` unchanged: `08c54794c84c8ba9194d38fd78e0c164dfc423fe`
- Staged deletions preserved: `70` `backend/.pgdata/*` deletions
- Application files, schemas, migrations, and live `medicare_pro` modified: `0`
- **Decision:** **NO-GO** for Stage 7 index/UNION rollout until this confirmed tenant-isolation vulnerability in `search.controller.js` is remediated and verified. Awaiting your explicit approval to implement the fix.
