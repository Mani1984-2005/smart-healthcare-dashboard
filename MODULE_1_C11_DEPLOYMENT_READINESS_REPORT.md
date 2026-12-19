# MediCare Pro — Module 1 C11 Stage 3: Deployment Readiness Report

**Date:** 2026-12-19
**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard` (branch `feat/medicare-voice-intelligence-integration`, HEAD `0ce4380`)
**C11 Status:** **`BLOCKED`** — all local/offline deployment-readiness work is complete and green; C11 can only flip to `PASS` after **live staging Keycloak (WS2)** and **live cluster** verification succeed.
**Strict 12-criterion score:** **Unchanged at `83.3%` (`10 / 12` — `10 PASS`, `2 BLOCKED` [`C10` WS1, `C11` WS2], `0 FAIL`)** — no partial credit on blocked mandatory gates.

---

## 1. Scope, method and restrictions

**Objective:** resolve the remaining *local* Kubernetes deployment-readiness items without a live cluster: (1) backend private storage PVC, (2) PostgreSQL persistence verification, (3) Nginx `/uploads` route, (4) image readiness, (5) offline validation of all five manifests, (6) this evidence report.

**Method:** pure offline verification. Every claim below is backed by one of: repository source/tests, upstream source fetched read-only (PostgreSQL 16, Kubernetes kubelet, docker-library/postgres), a locally executable script/test run, or an explicit "unavailable" entry in §9. No cluster was contacted, no image was built, no database was touched, no credential was invented, nothing was committed or pushed, and all artifacts live on `E:`.

**Restrictions preserved:**

- ✅ E: drive only for every artifact (temp smoke-test dir `.c11-stage3/` was created and deleted on `E:`).
- ✅ Zero production DB changes (only PGlite-backed local test suites ran).
- ✅ Zero deployments, zero `kubectl apply`, no kubeconfig modification.
- ✅ No invented credentials; the only placeholder ever used was a transient shell env var `https://staging-keycloak.example.invalid/...` (RFC-2606 non-resolvable domain) to demonstrate `docker compose config` interpolation — never written to any file.
- ✅ No security weakening: `apiLimiter` untouched, `runAsNonRoot` retained everywhere, capabilities still `drop: [ALL]`, no root container/initContainer introduced, no `Secret` objects with values re-introduced.
- ✅ No commits/pushes — all changes are uncommitted working-tree edits (see §11).

---

## 2. Outcome summary

| # | Item | Result |
|---|---|---|
| 1 | Backend private storage PVC | **DONE** — `PRIVATE_STORAGE_DIR=/data/private-prescription-uploads` (ConfigMap) + dedicated RWX `private-prescription-uploads-pvc` (50Gi) mounted outside `/data/uploads`; boot-time `mkdir` + fail-fast guard verified by smoke test |
| 2 | PostgreSQL persistence verification | **DONE — 1 defect found, fixed (user-approved), 1 migration documented** — PGDATA moved to claim subdir + `fsGroupChangePolicy: OnRootMismatch` (full source-level analysis in §5) |
| 3 | Nginx `/uploads` route | **DONE** — legacy proxy block replaced by explicit `return 404;` (status code preserved; no SPA-200 regression; no proxy target removed that had a live backend) |
| 4 | Image readiness | **DONE (offline portion)** — Dockerfiles, build contexts, UID/GID contract, build-arg passthrough verified; Docker-daemon-dependent checks listed in §9 |
| 5 | Offline validation of all five manifests | **DONE** — `deploy/k8s/validate_manifests.py`: **162 checks, 162 PASS, 0 FAIL** (§7) |
| 6 | This report | **DONE** |

Carried forward from Stage 2 (`MODULE_1_C11_RUNTIME_COMPATIBILITY_REPORT.md`): its follow-up **#1** (`PRIVATE_STORAGE_DIR` for read-only rootfs) and **#2** (legacy `location /uploads/`) are **closed by this stage**; follow-up **#3** (live cluster verification) remains open and is the reason C11 stays `BLOCKED` (§9, §10).

---

## 3. Modifications applied (Stage 3, before → after)

> The working-tree diff vs `HEAD` is **cumulative** (it also contains the uncommitted C11 Stage 1–2 security-remediation/runtime-compatibility edits): `10 files changed, 315 insertions(+), 51 deletions(-)` plus 2 new files. Rows below marked **(earlier stage)** pre-date Stage 3.

### 3.1 Kubernetes manifests

| File | Before | After | Why |
|---|---|---|---|
| `deploy/k8s/00-namespace-config.yaml` | No private-storage key; OCR engine ambiguous | `PRIVATE_STORAGE_DIR: "/data/private-prescription-uploads"` + `OCR_ENGINE: "tesseract"` (with comments) | Backend boots only if the private root exists, is absolute and is **outside** `UPLOAD_DIR`; no PaddleOCR Service object exists in these manifests so in-process Tesseract is the only engine that can work |
| `deploy/k8s/00-namespace-config.yaml` | (external deps undocumented) | Comment block naming `AUTH_ENABLED`, `KEYCLOAK_JWKS_URI`, `KEYCLOAK_ISSUER` as **required-out-of-band** production values that `env.js validateProductionConfig()` enforces | No placeholder URLs committed; operator knows exactly what to supply (§10) |
| `deploy/k8s/20-backend.yaml` | Probes both hit legacy `/api/health` (always 200) | readiness → `/api/health/ready` (DB-aware, 15 s period), liveness → `/api/health/live` (event-loop only, 30 s) + timeout/failureThreshold | Unhealthy-behind-DB pods now leave the Service; a DB outage can no longer cause a liveness restart storm (routes verified to exist by validator §7) |
| `deploy/k8s/20-backend.yaml` | No private-uploads volume; no `fsGroupChangePolicy` | New volume + mount `/data/private-prescription-uploads` → new PVC `private-prescription-uploads-pvc` (RWX 50Gi); `fsGroupChangePolicy: OnRootMismatch`; probe/rate-limit/fsGroup rationale comments | PHI gets its own claim (own encryption/retention/backup); `OnRootMismatch` avoids re-chalking both claims on every restart |
| `deploy/k8s/10-postgres.yaml` | PGDATA at claim root; default fsGroup policy; comments only | **`PGDATA=/var/lib/postgresql/data/pgdata`** + **`fsGroupChangePolicy: OnRootMismatch`** + full source-cited verification header + 4-step legacy-data migration runbook | The prior root-level layout **cannot initialize on a fresh claim and cannot survive a restart** — source-level proof in §5. Approved by the owner this session; no data deleted |
| `deploy/k8s/30-frontend.yaml` | `runAsUser: 101` but no `fsGroup` | `fsGroup: 101` + justification comment | emptyDir mounts at `/var/cache/nginx` and `/var/run` **hide** the nginx-owned image dirs; without fsGroup the mounts stay `root:root` and nginx dies with `mkdir() /var/cache/nginx/client_temp failed (13: Permission denied)` |
| `deploy/k8s/40-migrate-job.yaml` | NetworkPolicy comment claimed "default-deny between namespaces" | Corrected: policy is a **postgres-scoped ingress allow-list** (2 peers: backend, db-migrate on 5432); added no-volumeMounts rationale | Comment matched actual `NetworkPolicy` semantics; migrate.js reads baked SQL and writes only to Postgres |
| `deploy/k8s/*.yaml` (all workloads) | *(earlier stage)* | `automountServiceAccountToken: false`, `runAsNonRoot`, explicit UID/GID, `seccompProfile: RuntimeDefault`, `capabilities.drop: [ALL]`, `readOnlyRootFilesystem: true`, resources on every container, no committed `Secret` objects | PSA-restricted-compatible baseline (Stage 1–2, re-verified by this stage's validator) |

### 3.2 Build / serving files

| File | Before | After | Why |
|---|---|---|---|
| `frontend/nginx.conf` | `location /uploads/ { proxy_pass http://backend:5000/uploads/; }` | `location /uploads/ { return 404; }` + 13-line rationale comment | The backend has **no** `/uploads` route (verified §6), so the proxy only ever returned an Express 404; **deleting** the block would fall through to the SPA fallback and return `index.html` with **HTTP 200** for missing documents — replacing with `return 404` keeps the status code, removes a dead proxy target, and removes no functionality |
| `frontend/nginx.conf` | No body-size limit at the proxy | `client_max_body_size 20m;` + comment | App limit is `MAX_FILE_SIZE_MB=15` and Ingress allows 20 m; without it nginx's default 1 m would 413 legitimate uploads |
| `frontend/nginx.conf` | Stale comment "API + uploaded file requests" | Corrected to API-only with pointer to authenticated document endpoints | Comment matched the new reality |
| `backend/Dockerfile` | `mkdir -p /data/uploads` only | `mkdir -p /data/uploads /data/private-prescription-uploads` + ownership rationale + **known-gap comment (`gs` Ghostscript missing)** | Named volumes mount at image paths — a path missing from the image would be created `root:root` and unwritable by UID 1001; the Ghostscript gap is *documented, not changed* (no daemon to verify a build — §4) |
| `backend/.dockerignore` | Missing entries | + `private-prescription-uploads/` (18 local PHI files), + `.pgdata/` (1,249-file embedded dev DB) | PHI and stray dev state must never reach `COPY . .` |
| `.dockerignore` (**new, repo root**) | Frontend image is built with **repo root as context** (`docker-compose.yml`, `ci-cd.yml`), but `frontend/.dockerignore` sits in the wrong place and is never read — context shipped `.git`, `node_modules`, `paddleocr-service/.venv`, zips, `database-backups`, and **the root `.env` (PGPASSWORD/JWT_SECRET/…) plus prescription documents** | Excludes secrets/PHI/deps/VCS/archives/sibling apps; explicitly **keeps** `firebase-applet-config.json`, `index.html`, `src/`, `public/`, vite/tailwind/postcss configs | Biggest hygiene fix of the stage: `cache-to: type=gha,mode=max` in CI was exporting `.env` layers to the Actions cache |
| `frontend/Dockerfile` | Only `VITE_API_BASE_URL` build arg | + `ARG`/`ENV` passthrough for `VITE_KEYCLOAK_URL/REALM/CLIENT_ID/REDIRECT_URI`, `VITE_ENABLE_LOCAL_DEMO` (empty defaults = today's CI output) | Behavior preserved after `.env` exclusion: compose now forwards these from the host `.env` (next row) |
| `docker-compose.yml` | Frontend build args: only `VITE_API_BASE_URL` | + 5 forwarded `VITE_*` build args (compose interpolation) | Local builds keep their Keycloak/demo settings without `.env` entering the build context |

---

## 4. Image readiness (offline portion)

| Check | Result |
|---|---|
| Backend image UID/GID contract | `backend/Dockerfile` creates `medcare` **1001:1001** and ends with a non-root `USER`; manifest `runAsUser/runAsGroup/fsGroup` = **1001** → match (validator `uid-match`) |
| Frontend base image | `nginxinc/nginx-unprivileged` (runs as **101:101**), never switches back to root; manifest = **101:101, fsGroup 101** → match |
| Postgres image UID/GID | `postgres:16-alpine` — upstream `Dockerfile-alpine.template` pins `addgroup -g 70 -S postgres; adduser -u 70 …` → **70:70** matches manifest (fetched this session) |
| Build contexts | Root `.dockerignore` + `backend/.dockerignore` exclude `.env`, PHI uploads, `.pgdata`, `node_modules`, `.git`, backups, archives (validator `build-context`, 14 checks) |
| Build-arg plumbing | `frontend/Dockerfile` declares `VITE_API_BASE_URL/KEYCLOAK_URL/REALM/CLIENT_ID`; `docker-compose.yml` forwards all of them (validator) |
| Compose file validity | `docker compose config --quiet` → **exit 0** when `KEYCLOAK_JWKS_URI` is supplied (proves interpolation + new build args parse); exit 1 without it — *by design*, it is a required production variable (§10) |
| Lockfile installs | Both Dockerfiles use `npm ci` (deterministic) |
| **Known gap — Ghostscript** | `gs` is **not installed** in the backend image, so scanned/image-only PDF page rendering in `ocr.service.js` is unavailable. **Not changed**: the Docker daemon is unavailable to verify an image build (§9). Documented in `backend/Dockerfile` and tracked in §10 |
| **Unavailable (needs daemon)** | Actual image builds, `docker buildx build --check` (lint), `nginx -t` on the real image, in-image `gs`/`tesseract` presence, live fsGroup ownership inspection — see §9 |

---

## 5. Storage & persistence verification

### 5.1 Backend private storage (item 1) — verified by execution

`backend/src/services/privateStorage.service.js` requires `PRIVATE_STORAGE_DIR` to be absolute and **outside** `UPLOAD_DIR` (fail-fast at import). Smoke run on `E:` (temp dirs, since deleted):

```
PRIVATE_ROOT=E:\MediCare-Pro\smart-healthcare-dashboard\.c11-stage3\smoke-private
ROOT_CREATED=true
WRITE_OK=true bytes=8
TRAVERSAL_BLOCKED=true          # resolvePrivatePath('../../etc/passwd') refused
OUTSIDE_PUBLIC_ROOT=true        # stored file not under UPLOAD_DIR
GUARD_TRIGGERED=PRIVATE_STORAGE_DIR must be outside the legacy uploads directory
```

The dedicated **RWX** PVC (replicas > 1 share it) is mounted at `/data/private-prescription-uploads`, outside the public `/data/uploads` claim; both are made writable to UID 1001 by `fsGroup: 1001`. Unit coverage: `test:unit` → *"private storage root is outside the public uploads directory"*, *"`server.js` no longer serves `/uploads` publicly via `express.static`"*, traversal/sniffing/serialization suites — all green (§8).

### 5.2 PostgreSQL persistence (item 2) — source-level verification, defect found & fixed

**Why this was checked:** Stage 2 recorded UID/GID `70:70` compatibility as PASS but did not exercise the *interaction* between `fsGroup`, the non-root entrypoint and PostgreSQL's data-directory checks. This stage traced all three against upstream sources.

**Evidence chain (all fetched read-only this session):**

| # | Source | Fact |
|---|---|---|
| E1 | Kubernetes `pkg/volume/volume_linux.go` (`changeFilePermission`) | fsGroup does **`os.Lchown(filename, -1, gid)`** — group only, **owner unchanged** — then `chmod(mode \| 0660 \| 0110 \| setgid)` for directories (constants `rwMask=0660`, `execMask=0110`) |
| E2 | same file (`requiresPermissionChange`) | `OnRootMismatch` skips the walk only when root's **GID == fsGroup** *and* root perms are a **superset of group-rwx** |
| E3 | docker-library `docker-entrypoint.sh` L39–60 | `mkdir -p "$PGDATA"`; `chmod 00700 "$PGDATA" \|\| :` (failure **ignored**); the `chown` loop runs **only when uid == 0** — skipped under `runAsUser: 70` |
| E4 | same, L92 | `initdb` is invoked **without `-D`**, so it reads the **`PGDATA` env var** (PostgreSQL `initdb.c:2574` `getenv("PGDATA")`) — overriding `PGDATA` in the pod spec works |
| E5 | PostgreSQL 16 `src/port/pgcheckdir.c` | `pg_check_dir`: `3` = directory contains a mount point (**`lost+found`**), `4` = not empty |
| E6 | PostgreSQL 16 `src/bin/initdb/initdb.c` `create_data_directory()` | cases `2/3/4` → `directory "…" exists but is not empty` → **exit 1**; case `1` (empty) → `chmod(pg_data, 0700)` → **`pg_fatal` on EPERM** |
| E7 | PostgreSQL 16 `src/backend/utils/init/miscinit.c` `checkDataDir()` (L335) | **every server start**: owner must equal `euid` (`"wrong ownership"` FATAL) and `st_mode & PG_MODE_MASK_GROUP == 0` where `PG_MODE_MASK_GROUP = (S_IWGRP \| S_IRWXO)` (`src/include/common/file_perm.h:29`) → only `0700`/`0750` accepted (`"invalid permissions"` FATAL) |
| E8 | PostgreSQL 16 `src/backend/postmaster/postmaster.c` L909/L4901 | `checkDataDir()` runs at postmaster startup — i.e. on **every** restart |

**Defects found in the previous layout (PGDATA = claim root):**

- **P1 — fresh claim cannot initialize (CrashLoopBackOff).** By E1 the fresh claim root stays **root-owned** and gets group-rwx; by E3 the entrypoint's chmod is silently ignored and its chown is skipped (uid 70); by E5/E6 `initdb` then dies on `lost+found` (*"directory exists but is not empty"*) **or** on `chmod` EPERM (owner root, euid 70).
- **P2 — existing data cannot survive a restart.** With the default fsGroup policy the kubelet re-walks on **every** pod start (E1) and adds group-write to a correct `0700` data dir; `checkDataDir()` (E7/E8) then FATALs with *"data directory has invalid permissions"*. Even `OnRootMismatch` alone did **not** save root-level PGDATA: a correct `0700` root is *not* a superset of group-rwx, so E2 still triggers the walk.

**Fix applied (owner-approved this session):**

1. `PGDATA=/var/lib/postgresql/data/pgdata` (subdirectory of the PVC mount).
2. `fsGroupChangePolicy: OnRootMismatch` on the postgres pod.

**Why it works:** the subdir is **created by UID 70** inside the group-writable (setgid) mount root, so it lands as `70:70/0700` — passes both `checkDataDir()` checks (E7). First boot: walk touches only the root (fresh claim). Restarts: root already `gid 70` with group-writable perms → E2 **skips** the walk → the `0700` data dir is never re-chmodded. `initdb` picks the path up via the env (E4), and `lost+found` never appears inside the subdir.

**Data preservation:** nothing is deleted. A legacy root-level data directory is migrated by the **documented runbook** now embedded in `10-postgres.yaml` (scale to 0 → same-filesystem `mv` of all entries except `pgdata`/`lost+found` into the subdir → scale up → `psql -c '\dt'`); it is a **no-op** when the claim has no `PG_VERSION`. Ownership caveat (uid 0 entries) is called out with an out-of-band remediation step.

**Storage configuration otherwise unchanged:** same PVC name/source (`volumeClaimTemplates`), same size (20Gi), same `ReadWriteOnce`, same mount paths — an in-place `volumeClaimTemplates` edit is impossible anyway (comment preserved).

### 5.3 Writable-path matrix (all workloads, `readOnlyRootFilesystem: true`)

| Workload | Writable paths | Mechanism |
|---|---|---|
| postgres | `/var/lib/postgresql/data/pgdata` (PVC), `/tmp`, `/var/run/postgresql` | fsGroup 70 (+ setgid root for mkdir) |
| backend | `/data/uploads` (PVC), `/data/private-prescription-uploads` (PVC), `/tmp` | fsGroup 1001 |
| frontend | `/tmp`, `/var/cache/nginx`, `/var/run` | fsGroup 101 (**added this stage**) |
| db-migrate | none — **no volumeMounts by design** (baked SQL → Postgres only) | n/a |

---

## 6. Nginx `/uploads` route verification (item 3)

| Assertion | Evidence |
|---|---|
| Backend serves no `/uploads` | `grep express.static|'/uploads'` in `backend/src` → only a *comment* in `privateStorage.service.js` describing the removed static mount; passing test *"server.js no longer serves /uploads publicly via express.static"* |
| Frontend never calls `/uploads` | `grep '/uploads'` in `src/` → 3 hits, **all negative statements in comments** (*"never a public static /uploads path"*) — zero code references |
| Ingress exposes no `/uploads` | Removed from `30-frontend.yaml` (earlier stage); validator asserts no `/uploads` path in Ingress rules |
| Replacement preserves behavior | `location /uploads/` now `return 404;` — same observable status as the dead proxy chain, **without** the SPA-fallback `200 + index.html` regression that outright deletion would cause |
| Proxies intact | `proxy_pass http://backend:5000/api/;`, `location = /healthz`, `try_files … /index.html`, `/assets/` long-cache all verified by validator (§7) |
| Body-size chain consistent | `client_max_body_size 20m` ≥ `MAX_FILE_SIZE_MB=15` ≤ Ingress 20m — checked programmatically against the ConfigMap |

---

## 7. Offline manifest validation (item 5)

**New script:** `deploy/k8s/validate_manifests.py` (PyYAML, no cluster/network; exit 0/1).

```
python deploy/k8s/validate_manifests.py
→ TOTAL: 162 checks, 162 PASS, 0 FAIL
→ RESULT: ALL_CHECKS_PASS
```

Categories: **parse** (5 files → 14 objects), **inventory** (expected kind counts), **secrets** (no `Secret` objects, no placeholder credential tokens), **namespace** (everything in `medicare-pro`), **pod/container-security** (`runAsNonRoot`, seccomp, no privilege escalation, read-only rootfs, `drop: [ALL]`, `automountServiceAccountToken: false`), **resources** (requests+limits on every container), **probes** (both probes on every long-running workload; postgres liveness is a *documented exception* — readiness-only by design; probe routes cross-checked against `health.routes.js` and `nginx.conf`), **volumes** (every mount declared; migrate job mount-free), **pvc** (claim refs exist, sizes, no class pinning), **storage** (`UPLOAD_DIR`/`PRIVATE_STORAGE_DIR` absolute + disjoint + mounted; **PGDATA must be a subdir of the mount** — new this session; **fsGroupChangePolicy required on every fsGroup+claim pod** — new this session), **dockerfile/uid-match** (image vs manifest UID/GID/fsGroup for all four workloads), **refs** (ConfigMap/Secret references resolvable or documented out-of-band), **service/netpol/ingress/hpa** (selectors match real pods, policy peers exist, TLS present, HPA target exists), **image** (registry/tag placeholders; `postgres:16-alpine` tag-pinned, digest-pinning recorded as an outstanding reproducibility note), **nginx** (brace balance, no `/uploads` proxy, 404 replacement present, body-size ≥ app limit, SPA/API/health intact), **build-context** (root + backend `.dockerignore` exclusions, storage-root `mkdir`, lockfile installs, build ARG/ARG-forwarding wiring, compose private-volume wiring).

---

## 8. Test evidence (all executed this stage, offline)

| Suite | Command | Result |
|---|---|---|
| Backend unit | `npm run test:unit` (backend) | **132 tests, 131 pass, 0 fail, 1 skipped**, 20 suites, 6.9 s |
| Targeted security/config/upload | `node --import tests/helpers/testEnv.js --test securityAndIntegration configIntegrity prescriptionUploads.unit` | **33/33 pass, 0 fail** (incl. production-fails-closed 503, RBAC 403, dev-token disabled, private-upload isolation) |
| Full repo suite | `npm test` (root) | **122 tests, 122 pass, 0 fail**, 28 suites (backend + frontend incl. voice/backup suites) |
| Frontend production build | `npm run build` | **✓ built in 11.61 s**; PWA `generateSW`, 58 precache entries; only the **pre-existing** >500 kB chunk-size warning (no new bundles introduced by this stage) |
| Manifest validator | `python deploy/k8s/validate_manifests.py` | **162/162 PASS** (§7) |
| Compose validity | `docker compose config --quiet` | **exit 0** with `KEYCLOAK_JWKS_URI` supplied (transient placeholder); exit 1 without — by design |
| Storage smoke test | node one-liners against `privateStorage.service.js` | root created, write OK, traversal blocked, outside public root, **nesting guard triggers** (§5.1) |

No test file reads `frontend/nginx.conf` (grep-verified); its content is instead enforced by the validator's `nginx` category.

---

## 9. Checks unavailable in this environment

These are **environment-limited, not skipped silently** — each needs the live gate in §10:

| Check | Attempt | Error |
|---|---|---|
| Image builds (backend/frontend) | `docker buildx build --check -f backend/Dockerfile backend` | `failed to connect to the docker API at npipe:////./pipe/docker_engine … daemon is running` — Docker daemon not running |
| `nginx -t` / in-image `gs`, `tesseract` presence | requires a built image | same |
| Live fsGroup ownership of PVCs / probe behavior | requires a cluster | — |
| `kubectl create/apply --dry-run=client` | `kubectl … -f deploy/k8s/ --request-timeout=5s` | `Get "http://localhost:8080/api": context deadline exceeded` — no cluster context |
| PostgreSQL **first boot** on a real CSI volume | requires a cluster | Analyzed from source instead (§5); must be re-confirmed live |
| Backend↔Postgres end-to-end under the new probes | requires a cluster | readiness route unit-verified only |

---

## 10. Remaining external dependencies (must clear before C11 → PASS)

1. **Live staging Keycloak (WS2 — the actual C11 gate):** provision realm `medicare-pro`, then supply `AUTH_ENABLED=true`, `KEYCLOAK_JWKS_URI`, `KEYCLOAK_ISSUER` (and frontend `VITE_KEYCLOAK_*` build args) out-of-band. Until then `validateProductionConfig()` keeps readiness at 503 **by design** (fail-closed, proven by test).
2. **Reachable cluster + kubeconfig:** run `kubectl apply --dry-run=client` then a real rollout; verify probes, Ingress/TLS, NetworkPolicy enforcement, PSA-restricted acceptance.
3. **StorageClass prerequisites:** an **RWX** class with fsGroup ownership management for `uploads-pvc` + `private-prescription-uploads-pvc` (backend); RWO is fine for the postgres claim. Run the §5.2 migration runbook **first** if the claim already holds a root-level data directory.
4. **Docker daemon:** build both images, `buildx --check`, `nginx -t`, confirm `gs` — and decide on installing Ghostscript (the documented known gap) with a verified build.
5. **Rate-limit ceiling:** shared `apiLimiter` tolerates ≤3 backend replicas co-located per node (probe budget 90/15 min per replica vs 300/15 min); scaling beyond requires an owner-approved dedicated health limiter — **the shared limiter was deliberately not weakened**.
6. **Image reproducibility:** `postgres:16-alpine` is tag-pinned only; digest-pinning needs registry access (recorded by validator).
7. **Cluster egress:** Tesseract traineddata fetch (`cdn.jsdelivr.net`) and JWKS fetch must be reachable (egress is intentionally unrestricted today; tracked as follow-up hardening).
8. **Out-of-band secrets (6 keys):** `medicare-pro-secrets` = `PGUSER, PGPASSWORD, JWT_SECRET, CLIENT_ORIGIN`; `medicare-pro-migrator-secrets` = `PGUSER, PGPASSWORD` — creation commands documented in `00-namespace-config.yaml`.

---

## 11. Change inventory & final status

**Working tree (all uncommitted, nothing staged/committed/pushed):**

```
 M backend/.dockerignore                 M frontend/Dockerfile
 M backend/Dockerfile                    M frontend/nginx.conf
 M deploy/k8s/00-namespace-config.yaml   M docker-compose.yml
 M deploy/k8s/10-postgres.yaml           ?? .dockerignore                    (new)
 M deploy/k8s/20-backend.yaml            ?? deploy/k8s/validate_manifests.py (new)
 M deploy/k8s/30-frontend.yaml           ?? MODULE_1_C11_DEPLOYMENT_READINESS_REPORT.md (new, this file)
 M deploy/k8s/40-migrate-job.yaml        ?? paddleocr-service/  (pre-existing untracked, untouched)
```

**Final decision:**

- **C11 = `BLOCKED`.** Every item resolvable without a cluster is resolved and evidenced above, but C11's definition requires **live staging Keycloak verification + live cluster rollout**, neither of which exists in this environment (§9). Per the corrected rubric, blocked mandatory gates earn no partial credit.
- **Strict 12-criterion score: `83.3%` (`10 / 12` — `10 PASS`, `2 BLOCKED` [`C10` WS1, `C11` WS2], `0 FAIL`)** — unchanged, as no gate was closed this stage.
- Next actions are exactly the eight items in §10; the first two (staging Keycloak + cluster context) unblock the rest.

**Restrictions re-confirmed:** E: only · zero prod DB changes · zero deployments · zero invented secrets · zero security weakening · zero commits/pushes.
