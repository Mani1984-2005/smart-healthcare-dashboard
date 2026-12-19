# MediCare Pro — Module 1 Next Execution Plan

**Date:** 2026-12-19  
**Goal:** Move from verified **`85%`** → genuine, evidence-backed **`100%`** without mocking external services or weakening security.

## Ordered Execution Sequence

1. **Close BLK-1 (WS1 — Archive Copy, `85%` → `90%`)**
   - Owner connects `F:` (or approves alternate destination).
   - Agent copies `navigation-sync-20261010.bundle` and `0001-feat-sync-AI-Studio-navigation-improvements.patch` (never deleting originals), verifies exact SHA-256 match, runs `git bundle verify` on copy, and updates `MODULE_1_ARCHIVE_PRESERVATION_REPORT.md` to `PASS`.

2. **Close BLK-2 (WS2 — Keycloak Staging)**
   - Infra/Identity owner provisions staging Keycloak realm `medicare-pro` per [MODULE_1_KEYCLOAK_STAGING_PROVISIONING_GUIDE.md](file:///E:/MediCare-Pro/smart-healthcare-dashboard/MODULE_1_KEYCLOAK_STAGING_PROVISIONING_GUIDE.md).
   - Owner approves updating `deploy/k8s/00-namespace-config.yaml` and `30-frontend.yaml`.
   - Agent runs live OIDC discovery, JWKS, RS256 signature/iss/aud/exp, RBAC, revocation, and tenant/patient isolation checks; updates `MODULE_1_KEYCLOAK_STAGING_ACCEPTANCE_REPORT.md` to `PASS`.

3. **Close BLK-3 (WS3A — PaddleOCR Live, `90%` → `100%`)**
   - OCR/Infra owner provides authorized `PADDLEOCR_URL` and out-of-band `PADDLEOCR_API_TOKEN`.
   - Owner approves updating `deploy/k8s/00-namespace-config.yaml` and `20-backend.yaml`.
   - Agent spins up disposable PostgreSQL 18.4 (`TEST_DATABASE_URL`) and runs `prescriptionUploads.live.test.js` until **`4 passed, 0 failed, 0 skipped`**; updates `MODULE_1_PADDLEOCR_STAGING_ACCEPTANCE_REPORT.md` to `PASS`.

4. **Close BLK-4 (Git Delivery & Sign-Off)**
   - Run final `npm --prefix backend test`, `npm test`, `npm run lint`, `npm run build`, and MVI pytest.
   - Commit Module 1 documentation reports separately (preserving `01b52a1`, `2fcb6e2`, `0ce4380`) and push to `origin/feat/medicare-voice-intelligence-integration` (no force-push).
   - Record formal Module 1 `100%` sign-off before authorizing **Module 2**.
