# MediCare Pro — Module 1 WS2: Keycloak Staging Acceptance Report

**Date:** 2026-12-19  
**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Branch:** `feat/medicare-voice-intelligence-integration`  
**HEAD:** `0ce4380a6a7d0658cfccfa53306d497262c5219b` (unmodified; no commits or pushes performed)  
**WS2 Status:** **`BLOCKED`** *(No real staging Keycloak instance, realm, or issuer URL is available. Development-token tests are NOT substituted for staging acceptance.)*

---

## 1. Environment Availability

| Check | Result | Evidence |
|---|---|---|
| Local port `127.0.0.1:8180` | Closed (`listening=False`) | `Test-NetConnection` |
| Local port `127.0.0.1:8443` | Closed (`listening=False`) | `Test-NetConnection` |
| Local port `127.0.0.1:8080` | Occupied by `AgentService` | Not touched or disturbed (previously confirmed non-Keycloak) |
| Docker Engine | **Not running** | `docker ps`: `open //./pipe/docker_engine: The system cannot find the file specified` |
| Authorized external staging URL | **Absent** | None configured in `.env`, Compose, or K8s manifests |

---

## 2. Sanitized Configuration Inspection (No Secret Values Printed)

| Variable | `.env` Status | Default / Runtime Contract (`authEnv.js` / `oidcClient.js`) |
|---|---|---|
| `NODE_ENV` | `ABSENT` | Production checks use `isProductionEnv()` |
| `AUTH_ENABLED` | `PRESENT` (`false`) | Must be `true` in staging/prod; `false` in prod → `503 AUTH_REQUIRED` |
| `KEYCLOAK_ISSUER` | `EMPTY` | Required exact issuer match for `jwtVerify` |
| `KEYCLOAK_AUDIENCE` | `EMPTY` | Defaults to `medicare-pro-api` |
| `KEYCLOAK_JWKS_URI` | `EMPTY` | Required in prod (`503 AUTH_REQUIRED` if missing) |
| `KEYCLOAK_ROLES_CLAIM` | `EMPTY` | Defaults to `realm_access.roles` |
| `KEYCLOAK_CLIENT_ROLES_CLAIM` | `EMPTY` | Defaults to `resource_access.medicare-pro-api.roles` |
| `JWKS_CACHE_MAX_AGE_MS` | `EMPTY` | Defaults to `600000` ms (10 min) |
| `DEV_JWT_SECRET` | `EMPTY` | Ephemeral dev-only key; disabled entirely in production |
| `VITE_KEYCLOAK_URL` | `EMPTY` | Frontend PKCE base URL |
| `VITE_KEYCLOAK_REALM` | `EMPTY` | Expected staging realm: `medicare-pro` |
| `VITE_KEYCLOAK_CLIENT_ID` | `EMPTY` | Public PKCE client ID (no `client_secret`) |
| `VITE_KEYCLOAK_REDIRECT_URI` | `EMPTY` | Defaults to `${window.location.origin}/auth/callback` |
| `VITE_KEYCLOAK_SCOPE` | `ABSENT` | Defaults to `openid profile email` |
| `VITE_OIDC_AUTHORITY` | `ABSENT` | Optional explicit authority override |

### Backend Implementation Verified
- **Allowed OIDC algorithms:** `RS256`, `RS384`, `RS512`, `ES256`, `ES384`, `PS256` (`keycloakAdapter.service.js:10`).
- **JWKS & claim checks:** `createRemoteJWKSet` + `jwtVerify` enforcing `algorithms`, `issuer`, `audience`, non-empty `sub`, and PostgreSQL `revoked_tokens` check (SHA-256 hash + `jti`).
- **RBAC fail-closed (`authorize.js`):** `requireRole`, `requirePermission`, `requireAnyPermission`, and `requireSelfOrRole` all return `503 AUTH_REQUIRED` when `AUTH_ENABLED=false` in production and `403 FORBIDDEN` on missing role/permission.
- **Patient & tenant identity:** `users.patient_id` never falls back to JWT `patient_id` in production (conflict → `403 FORBIDDEN`); `enforceTenantBoundary` blocks cross-tenant access (`403 CROSS_TENANT_ACCESS`).

---

## 3. Kubernetes Configuration Audit (No Changes Applied)

All 5 manifests under `deploy/k8s/` were inspected (namespace: `medicare-pro`):
- `00-namespace-config.yaml`: Defines `ConfigMap/medicare-pro-config`, `Secret/medicare-pro-secrets`, `Secret/medicare-pro-migrator-secrets`. **Missing:** `AUTH_ENABLED`, `KEYCLOAK_ISSUER`, `KEYCLOAK_AUDIENCE`, `KEYCLOAK_JWKS_URI`, `KEYCLOAK_ROLES_CLAIM`, `KEYCLOAK_CLIENT_ROLES_CLAIM`.
- `10-postgres.yaml`: `StatefulSet/postgres` + `Service/postgres` (no Keycloak references).
- `20-backend.yaml`: `Deployment/backend`, `PVC/uploads-pvc`, `Service/backend`, `HPA/backend-hpa`. Already consumes `configMapRef: medicare-pro-config` and `secretRef: medicare-pro-secrets`.
- `30-frontend.yaml`: `Deployment/frontend`, `Service/frontend`, `Ingress/medicare-pro-ingress` (`ingressClassName: nginx`, TLS secret). **Missing:** build-time `VITE_KEYCLOAK_*` staging documentation/config.
- `40-migrate-job.yaml`: `Job/db-migrate` + `NetworkPolicy/postgres-allow-backend`.

No K8s manifests were edited because no authorized staging URL/realm values were supplied.

---

## 4. Real Staging JWT / RBAC / Isolation Verification Matrix

| Check | Status | Notes |
|---|---|---|
| OIDC discovery document reachable | **BLOCKED** | No staging Keycloak URL |
| Issuer matches configured `KEYCLOAK_ISSUER` | **BLOCKED** | Pending staging realm `medicare-pro` |
| JWKS endpoint reachable | **BLOCKED** | Pending staging `KEYCLOAK_JWKS_URI` |
| Live RS256 signature validation | **BLOCKED** | Requires real staging token |
| Invalid signature / expired / wrong-iss / wrong-aud rejected (live) | **BLOCKED** | Requires real staging realm |
| Live role mapping, revocation, tenant & patient isolation | **BLOCKED** | Requires staging test users |
| Production fail-closed (`AUTH_ENABLED=false` → `503`) | **PASS (automated)** | Verified in backend security suite |

---

## 5. Regression Tests Executed (2026-12-19)

| Suite | Command | Result |
|---|---|---|
| Backend auth/RBAC/revocation/tenant (6 files) | `node --import ./backend/tests/helpers/testEnv.js --test backend/tests/enterpriseSecurity.test.js backend/tests/phase10IntegrationSecurity.test.js backend/tests/productionHardening.test.js backend/tests/rbacConsolidation.test.js backend/tests/searchTenantIsolation.test.js backend/tests/tenantIsolationClosure.test.js` | **`20 passed, 0 failed, 0 skipped`** (`exit 0`, `14.43s`) |
| Frontend OIDC PKCE (`tests/oidcAuth.test.js`) | `node --test tests/oidcAuth.test.js` | **`5 passed, 0 failed, 0 skipped`** (`exit 0`, `0.29s`) |

No tests were weakened, bypassed, or skipped.

---

## 6. Remaining Owner-Action Checklist

1. **Provision/start non-production Keycloak** (external staging URL or local Docker/VM — do not disturb port `8080` `AgentService`).
2. **Create staging realm `medicare-pro`** with API audience `medicare-pro-api` and public PKCE frontend client (no `client_secret`).
3. **Configure mappers:** `realm_access.roles`, `resource_access.medicare-pro-api.roles`, `hospital_id`, `patient_id`.
4. **Seed non-production test users:** doctor, pharmacist, admin, patient A/B, hospital A/B.
5. **Supply sanitized staging values** (`KEYCLOAK_ISSUER`, `KEYCLOAK_JWKS_URI`, `KEYCLOAK_AUDIENCE`, `VITE_KEYCLOAK_URL`, `VITE_KEYCLOAK_REALM`, `VITE_KEYCLOAK_CLIENT_ID`) and authorize updating `deploy/k8s/00-namespace-config.yaml` and `30-frontend.yaml`.
6. **Re-run live staging checks #1–#13** against actual Express endpoints and update this report to `PASS`.

## 7. Module 1 Impact
- **WS2 Status:** **`BLOCKED`** (configuration/code readiness verified; real staging realm unavailable).
- **Module 1 Acceptance Percentage:** **Unchanged at `85%`** (`8.5 / 10`).
