# PHASE 5.3.8C — Secret Storage & Credential Exposure Security Audit

**Project:** MediCare Pro  
**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Secret Directory:** `E:\MediCare-Secrets`  
**Audit Date:** 2026-12-16  
**Mode:** STRICTLY READ-ONLY

---

## 1. Executive Summary

| Audit Area | Verdict | Risk Level | Summary |
| :--- | :--- | :--- | :--- |
| **1. Windows Secret Storage (`E:\MediCare-Secrets`)** | **PASS** | **None** | Directory and `.medicare_migrator.env` (`122` bytes) exist, owned by `NAMANKUMAR\naman`, with NTFS inheritance disabled (`AreAccessRulesProtected = True`) and access restricted exclusively to `NAMANKUMAR\naman`, `NT AUTHORITY\SYSTEM`, and `BUILTIN\Administrators`. Parent `E:\` broad ACEs are blocked. |
| **2. Repository & Git History Exposure** | **PASS** | **None** | Zero real credentials, `.env` files, `.dump` files, or `backend/.pgdata/` files are tracked or present in Git history. Staged index contains only the `70` `git rm --cached` deletions for `backend/.pgdata/`. |
| **3. Docker Secret Delivery** | **PASS** | **Low** | `migrate` service uses file-backed Docker secret `migrator_pg_password` (`/run/secrets/migrator_pg_password`) with `PGUSER=medicare_migrator`. `docker compose --profile migrate config` does not embed secret contents. `backend` does not mount `migrator_pg_password`. |
| **4. Kubernetes Secret Delivery** | **PASS (NEEDS CLUSTER VERIFICATION)** | **Low** | `medicare-pro-secrets` (`medicare_app`) and `medicare-pro-migrator-secrets` (`medicare_migrator`) are separate placeholder Secrets (`REPLACE_ME`). `Job/db-migrate` mounts only `medicare-pro-migrator-secrets`, `NetworkPolicy` restricts TCP `5432` to `app: backend` and `app: db-migrate`, and no elevated RBAC/ServiceAccount grants exist. |
| **5. Logs, Temp Files & Process Exposure** | **PASS** | **Low** | `migrate.js`, `db.js`, `env.js`, `errorHandler.js`, and `logger.js` never log passwords or secret file contents; production 5xx errors return sanitized messages. (Minor enhancement: `logger.js` could also scrub `postgres://user:pass@` URIs in freeform strings.) |
| **6. Rotation & Recovery Readiness** | **NEEDS VERIFICATION** | **Low** | `docs/OPERATIONS.md:53-66` documents `medicare-pro-secrets` (`medicare_app`) rotation in Kubernetes, but does not yet document `medicare_migrator` rotation across Windows (`E:\MediCare-Secrets`), Docker Compose (`./secrets/migrator_pg_password.txt`), and Kubernetes (`medicare-pro-migrator-secrets`). |

---

## 2. Windows ACL Verification (`E:\MediCare-Secrets`)

### 2.1 Directory & File Metadata (No Secret Contents Read)
- **Directory:** `E:\MediCare-Secrets`
  - `Exists = True`, `Owner = NAMANKUMAR\naman`, `AreAccessRulesProtected = True`
  - Explicit ACEs (all `Inherited = False`):
    - `NT AUTHORITY\SYSTEM` | `FullControl` | `Allow`
    - `BUILTIN\Administrators` | `FullControl` | `Allow`
    - `NAMANKUMAR\naman` | `FullControl` | `Allow`
- **Secret File:** `E:\MediCare-Secrets\.medicare_migrator.env`
  - `Exists = True`, `Length = 122` bytes
  - `CreationTimeUtc = 2026-12-16T11:15:05.5663946Z`, `LastWriteTimeUtc = 2026-12-16T11:19:53.4103457Z`
  - `Owner = NAMANKUMAR\naman`, `AreAccessRulesProtected = True`
  - Explicit ACEs (all `Inherited = False`):
    - `NT AUTHORITY\SYSTEM` | `FullControl` | `Allow`
    - `BUILTIN\Administrators` | `FullControl` | `Allow`
    - `NAMANKUMAR\naman` | `FullControl` | `Allow`
- **Backup directory check (`E:\backups\`):** Only `medicare_pro_pre_cutover_20261216_160025.dump` (`158,340` bytes) and `medicare_pro_pre_reconcile.dump` (`69,858` bytes) exist; no `.medicare_migrator.env` remains.

### 2.2 Parent Directory (`E:\`) Exposure Analysis
- `E:\` has broad ACEs for `NT AUTHORITY\Authenticated Users` (`Modify, Synchronize`) and `BUILTIN\Users` (`ReadAndExecute, Synchronize`).
- Because `AreAccessRulesProtected = True` on both `E:\MediCare-Secrets` and `E:\MediCare-Secrets\.medicare_migrator.env`, inheritance from `E:\` is blocked, and zero `Users`, `Authenticated Users`, or `Everyone` ACEs exist on either object.

---

## 3. Repository & Historical Git Exposure Results

- **`.gitignore` (`E:\MediCare-Pro\smart-healthcare-dashboard\.gitignore:26-40`):** Excludes `.env`, `.env.*` (except `!.env.example`), `**/.env`, `**/.env.*` (except `!**/.env.example`), `database-backups/*.dump`, `**/.pgdata/`, and `secrets/`.
- **Tracked file scan (`git ls-files`):** Only `.env.example`, `medicare-voice-intelligence/.env.example`, and `voice-intelligence/.env.example` match `.env*`. Zero `.env`, `.dump`, `.key`, `.pem`, `secret`, `migrator`, or `.pgdata` files are tracked.
- **Staged changes (`git diff --cached --name-status`):** `70` `D` (deleted from index) entries for `backend/.pgdata/*` only.
- **Current working tree diff:** Contains only `REPLACE_ME` placeholders in Kubernetes templates and non-secret configuration/code changes.
- **Historical Git scan (`git log --all --stat --oneline -- '**/.env' '.env' '.env.production' '*.dump' '*.key' '*.pem' '*migrator*' '*secret*'`):** Returned **0 commits** — no historical secret files or dumps were found in Git history.

---

## 4. Docker Secret Delivery Verification

- **`docker-compose.yml:95-115,139-143`:**
  - `migrate` service (`profiles: ["migrate"]`) sets `PGUSER: ${MIGRATOR_PGUSER:-medicare_migrator}` and `PGPASSWORD_FILE: /run/secrets/migrator_pg_password`, and mounts `secrets: [migrator_pg_password]`.
  - Top-level `secrets.migrator_pg_password` references `file: ${MIGRATOR_PASSWORD_FILE:-./secrets/migrator_pg_password.txt}`.
  - `backend` service (`docker-compose.yml:34-79`) uses runtime `PGUSER: ${PGUSER:-medicare_app}` and has **no** `secrets:` mount for `migrator_pg_password`.
- **Rendered Compose check (`docker compose --profile migrate --env-file <tmp> config`):**
  - `CONTAINS_SYNTHETIC_MIGRATOR_SECRET=False` (file-backed secret content is never interpolated into Compose config).
  - `CONTAINS_PGPASSWORD_FILE=True`, `MIGRATE_USER_IS_MIGRATOR=True`.
- **External provisioning documentation:** `docker-compose.yml:10-14` explicitly documents that Windows host secret directories (e.g. `E:\MediCare-Secrets`) are not accessible inside Linux containers and that the file-backed secret must be provisioned externally.

---

## 5. Kubernetes Secret Delivery Verification

- **`deploy/k8s/00-namespace-config.yaml:31-56`:**
  - `medicare-pro-secrets` defines runtime `PGUSER: "medicare_app"` and `PGPASSWORD: "REPLACE_ME"`.
  - `medicare-pro-migrator-secrets` defines migration `PGUSER: "medicare_migrator"` and `PGPASSWORD: "REPLACE_ME"`.
  - Both include out-of-band provisioning comments; no real secrets are committed, and `REPLACE_ME` placeholders cannot be mistaken for live credentials.
- **`deploy/k8s/20-backend.yaml:18-20` & `deploy/k8s/10-postgres.yaml:24-29`:** Mount only `medicare-pro-secrets` (`medicare_app`).
- **`deploy/k8s/40-migrate-job.yaml:12-40`:**
  - `Job/db-migrate` (labeled `app: db-migrate`) mounts only `medicare-pro-config` and `medicare-pro-migrator-secrets` (`medicare_migrator`).
  - No `ServiceAccount`, `Role`, `ClusterRole`, or `RoleBinding` manifests exist in `deploy/k8s/`, so no elevated Kubernetes API Secret permissions are granted.
  - `NetworkPolicy/postgres-allow-backend-only` permits TCP `5432` ingress to `app: postgres` exclusively from `app: backend` and `app: db-migrate`.

---

## 6. Logging, Temporary Files & Process Exposure

- **`backend/src/db/migrate.js:124-234`:** `resolveMigrationCredentials()` reads `MIGRATOR_ENV_FILE` or `PGPASSWORD_FILE` in memory; error messages report only file paths or role names (`medicare_app`), never password values or `DATABASE_URL` credentials. CLI `catch` logs only `err.message`.
- **`backend/src/config/db.js:85-143`:** Logs only `host:port/database` (`db.js:142`) or `'via DATABASE_URL'` (`db.js:107`), never `PGPASSWORD` or full connection strings.
- **`backend/src/config/env.js:157-216`:** `validateProductionConfig()` returns structured error strings naming variable names only (`PGPASSWORD`, `KEYCLOAK_JWKS_URI`), never values.
- **`backend/src/utils/logger.js:4-30`:** `redactSensitiveMeta()` redacts sensitive keys (`password`, `secret`, `token`, etc.) and `Bearer`/JWT tokens.
- **`backend/src/middleware/errorHandler.js:14-51`:** Production 5xx responses return static `PRODUCTION_SAFE_5XX_MESSAGES_BY_CODE` / `PRODUCTION_INTERNAL_ERROR_MESSAGE`, suppressing raw database error messages and stack traces.

---

## 7. Credential Rotation & Recovery Readiness

- **Existing documentation (`docs/OPERATIONS.md:53-66`):** Covers `medicare-pro-secrets` (`medicare_app`) rotation in Kubernetes (`kubectl create secret ... --dry-run=client -o yaml | kubectl apply -f -` + `ALTER ROLE ... PASSWORD` + `kubectl rollout restart`).
- **Identified documentation gap (Low):** `docs/OPERATIONS.md` does not yet document:
  1. `medicare_migrator` rotation on local Windows (`ALTER ROLE medicare_migrator` + updating `E:\MediCare-Secrets\.medicare_migrator.env` while preserving ACLs).
  2. Docker Compose `./secrets/migrator_pg_password.txt` replacement.
  3. Kubernetes `medicare-pro-migrator-secrets` rotation.
  4. Recovery steps if `E:\MediCare-Secrets\.medicare_migrator.env` is lost/corrupted (rotating password as `postgres` superuser and recreating the ACL-protected file).

---

## 8. Recommended Remediation Actions (Optional / Future)

1. **Documentation (`Low`):** Add `medicare_migrator` rotation and recovery runbook steps (Windows, Docker Compose, Kubernetes) to `docs/OPERATIONS.md`.
2. **Logger Defense-in-Depth (`Low`):** Extend `redactSensitiveMeta()` in `backend/src/utils/logger.js` to also mask `postgres(ql)?://[^@]+@` patterns in freeform strings.

**Audit Complete.** No secrets were displayed, and no files, ACLs, roles, or Git objects were modified. Awaiting your review and approval.
