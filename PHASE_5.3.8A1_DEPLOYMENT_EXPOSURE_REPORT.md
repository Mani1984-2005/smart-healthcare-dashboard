# PHASE 5.3.8A.1 — PostgreSQL Deployment & Repository Exposure Investigation

**Project:** MediCare Pro  
**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Previous Audit:** Phase 5.3.8A (`PHASE_5.3.8A_SECURITY_INVENTORY.md`)  
**Audit Date:** 2026-12-16  
**Mode:** STRICTLY READ-ONLY

---

## Executive Summary

| Investigation Area | Verdict | Risk Level | Summary |
| :--- | :--- | :--- | :--- |
| **1. Tracked PGlite Files (`backend/.pgdata/`)** | **NEEDS VERIFICATION** | **Low** | 70 PostgreSQL/PGlite binary data/WAL/catalog files are tracked in Git (commit `f59b62c`). Read-only inspection of an isolated copy shows **0 patient, doctor, or appointment rows** (only schema seed metadata). Automated tests use `memory://`. **Recommendation: REMOVE FROM TRACKING** (`git rm -r --cached` + `.gitignore`). |
| **2. Docker Compose Migration Profile (`docker-compose.yml`)** | **FAIL** | **Medium** | `migrate` service defaults to `PGUSER=${PGUSER:-medicare_app}` and shares the exact same `PGUSER`/`PGPASSWORD` variable names as `backend` and `postgres`. It cannot access `E:\MediCare-Secrets`, and lacks a dedicated `MIGRATOR_PGUSER`/`MIGRATOR_PGPASSWORD` separation. |
| **3. Kubernetes Migration Job (`deploy/k8s/40-migrate-job.yaml`)** | **FAIL** | **Medium** | `db-migrate` Job mounts `medicare-pro-secrets` (same Secret as `backend` and `postgres`, which defines `PGUSER: "medicare_app"` in `00-namespace-config.yaml:38`) instead of a dedicated migrator Secret. Additionally, `NetworkPolicy` `postgres-allow-backend-only` (`40-migrate-job.yaml:24-34`) only allows `app: backend` pods to reach `postgres:5432`, blocking `db-migrate`. |
| **4. Cross-Environment Credential Architecture** | **NEEDS VERIFICATION** | **Medium** | Local Windows enforces strict `medicare_app` vs `medicare_migrator` separation, whereas Docker Compose and Kubernetes conflate runtime and migration credentials under a single `PGUSER`/`PGPASSWORD` pair. |

---

## 1. Investigation 1 — Tracked PGlite Database Files (`backend/.pgdata/`)

### 1.1 Tracked File Inventory & Categorization
`git ls-files backend/.pgdata` reports **70 tracked files** across 8 subdirectories/entries:

| Directory / File | Count | Classification |
| :--- | :---: | :--- |
| `backend/.pgdata/base/5/*` | 61 | PostgreSQL/PGlite relation & system catalog files (including `_vm` visibility maps) |
| `backend/.pgdata/global/*` | 2 | Cluster-wide catalog metadata |
| `backend/.pgdata/pg_wal/*` | 2 | Write-Ahead Log (WAL) segments |
| `backend/.pgdata/pg_logical/*` | 1 | Logical replication metadata directory file |
| `backend/.pgdata/pg_multixact/*` | 1 | MultiXact transaction status file |
| `backend/.pgdata/pg_subtrans/*` | 1 | Subtransaction status file |
| `backend/.pgdata/pg_xact/*` | 1 | Transaction commit status (`0000`) |
| `backend/.pgdata/postmaster.pid` | 1 | Ephemeral lock/PID file |
| **Total** | **70** | |

### 1.2 Git Tracking & History
- **Commit history (`git log --oneline -- backend/.pgdata`):** Added in a single commit, `f59b62c` (`chore: update CI, env configuration, and dependencies`).
- **Working tree status (`git status --short`):** 23 files under `backend/.pgdata/` are currently modified due to local PGlite runs.
- **`.gitignore`:** Contains no entry for `.pgdata` or `backend/.pgdata/`.

### 1.3 Content & Sensitivity Classification (Isolated Copy Inspection)
An isolated temporary copy of `backend/.pgdata/` was queried in-process via `@electric-sql/pglite` (row counts and table names only; original directory untouched, temp copy deleted):
- **Public tables:** `38`
- **Non-zero tables (6):** `permissions` (`17`), `pharmacies` (`1`), `price_list` (`7`), `role_permissions` (`110`), `roles` (`14`), `users` (`1`).
- **Clinical/operational tables:** `0` rows in `patients`, `0` rows in `doctors`, `0` rows in `appointments`, `0` rows in `prescriptions`, `0` rows in `invoices`, `0` rows in `lab_reports`.
- **Finding:** `backend/.pgdata/` currently contains **only reproducible schema seed data** and WAL/catalog metadata — **no real patient, doctor, or appointment records**. However, if a developer runs locally against PGlite, future `git add .` commands could inadvertently commit local test/clinical records.

### 1.4 Development & Test Dependency
- **Automated tests (`backend/tests/helpers/testEnv.js:73-75`):** Explicitly force `DB_MODE = 'pglite'` and `PGLITE_DATA_DIR = 'memory://'`, so **no automated test reads or requires `backend/.pgdata/`**.
- **Local dev fallback (`backend/src/config/db.js:13,317-325`):** Uses `DEFAULT_PGLITE_DATA_DIR` (`backend/.pgdata`) only when external PostgreSQL is not configured/reachable, and automatically initializes + migrates it from `SCHEMA_FILES` (`db.js:275-287`).

### 1.5 Recommendation
- **Verdict:** **REMOVE FROM TRACKING** (do not execute yet).
- Remove from Git index (`git rm -r --cached backend/.pgdata`) and add `**/.pgdata/` to `.gitignore`.

---

## 2. Investigation 2 — Docker Compose Migration Profile (`docker-compose.yml`)

### 2.1 Credential Inheritance & Role Usage
- **`postgres` (`docker-compose.yml:16-19`):** `POSTGRES_USER: ${PGUSER:-medicare_app}`, `POSTGRES_PASSWORD: ${PGPASSWORD:?PGPASSWORD is required}`, `POSTGRES_DB: ${PGDATABASE:-medicare_pro}`.
- **`backend` (`docker-compose.yml:41-45`):** `PGHOST: postgres`, `PGPORT: 5432`, `PGUSER: ${PGUSER:-medicare_app}`, `PGPASSWORD: ${PGPASSWORD:?PGPASSWORD is required}`, `PGDATABASE: ${PGDATABASE:-medicare_pro}`.
- **`migrate` (`docker-compose.yml:90-106`):** `profiles: ["migrate"]`, `command: ["node", "src/db/migrate.js"]`, `PGUSER: ${PGUSER:-medicare_app}`, `PGPASSWORD: ${PGPASSWORD:?PGPASSWORD is required}`, `PGDATABASE: ${PGDATABASE:-medicare_pro}`.
- **`pg-backup` (`docker-compose.yml:108-124`):** `profiles: ["backup"]`, also uses `PGUSER: ${PGUSER:-medicare_app}`.

### 2.2 Findings
1. **Default / inherited identity:** Without `--env-file .env.production`, `docker compose` inherits root `.env` (`PGUSER=medicare_app`). Even with `--env-file`, `migrate` and `backend` read the **exact same** `PGUSER`/`PGPASSWORD` variables.
2. **Access to `E:\MediCare-Secrets`:** **None.** The `migrate` service declares no `volumes:` (`docker-compose.yml:90-106`).
3. **Least-privilege conflict:** Running `migrate` with `medicare_app` will fail with PostgreSQL `42501` (`permission denied`). Conversely, setting `PGUSER=medicare_migrator` in `.env` / `.env.production` would grant `backend` (and `postgres` init) migrator/owner privileges.
4. **Exposure:** Credentials are passed as container environment variables (visible via `docker inspect` to host/Docker-socket admins, standard for Compose unless Docker Secrets `/run/secrets/*` are used), not printed in `migrate.js` logs.
5. **Separation:** Execution is separated (`profiles: ["migrate"]`, `backend` does not run migrations), **but credential identity is not separated**.

---

## 3. Investigation 3 — Kubernetes Migration Job (`deploy/k8s/40-migrate-job.yaml`)

### 3.1 Secret References & Manifest Inventory
- **`deploy/k8s/40-migrate-job.yaml:18-21`:** Job `db-migrate` (`namespace: medicare-pro`, `command: ["node", "src/db/migrate.js"]`) loads all keys from:
  - `configMapRef: { name: medicare-pro-config }` (`PGHOST: "postgres"`, `PGPORT: "5432"`, `PGDATABASE: "medicare_pro"` in `00-namespace-config.yaml:7-20`)
  - `secretRef: { name: medicare-pro-secrets }`
- **`deploy/k8s/00-namespace-config.yaml:22-41`:** `medicare-pro-secrets` is checked in as a **placeholder template** (`PGUSER: "medicare_app"`, `PGPASSWORD: "REPLACE_ME"`, `JWT_SECRET: "REPLACE_ME"`) with comments instructing out-of-band creation (`kubectl create secret` / Vault / External Secrets). No real credentials are in the manifest.

### 3.2 Findings
1. **No dedicated migrator identity:** `20-backend.yaml:18-20`, `10-postgres.yaml:24-29`, and `40-migrate-job.yaml:19-21` all reference the exact same Secret (`medicare-pro-secrets`), which sets `PGUSER: "medicare_app"`. Thus `db-migrate` uses the application runtime role (`medicare_app`) and would fail with `42501` against a least-privilege database.
2. **Kubernetes RBAC / permissions:** `40-migrate-job.yaml` does not specify a `serviceAccountName` or any `Role`/`ClusterRole`, so it runs with the namespace `default` ServiceAccount (no elevated K8s API permissions).
3. **NetworkPolicy blocker:** `deploy/k8s/40-migrate-job.yaml:24-34` defines `postgres-allow-backend-only`, which permits ingress to `app: postgres` port `5432` **only** from `podSelector: { matchLabels: { app: backend } }`. Because `db-migrate` has no `app: backend` label, this `NetworkPolicy` blocks `db-migrate` from connecting to `postgres`.

---

## 4. Investigation 4 — Cross-Environment Credential Architecture

| Environment | Runtime Identity | Migration Identity | Status |
| :--- | :--- | :--- | :--- |
| **Local Windows** | `medicare_app` (via root `.env`) | `medicare_migrator` (via external `E:\MediCare-Secrets\.medicare_migrator.env`, ACL-protected) | **PASS** — Strict role & file separation; `backend/src/server.js` never runs migrations. |
| **Docker Compose** | `medicare_app` (`PGUSER` in `docker-compose.yml:43`) | `medicare_app` (`PGUSER` in `docker-compose.yml:102`, shared variable) | **FAIL** — Runtime and migration share `PGUSER`/`PGPASSWORD`; `migrate` fails against least-privilege DB. |
| **Kubernetes** | `medicare_app` (`medicare-pro-secrets` in `20-backend.yaml:20`) | `medicare_app` (`medicare-pro-secrets` in `40-migrate-job.yaml:21`, shared Secret) | **FAIL** — Runtime and migration share `medicare-pro-secrets`; `NetworkPolicy` also blocks `db-migrate` pod. |

### Recommended Consistent Least-Privilege Architecture
1. **Runtime (`backend`):** Always receives `PGUSER=medicare_app` + `PGPASSWORD` from runtime-only secret (`E:\MediCare-Pro\...\ .env` locally; `medicare_app` env/secret in Compose; `medicare-pro-secrets` in K8s).
2. **Migration (`migrate`):** Always receives `medicare_migrator` credentials from a **separate** migrator-only source:
   - **Local Windows:** `E:\MediCare-Secrets\.medicare_migrator.env` (already implemented).
   - **Docker Compose:** Dedicated `MIGRATOR_PGUSER` / `MIGRATOR_PGPASSWORD` (or Docker secret `/run/secrets/migrator_env`) mapped to `PGUSER`/`PGPASSWORD` inside the `migrate` service only.
   - **Kubernetes:** Dedicated `medicare-pro-migrator-secrets` Secret mounted only by `db-migrate` Job, plus a `NetworkPolicy` rule (or pod label) allowing `db-migrate` -> `postgres:5432`.

---

## 5. Recommended Remediation Sequence (For Approval)

1. **Repository Hygiene (Low Risk):** Untrack `backend/.pgdata/` (`git rm -r --cached backend/.pgdata`) and add `**/.pgdata/` to `.gitignore`.
2. **Docker Compose Hardening (Medium):** Update `migrate` service in `docker-compose.yml` to use `MIGRATOR_PGUSER:-medicare_migrator` and `MIGRATOR_PGPASSWORD:?MIGRATOR_PGPASSWORD is required` (never sharing runtime `PGUSER`/`PGPASSWORD`).
3. **Kubernetes Manifest Hardening (Medium):** Add a separate placeholder `medicare-pro-migrator-secrets` reference to `40-migrate-job.yaml` and allow `db-migrate` ingress to `postgres:5432` in `NetworkPolicy`.

**Audit Complete.** No source files, `.env` files, database objects, roles, or Git history were modified. Awaiting your review and approval before Phase 5.3.8B.
