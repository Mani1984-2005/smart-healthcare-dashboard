# MediCare Pro — Module 1 C11 Stage 2: Kubernetes Runtime Compatibility Report

**Date:** 2026-12-19  
**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**C11 Status:** **`BLOCKED`** *(Runtime compatibility audited and UID mismatch fixed locally; live staging Keycloak & cluster verification still required.)*

---

## 1. Image vs. Hardened Manifest Compatibility Matrix

| Workload | Image | Image UID/GID | Manifest UID/GID | Writable Mounts (`readOnlyRootFilesystem: true`) | Status |
|---|---|---|---|---|---|
| **PostgreSQL** (`10-postgres.yaml`) | `postgres:16-alpine` | `70:70` (`postgres`) | `70:70`, `fsGroup: 70` | `/var/lib/postgresql/data` (PVC), `/tmp`, `/var/run/postgresql` (`emptyDir`) | **PASS** |
| **Backend** (`20-backend.yaml`) | `node:20-bookworm-slim` (`backend/Dockerfile`) | **`1001:1001`** (`medcare`, line 25–26) | **Fixed `1000 → 1001`**, `fsGroup: 1001` | `/data/uploads` (PVC), `/tmp` (`emptyDir`) | **FIXED & COMPATIBLE** *(see follow-up note below)* |
| **Frontend** (`30-frontend.yaml`) | `nginxinc/nginx-unprivileged:1.27-alpine` (`frontend/Dockerfile`) | `101:101` (`nginx`) | `101:101` | `/tmp`, `/var/cache/nginx`, `/var/run` (`emptyDir`) | **PASS** |
| **Migration Job** (`40-migrate-job.yaml`) | `node:20-bookworm-slim` (`backend/Dockerfile`) | **`1001:1001`** (`medcare`) | **Fixed `1000 → 1001`** | Read-only SQL files; DB-only writes via `medicare-pro-migrator-secrets` | **FIXED & COMPATIBLE** |

## 2. Real Defect Caught & Fixed
- **`backend/Dockerfile` defines `medcare` as UID/GID `1001:1001`** (not `1000:1000`), owning `/app` and `/data/uploads`.
- Updated `deploy/k8s/20-backend.yaml` and `deploy/k8s/40-migrate-job.yaml` to **`runAsUser: 1001`, `runAsGroup: 1001`** (`fsGroup: 1001` on backend) to prevent permission-denied errors on a real cluster.
- Re-verified offline with Python `yaml.safe_load_all`: **`UID_CHECK_PASS`** (`postgres 70:70`, `backend 1001:1001`, `frontend 101:101`, `db-migrate 1001:1001`).

## 3. Items Requiring Follow-Up Before Live Cluster Rollout
1. **`PRIVATE_STORAGE_DIR` under `readOnlyRootFilesystem: true`:** When unset, `privateStorage.service.js` defaults to `<app>/private-prescription-uploads`. In live K8s deployment, set `PRIVATE_STORAGE_DIR` to a dedicated writable PVC mount (outside public `/uploads`) so prescription uploads succeed with a read-only rootfs.
2. **Legacy `frontend/nginx.conf:39-42`:** Still has a `location /uploads/` reverse-proxy block. Safe to remove in a future frontend cleanup (Express does not serve `/uploads`, and Ingress `/uploads` was already removed from `30-frontend.yaml`).
3. **Live cluster verification:** Requires a reachable cluster context + Docker daemon (currently stopped) to build images, verify PVC `fsGroup` ownership, and run live readiness/liveness probe checks.

## 4. Restrictions Preserved
- E: drive only for report artifact; zero prod DB changes, zero deployments, zero invented secrets, zero commits/pushes.
- **C11 remains `BLOCKED`** pending live staging Keycloak realm `medicare-pro` and cluster verification.
- **Strict 12-criterion score:** **Unchanged at `83.3%` (`10 / 12` — `10 PASS`, `2 BLOCKED`, `0 FAIL`)**.
