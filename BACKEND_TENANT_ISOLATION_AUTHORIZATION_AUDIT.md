# MediCare Pro — Backend Tenant Isolation & Authorization Audit

**Audit type:** READ-ONLY (no source files, schemas, records, env vars, roles, or git state were modified)
**Branch:** `feat/medicare-voice-intelligence-integration`
**Date:** 2026-12-19
**Scope:** Multi-hospital tenant isolation, patient data privacy (IDOR/BOLA), RBAC, authorization and database query enforcement across the Node.js/Express backend (`backend/src`).

> **Note on evidence:** Every finding below cites exact file paths and line numbers from the current working tree. Findings are labeled **CONFIRMED** (code path verified by direct inspection; exploitability stated explicitly) or **POTENTIAL** (theoretical concern requiring configuration/environment validation). Line numbers were verified by the lead auditor for all core/billing/auth/RBAC/analytics/search findings and spot-checked for module findings.

---

## 1. Executive Summary

The backend has a **mature, deliberate security architecture** for tenant isolation: a central `tenantGuard.service.js`, consistent patient self-scope checks on read paths, parameterized SQL everywhere, fail-closed production authentication, and a substantial regression test suite (271 tests, all passing on the audit date).

However, the audit identified **one systemic root-cause vulnerability** that degrades much of that protection under realistic configuration states, plus several distinct authorization gaps:

1. **[CRITICAL] Tenant enforcement fails OPEN when the caller has no hospital context.** Every list query drops its `hospital_id` predicate, and `assertTenantOwnership()` becomes a no-op, whenever the authenticated user lacks a hospital binding — and **no application code ever writes `users.hospital_id`**, while the Keycloak `hospital_id` JWT claim requires a manually-configured protocol mapper. In the default/unconfigured state (the state a fresh deployment is in), **authenticated staff can read, list, export and modify records across all hospitals**. `STRICT_TENANT_ISOLATION` (the mitigation) defaults to `false` and is **not required in production** by config validation.

2. **[HIGH] RBAC role management is cross-tenant** — because `users.hospital_id` is always NULL, `assertTenantOwnership()` never blocks role list/assign/revoke against users of other hospitals.

3. **[HIGH, non-production] An unauthenticated dev-token endpoint** mints tokens with arbitrary roles including `platform_admin`, and first-login seeding **persists those roles into the database** — reachable on any staging/dev host where `KEYCLOAK_JWKS_URI` is unset.

4. **[MEDIUM] Distinct logic gaps:** approval `required_role` is never enforced at decision time; `DELETE /api/prescriptions/:id` lacks the patient self-scope check its sibling read endpoints have; appointment booking accepts an arbitrary foreign `patientId`; cross-tenant checksum dedupe leaks another hospital's upload ID/filename and lets tenants block each other's uploads; `resolvePermissions()` fails open to hardcoded defaults (all permissions for admin roles) on DB error or empty result.

**Bottom line:** the codebase is *not* yet safe for multi-hospital production use until finding **V-1** (and its root cause) is remediated and `STRICT_TENANT_ISOLATION` is enforced by default. Passing unit tests do not demonstrate production security: the existing suites never exercise the "authenticated staff member without a hospital claim" state, which is precisely the state the default provisioning code produces.

---

## 2. Validation Performed

| Action | Result |
|---|---|
| Full existing test suite (`npm test`, in-memory PGlite — no production data, no migrations, no env changes) | **271 tests, 266 passed, 0 failed, 5 skipped** (skips are environment-dependent: Ghostscript/PaddleOCR/`TEST_DATABASE_URL` — none security-related) |
| Direct code inspection of tenant guard, auth, Keycloak adapter, RBAC, billing, analytics, search, notifications, geo/health, workflow bootstrap | Done by lead auditor |
| Module audits (prescriptions/pharmacy, lab/approvals/versioning, patients/appointments/timeline/biometric, AI modules) | Done via 4 read-only sub-audits; key claims spot-checked by lead auditor against source |
| SQL injection sweep (dynamic SQL, `ORDER BY`, `DELETE`/`UPDATE` by ID) | No injection found; all queries parameterized (see §6) |

No destructive commands, migrations, cleanup scripts, role modifications, or environment variable changes were performed. No production data or patient information was accessed.

---

## 3. Confirmed Vulnerabilities

### V-1 — [CRITICAL] Tenant enforcement fails open when caller has no hospital context (systemic)

**Root cause chain (all verified):**

| # | Location | Behavior |
|---|---|---|
| a | `backend/src/repositories/rbac.repository.js:40-51` | `upsertUserFromToken()` inserts `users` **without `hospital_id`**. Grep across `backend/src` shows **no code path ever writes `users.hospital_id`** (column exists: `src/db/schema_multitenant.sql:65`, `reconcile_medicare_pro.sql:127`). |
| b | `backend/src/middleware/auth.js:97` (and `:181`) | `req.hospitalId = claims.hospitalId \|\| user?.hospital_id \|\| null` → for provisioned users this resolves **only** from the JWT. |
| c | `backend/src/services/tenantGuard.service.js:119-134` | `extractTenantIdFromClaims()` only accepts `hospital_id`/`hospitalId`/`tenant_id`/`tenantId` claims. Such a claim exists only if a Keycloak protocol mapper is configured **manually** (`docs/HOSPITAL_PILOT_OPERATIONS.md:16`) — no realm export in the repo configures it. |
| d | `backend/src/services/tenantGuard.service.js:181-203` | `assertTenantOwnership()`: throws only when `userHospitalId && resourceHospitalId` both non-NULL and mismatched (`:188`). **If the caller has no hospital → no-op for every record.** NULL-resource rows allowed unless `STRICT_TENANT_ISOLATION=true` (`:196-202`). Platform admin bypasses entirely (`:182`). |
| e | `backend/src/services/tenantGuard.service.js:210-226` | `resolveTenantListContext()` rejects missing hospital context **only when** `strictMode && authEnabled && !platformAdmin` (`:218`). Default `STRICT_TENANT_ISOLATION=false` → missing context is accepted. |
| f | `backend/src/services/tenantGuard.service.js:142-146` | `enforceTenantBoundary()` (header/query/body tamper check) also skips when `userHospitalId` is null. |
| g | `backend/src/config/env.js:214-253` | Production validation requires `AUTH_ENABLED=true` and JWKS URI, but **does not require `STRICT_TENANT_ISOLATION=true`** — production can run with tenant enforcement in this fail-open state. |

**Affected list/export queries — the `hospital_id` predicate is silently dropped when `hospitalId` is null:**

| Module | File:line |
|---|---|
| Billing invoices + summary | `repositories/billing.repository.js:90-116` (esp. `:97`), `:144-165` |
| Prescriptions list + export | `repositories/prescriptions.repository.js:101-108`, `:136-143` |
| Patients list + export | `repositories/patients.repository.js:94-101` |
| Search | `repositories/search.repository.js:40-48` |
| Approval queue | `repositories/approval.repository.js:45-52` |
| Analytics dashboard | `repositories/analytics.repository.js:6-13` |
| Prescription uploads list + export | `repositories/prescriptionUploads.repository.js:120-127` |
| Appointments (Prisma schema mode) | `services/appointments.service.js:44-51` + `repositories/appointments.repository.js:256-267` (list), `:269-282` (get-by-id), cancel/reschedule locks `services/appointments.service.js:626-628`, `:704-706` |
| Shared helper | `services/tenantGuard.service.js:102-112` (`buildHospitalScopeClause` returns `''` when `!hospitalId`) |

**Affected by-ID paths:** every controller relying on `assertTenantOwnership()` becomes a no-op for a hospital-less caller — billing get/update (`controllers/billing.controller.js:139`, `:163`), prescriptions get/delete/document/audit (`controllers/prescriptions.controller.js:361`, `:388`, `:430`, `:459`), lab reports (`controllers/labReports.controller.js:44`), approvals + versioning (`controllers/approval.controller.js:29-30`, `controllers/versioning.controller.js:9,16,23,35`), RBAC (see V-2), pharmacy (`controllers/pharmacy.controller.js:27`), patients sub-routes via `assertPatientTenantAccess` (`services/patients.service.js:60`).

**Exploitability:** An authenticated staff user (any role with the relevant `requirePermission`) whose JWT carries no `hospital_id` claim and whose `users.hospital_id` is NULL — **the default state produced by the application's own provisioning code** — can:
- `GET /api/billing/invoices`, `/api/patients`, `/api/prescriptions`, `/api/prescription-uploads`, `/api/search`, `/api/analytics/dashboard`, `/api/approvals`, `/api/appointments` → receive **all hospitals' rows** (non-strict mode also includes legacy NULL-hospital rows).
- Read/update/delete **any record by ID** across all hospitals (no tenant predicate anywhere in the chain).
- Export up to 5,000 cross-tenant records (`utils/dataExport.js:7`).

**Impact:** Full multi-tenant confidentiality breach of PHI (patients, prescriptions, invoices, lab reports, AI analyses, approvals), plus cross-tenant data integrity (status changes, deletes). This is the highest-severity finding of the audit.

**Remediation (summary — full plan in §8):**
1. Make missing tenant context **fail closed** for non-platform, authenticated callers (not only under `STRICT_TENANT_ISOLATION`), or require `STRICT_TENANT_ISOLATION=true` at production startup in `config/env.js`.
2. Populate `users.hospital_id` server-side during Keycloak provisioning and treat the DB value as authoritative; reject tokens whose tenant claim conflicts with it.
3. Add an integration test for "authenticated staff without hospital claim" on every list and by-ID endpoint (currently untested — see §7).

---

### V-2 — [HIGH] RBAC role management is cross-tenant (role list / assign / revoke)

- **Location:** `backend/src/controllers/rbac.controller.js:53-58` (`listUserRoles`), `:60-80` (`assignRole`), `:82-97` (`revokeRole`) — all gate on `assertTenantOwnership(req, targetUser, 'user account')` at `:55`, `:70`, `:87`.
- **Why it fails:** target lookup is `SELECT * FROM users WHERE id = $1` (`repositories/rbac.repository.js:3-6`), and `users.hospital_id` is **never written by application code** (V-1a) → `resourceHospitalId` is always NULL → `assertTenantOwnership` no-ops in default mode (`tenantGuard.service.js:188` requires both sides non-NULL; the NULL-check at `:196-202` only runs in strict mode).
- **Exploitability:** Any principal holding `admin`/`hospital_admin`/`platform_admin` (route gate `routes/rbac.routes.js:18,23-26`) can list, grant, or revoke roles for **users belonging to any other hospital**. Confirmed by code path; partially masked in tests because test fixtures set `users.hospital_id` explicitly (`tests/module1CriticalContracts.test.js:46-54`).
- **Compounding (P-2):** `assignRole` blocks `system` (`:63-65`) and platform-wide roles for non-platform-admins (`:66-68`), but a tenant `hospital_admin` can assign the global `admin` role (all default permissions, `config/roles.js:50`) to any user, including themselves.
- **Impact:** Cross-tenant privilege escalation and role manipulation; horizontal and vertical privilege gains in the RBAC control plane.
- **Remediation:** Deny when the target user's `hospital_id` is NULL or differs from the caller's (strict-by-default for the control plane); require platform-admin for any target whose tenant is unknown; consider binding role grants to Keycloak groups instead of app-local roles.

---

### V-3 — [HIGH, non-production] Unauthenticated dev-token endpoint mints arbitrary roles and persists them

- **Location:** `backend/src/routes/rbac.routes.js:20` — `router.post('/dev-token', issueDevToken);` with **no `authenticate`** (rate-limited only, `app.js:109`).
- **Controller:** `controllers/rbac.controller.js:105-124` — blocked only when `isProductionEnv()` (`:106`) or `KEYCLOAK_JWKS_URI` configured (`:109`). `ALLOWED_DEV_ROLES` excludes only `system` (`:11-13`) → **`platform_admin` is mintable** with an arbitrary client-chosen `hospitalId` (`:117`, `:122`).
- **Persistence:** the minted token's roles are seeded into `user_roles` on first login (`services/rbac.service.js:100-108`), and the client-chosen `hospital_id` claim becomes the tenant identity for every subsequent request (`middleware/auth.js:97`).
- **Exploitability:** Any unauthenticated caller who can reach a non-production deployment (staging, dev laptop exposed to a network, CI runner) where `KEYCLOAK_JWKS_URI` is unset can obtain a persistent `platform_admin` account with a self-chosen tenant. Production is protected by `env.js:221-226` (requires auth + JWKS) and `rbac.controller.js:106`.
- **Impact:** Full tenant and platform takeover on non-production environments that may hold real (pilot) data.
- **Remediation:** Require `authenticate` + platform-admin role for dev-token issuance, or remove the endpoint entirely once Keycloak exists; exclude `platform_admin` from `ALLOWED_DEV_ROLES`; make the endpoint disabled whenever `AUTH_ENABLED=true` (not only when JWKS is set).

---

### V-4 — [MEDIUM, non-production] Unauthenticated access to `/api/prescription-uploads` in dev mode

- **Location:** `backend/src/middleware/ocrAccess.js:66-68` — when `AUTH_ENABLED=false` and non-production, `ocrAccess` calls `next()` **without invoking `authenticate`**, leaving `req.user/roles/hospitalId` undefined; `requireRole`/`requirePermission` are no-ops in this mode (`middleware/authorize.js:19-22`, `:39-42`).
- **Effect:** upload, list, export, document download, audit, review, rematch, and **delete** endpoints (`routes/prescriptionUploads.routes.js:100-124`) are reachable without any identity. Production fails closed (`ocrAccess.js:47-56` → 503; `authorize.js:20`).
- **Impact:** Unauthenticated PHI access on non-production hosts. Documented in code comments, but flagged because staging deployments frequently run with `AUTH_ENABLED=false` "temporarily".
- **Remediation:** Attach a dev-scoped identity (as `authenticate` does) or gate the router on `AUTH_ENABLED=true`; add a config warning/failure when `NODE_ENV!=production` and `AUTH_ENABLED=false` while `STRICT_TENANT_ISOLATION` is unset.

---

### V-5 — [MEDIUM] Approval `required_role` is never enforced at decision time

- **Location:** `backend/src/services/approval.service.js:67-109` (`decide`) — re-fetches the request (`:70-71`), checks only `status` (`:72`), writes the decision (`:75`). Grep across `src` shows `required_role` is read **only** as a queue-visibility filter (`repositories/approval.repository.js:41-44`) and written at `:11`, `:89`.
- **Effect:** Any holder of `approval:decide` — by default **doctor and pharmacist** (`config/roles.js:54`, `:61`) — can approve/reject requests whose `required_role` is `hospital_admin` (or any other role), and vice versa. The only gate is the route permission (`routes/approval.routes.js:33`).
- **Exploitability:** Confirmed logic gap; requires only legitimate `approval:decide` holders. Approval side effects include invoice void/refund and dispensation release (`src/workflowBootstrap.js:16-31`).
- **Impact:** Breakdown of separation of duties in the approval workflow; unauthorized release of medicines / voiding of invoices within the tenant.
- **Remediation:** Enforce `required_role` in `decide()` (compare against `req.roles`, with admin-override policy decided explicitly), or remove `required_role` from the schema to avoid a false sense of control.

---

### V-6 — [MEDIUM] `DELETE /api/prescriptions/:id` lacks patient self-scope enforcement

- **Location:** `backend/src/controllers/prescriptions.controller.js:379-411` — loads record (`:382`), calls only `assertTenantOwnership` (`:388`), then hard-deletes (`:390`). No `isPatientScopedCaller`/`requireVerifiedPatientId` check, unlike every sibling read path (`:354-357` get, `:423-426` audit, `:451-454` document).
- **Repository:** `repositories/prescriptions.repository.js:168-170` — `DELETE FROM prescriptions WHERE id = $1` (no tenant predicate).
- **Exploitability:** Gated by `requirePermission(PRESCRIPTION_WRITE)` (`routes/prescriptions.routes.js:27`), which the default matrix denies to `patient`. Becomes exploitable if (a) the DB `role_permissions` matrix grants `prescription:write` to a patient-linked account, or (b) a user holds `patient` + a write-granting role. **Confirmed logic gap; conditional exploitability.**
- **Impact:** Cross-patient (and, with V-1, cross-tenant) destructive deletion of medical records **and their underlying files** (`:392-396`).
- **Remediation:** Add the same 3-line self-scope guard used at `:354-357`; consider soft-delete for clinical records.

---

### V-7 — [MEDIUM] Appointment booking accepts an arbitrary foreign `patientId`

- **Location:** `backend/src/controllers/appointments.controller.js:43-75` — for staff, `effectivePatientId = requestedPatientId || actor.patientId` (`:61`) with **no `assertPatientTenantAccess()` call** (contrast `patients.service.js:51-62` used by billing/lab/timeline/scanner). The service validates only ID shape (`services/appointments.service.js:346`, `:358-361`) and doctor tenancy (`:385-386`, `:464`); the appointment row is stamped with the **caller's** hospital (`:425`).
- **Exploitability:** Confirmed by inspection. Any staff role in the appointments role gate (`routes/appointments.routes.js:18`: admin/doctor/nurse/receptionist/patient/system) can attach another hospital's patient UUID to their own hospital's appointment.
- **Impact:** Cross-tenant data linkage (foreign patient referenced in your tenant's record), schedule manipulation, and privacy probing (existence of patient IDs). Patients themselves are correctly blocked (`:47-58`).
- **Remediation:** Call `assertPatientTenantAccess(req, patientId)` before booking for staff callers (and consider rejecting unknown/foreign patients outright).

---

### V-8 — [MEDIUM] Cross-tenant duplicate-detection disclosure and upload blocking

- **Location:** `backend/src/repositories/preservationUploads` → `repositories/prescriptionUploads.repository.js:22-31` — `findActiveUploadByChecksum()` matches `WHERE checksum_sha256 = $1` **with no `hospital_id` filter**; invoked at `controllers/prescriptionUploads.controller.js:334` (and `:409`).
- **Effect:** The 409 response discloses another tenant's `existingUploadId` and `existingFilename` (`:397-398`, `:415`) — filenames may embed MRNs/patient names — and lets a user at hospital A **prevent** hospital B from uploading a file that already exists anywhere in the system.
- **Exploitability:** Confirmed; requires the attacker to possess the identical file (content-hash match).
- **Impact:** Cross-tenant information disclosure (existence, ID, filename) + cross-tenant integrity/DoS on uploads.
- **Remediation:** Scope the checksum lookup by the caller's `hospital_id`; return a generic duplicate response without foreign identifiers (or only after a tenant match).

---

### V-9 — [MEDIUM] `resolvePermissions()` fails open to hardcoded defaults

- **Location:** `backend/src/services/rbac.service.js:56-64` — on DB error (`:56-58`) **or** when the DB legitimately returns zero rows (`:60`), permissions fall back to `DEFAULT_ROLE_PERMISSIONS`.
- **Why it matters:** (a) an intentional "revoke all permissions from this role" state is indistinguishable from "not yet configured" and is silently undone; (b) during a DB outage, admin roles resolve to **every permission** (`config/roles.js:48-50`, `:80`); (c) the check is on the *combined* role set, so fallback is all-or-nothing.
- **Exploitability:** Confirmed code behavior; exploitation requires DB failure or an empty/revoked matrix — a realistic operational state.
- **Impact:** Unexpected privilege escalation during incidents; failed least-privilege revocations.
- **Remediation:** Fall back only when the `role_permissions` table is empty (fresh-install detection); on DB error, fail closed (deny) for privileged permissions; never restore defaults when the DB answered successfully with zero rows.

---

### V-10 — [LOW] Invoice status update has no patient self-scope check

- **Location:** `backend/src/controllers/billing.controller.js:161-171` — `getInvoice` → `assertTenantOwnership` (`:163`) → update. No `isPatientScopedCaller`/`assertPatientSelfScope` (contrast `getInvoice` at `:118-137`). Repository update has no tenant predicate (`repositories/billing.repository.js:60-67`).
- **Exploitability:** Requires a patient-scoped caller holding `billing:write` (not in the default matrix; DB-configurable). **Conditional.**
- **Impact:** Cross-patient invoice status/amount manipulation within a tenant.
- **Remediation:** Add `assertPatientSelfScope(req, existing.invoice.patient_id)` (or block patient-scoped callers outright, as `createInvoice` does at `:69-71`).

---

### V-11 — [LOW] Audit logs are not tenant-attributed

- **Location:** `backend/src/services/audit.service.js:10-29` — `recordAudit()` never writes `hospital_id`, although the column and index exist (`src/db/schema_multitenant.sql:71`).
- **Impact:** Cross-tenant forensic queries can't be scoped; audit trail integrity/tenant attribution gap (also means audit rows are globally visible to any query path over `audit_logs`).
- **Remediation:** Populate `hospital_id` from `req.hospitalId` (server-derived) in `auditContextFromRequest()`.

---

### V-12 — [LOW] JWT issuer validation is optional even in production

- **Location:** `backend/src/services/keycloakAdapter.service.js:45` (`issuer: authEnv.keycloak.issuer || undefined` → check skipped when unset); `backend/src/config/env.js:230-235` only emits a **warning** when `KEYCLOAK_ISSUER` is unset in production.
- **Impact:** Tokens signed by any realm sharing the JWKS key set (or a compromised sibling issuer) are accepted. Signature algorithm allowlisting (`keycloakAdapter.service.js:10`, `:43-47`) and revocation (`:69-71`) are otherwise solid.
- **Remediation:** Promote to a startup **error** in production.

---

## 4. Potential Vulnerabilities Requiring Further Validation

These are code-verified concerns whose exploitability depends on configuration, Keycloak realm state, or DB data that this read-only audit could not inspect.

| ID | Sev. | Concern | Location | What to validate |
|---|---|---|---|---|
| P-1 | High | **First-login role seeding trusts token roles.** `platform_admin`/`admin` are seedable from JWT realm/client roles on first login and persisted to `user_roles` | `services/rbac.service.js:78-80`, `:100-108`; `services/keycloakAdapter.service.js:76-78` | Keycloak realm: who can obtain tokens carrying `platform_admin`/`admin` realm roles? |
| P-2 | High | **Tenant identity comes solely from the JWT claim** (`users.hospital_id` always NULL) — if the Keycloak mapper reads a user-editable profile attribute, users may self-select their tenant; `enforceTenantBoundary` then only requires overrides to match that self-chosen value | `middleware/auth.js:97`; `services/tenantGuard.service.js:119-134`, `:142-172` | Keycloak realm export: mapper source, attribute write permissions, claim values |
| P-3 | Med | **Approval queue has no patient self-scope filter** — a patient-scoped caller holding `approval:decide` (DB matrix) receives the whole hospital queue | `controllers/approval.controller.js:60-84`; `repositories/approval.repository.js:35-53` | Actual `role_permissions` rows in each environment |
| P-4 | Med | **`/api/prescription-uploads` has zero patient-scoping logic** (no `patient_id` filter anywhere) — safe only because `ROLES.PATIENT` is excluded from the router role list | `repositories/prescriptionUploads.repository.js:93-142`; `routes/prescriptionUploads.routes.js:85-98` | Whether that role list is ever modified operationally |
| P-5 | Med | **DB-outage provisioning fallback** returns token roles (incl. `platform_admin`) and a user with no hospital binding → combined with V-1, transient cross-tenant access | `services/rbac.service.js:112-126` | Frequency/handling of transient DB failures in prod |
| P-6 | Med | **Non-strict mode exposes legacy NULL-hospital rows to every tenant** (documented as staged-migration behavior) | `tenantGuard.service.js:196-202`; all `OR hospital_id IS NULL` clauses (§3 V-1 table) | Whether any production table still contains NULL `hospital_id` rows; timeline to strict mode |
| P-7 | Low | **Biometric registration challenge never consumed/verified** — any authenticated user can register an arbitrary `credentialId` + self-chosen public key for their own account | `controllers/biometric.controller.js:17-26`; `services/biometric.service.js:25-29` | Whether WebAuthn registration is relied upon for any access decision |
| P-8 | Low | **`dispensedBy` is free text from the request body** (audit-attribution spoofing); `pharmacyId` looked up without tenant predicate (benign today — `pharmacies` has no tenant column) | `services/pharmacy.service.js:11`, `:13-16`, `:38` | Whether `dispensedBy` feeds any compliance report |
| P-9 | Low | **Escalation can re-point `required_role` to `patient`/`system`**, hiding pending requests from reviewers; `updateRequiredRole` has no status/tenant predicate (TOCTOU) | `services/approval.service.js:119-120`; `repositories/approval.repository.js:87-93`; `middleware/validateWorkflow.js:9` | Product decision on allowed escalation targets |
| P-10 | Low | **Client-supplied `requiredRole` unvalidated** (arbitrary string → `VARCHAR(50)` overflow → 500) | `controllers/approval.controller.js:38,46`; `middleware/validateWorkflow.js:40-50` | — (code fix regardless) |
| P-11 | Low | **LIKE/ILIKE wildcard injection** (`%`/`_` unescaped) in search and doctor-name filters → scan amplification / over-broad matches | `repositories/search.repository.js:61,65,69,83,104`; `repositories/appointments.repository.js:134,143` | — (billing search already escapes: `billing.repository.js:110`) |
| P-12 | Low | **Patient may DELETE (deactivate) own record** if granted `patient:write` | `routes/patients.routes.js:33`; `controllers/patients.controller.js:91-95` | Product/consent policy |
| P-13 | Low | **Approval side-effect handlers** (invoice void/refund, dispensation release) re-fetch by ID with no tenant re-check — safety rests entirely on the decide-time check | `services/approval.service.js:81-88`; `workflowBootstrap.js:16-31` | — (defense-in-depth) |
| P-14 | Info | **Admin roles may self-approve** their own requests (SoD waived via `ADMIN_OVERRIDE_ROLES`) | `controllers/approval.controller.js:12`, `:95`, `:98-109` | Whether audit/compliance requires separation |
| P-15 | Info | **Appointments/doctors role gate excludes `hospital_admin`/`platform_admin`** and several support roles (403 — functional inconsistency, not escalation) | `routes/appointments.routes.js:18`; `routes/doctors.routes.js:10` | — |
| P-16 | Info | **`pharmacies` is a global table with no `hospital_id`** — all tenants see all pharmacy names/licenses/emails | `repositories/pharmacy.repository.js:6`; `db/schema_enterprise.sql:85-94` | Product decision on tenant-scoped pharmacy directories |
| P-17 | Info | **Duplicated `isPatientScopedCaller`/`requireVerifiedPatientId`** (hard-coded role set) in prescriptions controller vs `tenantGuard.service.js` — silent drift risk if a role is added | `controllers/prescriptions.controller.js:52-80` vs `services/tenantGuard.service.js:5-22` | — |
| P-18 | Info | **Patient uploads have `patient_id = NULL` until staff links them** — patient can't read own upload until then (availability, not disclosure) | `repositories/prescriptions.repository.js:17-34`; `controllers/prescriptions.controller.js:355` | — |
| P-19 | Info | **Dev `system` user bypasses all tenant checks** when `AUTH_ENABLED=false` non-production (`roles=['system']` is platform-wide) | `middleware/auth.js:35-40`; `services/tenantGuard.service.js:5`, `:62-64` | Ensure no dev-mode config reaches shared staging |

---

## 5. Secure Implementations (verified)

1. **Tenant tamper rejection works when context exists:** `enforceTenantBoundary` rejects mismatched `X-Hospital-Id`, query, and body hospital IDs with `403 CROSS_TENANT_ACCESS` (`tenantGuard.service.js:142-172`; tested in `tests/enterpriseSecurity.test.js:141-198`).
2. **Hospital ID originates only from server-side data:** the `X-Hospital-Id` header is *never* used as a tenant source (grep: only read for tamper rejection); `req.hospitalId` derives exclusively from verified JWT claims or the DB row (`auth.js:97`, `:181`). Client `hospitalId` body fields are honored **only for platform admins** (`billing.controller.js:80-84`, `prescriptions.controller.js:107-112`, `approval.controller.js:40-44`, `labReports.controller.js:21-26`, `prescriptionUploads.controller.js:350-355`, `patients.controller.js:41-54`).
3. **Patient self-scope consistently enforced on read paths:** prescriptions get/audit/document (`prescriptions.controller.js:354-357`, `:423-426`, `:451-454`), invoice get (`billing.controller.js:118-137`), patients get/update/delete (`patients.controller.js:69-75`, `:79-80`, `:93-94`, `:107-108`), timeline (`timeline.controller.js:8`), lab reports (`labReports.controller.js:44-45`, `:60`), appointments list/get/cancel/reschedule (`appointments.service.js:558-562`, `:579-581`, `:631-633`, `:709-711`), approvals/versioning via `assertEntityAccess` (`tenantGuard.service.js:84-95` with `:92-93`), prescriptions list/export query param compared — never trusted (`prescriptions.controller.js:264-271`, `:309`).
4. **Fail-closed identity checks:** `requireVerifiedPatientId` throws 403 when no mapped patient (`tenantGuard.service.js:16-22`); empty roles → patient-scoped (`:10-14`) and `resolvePermissions([])` → patient defaults (`rbac.service.js:40`); unmapped patients rejected (`auth.js:84-88` — no JWT `patient_id` fallback in production; conflict → 403 at `:70-82`).
5. **Production auth fail-closed:** `AUTH_ENABLED=false` in production → 503 (`auth.js:25-33`, `authorize.js:20`, `:40`, `ocrAccess.js:47-56`); JWKS required in production (`env.js:224-226`); dev-token disabled in production (`rbac.controller.js:106-108`) and whenever JWKS is configured (`:109-111`).
6. **JWT verification hardening:** RS256/ES256/PS256 allowlist, no `alg=none` (`keycloakAdapter.service.js:10`, `:43-47` — tested), audience check (`:46-47`), server-side revocation (`:69-71`), `sub` validation (`:72-74`). Tests: `tests/enterpriseSecurity.test.js:124`, `:66`; `productionHardening.test.js` (JWKS signature suite).
7. **No SQL injection found anywhere** in the audited backend: all values bound as `$n`; dynamic fragments use internal counters only; `ORDER BY` is static everywhere; update columns filtered through an allow-list (`prescriptionUploads.repository.js:3-14`, `:60-68`); pagination coerced to bounded integers (`validate.js:65-79`); search UNION branches reuse a base WHERE prefix so tenant/patient filters can't be bypassed (`search.repository.js:86` vs `:100`).
8. **RBAC control-plane protections:** `system` role unassignable/revocable only by platform admin (`rbac.controller.js:63-65`, `:83-85`); platform-role assignment requires platform admin (`:66-68`); cross-hospital role access denied when target user has a hospital set (tested: `productionHardening.test.js:105` + run logs); disabled users blocked (`auth.js:57-59`); immediate role revocation and token revocation tested (`rbacConsolidation.test.js:101`).
9. **Export safety:** rate-limited (`app.js:112-114`), CSV formula-injection neutralization (`utils/dataExport.js:23-41`), explicit column allow-lists (`:47-57`), no filesystem paths in responses, `Cache-Control: private, no-store` (`:99`).
10. **Private file handling:** uploads never served statically (`app.js:118-121`); document endpoints enforce auth + tenant + self-scope + path confinement (`prescriptions.controller.js:460-469`); MIME sniffing; no path disclosure in serializers.
11. **Notifications and biometric credentials are user-scoped in SQL** (`notification.repository.js:15,24,31,36,41`; `biometric.repository.js:17-24`, `:33-39`) — correct isolation model for per-user data; WebAuthn auth ceremony binds challenge↔user and issues no token (`biometric.service.js:37-54`).
12. **`authenticateOptional` never grants SYSTEM_USER** when auth is enabled (`auth.js:109-140`; tested) — and is currently unused by any route.

---

## 6. Affected Files & Line Index (quick reference)

| Area | Key lines |
|---|---|
| `backend/src/services/tenantGuard.service.js` | `5` (platform roles), `10-14` (empty roles→patient), `16-22`, `24-44`, `46-60`, `62-64`, `66-95` (`assertEntityAccess`), `102-112` (`buildHospitalScopeClause`), `119-134`, `142-172` (`enforceTenantBoundary`), `181-203` (`assertTenantOwnership`), `210-226` (`resolveTenantListContext`) |
| `backend/src/middleware/auth.js` | `24-41` (dev user), `70-101` (patient binding + `:97` hospitalId), `109-193` (optional auth) |
| `backend/src/middleware/authorize.js` | `19-22`, `39-42`, `60-63` (dev no-ops) |
| `backend/src/middleware/ocrAccess.js` | `37-45`, `47-56`, `66-68` |
| `backend/src/services/keycloakAdapter.service.js` | `10`, `43-47`, `76-92`, `101-135` |
| `backend/src/services/rbac.service.js` | `39-73` (`resolvePermissions` fallback `:56-64`), `75-129` (provisioning/seeding `:100-108`, outage `:112-126`) |
| `backend/src/repositories/rbac.repository.js` | `3-6`, `40-51` (no hospital_id) |
| `backend/src/controllers/rbac.controller.js` | `51`, `53-58`, `60-80`, `82-97`, `105-124` (dev-token) |
| `backend/src/config/env.js` | `214-253` (prod validation; `:230-235` issuer warning) |
| `backend/src/config/roles.js` | `47-81` (default matrix), `79` (patient) |
| Billing | `controllers/billing.controller.js:14-24, 26-52, 68-93, 117-147, 149-159, 161-171`; `services/billing.service.js:149-225`; `repositories/billing.repository.js:52-67, 90-165`; `routes/billing.routes.js:22-29` |
| Prescriptions | `controllers/prescriptions.controller.js:52-80, 259-299, 305-342, 347-373, 379-411, 417-496`; `repositories/prescriptions.repository.js:101-143, 168-170` |
| Prescription uploads | `controllers/prescriptionUploads.controller.js:334-418, 350-367, 693, 729, 794, 810, 843, 1066, 1124, 1171`; `repositories/prescriptionUploads.repository.js:22-31, 120-127`; `routes/prescriptionUploads.routes.js:81-124` |
| Pharmacy | `controllers/pharmacy.controller.js:6-42`; `services/pharmacy.service.js:11-38`; `repositories/pharmacy.repository.js:5-70` |
| Lab reports | `controllers/labReports.controller.js:13-69`; `repositories/labReports.repository.js:5-37` |
| Approvals | `controllers/approval.controller.js:12-35, 37-136`; `services/approval.service.js:26-122`; `repositories/approval.repository.js:5-106`; `routes/appointment.routes.js` → `routes/approval.routes.js:15-34`; `workflowBootstrap.js:16-31` |
| Versioning | `controllers/versioning.controller.js:9-56`; `repositories/versioning.repository.js:5-47` |
| Patients | `controllers/patients.controller.js:41-54, 69-75, 79-108, 130-180, 206-220`; `services/patients.service.js:16-97`; `repositories/patients.repository.js:30-101` |
| Appointments | `controllers/appointments.controller.js:6-14, 43-92`; `services/appointments.service.js:44-68, 346-464, 558-562, 626-628, 704-711`; `repositories/appointments.repository.js:256-282` |
| Search / Analytics | `controllers/search.controller.js:43-70`; `repositories/search.repository.js:40-53, 86-146`; `controllers/analytics.controller.js:18-40`; `repositories/analytics.repository.js:3-22` |
| Audit | `services/audit.service.js:10-36` |

---

## 7. Test Coverage Assessment & Missing Security Tests

### Existing coverage (validated by running the suite: 271 tests, 0 failures)

| Test file | Covers |
|---|---|
| `tests/tenantIsolationClosure.test.js` | Cross-hospital list/export isolation (strict mode), patient sub-routes, legacy NULL rows, **missing tenant context rejected — but only under `STRICT_TENANT_ISOLATION=true`** |
| `tests/patientIdorClosure.test.js` | Patient A↔B prescription/invoice IDOR, unmapped identity, cross-tenant staff 403 on sub-routes and analyze |
| `tests/searchTenantIsolation.test.js` | Search tenant + patient isolation, pagination/counts, header tampering, **platform-admin cross-tenant search allowed** |
| `tests/enterpriseSecurity.test.js` | Header/query/body tamper → 403, `assertTenantOwnership` unit matrix, RBAC role matrix, token expiry/revocation, SSRF |
| `tests/module1CriticalContracts.test.js` (C2) | Billing create/list/summary, patient self-scope, cross-tenant list `[]`, cross-tenant detail 403 |
| `tests/module1HighRemediation.test.js` (H1–H4, M9) | Analytics tenant+patient scope, prescription-integration/pharmacy/lab tenant checks, approvals & versioning tenant/ownership, clinical-assistant/scanner/MedGemma context IDs, approval queue role filters |
| `tests/migrationAndTenantSafety.test.js` | Patient tenant isolation incl. missing context & legacy NULL, JWT `patient_id` binding/conflict |
| `tests/productionHardening.test.js` | Disabled users, cross-hospital RBAC escalation, platform-role/system guards, JWKS strictness, rate limits |
| `tests/securityAndIntegration.test.js` | Production fail-closed 503, 401s, permission enforcement, dev-token production block |
| `tests/phase10IntegrationSecurity.test.js` | Patient denied staff-only uploads, pharmacist allowed, cross-tenant isolation |
| `tests/appointments.test.js`, `queueWorkflow/queueHttp.test.js` | Patient ownership on list/cancel/reschedule/check-in, staff vs patient queue scoping |
| `tests/dataExport.test.js`, `analyticsOptimization.test.js`, `rbacConsolidation.test.js` | Export auth/RBAC/headers, analytics RBAC 401/403, role revocation immediacy |

### Missing security tests (proposed — none exist today)

1. **Hospital-less staff, non-strict mode (the V-1 exploit):** mint a staff token with **no** `hospitalId` and assert *every* list/export endpoint (`/api/billing/invoices`, `/api/billing/summary`, `/api/patients`, `/api/patients/export`, `/api/prescriptions`, `/api/prescriptions/export`, `/api/prescription-uploads`, `/api/search`, `/api/analytics/dashboard`, `/api/approvals`, `/api/appointments`) returns **403**, not cross-tenant rows. *(Current tests only cover this state under `STRICT_TENANT_ISOLATION=true`.)*
2. **Hospital-less staff, non-strict mode, by-ID access:** same token against `GET/PATCH /api/billing/invoices/:id`, `GET/DELETE /api/prescriptions/:id`, `GET /api/lab-reports/:id`, `GET /api/approvals/:id`, `POST /api/approvals/:id/decide` → must 403.
3. **Production config gate:** assert `config/env.js` fails startup in production when `STRICT_TENANT_ISOLATION` is unset/false (or whatever remediation is chosen) — currently absent.
4. **Billing status update:** patient role → 403 on `PATCH /api/billing/invoices/:id/status`; patient with `billing:write` (simulated) → 403 on another patient's invoice; cross-tenant staff → 403.
5. **Prescription delete:** patient-scoped caller with `prescription:write` → 403 on another patient's prescription; cross-tenant staff → 403; strict-mode NULL-hospital record → 403.
6. **Approval `required_role` enforcement:** doctor must be denied deciding a `required_role='hospital_admin'` request (documents V-5; will fail until fixed).
7. **Approval queue without tenant context:** hospital-less staff → 403 instead of full queue (documents V-1 instance).
8. **RBAC control plane:** `POST /api/rbac/users/:id/roles` where the **target user has `hospital_id = NULL`** and belongs to another tenant → 403 (documents V-2; test fixtures today always set `hospital_id`, which hides the bug).
9. **`resolvePermissions` semantics:** DB success + zero rows for an intentionally revoked role → **no** default grant; DB error → deny (documents V-9).
10. **Dev-token hardening:** with `AUTH_ENABLED=true` and no JWKS (non-prod), `POST /api/auth/dev-token` → 403 or requires platform-admin; minted tokens must not seed `platform_admin` into `user_roles` (documents V-3).
11. **Cross-tenant checksum dedupe:** identical file uploaded by hospital A then hospital B → 409 **without** revealing A's `existingUploadId`/`existingFilename` (documents V-8).
12. **Appointment booking:** staff of hospital A booking with hospital B's `patientId` → 403 (documents V-7); Prisma-mode list/get with absent tenant → 403, not unscoped rows (documents the appointments V-1 instance).
13. **Platform-admin positive path** for billing/prescriptions/approvals (only search has one today) — confirm intentional cross-tenant visibility is limited to `platform_admin`/`system`.
14. **NULL-hospital legacy matrix per module:** strict vs non-strict expectations for billing, approvals, lab reports, appointments (exists today only for patients/prescriptions/uploads).
15. **DB-outage provisioning:** simulate `DATABASE_UNAVAILABLE` during `getOrProvisionUser` → assert token-role fallback cannot yield `platform_admin` and that tenant checks fail closed (documents P-5).
16. **Biometric registration:** challenge issued must be consumed/verified at `register/verify` (documents P-7).

---

## 8. Prioritized Remediation Plan

> **No fixes have been implemented.** Awaiting explicit approval before any code change.

### P0 — Required before any multi-hospital production use
1. **Close the V-1 fail-open:** reject missing hospital context for authenticated, non-platform callers in `resolveTenantListContext()` regardless of `STRICT_TENANT_ISOLATION` (or make strict mode mandatory via `env.js` production validation), and make `assertTenantOwnership()` deny when the caller's tenant is known but the resource's is NULL (with a migration window if legacy rows exist).
2. **Server-source the tenant:** populate `users.hospital_id` during Keycloak provisioning (`upsertUserFromToken`) from a trusted claim/attribute, prefer the DB value over the raw JWT claim, and reject conflicting tokens (mirrors the existing `patient_id` conflict check at `auth.js:70-82`).
3. **Lock down dev-token (V-3):** require authentication + platform-admin, or delete the endpoint; exclude `platform_admin` from `ALLOWED_DEV_ROLES`.

### P1 — High priority
4. Enforce `required_role` at approval decision (V-5) or remove it from the model.
5. Add patient self-scope to prescription delete (V-6) and invoice status update (V-10).
6. `assertPatientTenantAccess()` on appointment booking (V-7); fix Prisma tenant-condition collapse (`appointments.service.js:44-51`) to fail closed.
7. Cross-tenant guard on RBAC role operations for NULL-hospital targets (V-2); restrict who can grant `admin` (P-2-adjacent).
8. Fail-closed `resolvePermissions` (V-9): fallback only for a genuinely empty matrix; deny on DB error for privileged permissions.
9. Scope checksum dedupe by tenant and sanitize the 409 payload (V-8).
10. Dev-mode prescription-uploads gate (V-4).

### P2 — Medium priority
11. `hospital_id` on audit logs (V-11); require `KEYCLOAK_ISSUER` in production (V-12).
12. Escalation target allow-list (P-9); `requiredRole` validation (P-10); LIKE escaping in search (P-11).
13. Bind `dispensedBy` to `req.user` (P-8); consume biometric registration challenges (P-7).
14. Execute the §7 test additions — especially #1, #2, #8, which are the regression net for V-1/V-2.

### P3 — Low / informational
15. Unify duplicated helper implementations (P-17); decide pharmacy tenancy (P-16); appointments role-gate consistency (P-15); patient self-delete policy (P-12); admin self-approval/SoD policy (P-14); soft-delete for clinical records (V-6 adjacent).

---

## 9. Statement of Limitations

- This was a **static read-only audit plus the existing automated test suite**. No dynamic penetration testing, no Keycloak realm inspection (so P-1/P-2 remain unvalidated), and no inspection of live database contents (no production data was accessed).
- Test passing ≠ production security: the suite exercises strict mode and well-formed tokens; the highest-severity finding (V-1) lives precisely in the states the tests don't cover.
- Line numbers reflect the working tree on branch `feat/medicare-voice-intelligence-integration` at audit time; pre-existing uncommitted changes in the tree were not touched.

*End of report — awaiting approval before implementing any remediation.*
