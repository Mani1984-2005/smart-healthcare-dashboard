# MediCare Pro — Module 1 WS2: Keycloak Staging Provisioning Guide

**Date:** 2026-12-19  
**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Branch:** `feat/medicare-voice-intelligence-integration`  
**HEAD:** `0ce4380a6a7d0658cfccfa53306d497262c5219b`  
**WS2 Status:** **`BLOCKED`** *(Read-only preparation guide only. Automated tests do NOT satisfy live staging acceptance. Do not invent URLs, clients, or credentials.)*

---

## 1. Current Verified State (Summary)
- `.env`: `AUTH_ENABLED=false`; all `KEYCLOAK_*` and `VITE_KEYCLOAK_*` values are empty or absent.
- Runtime & infrastructure: No staging Keycloak reachable (`127.0.0.1:8180` and `8443` closed; port `8080` belongs to `AgentService` and must not be disturbed); Docker Engine is not running.
- Automated baseline (verified `2026-12-19`):
  - Backend auth/RBAC/revocation/tenant suite (6 files): **`20 passed, 0 failed, 0 skipped`**.
  - Frontend `tests/oidcAuth.test.js`: **`5 passed, 0 failed, 0 skipped`**.
- **Not yet verified:** Live OIDC discovery, live JWKS retrieval, live RS256 staging token validation, live staging RBAC/revocation/tenant/patient isolation, and staging K8s rollout.

---

## 2. Exact Staging Provisioning Checklist (External Identity / Infra Owner)

1. **Non-Production Realm**
   - Provision an isolated staging Keycloak instance (never modify any production realm; do not disturb local port `8080`).
   - Create realm: **`medicare-pro`**.
2. **API Audience / Bearer Resource**
   - Configure API audience: **`medicare-pro-api`** (matches default `KEYCLOAK_AUDIENCE` in `backend/src/config/authEnv.js`).
   - Add an Audience protocol mapper on the frontend client so issued access tokens include `"aud": ["medicare-pro-api", ...]` (or string `"medicare-pro-api"`).
3. **Frontend Public Client (Authorization Code + PKCE)**
   - Client type: **Public** (no `client_secret` in browser code).
   - Standard Flow: **Enabled**; Implicit / Direct Access Grants: **Disabled**.
   - PKCE Code Challenge Method: **`S256`** (enforced by `src/auth/oidcClient.js`).
   - Valid Redirect URIs: `<staging-frontend-origin>/auth/callback` (exact origin match required by `oidcClient.js`).
   - Valid Post-Logout Redirect URIs: `<staging-frontend-origin>` (exact origin).
   - Web Origins: `<staging-frontend-origin>`.
4. **Required Roles & Claim Mappings**
   - Realm roles claim path (default): **`realm_access.roles`**.
   - Client roles claim path (default): **`resource_access.medicare-pro-api.roles`**.
   - Supported roles recognized by backend RBAC: `platform_admin`, `hospital_admin`, `admin`, `doctor`, `nurse`, `pharmacist`, `lab_technician`, `radiologist`, `billing_clerk`, `billing_staff`, `receptionist`, `auditor`, `patient`.
   - **Tenant claim mapper:** User attribute → access token claim **`hospital_id`** (UUID string matching PostgreSQL hospital tenant IDs).
   - **Patient identity claim mapper (optional cross-check):** User attribute → access token claim **`patient_id`** (must match canonical DB `users.patient_id`; conflicts return `403 FORBIDDEN`).
   - **Token signing:** RS256/RS384/RS512, ES256/ES384, or PS256 (allowlist in `backend/src/services/keycloakAdapter.service.js:10`).
5. **Non-Production Test Users (Synthetic Only — Zero Real Patient Data)**
   - `doctor_hosp_a` (role: `doctor`, `hospital_id: <hosp-A-uuid>`)
   - `pharmacist_hosp_a` (role: `pharmacist`, `hospital_id: <hosp-A-uuid>`)
   - `admin_hosp_a` (role: `hospital_admin`, `hospital_id: <hosp-A-uuid>`)
   - `doctor_hosp_b` (role: `doctor`, `hospital_id: <hosp-B-uuid>`)
   - `patient_a` (role: `patient`, `hospital_id: <hosp-A-uuid>`, mapped to synthetic DB `patient_id` A)
   - `patient_b` (role: `patient`, `hospital_id: <hosp-A-uuid>`, mapped to synthetic DB `patient_id` B)
   - `no_role_user` (authenticated, zero roles, `hospital_id: <hosp-A-uuid>`)
   - *Never share passwords in Git, chat, logs, or reports.*
6. **Required Non-Secret Values Delivered to Repo/Ops**
   - `KEYCLOAK_ISSUER`: `<staging-base-url>/realms/medicare-pro`
   - `KEYCLOAK_JWKS_URI`: `<staging-base-url>/realms/medicare-pro/protocol/openid-connect/certs`
   - `KEYCLOAK_AUDIENCE`: `medicare-pro-api`
   - `KEYCLOAK_ROLES_CLAIM`: `realm_access.roles`
   - `KEYCLOAK_CLIENT_ROLES_CLAIM`: `resource_access.medicare-pro-api.roles`
   - `VITE_KEYCLOAK_URL`: `<staging-base-url>`
   - `VITE_KEYCLOAK_REALM`: `medicare-pro`
   - `VITE_KEYCLOAK_CLIENT_ID`: `<staging-frontend-client-id>`
   - `VITE_KEYCLOAK_REDIRECT_URI`: `<staging-frontend-origin>/auth/callback`
7. **Kubernetes Ownership & Manifest Updates (Pending Owner Approval)**
   - Namespace: `medicare-pro`.
   - `deploy/k8s/00-namespace-config.yaml` (`ConfigMap/medicare-pro-config`): add `AUTH_ENABLED: "true"` and the 5 non-secret `KEYCLOAK_*` keys.
   - `deploy/k8s/20-backend.yaml`: already consumes `configMapRef: medicare-pro-config` and `secretRef: medicare-pro-secrets` (no secrets placed in ConfigMap).
   - `deploy/k8s/30-frontend.yaml`: document/inject staging build-time `VITE_KEYCLOAK_*` args.
   - Validate with `kubectl apply --dry-run=client` before staging rollout.

---

## 3. Verification Matrix — Three-Way Separation

| Check | Already Verified (Automated) | Requires Real Keycloak Staging | Requires Infra / Owner Approval |
|---|---|---|---|
| OIDC discovery document (`/.well-known/openid-configuration`) | — | **Yes** (HTTP `200` + exact issuer match) | Staging Keycloak URL |
| JWKS endpoint (`/protocol/openid-connect/certs`) | — | **Yes** (HTTP `200` + active signing key) | Staging Keycloak URL |
| Valid JWT signature (RS256) & exact `iss` match | — | **Yes** (live staging token → `200`) | Staging realm + non-prod user |
| `aud` (`medicare-pro-api`) & wrong-audience rejection | — | **Yes** (live wrong-aud token → `401`) | Audience mapper |
| Expired / malformed / invalid-signature token rejection | **Yes** (dev/mock tests) | **Yes** (re-verify against live JWKS) | Staging realm |
| RBAC (`requireRole` / `requirePermission` / no-role `403`) | **Yes** (`20/20` backend suite) | **Yes** (re-verify with live staging claims) | Test users & role mappers |
| Tenant/hospital isolation (`403 CROSS_TENANT_ACCESS`) | **Yes** (`20/20` backend suite) | **Yes** (Hospital A vs B live tokens) | `hospital_id` mapper + users |
| Patient-level isolation (A vs B, conflicting claim `403`) | **Yes** (`20/20` backend suite) | **Yes** (Patient A vs B live tokens) | `patient_id` mapper + DB map |
| Token revocation (`POST /api/auth/logout` → `401 TOKEN_REVOKED`) | **Yes** (`20/20` backend suite) | **Yes** (live token logout + reuse) | Disposable staging DB |
| Production fail-closed (`AUTH_ENABLED=false` → `503 AUTH_REQUIRED`) | **Yes** (`20/20` backend suite) | Confirm in staging startup check | K8s staging rollout |
| Frontend PKCE `S256` login, callback, refresh & in-memory storage | **Yes** (`5/5` `oidcAuth.test.js`) | **Yes** (browser login + callback + logout) | Public client + redirect URI |
| Kubernetes ConfigMap/Secret rollout & TLS ingress | — | **Yes** (post-rollout smoke check) | Owner approval + staging K8s |

---

## 4. Safe Acceptance Commands (Execute Only Once Staging Is Live)

*Supply tokens via ephemeral shell variables; never echo, log, or commit them.*

```powershell
# 1. OIDC discovery (non-secret)
Invoke-RestMethod -Uri "$env:KEYCLOAK_ISSUER/.well-known/openid-configuration" | Select-Object issuer, jwks_uri

# 2. JWKS retrieval (non-secret public keys)
Invoke-RestMethod -Uri "$env:KEYCLOAK_JWKS_URI" | Select-Object @{N='keyCount';E={$_.keys.Count}}

# 3. Express API smoke checks against staging backend (AUTH_ENABLED=true)
#    - Valid doctor token -> HTTP 200 on /api/auth/me
#    - Missing/malformed/expired/wrong-aud token -> HTTP 401
#    - Patient A requesting Patient B -> HTTP 403
#    - Hospital A requesting Hospital B -> HTTP 403 CROSS_TENANT_ACCESS
#    - Logout + token reuse -> HTTP 401 TOKEN_REVOKED
```

## 5. Safe Credential Delivery Rules
- **Never** send passwords, client secrets, private keys, or raw JWTs in Git, chat, logs, or markdown reports.
- Deliver non-secret staging URLs/realm/client IDs via approved ops ticket/channel; inject any sensitive values strictly via Kubernetes Secrets / Vault / secret store out-of-band.

**WS2 remains `BLOCKED` until live staging verification passes and is recorded in `MODULE_1_KEYCLOAK_STAGING_ACCEPTANCE_REPORT.md`.**
