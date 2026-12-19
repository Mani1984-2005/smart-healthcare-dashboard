# MediCare Pro — Security Verification & Dependency Audit Report (Phase 4.6)

> **Important Scope Notice**: This report documents implemented controls and automated verification performed in the MediCare Pro codebase. Passing automated security tests does **not** by itself constitute third-party OWASP ASVS or HIPAA/DISHA certification; an external penetration test and production infrastructure audit remain mandatory before processing live patient records.

## 1. Zero-Trust Authentication & Session Controls

| Control | Implementation | Verification |
|---|---|---|
| Mandatory OIDC/JWT Auth | `backend/src/middleware/auth.js`, `backend/src/services/keycloakAdapter.service.js` | Enforces RS256 JWKS verification via `jose` when `KEYCLOAK_JWKS_URI` is set. Rejects missing/malformed/expired tokens with `401 UNAUTHORIZED`. |
| Production Fail-Closed | `backend/src/middleware/auth.js`, `backend/src/middleware/authorize.js`, `backend/src/middleware/ocrAccess.js`, `backend/src/config/env.js` | When `NODE_ENV=production` and `AUTH_ENABLED=false`, all protected endpoints fail closed with `503 AUTH_REQUIRED`. Dev token minting (`POST /api/auth/dev-token`) returns `403 FORBIDDEN` in production; outside production the endpoint is disabled by default and requires `ENABLE_DEV_TOKEN_ENDPOINT=true` (never enabled when `KEYCLOAK_JWKS_URI` is configured). Production startup additionally requires `KEYCLOAK_ISSUER`, `KEYCLOAK_AUDIENCE`, `KEYCLOAK_JWKS_URI` and `STRICT_TENANT_ISOLATION=true`. |
| Token Revocation & Secure Logout | `backend/src/services/tokenRevocation.service.js`, `POST /api/auth/logout` | Revokes active tokens by SHA-256 token fingerprint and `jti` until expiry; replayed revoked tokens are rejected with `401 TOKEN_REVOKED`. Schema includes `revoked_tokens` table (`schema_multitenant.sql`) for multi-replica backing. |
| Biometric Ceremony Integrity | `backend/src/services/biometric.service.js`, `backend/src/server.js` | Verifies challenge expiry, single-use consumption, user ownership, and `challenge.purpose === 'authentication'` (preventing registration-to-auth replay); rate-limited to 10 attempts / 15 minutes. |
| Rate Limiting & Headers | `backend/src/server.js` | `helmet` (with production HSTS), `x-powered-by` disabled, explicit non-wildcard CORS, tiered `express-rate-limit` (300/15m API, 40/15m `/api/auth`, 10/15m `/api/biometric/auth/verify`), 2 MB JSON payload cap, and request timeouts. |

## 2. Role-Based Access Control (RBAC) & Separation of Duties

Defined centrally in `backend/src/config/roles.js` and enforced server-side on every protected route via `requireRole` / `requirePermission`:

- **Supported Roles**: `platform_admin`, `hospital_admin`, `admin`, `doctor`, `nurse`, `pharmacist`, `lab_technician`, `radiologist`, `billing_clerk`, `billing_staff`, `receptionist`, `auditor`, `patient`, `system`.
- **Approval Workflow Hardening** (`backend/src/controllers/approval.controller.js`, `backend/src/routes/approval.routes.js`):
  - `POST /api/approvals` restricted to staff roles (denies `patient`).
  - `GET /api/approvals/:id` restricts reads to the original requester, approvers (`approval:decide`), auditors, or admins (blocks cross-user IDOR).
  - `POST /api/approvals/:id/decide` enforces separation of duties (non-admin requesters cannot approve their own requests).
- **Clinical Assistant Session Isolation** (`backend/src/controllers/clinicalAssistant.controller.js`):
  - `GET /api/clinical-assistant/sessions/:sessionId` verifies session ownership or clinician/admin/auditor role.

## 3. Multi-Tenant Hospital Isolation

- **Database Schema (`backend/src/db/schema_multitenant.sql`)**: Additive, idempotent migration adding `hospitals` registry and nullable `hospital_id UUID REFERENCES hospitals(id)` columns + composite indexes across `users`, `patients`, `prescriptions`, `prescription_uploads`, `invoices`, `lab_reports`, and `audit_logs`.
- **Trusted Claim Extraction (`backend/src/services/tenantGuard.service.js`)**: `req.hospitalId` is extracted exclusively from verified JWT claims (`hospital_id`/`hospitalId`/`tenant_id`) or persisted user rows — client headers/params are never trusted.
- **Anti-Tampering Middleware (`enforceTenantBoundary`)**: Automatically rejects any conflicting `X-Hospital-Id` header, query parameter, or body `hospitalId` with `403 CROSS_TENANT_ACCESS` (platform admins explicitly exempt).
- **Resource Ownership (`assertTenantOwnership`)**: Enforced on patient, prescription, OCR document, invoice, and lab report handlers; supports `STRICT_TENANT_ISOLATION=true` to block unassigned records in multi-hospital deployments.

## 4. Private Clinical Document Storage & Export Safety

- **No Public Upload Hosting**: Express does **not** mount `express.static` on `/uploads` or `/private-prescription-uploads`. Documents stream exclusively through authenticated, RBAC-gated API routes (`GET /api/prescription-uploads/:id/document`, `GET /api/prescriptions/:id/document`) with `Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff`.
- **Path Confinement & Magic-Byte Validation**:
  - `backend/src/services/privateStorage.service.js` generates random server-side filenames, validates strict allowlisted extensions, enforces `resolvedPath.startsWith(PRIVATE_ROOT_DIR + path.sep)`, and sniffs actual file magic bytes (`PNG`, `JPEG`, `WEBP`, `PDF`).
  - `backend/src/middleware/upload.js` and `backend/src/controllers/prescriptions.controller.js` enforce an extension allowlist and magic-byte verification, deleting spoofed uploads immediately.
- **Safe Offline Backups (CSV & JSON)**:
  - All CSV exports (`backend/src/utils/dataExport.js`, `src/utils/recordExport.js`) neutralize spreadsheet formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`) with a leading `'` and RFC 4180 double-quote escaping.
  - Export serializers omit internal server paths (`file_path`, `preprocessed_path`, `stored_filename`).

## 5. OWASP Top 10 / ASVS Control Mapping

| OWASP Risk | Verification Status | Key Controls Verified |
|---|---|---|
| A01 Broken Access Control | Verified in automated tests | Server-side RBAC, tenant boundary anti-tampering, approval IDOR & separation of duties, clinical session ownership, private document streaming. |
| A02 Cryptographic Failures | Verified (config-dependent) | RS256 OIDC JWKS in production, production HSTS, AES-256-CBC encrypted DB backup script, log redaction of tokens/passwords/PHI. TLS termination delegated to ingress/proxy. |
| A03 Injection | Verified in automated tests | Parameterized `pg` queries throughout repositories, CSV formula injection neutralization, DOM XSS remediation in `src/utils/billPdfGenerator.js` (removed `document.write`/`innerHTML`). |
| A04 Insecure Design | Verified in automated tests | Clinical AI advisory-only disclaimers, PII de-identification before MedGemma calls, explicit clinician confirmation for uncertain OCR fields. |
| A05 Security Misconfiguration | Verified in automated tests | Production fail-closed auth & config validator (`validateProductionConfig`), sanitized 5xx production error responses, `x-powered-by` disabled. |
| A06 Vulnerable Components | Audited (open P1/P2 items) | See Section 6 below (`sharp` high advisory in backend; transitive dev/firebase advisories in root). |
| A07 Identification & Auth Failures | Verified in automated tests | JWT expiry enforcement, server-side token revocation on logout, brute-force rate limiting on `/api/auth` and `/api/biometric/auth/verify`. |
| A08 Software & Data Integrity | Verified | Manual-only production CI/CD gate (`workflow_dispatch`), SHA-256 checksums on uploads and DB backups. |
| A09 Logging & Monitoring Failures | Verified in automated tests | Structured JSON logs in production with automatic secret/PHI redaction, `X-Request-Id` correlation IDs, audit log trail, `/api/health/live`, `/api/health/ready`, admin-only `/api/health/metrics`. |
| A10 SSRF | Verified in automated tests | `medgemmaProvider.service.js` requires HTTPS and blocks loopback, link-local metadata (`169.254.169.254`, `metadata.google.internal`), and RFC1918 private ranges in production. |

## 6. Dependency Audit & SBOM Summary

Audited directly against repository lockfiles (`backend/package-lock.json` via `npm audit --omit=dev` and root `bun.lock` via `bun audit`):

| Scope | Package | Severity | Advisory Summary | Recommended Action |
|---|---|---|---|---|
| Backend runtime | `sharp@0.33.5` (constraint `^0.33.5`) | **High** | Inherited native libvips/libheif/librsvg vulnerabilities (`GHSA-f88m-g3jw-g9cj`, `GHSA-rgj7-g3m4-5g8c`, `GHSA-wq5f-xc86-pv6w`); fix requires breaking upgrade to `sharp@0.35.6`. | **Open P1 before production pilot**: Schedule controlled upgrade to `sharp@0.35.6` in staging with full `imagePreprocess.service.js` visual/OCR regression verification (not blindly upgraded here to avoid breaking ABI compatibility). |
| Frontend transitive | `@grpc/grpc-js@1.9.16` (via `firebase`) | High / Low | Certificate auth context & error detail advisories in transitive Firestore gRPC client (`GHSA-m9gg-hp2v-232j`). | **Low runtime exposure**: MediCare Pro's authoritative clinical data uses PostgreSQL via Express, not Firestore gRPC. Remove unused `firebase` dependency or upgrade `firebase` when migrating frontend login fully to Keycloak OIDC. |
| Frontend build-only | `glob@11.1.0`, `minimatch` (via `vite-plugin-pwa`, `eslint`) | Moderate | Build/lint-time dev tooling only (not shipped in runtime browser bundle). | Upgrade during next build-toolchain maintenance window. |

### Key Runtime SBOM Components
- **Frontend**: `react@19.2.6`, `react-dom@19.2.6`, `react-router-dom@7.18.1`, `@tanstack/react-query@5.101.4`, `lucide-react@1.21.0`, `jspdf@4.2.1`, `html2canvas@1.4.1`, `@zxing/browser@0.2.0`, `vite@8.0.12`.
- **Backend**: `express@5.0.1`, `pg@8.13.1`, `helmet@8.0.0`, `cors@2.8.5`, `express-rate-limit@7.4.1`, `multer@1.4.5-lts.1`, `jose@5.9.6`, `jsonwebtoken@9.0.2`, `sharp@0.33.5`, `tesseract.js@5.1.1`, `pdf-parse@1.1.1`, `qrcode@1.5.4`.
