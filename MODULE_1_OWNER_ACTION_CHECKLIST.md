# MediCare Pro — Module 1 Owner Action Checklist

**Date:** 2026-12-19  
**Current Verified Score:** **`85%`** (`8.5 / 10` — `7 PASS`, `3 PARTIAL`, `0 FAIL`)  
**Target:** Genuine, evidence-backed **`100%`** (`10 / 10`)

Follow these steps in order to close Module 1 without weakening security or rewriting Git history:

1. **[ ] WS1 — Archive Preservation (`+0.5` → `90%`)**
   - Provide an external backup directory path outside `E:\MediCare-Pro\smart-healthcare-dashboard`.
   - Authorize copying `navigation-sync-20261010.bundle` and `0001-feat-sync-AI-Studio-navigation-improvements.patch` (originals stay in place), verifying SHA-256 checksums, and running `git bundle verify` on the copied bundle.

2. **[ ] WS2 — Keycloak Staging Acceptance (see `MODULE_1_KEYCLOAK_STAGING_PROVISIONING_GUIDE.md`)**
   - **External Infra/Identity inputs needed (no secrets in Git/chat/logs/reports):**
     - Non-production Keycloak base URL (do not disturb port `8080` `AgentService` or any production realm).
     - Realm name: `medicare-pro`; API audience: `medicare-pro-api`; public PKCE (`S256`) frontend client ID; exact `<staging-frontend-origin>/auth/callback` redirect URI.
     - Claim mappers: `realm_access.roles`, `resource_access.medicare-pro-api.roles`, `hospital_id`, `patient_id`.
     - Non-production synthetic test users (`doctor_hosp_a`, `pharmacist_hosp_a`, `admin_hosp_a`, `doctor_hosp_b`, `patient_a`, `patient_b`, `no_role_user`) delivered via approved secret manager only.
   - **Approval needed:** Authorize updating `deploy/k8s/00-namespace-config.yaml` (`AUTH_ENABLED: "true"` + 5 non-secret `KEYCLOAK_*` keys) and `30-frontend.yaml` (`VITE_KEYCLOAK_*` build args).
   - **Verification gate:** Live OIDC discovery, JWKS retrieval, RS256 signature/iss/aud/exp validation, RBAC, revocation, tenant & patient isolation, and frontend PKCE login/callback.
   - **Current status:** **`BLOCKED`** (automated tests `20/20` backend + `5/5` frontend pass, NOT counted as staging acceptance).

3. **[ ] WS3A — PaddleOCR Live Acceptance (`+1.0` across `#7` & `#8` → `100%`)**
   - Designate the canonical PaddleOCR service owner and deploy the authorized internal HTTP endpoint (`GET /health` + `POST /ocr` with `X-API-Key`).
   - Deliver `PADDLEOCR_API_TOKEN` via approved secret storage (never Git).
   - Authorize updating `deploy/k8s/00-namespace-config.yaml` and `20-backend.yaml` secret references.
   - Run `backend/tests/prescriptionUploads.live.test.js` with **both** the live service and a disposable `TEST_DATABASE_URL` until **`4 passed, 0 failed, 0 skipped`**.

4. **[ ] Git Delivery (No Force-Push)**
   - Review the Module 1 documentation reports (`1` modified + `12` untracked files).
   - Authorize committing the documentation reports in a dedicated docs commit.
   - Authorize pushing `01b52a1`, `2fcb6e2`, `0ce4380`, and the docs commit to `origin/feat/medicare-voice-intelligence-integration`.

5. **[ ] Post-Module 1 Review (Non-Blocking)**
   - Reconsider temporary retention of **H5-C** (`part1/`–`part3c/`).
   - Keep **M5 Option C** (PostgreSQL outbox + `202 Accepted` worker) as the long-term target when pilot scaling triggers are met.
