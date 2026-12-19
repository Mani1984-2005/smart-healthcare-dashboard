# MediCare Pro — Module 1 Owner Decision Register

**Date:** 2026-12-19  
**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Branch:** `feat/medicare-voice-intelligence-integration`  
**Checkpoint HEAD:** `4301a228e018c743923ab3e9447773168a47bd6f` (protected baseline ancestor: `491dbfb783f9af402bf4921ffd03b9a41dd0696d`)  
**Mode:** Audit & Documentation Only — **no files deleted, modified, or moved; no DB/realm changes; no deployments; no Module 2 work.**  
**Formal Gate Status:** **NOT PASSED** (strict score: **80%** — 6/10 met, 4/10 partial; estimated remediation completion: **~94%**).

**Source Documents:**
- [MODULE_1_FINAL_REMEDIATION_REPORT.md](file:///E:/MediCare-Pro/smart-healthcare-dashboard/MODULE_1_FINAL_REMEDIATION_REPORT.md)
- [MODULE_1_CLEANUP_APPROVAL_REQUEST.md](file:///E:/MediCare-Pro/smart-healthcare-dashboard/MODULE_1_CLEANUP_APPROVAL_REQUEST.md)
- [MODULE_1_ARCHITECTURE_EXCEPTIONS.md](file:///E:/MediCare-Pro/smart-healthcare-dashboard/MODULE_1_ARCHITECTURE_EXCEPTIONS.md)

---

## Executive Decision Matrix

| ID | Topic | Recommended Action | Owner Decision Needed | Blocks Module 1 100%? |
|---|---|---|---|---|
| **H5-A** | Legacy backend queue / Firebase Admin stack (5 source files + 5 test references + `test:unit`) | **RETAIN as deprecated** for Module 1 closure (or approve atomic removal package in a dedicated commit) | `RETAIN` / `REMOVE (atomic)` | Yes (Criterion #2) |
| **H5-B** | Deprecated `voice-intelligence/` (33 tracked files) | **RETAIN** until owner confirms no historical diff needed; else `REMOVE` in dedicated commit | `RETAIN` / `REMOVE` | Yes (Criterion #2) |
| **H5-C** | Historical `part1/`–`part3c/` snapshots (281 tracked files) | **REMOVE** from active tree in a dedicated commit (recoverable via Git history) | `RETAIN` / `REMOVE` | Yes (Criterion #2) |
| **L6** | Duplicate `backend/schema_enterprise.sql` (SHA-256 identical) | **REMOVE** duplicate; keep canonical `backend/src/db/schema_enterprise.sql` | `RETAIN` / `REMOVE` | Yes (Criterion #6) |
| **L7** | 14 tracked root artifacts (+ `firebase-applet-config.json` active) | **REMOVE** 9 obsolete/redundant files; **ARCHIVE** 5 files (incl. bundle/patch pending remote check); **MUST RETAIN** `firebase-applet-config.json` | Per-group approval | Yes (Criterion #6) |
| **M5** | Synchronous OCR/AI request path & timeout/cancellation limit | **ACCEPT Option A** (documented exception with compensating controls) for Module 1; schedule Option C (PG outbox + `202 Accepted`) only if pilot triggers hit | `ACCEPT EXCEPTION` / `REQUIRE REDESIGN` | Yes (Criterion #6) |
| **DEP-1** | Staging Keycloak live-realm provisioning & K8s config | Provision staging realm + update K8s manifests + verify live tokens | Confirm owner, timeline & staging URL | Yes (Criterion #8) |
| **DEP-2** | PaddleOCR service provisioning & 4 live tests | Provision authorized service + `X-API-Key` secret + run `4/4` live tests | Confirm owner, URL, secret path & SLA | Yes (Criteria #7, #8) |

---

## 1. H5 — Legacy Queue / Firebase Stack & Deprecated Directories

### 1.1 H5-A: Legacy Backend Queue / Firebase Admin Stack

#### Affected Files & Dependencies
| Exact Path | Size | Tracked | SHA-256 Prefix | Role / Internal Dependency |
|---|---:|---|---|---|
| `backend/routes/queue.js` | 1,325 B | Yes | `14E19D65D1AA91D5` | Express router; imports `../middleware/authMiddleware.js` and `../controllers/queueController.js`. Not mounted by `backend/src/app.js`. |
| `backend/controllers/queueController.js` | 3,611 B | Yes | `C0E7CEF78C14D565` | Queue HTTP handlers; imports `../services/queueService.js`. |
| `backend/services/queueService.js` | 9,289 B | Yes | `23A58232FF713B73` | Legacy Firestore/Firebase queue workflow service. |
| `backend/middleware/authMiddleware.js` | 4,530 B | Yes | `A6FFE86E4C055473` | Legacy Firebase Admin `authenticate`/`authorize`; imports `../config/firebaseAdmin.js`. Differs from live `backend/src/middleware/auth.js`. |
| `backend/config/firebaseAdmin.js` | 1,986 B | Yes | `3AF7218BE952CEF1` | Legacy Firebase Admin initialization. |

#### All Five Test-File References & Script Dependency
Discovered and verified via `git grep` across `backend/`, `src/`, and `tests/`:
1. `backend/tests/navigationConsolidation.test.js` (lines 13–30) — explicitly asserts all 7 legacy backend paths (`5` source files + `2` backend test files) **must exist and be > 50 bytes** (`1. Verify Phase 2 Queue Security and Workflow files remain preserved and intact`).
2. `backend/tests/queueHttp.test.js` — imports `../routes/queue.js` and `../services/queueService.js`; executes under default `npm --prefix backend test` (`tests/*.test.js`).
3. `backend/tests/queueWorkflow.test.js` — imports `../services/queueService.js`; listed explicitly in `backend/package.json` `scripts.test:unit`.
4. `tests/queueHttp.test.js` (root) — imports `../backend/routes/queue.js` and `../backend/services/queueService.js`; executes under root `npm test` (`tests/*.test.js`).
5. `tests/queueWorkflow.test.js` (root) — imports `../backend/services/queueService.js`; executes under root `npm test` (`tests/*.test.js`).

**Script reference:** `backend/package.json` line 11 (`"test:unit"`) explicitly invokes `tests/queueWorkflow.test.js`.

**Important separation note:** Root frontend Firebase client usage (`src/firebase.js` importing `firebase-applet-config.json`, used by `LoginPage.jsx`, `AuthContext.jsx`, `App.jsx`, and `"firebase": "^12.14.0"` in root `package.json`) is **active and unrelated** to the legacy backend Firebase Admin queue stack. It must **not** be removed.

#### Evidence
- **Live runtime / build / deploy:** Zero references in `backend/src/app.js`, `backend/src/server.js`, `vite.config.js`, `deploy/`, `.github/`, `docker-compose.yml`, or Dockerfiles.
- **Unique code:** Contains a distinct Firestore/Firebase queue workflow not mirrored in `backend/src/`.

#### Risks
- **Unapproved/partial deletion breaks CI:** Deleting any of the 5 source files without updating **all 5 test files** and `backend/package.json` `test:unit` immediately breaks both backend and root test suites.
- **Leaving in place:** Zero runtime attack surface (not mounted by Express), but creates confusion for new engineers and keeps H5 open unless explicitly accepted as retained/deprecated.
- **Historical loss:** Destructive deletion removes the only working-tree copy of the legacy queue workflow (still recoverable from Git history).

#### Migration / Removal Requirements (if `REMOVE` is approved)
1. Remove the 5 source files (`backend/routes/queue.js`, `controllers/queueController.js`, `services/queueService.js`, `middleware/authMiddleware.js`, `config/firebaseAdmin.js`).
2. Remove the 4 queue test files (`backend/tests/queueHttp.test.js`, `backend/tests/queueWorkflow.test.js`, `tests/queueHttp.test.js`, `tests/queueWorkflow.test.js`).
3. Update `backend/tests/navigationConsolidation.test.js` (lines 13–30) to replace or remove the preservation assertion for those 7 files.
4. Remove `tests/queueWorkflow.test.js` from `backend/package.json` `scripts.test:unit`.
5. Update `docs/ARCHITECTURE_CONSOLIDATION.md` to record removal.
6. Re-run `npm --prefix backend test`, `npm --prefix backend run test:unit`, and root `npm test`.

#### Recommendation
**`RETAIN` (as deprecated, documented non-mounted legacy code) for Module 1 sign-off — OR approve atomic `REMOVE` in a dedicated post-approval commit.** Because zero runtime exposure exists and removal touches 10+ files across backend and root test suites, `RETAIN` is lowest risk for immediate closure; `REMOVE` is preferred only if the owner wants a cleaner tree and approves updating all 5 test files atomically.

#### Required Owner Decision / Dependencies / Acceptance Criteria / Blockers
- **Owner Decision:** Choose **`RETAIN` (waive H5-A as documented deprecated archive)** or **`REMOVE` (authorize atomic cleanup work package)**.
- **Dependencies:** None (isolated from Keycloak and PaddleOCR).
- **Acceptance Criteria:** Either written retention approval recorded, OR atomic cleanup commit merged with backend `test`, backend `test:unit`, and root `test` all passing.
- **Remaining Blocker:** Explicit owner decision.

---

### 1.2 H5-B & H5-C: Deprecated Directories (`voice-intelligence/` and `part1/`–`part3c/`)

| Sub-Item | Path | Tracked Files | Size | Active Refs | Evidence & Risk | Recommendation |
|---|---|---:|---:|---|---|---|
| **H5-B** | `voice-intelligence/` | 33 (63 on disk w/ caches) | ~746 KB | None (docs + 2 `.gitignore` lines only) | Superseded by canonical `medicare-voice-intelligence/`. Contains older `.py` snapshot. Low runtime risk to delete; 30 ignored cache files need cleanup if removed. | **`RETAIN`** until owner confirms no historical diff needed, then `git rm -r` + prune `.gitignore` lines in dedicated commit. |
| **H5-C** | `part1/` (48), `part2/` (76), `part3a/` (98), `part3b/` (42), `part3c/` (17) | 281 | ~804 KB | None (`docs/ARCHITECTURE_CONSOLIDATION.md` only) | Earlier phase snapshots superseded by active tree. Fully recoverable from Git history; 5 root `.zip` archives also duplicate them. Zero live risk to remove. | **`REMOVE`** from active tree via dedicated `git rm -r` commit (rely on Git history). |

- **Owner Decision:** Approve `RETAIN` or `REMOVE` separately for **H5-B** and **H5-C**.
- **Dependencies:** None.
- **Acceptance Criteria:** Written retention decision OR dedicated cleanup commit with green backend/frontend/MVI tests.
- **Remaining Blocker:** Explicit owner decision.

---

## 2. L6 — Duplicate SQL Schema (`backend/schema_enterprise.sql`)

### Evidence
- **Candidate:** `backend/schema_enterprise.sql` (12,284 bytes, tracked since commit `e859f9d`).
- **Canonical file:** `backend/src/db/schema_enterprise.sql` (loaded by `backend/src/db/schemaFiles.js`, migrator, and PGlite; referenced by `docs/API.md`).
- **Verified SHA-256 (both files, identical):**
  - `backend/schema_enterprise.sql`: `DFA5CEA77986F4EB3F56110004DF50EB2E9F0C8B40048C29C73C2EE2FA5E8033`
  - `backend/src/db/schema_enterprise.sql`: `DFA5CEA77986F4EB3F56110004DF50EB2E9F0C8B40048C29C73C2EE2FA5E8033`
- **Active references:** None in runtime, tests, scripts, or deployment manifests.

### Maintenance & Migration Implications / Risks
- **Keeping the duplicate:** High likelihood of drift — developers or auditors may accidentally edit or read `backend/schema_enterprise.sql` believing it drives migrations, while `migrate.js` only reads `backend/src/db/schema_enterprise.sql`.
- **Removing the duplicate:** Virtually zero risk (byte-identical, unreferenced, recoverable from Git history).

### Recommendation
**`REMOVE`** `backend/schema_enterprise.sql` while keeping canonical `backend/src/db/schema_enterprise.sql` untouched.

### Required Owner Decision / Dependencies / Acceptance Criteria / Blockers
- **Owner Decision:** Approve `REMOVE` (or `RETAIN`) for `backend/schema_enterprise.sql`.
- **Dependencies:** None.
- **Acceptance Criteria:** File removed in a dedicated cleanup commit (or retention noted) and backend schema/repository tests pass.
- **Remaining Blocker:** Explicit owner decision.

---

## 3. L7 — Tracked Root Artifacts (14 Candidates + 1 Active File to Retain)

### Inventory & Recommended Action

| # | Exact Path | Bytes | Tracked | Classification | Evidence / Note | Recommended Action |
|---:|---|---:|---|---|---|---|
| 1 | `patch.zlib.b64` | 41,464 | Yes | Obsolete / Redundant | Compressed base64 patch payload; no active refs. | **REMOVE** |
| 2 | `part1-tree.txt` | 6,116 | Yes | Obsolete | Static tree dump of old local `PART1` directory. | **REMOVE** |
| 3 | `src-tree.txt` | 12,488 | Yes | Obsolete | Static tree dump of old local `SRC` directory. | **REMOVE** |
| 4 | `redeploy.txt` | 28 | Yes | Obsolete | Contains only `// redeploy`. | **REMOVE** |
| 5 | `medicare-pro-part1(1).zip` | 50,446 | Yes | Redundant | Snapshot ZIP duplicating `part1/` and Git history. | **REMOVE** |
| 6 | `medicare-pro-part2(1).zip` | 101,577 | Yes | Redundant | Snapshot ZIP duplicating `part2/` and Git history. | **REMOVE** |
| 7 | `medicare-pro-part3a.zip` | 124,520 | Yes | Redundant | Snapshot ZIP duplicating `part3a/` and Git history. | **REMOVE** |
| 8 | `medicare-pro-part3b(1).zip` | 44,972 | Yes | Redundant | Snapshot ZIP duplicating `part3b/` and Git history. | **REMOVE** |
| 9 | `medicare-pro-part3c-2.zip` | 22,812 | Yes | Redundant | Snapshot ZIP duplicating `part3c/` and Git history. | **REMOVE** |
| 10 | `navigation-sync-20261010.bundle` | 2,815,685 | Yes | Potentially Redundant (Archive First) | Git bundle ref `refs/heads/feat/ai-studio-navigation-sync-20261010` @ `c4c18cd59854aeea9c09d4a1b067583f755d0e7b`. **Verified NOT in local Git object DB** (`fatal: bad object`; no local `*ai-studio*` branch). | **ARCHIVE** off-repo / verify remote before removing |
| 11 | `0001-feat-sync-AI-Studio-navigation-improvements.patch` | 153,524 | Yes | Potentially Redundant (Archive First) | Git format-patch paired with bundle commit `c4c18cd...`. | **ARCHIVE** off-repo alongside bundle, then remove |
| 12 | `metadata.json` | 257 | Yes | Obsolete (unless AI Studio used) | AI Studio app metadata (`MAJOR_CAPABILITY_SERVER_SIDE_GEMINI_API`); no repo refs. | **ARCHIVE / REMOVE** (confirm AI Studio not planned) |
| 13 | `firebase-blueprint.json` | 1,872 | Yes | Obsolete (unless Firebase deploy used) | AI Studio Firebase blueprint; no repo refs. | **ARCHIVE / REMOVE** (confirm Firebase blueprint unneeded) |
| 14 | `firestore.rules` | 1,856 | Yes | Obsolete (unless Firestore used) | Legacy Firestore rules; no repo/deploy refs. | **ARCHIVE / REMOVE** (confirm Firestore not planned) |

### Explicitly Active — MUST RETAIN
| Exact Path | Tracked | Evidence | Required Action |
|---|---|---|---|
| `firebase-applet-config.json` | Yes | Imported directly by `src/firebase.js:4` (`import firebaseConfig from "../firebase-applet-config.json";`); used by frontend Firebase auth flow. | **MUST RETAIN — DO NOT DELETE** |

### Risks & Recommendation
- **Low-risk set (#1–#9):** Safe to remove after approval; recoverable from Git history.
- **High-caution item (#10–#11):** Commit `c4c18cd...` does not exist in local Git history. Deleting the bundle without archiving or pushing/verifying on remote could lose the only offline copy of that branch.
- **AI Studio / Firebase metadata (#12–#14):** Safe to remove only if owner confirms AI Studio / Firestore deployment is not planned.
- **Recommendation:** Approve **`REMOVE` for #1–#9**, **`ARCHIVE` externally then `REMOVE` for #10–#14** (after confirming remote/AI-Studio status), and **`RETAIN` for `firebase-applet-config.json`**.

### Required Owner Decision / Dependencies / Acceptance Criteria / Blockers
- **Owner Decision:** Approve set E1 (`#1–#9`), decide `ARCHIVE` vs `RETAIN` vs `REMOVE` for set E2 (`#10–#14`), and confirm `RETAIN` for `firebase-applet-config.json`.
- **Dependencies:** Confirm whether commit `c4c18cd...` is preserved on remote/off-repo backup before removing `#10`.
- **Acceptance Criteria:** Approved cleanup executed in dedicated commit (leaving `firebase-applet-config.json` intact) and `npm run build` + `npm test` green.
- **Remaining Blocker:** Explicit owner decision.

---

## 4. M5 — Synchronous OCR / AI Timeout & Cancellation Architecture

### Verified Current Behavior (Source Evidence)
- **Default HTTP request timeout:** `30,000 ms` (`REQUEST_TIMEOUT_MS`, clamped `>= 2,000 ms`) in [requestContext.js](file:///E:/MediCare-Pro/smart-healthcare-dashboard/backend/src/middleware/requestContext.js#L83-L86).
- **Upload / OCR route timeout:** Minimum `90,000 ms` (`Math.max(defaultTimeout, 90000)`) for `/api/prescription-uploads` and `/api/prescriptions/upload` in [requestContext.js](file:///E:/MediCare-Pro/smart-healthcare-dashboard/backend/src/middleware/requestContext.js#L80-L86).
- **PaddleOCR HTTP client timeout:** `AbortSignal.timeout(120000)` (`120,000 ms`) inside `runPaddleOcr` in [ocr.service.js](file:///E:/MediCare-Pro/smart-healthcare-dashboard/backend/src/services/ocr.service.js#L140-L147).
- **Timeout response guard (M6 fix):** On timeout, middleware sets `req.timedOut = true`, writes one `504 GATEWAY_TIMEOUT` JSON envelope, and suppresses later `res.json`/`res.send` calls ([requestContext.js](file:///E:/MediCare-Pro/smart-healthcare-dashboard/backend/src/middleware/requestContext.js#L93-L129)).

### Critical In-Flight Cancellation Limitation
1. **HTTP timeout ends the response only** — it does **not** cancel in-flight PostgreSQL queries, `sharp` preprocessing, Ghostscript PDF rendering, Tesseract workers, PaddleOCR HTTP fetches, or MedGemma AI calls.
2. **Timeout mismatch:** The route times out at `90 s` while `runPaddleOcr` waits up to `120 s`. A slow OCR job can continue consuming DB/OCR resources for up to `30+ s` after the client already received `504`.
3. **Lost response / duplicate retry risk:** If the DB commit finishes after the `90 s` timeout, the row persists while the client sees `504`. A client retry has no upload idempotency key and can create duplicate PHI/storage records.
4. **No global concurrency limit:** Concurrent uploads hold DB connections and compete for local GPU/VRAM without a queue or semaphore.

### Comparison of Safe Architecture Options

| Option | Design | API Contract Change? | Infra Required | Fixes Cancellation? | Fixes Pool / Retry Risk? | Effort / Scope |
|---|---|---|---|---|---|---|
| **A. Accept Current Sync Path (with compensating controls)** | Keep synchronous execution; document `30 s / 90 s / 120 s` bounds, M6 single-`504` guard, pharmacist review gate, and timeout-reconciliation runbook. | No (`201` w/ OCR) | None | No | Partial (runbook + auth/rate limits) | **Minimal** (decision only) |
| **B. In-Process Bounded Semaphore + Abort Propagation** | Add `AbortController` wired to `req.on('close')`/timeout, align PaddleOCR timeout `<= 85 s`, add upload idempotency key and max-concurrent-OCR semaphore inside Node. | No (`201` w/ OCR) | None | **Partial** (HTTP fetch + cooperative checks; no crash recovery) | Medium (single-instance only) | **Small–Medium** (code change, no broker) |
| **C. PostgreSQL Outbox / Job Table + `202 Accepted` Worker** | Persist upload + job row transactionally (`pending`), return `202` + `jobId`, poll `GET /api/prescription-uploads/:id`, run dedicated worker with retries, lease timeout, and cancellation flag. No paid broker needed. | **Yes** (breaking UX + test contract) | Existing PostgreSQL only | **Yes** (cooperative + lease expiry) | **Yes** (durable retry, decoupled DB pool, multi-instance safe) | **Large** (separate approved phase) |
| **D. External Queue / Broker (Redis + BullMQ, etc.)** | Offload OCR/AI jobs to Redis-backed queues and separate worker containers. | **Yes** (breaking UX + test contract) | **New stateful infra** (Redis + monitoring/backup) | **Yes** | **Yes** | **Large + Ops Overhead** |

### Recommended Architecture (Not Implemented)
1. **For Module 1 closure:** **Accept Option A** as a documented operational limitation (no code/worker added during Module 1 acceptance) **with one explicit trigger policy** from [MODULE_1_ARCHITECTURE_EXCEPTIONS.md](file:///E:/MediCare-Pro/smart-healthcare-dashboard/MODULE_1_ARCHITECTURE_EXCEPTIONS.md#L60-L71).
2. **Recommended target when scaling triggers are met:** **Option C (PostgreSQL-backed job table + `202 Accepted` worker)** as a dedicated future work package — it avoids new stateful infrastructure (reuses existing PostgreSQL), eliminates the `90 s / 120 s` mismatch, prevents DB pool exhaustion, provides durable retries/idempotency, and supports independent OCR worker scaling. Optionally precede it with **Option B** (timeout alignment `<= 85 s` + `AbortController` + semaphore) if a low-cost bridge is needed before a contract change.

### Required Owner Decision / Dependencies / Acceptance Criteria / Blockers
- **Owner Decision:** Choose **`ACCEPT Option A`** (record formal exception for Module 1), **`APPROVE Option B`** (targeted hardening before Module 1 close), or **`REQUIRE Option C`** (major redesign prior to Module 1 close).
- **Dependencies:** Option C requires coordinated frontend upload UX and `prescriptionUploads.live.test.js` contract updates.
- **Acceptance Criteria:** Explicit owner sign-off recorded in this register (and, if Option B/C chosen, separate approved implementation & regression pass).
- **Remaining Blocker:** Explicit owner decision.

---

## 5. External Dependency Readiness Checklists

### 5.1 DEP-1 — Staging Keycloak Provisioning

#### Repository Work (MediCare Pro Repo)
- [x] `authEnv.js`, `keycloakAdapter.service.js`, `auth.js`, `tokenRevocation.service.js` implement RS256/JWKS, issuer/audience checks, revocation DB checks, tenant/patient fail-closed guards, and production `503 AUTH_REQUIRED` fail-closed behavior.
- [x] `src/auth/oidcClient.js` implements Authorization Code + PKCE (`S256`) with in-memory-only tokens and `state`/`nonce`/`iss`/`aud`/`exp` validation.
- [x] Automated tests verified: `20/20` backend auth/RBAC/tenant tests + `5/5` frontend PKCE tests passed (`exit 0`).
- [x] `docker-compose.yml` forwards `KEYCLOAK_ISSUER`, `KEYCLOAK_AUDIENCE`, `KEYCLOAK_JWKS_URI`.
- [ ] **Repo Gap:** Update `deploy/k8s/00-namespace-config.yaml` and `deploy/k8s/20-backend.yaml` to declare `AUTH_ENABLED`, `KEYCLOAK_ISSUER`, `KEYCLOAK_AUDIENCE`, `KEYCLOAK_JWKS_URI`, `KEYCLOAK_ROLES_CLAIM`, `KEYCLOAK_CLIENT_ROLES_CLAIM`, and frontend `VITE_KEYCLOAK_*` build args.
- [ ] **Repo Gap:** Run live-realm staging verification script (discovery, JWKS, valid/expired/revoked tokens, roles, tenant isolation) once staging URL exists.

#### External Infrastructure Requirements (Infra / Identity Owner)
- [ ] Provision isolated non-production Keycloak instance (do **not** use production credentials or modify live realms; note local port `8080` is occupied by `AgentService`).
- [ ] Create staging realm `medicare-pro` with API audience `medicare-pro-api` and public PKCE frontend client (no `client_secret`).
- [ ] Configure role mappers (`realm_access.roles`, `resource_access.medicare-pro-api.roles`) and tenant/patient claim mappers (`hospital_id`, `patient_id`).
- [ ] Seed non-production staging test accounts for doctor, pharmacist, admin, patient A/B, and Hospital A/B.
- [ ] Supply staging `KEYCLOAK_ISSUER`, `KEYCLOAK_JWKS_URI`, `VITE_KEYCLOAK_URL`, `VITE_KEYCLOAK_REALM`, `VITE_KEYCLOAK_CLIENT_ID` via approved secret/config delivery.
- [ ] Assign an identity owner and maintenance window for staging verification.

- **Acceptance Criteria:** Staging JWKS discovery returns HTTP `200`; live staging tests confirm valid RS256 token `200`, expired/invalid token `401`, revoked token `401 TOKEN_REVOKED`, cross-tenant `403 CROSS_TENANT_ACCESS`, and production fail-closed `503 AUTH_REQUIRED`.
- **Remaining Blocker:** Staging Keycloak URL/realm and K8s manifest update not yet provisioned.

---

### 5.2 DEP-2 — PaddleOCR Service Provisioning

#### Repository Work (MediCare Pro Repo)
- [x] Client integration implemented in `backend/src/services/ocr.service.js` (`POST {PADDLEOCR_URL}/ocr`, `X-API-Key`, multipart `file`, `120 s` abort timeout, strict fail when `OCR_FALLBACK_TO_TESSERACT=false`).
- [x] Unit/pipeline/fallback/pharmacist-gate tests verified (`36/36` previously recorded pass).
- [x] Live test harness ready in `backend/tests/prescriptionUploads.live.test.js` (currently `0 passed, 4 skipped` cleanly — 3 PaddleOCR unreachable, 1 unset `TEST_DATABASE_URL`).
- [x] `docker-compose.yml` forwards `OCR_ENGINE`, `PADDLEOCR_URL`, `PADDLEOCR_API_TOKEN`, `OCR_FALLBACK_TO_TESSERACT`, `OCR_LANG`.
- [ ] **Repo Gap:** Add `OCR_ENGINE`, `PADDLEOCR_URL`, `OCR_FALLBACK_TO_TESSERACT`, and secret-ref `PADDLEOCR_API_TOKEN` to `deploy/k8s/00-namespace-config.yaml` and `deploy/k8s/20-backend.yaml` (currently only `OCR_LANG: "eng"` is defined).
- [ ] **Repo Gap:** Re-run `prescriptionUploads.live.test.js` against disposable PostgreSQL + live PaddleOCR service once provisioned.

#### External Infrastructure Requirements (OCR / Infra Owner)
- [ ] Designate canonical PaddleOCR service owner, repository/image source, and deployment topology (no service code or `Dockerfile` exists in this repo).
- [ ] Deploy authorized service reachable at internal `PADDLEOCR_URL` (default expected `http://127.0.0.1:8001`; currently 0 listeners).
- [ ] Implement/confirm required HTTP contract:
  - `GET {PADDLEOCR_URL}/health` → HTTP `200` when ready.
  - `POST {PADDLEOCR_URL}/ocr` → accepts `multipart/form-data` field `file` (`image/jpeg`, `image/png`, `image/webp`) + header `X-API-Key`.
  - Rejects missing/invalid `X-API-Key` with HTTP `401`.
  - Returns JSON `{ "success": true, "text": "<string>", "confidence": <number|null>, "line_count": <number|null> }`.
  - Completes within `120 s` client abort limit (`<= 85 s` recommended to stay under Express `90 s` route timeout).
- [ ] Provision `PADDLEOCR_API_TOKEN` out-of-band via approved secret store (never committed to Git).
- [ ] Document CPU/GPU capacity plan, concurrency limits, and handwriting disclaimer (pharmacist verification remains mandatory).

- **Acceptance Criteria:**
  `TEST_DATABASE_URL=<disposable-pg-url> PADDLEOCR_URL=<url> PADDLEOCR_API_TOKEN=<token> node --import ./backend/tests/helpers/testEnv.js --test backend/tests/prescriptionUploads.live.test.js`
  exits `0` with **`4 passed, 0 failed, 0 skipped`**.
- **Remaining Blocker:** No authorized PaddleOCR service, endpoint, or API token provisioned.

---

## 6. Explicit Owner Approvals Required

Please respond with an explicit decision for each item below. **No destructive action, architecture redesign, deployment, or Module 2 work will proceed until approved.**

1. **H5-A — Legacy backend queue/Firebase Admin stack (5 source files + 5 test references + `test:unit`):** `RETAIN` (recommended for low-risk closure) or `REMOVE` (atomic cleanup commit updating all 5 test files and `backend/package.json`).
2. **H5-B — `voice-intelligence/` (33 tracked files):** `RETAIN` (recommended) or `REMOVE`.
3. **H5-C — `part1/`–`part3c/` (281 tracked files):** `REMOVE` (recommended; recoverable via Git history) or `RETAIN`.
4. **L6 — Duplicate `backend/schema_enterprise.sql`:** `REMOVE` (recommended; identical SHA-256) or `RETAIN`.
5. **L7 — 14 tracked root artifacts:**
   - Safe set `#1–#9`: `REMOVE` (recommended) or `RETAIN`.
   - Caution set `#10–#11` (`navigation-sync-20261010.bundle` & `.patch`; commit `c4c18cd...` absent from local Git DB): `ARCHIVE` externally then `REMOVE` (recommended) or `RETAIN`.
   - Metadata set `#12–#14` (`metadata.json`, `firebase-blueprint.json`, `firestore.rules`): `ARCHIVE/REMOVE` or `RETAIN`.
   - Confirm **`RETAIN`** for active `firebase-applet-config.json`.
6. **M5 — Synchronous OCR/AI processing (`30 s / 90 s / 120 s`, no in-flight cancellation):** `ACCEPT Option A` (recommended for Module 1 close with documented trigger policy), `APPROVE Option B` (in-process abort/timeout-align/semaphore hardening), or `REQUIRE Option C` (PostgreSQL outbox + `202 Accepted` worker).
7. **DEP-1 — Staging Keycloak:** Confirm identity owner, staging URL/realm timeline, and approval to update K8s manifests (`deploy/k8s/00-namespace-config.yaml`, `20-backend.yaml`).
8. **DEP-2 — PaddleOCR Service:** Provide designated service owner, staging `PADDLEOCR_URL`, `PADDLEOCR_API_TOKEN` delivery path, and confirm approval to update K8s manifests so `prescriptionUploads.live.test.js` can achieve `4/4 passed`.
