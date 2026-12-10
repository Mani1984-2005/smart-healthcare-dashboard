# MediCare Pro — Hospital Pilot Operations, Onboarding & Technical Demo Guide (Phase 4.8)

## 1. Hospital Onboarding Manual

### Step 1: Provision Tenant Record
Insert the pilot hospital tenant into PostgreSQL (after running `npm --prefix backend run migrate`):
```sql
INSERT INTO hospitals (code, name, registration_no, contact_email, timezone)
VALUES ('PILOT-HOSP-01', 'City General Pilot Hospital', 'REG-IN-2026-001', 'it-admin@pilot-hospital.org', 'Asia/Kolkata')
RETURNING id;
```

### Step 2: Configure Identity Provider (Keycloak / OIDC)
1. Create a Keycloak realm (`medicare-pro`) and confidential/public client (`medicare-pro-api`).
2. Create realm roles matching `backend/src/config/roles.js`: `hospital_admin`, `doctor`, `nurse`, `pharmacist`, `lab_technician`, `radiologist`, `billing_staff`, `receptionist`, `auditor`, `patient`.
3. Add a protocol mapper injecting the user's `hospital_id` attribute into the JWT claim `hospital_id`.
4. Set `AUTH_ENABLED=true`, `KEYCLOAK_JWKS_URI`, `KEYCLOAK_ISSUER`, and `KEYCLOAK_AUDIENCE` in production secrets.
5. **Security Rule**: Never assign universal default passwords. Require first-login password change and MFA in Keycloak for all clinical and administrative staff.

### Step 3: Staff Provisioning & Deactivation
- Assign least-privilege roles via Keycloak and audit/manage mappings via `GET/POST/DELETE /api/rbac/users/:userId/roles` (restricted to `admin`, `hospital_admin`, `platform_admin`).
- Staff deactivation: disable the user in Keycloak immediately and trigger token revocation (`POST /api/auth/logout` or Keycloak back-channel logout).
- Conduct monthly user access reviews exporting active role assignments and verifying against HR rosters.

---

## 2. Role-Specific Pilot Staff Guides

### Hospital Administrator (`hospital_admin`)
- Monitors system health via `/api/health/ready` and operational metrics via `/api/health/metrics`.
- Reviews approval queues, role assignments, and offline backup exports.
- Coordinates scheduled database backups and quarterly restore drills.

### Receptionist (`receptionist`)
- Registers new patients (`/patients`), validates phone/MRN duplicate warnings, updates demographic records, and checks outpatient queue status.
- Does **not** have access to clinical AI decisions, pharmacy dispensing, or RBAC administration.

### Doctor / Clinician (`doctor`)
- Reviews patient history and active prescriptions (`/patients`, `/prescription-ocr`).
- Uploads scanned or photographed prescriptions to `/prescription-ocr`; reviews **machine-extracted (AI OCR)** text, corrects uncertain fields, and explicitly confirms before acceptance.
- Consults `/clinical-assistant` for **advisory-only** drug interaction, allergy, and contraindication screening. **All clinical decisions remain solely the responsibility of the licensed clinician.**
- Exports offline CSV/JSON backups when authorized for clinical continuity.

### Pharmacist (`pharmacist`)
- Manages medicine catalog, batch stock, expiry monitoring, and prescription dispensing (`/pharmacy`, `/prescriptions`).
- Reviews drug interaction and duplicate therapy flags before dispensing.
- Exports dispensing backups as CSV or JSON.

### Laboratory Technician (`lab_technician`)
- Logs laboratory test orders, tracks sample status, records reference-range results, and reviews abnormal flags (`/laboratory`).
- Access to prescription exports and billing mutations is denied by server-side RBAC.

---

## 3. Clinical Safety Governance Rules (Non-Negotiable)

1. **Advisory Only**: Neither OCR extraction nor Clinical AI (deterministic rules or MedGemma) independently diagnoses or prescribes.
2. **Clear Source Attribution**: Every screen and API response distinguishes:
   - Machine-extracted OCR text (`status`, `ocrEngine`, `ocrConfidence`)
   - Deterministic drug safety catalog rules (`providerUsed: "rule-based"`)
   - External MedGemma model inference (`providerUsed: "medgemma"`, `model`) — only when explicitly configured and reachable
   - Clinician-confirmed review (`reviewStatus: "accepted"`, `confirmedUncertainFields: true`)
3. **Zero Silent Suppression**: Contraindication and interaction alerts are surfaced explicitly; uncertain OCR fields block acceptance until clinician confirmation is recorded in the audit log.
4. **No Real Patient Data in Demos**: Use synthetic test fixtures only during pilot training and demonstrations.

---

## 4. Controlled Pilot Launch Checklist

- [ ] Dedicated staging/pilot PostgreSQL 16 provisioned and all 6 additive migrations applied (`schema.sql` through `schema_multitenant.sql`).
- [ ] `AUTH_ENABLED=true` and `KEYCLOAK_JWKS_URI` configured with hospital tenant claim mapper.
- [ ] `PRIVATE_STORAGE_DIR` mounted on encrypted persistent volume outside any static web root.
- [ ] `sharp` upgrade to `0.35.6` evaluated and tested in staging.
- [ ] Backup & restore drill completed and signed off (`docs/BACKUP_AND_RECOVERY.md`).
- [ ] Clinical AI provider mode verified (`rule-based` deterministic catalog OR verified HTTPS MedGemma endpoint).
- [ ] OCR worker verified (`PADDLEOCR_URL` reachable OR explicitly documented fallback policy).
- [ ] Pilot staff trained on role workflows and incident reporting escalation path.

---

## 5. Reproducible 12-Step Technical Demonstration Walkthrough

> **Transparency Rule**: When running in a local environment without live PostgreSQL, Keycloak, PaddleOCR, or MedGemma, explicitly state which external services are unprovisioned. Never fabricate an AI response or database write.

1. **Health & Readiness Inspection**: Call `GET /api/health/live` (`200 alive`) and `GET /api/health/ready` (reports real PostgreSQL, Auth, OCR, and Clinical AI state; returns `503 degraded` truthfully if PostgreSQL is offline).
2. **Hospital Admin Login & Identity**: Authenticate via Keycloak OIDC (or dev token in non-production) and inspect `GET /api/auth/me` showing verified user, roles, permissions, and `hospitalId`.
3. **RBAC & Staff Management**: Inspect `GET /api/rbac/roles` as `hospital_admin`; verify a `lab_technician` or `patient` token receives `403 FORBIDDEN`.
4. **Tenant Isolation Check**: Send a request with a tenant-A token and a tampered `X-Hospital-Id: tenant-b` header — observe immediate `403 CROSS_TENANT_ACCESS` rejection.
5. **Patient Registration & Retrieval**: Create a synthetic patient on `/patients`, search by name/MRN, and inspect profile timeline.
6. **Offline Patient Backup Export**: Click **Export CSV** and **Export JSON** on `/patients` (or call `GET /api/patients/export?format=csv|json`) and verify spreadsheet formula neutralization.
7. **Private Prescription Upload & OCR**: Upload synthetic prescription image/PDF on `/prescription-ocr`; verify magic-byte validation, SHA-256 duplicate protection, and private streaming via `/api/prescription-uploads/:id/document` (confirm `/uploads/<file>` returns 404).
8. **Clinician Review & Uncertain Field Confirmation**: Review machine-extracted fields, confirm uncertain items explicitly, and inspect immutable audit log entries.
9. **Medicine Intelligence**: Submit a Warfarin + Aspirin combination and verify deterministic drug-interaction and high-risk alerts fire.
10. **Clinical AI Advisory**: Open `/clinical-assistant`, inspect live status (`rule-based` vs `medgemma`), submit a de-identified medication safety query, and observe mandatory clinician disclaimer.
11. **Pharmacy & Laboratory Workflows**: Open `/pharmacy` (inventory & dispensing with CSV/JSON backup export) and `/laboratory` (test catalog & results).
12. **Secure Logout & Token Revocation**: Call `POST /api/auth/logout`, then replay the same Bearer token against `GET /api/auth/me` — observe `401 TOKEN_REVOKED`.
