# PHASE 5.3.8A.2 — PostgreSQL Deployment Least-Privilege Remediation Report

**Project:** MediCare Pro  
**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Date:** 2026-12-16  
**Final Verdict:** **PASS** (with cluster-side `kubectl` server-schema validation noted as `NEEDS VERIFICATION` when a live Kubernetes cluster is connected)

---

## 1. Changes Made & Files Modified

| File | Change Summary |
| :--- | :--- |
| [`.gitignore`](file:///E:/MediCare-Pro/smart-healthcare-dashboard/.gitignore#L34-L40) | Added `**/.pgdata/` and `secrets/` ignore rules so embedded PGlite storage and local Docker Compose secret files are never tracked. |
| `backend/.pgdata/` (Git index only) | Executed `git rm -r --cached backend/.pgdata` to untrack all 70 binary/catalog/WAL files while preserving all local files on disk (`1,241` files intact). |
| [`backend/src/db/migrate.js`](file:///E:/MediCare-Pro/smart-healthcare-dashboard/backend/src/db/migrate.js#L124-L234) | Added `resolveMigrationCredentials()` and updated the CLI entry point to load `MIGRATOR_ENV_FILE`, `PGPASSWORD_FILE` / `MIGRATOR_PASSWORD_FILE` (Docker file-backed secrets), or non-production Windows `E:\MediCare-Secrets\.medicare_migrator.env`; fails closed in production if `medicare_app` is used or secret files/passwords are missing/empty. |
| [`docker-compose.yml`](file:///E:/MediCare-Pro/smart-healthcare-dashboard/docker-compose.yml#L95-L143) | Separated `migrate` service identity to `PGUSER: ${MIGRATOR_PGUSER:-medicare_migrator}` and `PGPASSWORD_FILE: /run/secrets/migrator_pg_password` backed by a top-level `secrets.migrator_pg_password` (`file: ${MIGRATOR_PASSWORD_FILE:-./secrets/migrator_pg_password.txt}`), mounted only on `migrate`. Documented external secret provisioning and Windows host isolation. |
| [`deploy/k8s/00-namespace-config.yaml`](file:///E:/MediCare-Pro/smart-healthcare-dashboard/deploy/k8s/00-namespace-config.yaml#L42-L56) | Added dedicated placeholder Secret `medicare-pro-migrator-secrets` (`PGUSER: "medicare_migrator"`, `PGPASSWORD: "REPLACE_ME"`) separate from `medicare-pro-secrets` (`medicare_app`). |
| [`deploy/k8s/40-migrate-job.yaml`](file:///E:/MediCare-Pro/smart-healthcare-dashboard/deploy/k8s/40-migrate-job.yaml#L12-L40) | Updated `Job/db-migrate` to label pods `app: db-migrate`, mount `medicare-pro-migrator-secrets` instead of `medicare-pro-secrets`, and updated `NetworkPolicy/postgres-allow-backend-only` to permit ingress on TCP `5432` only from `app: backend` and `app: db-migrate`. |
| [`backend/tests/migrationCredentials.test.js`](file:///E:/MediCare-Pro/smart-healthcare-dashboard/backend/tests/migrationCredentials.test.js#L1-L119) | Added 5 focused unit tests covering `PGPASSWORD_FILE`, `MIGRATOR_ENV_FILE`, missing/empty secret fail-closed errors, and production `medicare_app` rejection. |

---

## 2. Before / After Credential Architecture

| Environment | Before | After |
| :--- | :--- | :--- |
| **Git Repository** | 70 `backend/.pgdata/` files tracked; no `**/.pgdata/` or `secrets/` ignore rules. | `0` `backend/.pgdata/` files tracked; local directory preserved; `**/.pgdata/` and `secrets/` ignored. |
| **Local Windows** | Runtime `.env` (`medicare_app`); CLI `migrate.js` inherited `.env` unless overridden. | Runtime `.env` (`medicare_app`) unchanged; CLI `migrate.js` loads `E:\MediCare-Secrets\.medicare_migrator.env` (dev) or `MIGRATOR_ENV_FILE`, and fails closed on `medicare_app` in production. |
| **Docker Compose** | `migrate` used `PGUSER=${PGUSER:-medicare_app}` and `PGPASSWORD` shared with `backend`. | `migrate` uses `PGUSER=${MIGRATOR_PGUSER:-medicare_migrator}` + `/run/secrets/migrator_pg_password` (`secrets:` mount on `migrate` only); `backend` stays `medicare_app`. |
| **Kubernetes** | `Job/db-migrate` mounted `medicare-pro-secrets` (`medicare_app`); `NetworkPolicy` blocked `db-migrate`. | `Job/db-migrate` (`app: db-migrate`) mounts `medicare-pro-migrator-secrets` (`medicare_migrator`); `NetworkPolicy` allows only `app: backend` and `app: db-migrate` on TCP `5432`. |

---

## 3. Validation Commands & Results

| Check | Command | Result |
| :--- | :--- | :--- |
| **Git tracking & ignore** | `git ls-files backend/.pgdata`, `git check-ignore -v backend/.pgdata/postmaster.pid` | **PASS** — `PGDATA_TRACKED=0`, `PGDATA_LOCAL_EXISTS=True`, ignored by `.gitignore`. |
| **Docker Compose validation** | `docker compose --env-file <tmp> -f docker-compose.yml config -q` | **PASS** — Exit code `0` (validated with temporary synthetic secret file; no containers started). |
| **K8s YAML static validation** | `python` (`yaml.safe_load_all` on all 5 `deploy/k8s/*.yaml` files) | **PASS** — All 5 manifests (`15` Kubernetes resources) parsed cleanly. (`kubectl apply --dry-run=client` timed out contacting `localhost:8080/api` because no cluster is running locally.) |
| **Focused migration credential tests** | `node --import ./backend/tests/helpers/testEnv.js --test backend/tests/migrationCredentials.test.js` | **PASS** — `5` passed, `0` failed, `0` skipped. |
| **Full backend test suite** | `npm --prefix backend test` | **PASS** — `242` tests across `45` suites: `237` passed, `0` failed, `5` skipped (2 missing `gs`, 2/3 unreachable PaddleOCR or `TEST_DATABASE_URL` not set — pre-existing environment skips). |
| **Secret leakage scan** | `git diff -- .gitignore docker-compose.yml deploy/k8s/00-namespace-config.yaml deploy/k8s/40-migrate-job.yaml backend/src/db/migrate.js` | **PASS** — Zero real passwords or secrets in diff (`REPLACE_ME` placeholders only). |

---

## 4. Remaining Deployment Prerequisites & Security Limitations

1. **Docker Compose secret provisioning:** Before running `docker compose --profile migrate run --rm migrate`, provision the external file `./secrets/migrator_pg_password.txt` (or set `MIGRATOR_PASSWORD_FILE` to a host file with `0600` permissions). Windows `E:\MediCare-Secrets` is not automatically mounted into Linux containers.
2. **Kubernetes out-of-band Secret provisioning:** Replace `REPLACE_ME` placeholders in `medicare-pro-secrets` and `medicare-pro-migrator-secrets` out-of-band (via `kubectl create secret`, Vault, or External Secrets Operator) before applying manifests.
3. **Live cluster dry-run:** Run `kubectl apply --dry-run=server -f deploy/k8s/` against the target Kubernetes cluster once connected.
4. **No Git commits or database mutations performed:** All changes remain uncommitted in the working tree; no migrations, role changes, or `.env` edits were executed.
