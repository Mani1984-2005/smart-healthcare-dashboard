# MediCare Pro — Module 1 Final Owner Action Checklist

**Date:** 2026-12-19  
**Current Verified Score:** **`85%`** (`8.5 / 10` — `7 PASS`, `3 PARTIAL`, `0 FAIL`)  
**Target:** Genuine **`100%`** (`10 / 10`)

*Single authoritative checklist replacing all earlier duplicates.*

## A. Actions Performable Immediately (No External Infrastructure)
- [ ] **Git Review & Delivery (`BLK-4`):** Review the Module 1 markdown reports and authorize committing them separately and pushing `01b52a1`, `2fcb6e2`, `0ce4380` (+ docs commit) to `origin/feat/medicare-voice-intelligence-integration` (no force-push).

## B. Actions Requiring External Infrastructure / Credentials
- [ ] **WS1 — Independent Physical Backup (`BLK-1`):**
  - Attach an independent physical drive (e.g., `F:`) or mount an approved network/cloud backup destination (not a partition on Disk `0`).
  - Authorize copying `navigation-sync-20261010.bundle` and `0001-feat-sync-AI-Studio-navigation-improvements.patch` (keep originals), verifying SHA-256 checksums, and running `git bundle verify` on the copy.
- [ ] **WS2 — Staging Keycloak (`BLK-2`):**
  - Provision non-production Keycloak (do not touch port `8080` `AgentService` or any prod realm).
  - Create realm `medicare-pro`, audience `medicare-pro-api`, public PKCE (`S256`) frontend client, role/tenant/patient claim mappers (`realm_access.roles`, `resource_access.medicare-pro-api.roles`, `hospital_id`, `patient_id`), and 7 synthetic test identities (`doctor_hosp_a`, `pharmacist_hosp_a`, `admin_hosp_a`, `doctor_hosp_b`, `patient_a`, `patient_b`, `no_role_user`) stored in a secret manager.
  - Provide non-secret staging URL/issuer/JWKS/client values (never credentials in Git/chat/reports) and authorize updating `deploy/k8s/00-namespace-config.yaml` and `30-frontend.yaml`.
- [ ] **WS3A — Authorized PaddleOCR Service (`BLK-3`):**
  - Designate canonical service owner and deploy authorized internal HTTP endpoint implementing `GET /health` (`{ success: true, status: "running", engine_initialized: true }`) and `POST /ocr` (`X-API-Key`, `401` on missing/invalid key, `{ success: true, text, confidence, line_count }`).
  - Deliver `PADDLEOCR_API_TOKEN` via approved out-of-band secret storage (never Git/chat/reports).
  - Authorize updating `deploy/k8s/00-namespace-config.yaml` and `20-backend.yaml` secret references.

## C. Non-Blocking Post-Module 1 Decisions
- [ ] Reconsider temporary retention of **H5-C** (`part1/`–`part3c/`).
- [ ] Track **M5 Option C** (PostgreSQL outbox + `202 Accepted` worker) trigger thresholds.
