# MediCare Pro — Module 1 C11: Live Verification Evidence

**Date:** 2026-12-19  
**C11 Gate:** **`BLOCKED`** *(Phase 3 not executed — awaiting real staging Keycloak instance.)*

| # | Mandatory Live Verification Check | Status | Evidence |
|---:|---|---|---|
| 1 | OIDC discovery (`/.well-known/openid-configuration`) | **NOT RUN (BLOCKED)** | No staging URL |
| 2 | JWKS retrieval (`/protocol/openid-connect/certs`) | **NOT RUN (BLOCKED)** | No staging URL |
| 3 | Valid RS256 JWT accepted (`200`) | **NOT RUN (BLOCKED)** | No staging realm/users |
| 4 | Expired JWT rejected (`401`) | **NOT RUN (BLOCKED)** | No staging realm |
| 5 | Wrong audience rejected (`401`) | **NOT RUN (BLOCKED)** | No staging realm |
| 6 | Invalid signature rejected (`401`) | **NOT RUN (BLOCKED)** | No staging JWKS |
| 7 | RBAC enforcement (`403` on missing role/permission) | **NOT RUN (BLOCKED)** | No staging test users |
| 8 | Hospital tenant isolation (`403 CROSS_TENANT_ACCESS`) | **NOT RUN (BLOCKED)** | No `hospital_id` mapper/users |
| 9 | Patient identity isolation (`403` cross-patient / conflict) | **NOT RUN (BLOCKED)** | No `patient_id` mapper/users |
| 10 | Token revocation (`POST /api/auth/logout` → `401 TOKEN_REVOKED`) | **NOT RUN (BLOCKED)** | No live token + staging DB |
| 11 | Frontend PKCE `S256` login, callback & logout | **NOT RUN (BLOCKED)** | No public staging client |
| 12 | Approved Kubernetes staging configuration verified | **NOT RUN (BLOCKED)** | Pending staging values & approval |

*No raw tokens, passwords, or secrets are stored or requested in this file.*
