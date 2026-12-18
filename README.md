# Medicare Pro — Enterprise AI Prescription Analyzer

A full-stack system for digitizing, OCR-scanning, and AI-assisted analysis of
prescriptions, with enterprise workflow features: RBAC, approvals, biometric
auth, notifications, and full audit/versioning history.

## Architecture

```
medicare-pro/
├── backend/     Node.js 20 + Express 5 API, PostgreSQL 16, Tesseract OCR
├── frontend/    React 19 + Vite SPA, Tailwind CSS
├── deploy/
│   ├── k8s/     Kubernetes manifests (namespace, Postgres, backend,
│   │            frontend, ingress, migration job, network policy)
│   └── nginx/   (frontend/nginx.conf) — SPA + reverse proxy config
├── docker-compose.yml   Single-host / staging deployment
└── .github/workflows/   CI: lint, test, build, push, deploy
```

Backend follows a layered, dependency-inverted structure:
`routes → controllers → services → repositories → db`, with cross-cutting
concerns (auth, RBAC, approvals, notifications) wired in via
`workflowBootstrap.js` rather than imported directly into domain services —
this keeps Part 1/2 domain code (OCR, AI analysis) free of a hard dependency
on Part 3B's enterprise workflow layer (Dependency Inversion / Open-Closed).

Module 1 remediation enforced this boundary: controllers and services contain
no direct SQL (audited by `backend/tests/module1CodeQualityRemediation.test.js`);
domain SQL lives in `backend/src/repositories/`, shared transactions in
`backend/src/db/transaction.js`, and only documented infrastructure services
(`audit`, `tenantGuard`, `tokenRevocation`) are allowlisted. The app is split
into `src/app.js` (express app) and `src/server.js` (startup, validation,
graceful shutdown). The authoritative endpoint inventory and contracts are in
[`docs/API.md`](docs/API.md).

## Component inventory

| Layer | Capability |
|---|---|
| Foundation (Part 1) | Prescription upload, OCR (Tesseract), PDF parsing, image preprocessing |
| Intelligence (Part 2) | AI-assisted medicine identification, interaction/severity/risk flags, summaries |
| Core Enterprise (Part 3A) | Patient records, pharmacy dispensation, lab reports, billing, search, analytics |
| Workflow & Security (Part 3B) | RBAC, Keycloak-backed auth, biometric (WebAuthn) login, approval workflows, multi-channel notifications, entity versioning/audit |
| Production Readiness (Part 3C) | Containerization, Kubernetes manifests, CI/CD, this documentation set |

## Quick start (local development)

```bash
cp .env.production.example .env       # then edit values
docker compose --profile migrate run --rm migrate
docker compose up -d --build
```

Frontend: http://localhost:8080 · Backend health check: `GET /api/health`

See [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) for staging/production
deployment, [`docs/OPERATIONS.md`](docs/OPERATIONS.md) for
monitoring/runbooks, and [`docs/API.md`](docs/API.md) for the REST surface.

## Validation

```bash
# Backend (default: isolated in-memory PGlite; never targets live medicare_pro)
cd backend && npm test

# Disposable PostgreSQL integration checks (must point to a non-medicare_pro DB)
TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/medicare_module1_test \
  node --import ./tests/helpers/testEnv.js --test --test-concurrency=1 \
  tests/appointments.test.js tests/phase1IntegrationHardening.test.js

# Frontend tests, lint, and production build
npm test && npm run lint && npm run build

# Canonical MVI test suite (requires its Python dependencies)
cd medicare-voice-intelligence && python -m pytest
```

Module 1 remediation evidence and explicit exceptions are recorded in
[`MODULE_1_FINAL_REMEDIATION_REPORT.md`](MODULE_1_FINAL_REMEDIATION_REPORT.md).

## Regulatory & compliance note

This codebase provides technical building blocks (OCR, workflow, audit
trail) for a clinical-adjacent system. It is **not**, by itself, a validated
medical device or a HIPAA-compliant deployment. Before any use with real
patient data, an organization deploying this must independently handle:
data-processing agreements and encryption-at-rest/in-transit configuration,
access logging/retention policy, a security risk assessment, and — if the AI
analysis output is used to inform clinical decisions — the applicable
regulatory pathway in its jurisdiction (e.g., FDA clearance in the US for
clinical decision support software that meets the relevant criteria). See
`docs/DEPLOYMENT.md` → "Compliance checklist" for a starting list of items
to route to your compliance/legal/security teams.
