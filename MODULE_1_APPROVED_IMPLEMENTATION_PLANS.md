# MediCare Pro — Module 1 Approved Implementation Plans

**Date:** 2026-12-19  
**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Branch:** `feat/medicare-voice-intelligence-integration`  
**Checkpoint HEAD:** `4301a228e018c743923ab3e9447773168a47bd6f`  
**Authorization State:** **Approved in principle only — NO implementation, deletion, deployment, database modification, or realm modification is authorized yet.**

This document translates the owner's Module 1 decisions into separate, independently authorizable implementation plans.

---

## 0. Recorded Retained Decisions (No Implementation Planned)

| ID | Decision | Status | Action |
|---|---|---|---|
| **H5-A** | Legacy backend queue / Firebase Admin stack (5 source files + 5 test refs + `test:unit`) | **RETAIN** | No deletion; preserve as deprecated non-mounted legacy code. |
| **H5-B** | `voice-intelligence/` (33 tracked files) | **RETAIN** | No deletion; canonical service remains `medicare-voice-intelligence/`. |
| **H5-C** | `part1/`–`part3c/` (281 tracked files) | **RETAIN temporarily** | Reconsider after Module 1 acceptance. |
| **L7 #12–#14** | `metadata.json`, `firebase-blueprint.json`, `firestore.rules` | **RETAIN** | Retain until Firebase and deployment dependencies are verified. |
| **Active** | `firebase-applet-config.json` | **RETAIN (mandatory)** | Actively imported by `src/firebase.js:4`. |

---

## Plan 1 — L6: Remove Duplicate `backend/schema_enterprise.sql`

### Objective
Remove the byte-identical duplicate `backend/schema_enterprise.sql` while preserving canonical `backend/src/db/schema_enterprise.sql`.

### Pre-Verified Evidence
- SHA-256 of both files is identical: `DFA5CEA77986F4EB3F56110004DF50EB2E9F0C8B40048C29C73C2EE2FA5E8033`.
- `git grep -n "backend/schema_enterprise.sql"` returned **only markdown documentation references** (zero references in JS, SQL, CI workflows, Dockerfiles, Compose, or Kubernetes manifests).
- Migrator and PGlite load `backend/src/db/schema_enterprise.sql` via `backend/src/db/schemaFiles.js`.

### Execution Steps (Pending Authorization)
1. Re-run `git grep -n "schema_enterprise\.sql" -- ':!*.md'` and confirm every non-doc reference targets `src/db/schema_enterprise.sql` (or basename within `backend/src/db/`).
2. Confirm `Get-FileHash` still matches between duplicate and canonical files.
3. Run `git rm backend/schema_enterprise.sql`.
4. Update `docs/ARCHITECTURE_CONSOLIDATION.md` line 27 to note the duplicate was removed.
5. Run verification:
   - `npm --prefix backend test` (expect 0 failures; same pass count).
   - `git status` confirms only `backend/schema_enterprise.sql` (deleted) and `docs/ARCHITECTURE_CONSOLIDATION.md` (modified).
6. Commit in a dedicated commit (only if commit/push is separately authorized).

### Rollback
`git checkout -- backend/schema_enterprise.sql` (or `git revert <commit>`).

---

## Plan 2 — L7: Root Artifacts Cleanup (`#1–#9`) & External Archival (`#10–#11`)

### Plan 2A — Safe Removal of `#1–#9`
**Target files (9 tracked files):**
1. `patch.zlib.b64` (41,464 B)
2. `part1-tree.txt` (6,116 B)
3. `src-tree.txt` (12,488 B)
4. `redeploy.txt` (28 B)
5. `medicare-pro-part1(1).zip` (50,446 B)
6. `medicare-pro-part2(1).zip` (101,577 B)
7. `medicare-pro-part3a.zip` (124,520 B)
8. `medicare-pro-part3b(1).zip` (44,972 B)
9. `medicare-pro-part3c-2.zip` (22,812 B)

**Pre-Verified Evidence:**
- `git grep` across all non-markdown files (`':!*.md'`) returned **zero references** to any of `#1–#9`.
- All 9 are Git-tracked at HEAD `4301a228e018c743923ab3e9447773168a47bd6f` and recoverable via Git history.

**Execution Steps (Pending Authorization):**
1. Confirm baseline commit SHA (`4301a228e018c743923ab3e9447773168a47bd6f`) is pushed on `origin` (recovery point).
2. Re-verify zero non-markdown references (including `.github/`, `deploy/`, `docker-compose.yml`, scripts).
3. Remove all 9 files via `git rm` (leave `#10–#14` and `firebase-applet-config.json` untouched).
4. Verify:
   - Root `npm test` (`122/122` pass) and `npm run build` succeed.
   - `git status` shows only the 9 intended deletions.
5. Dedicated commit (only if separately authorized).

**Rollback:** `git checkout 4301a228e018c743923ab3e9447773168a47bd6f -- <file>`.

---

### Plan 2B — External Archive of `#10–#11` (No Removal Until Archive Verified)
**Target files:**
- `navigation-sync-20261010.bundle` (2,815,685 B)
  - Verified integrity: `git bundle verify` → `navigation-sync-20261010.bundle is okay` (`complete history`, SHA-1 ref `c4c18cd59854aeea9c09d4a1b067583f755d0e7b refs/heads/feat/ai-studio-navigation-sync-20261010`).
  - Verified SHA-256: `DCD30D2B7B0CE4812A3DA734D911300F091A23B0E700CA2B7F302C1D81D3914C`
- `0001-feat-sync-AI-Studio-navigation-improvements.patch` (153,524 B)
  - Verified SHA-256: `1F1BB5BFC80482ABF9AC3B5BA022F2E45104E45B63DEB23405491FEBFF021B26`

**Why archive first:** Commit `c4c18cd59854aeea9c09d4a1b067583f755d0e7b` is **not** in the local Git object database (`fatal: bad object`).

**Execution Steps (Pending Authorization):**
1. Copy both files to owner-specified external archive location (outside the repository working tree).
2. Recompute SHA-256 on the archived copies and confirm byte-for-byte equality against the hashes above.
3. Run `git bundle verify` against the archived copy of `navigation-sync-20261010.bundle` and confirm `is okay`.
4. Record archive location, timestamp, and checksums in a short verification note.
5. **Gate:** Only **after** the owner confirms archive verification succeeds, authorize a separate `git rm` for `#10–#11`.

**Rollback:** Restore from external archive or Git history at `4301a228e018c743923ab3e9447773168a47bd6f`.

---

## Plan 3 — M5 (Option B): Immediate Synchronous Hardening & Cancellation Proposal

**Status:** Proposal only — **do not implement until reviewed and separately authorized.**  
**Long-term target:** **Option C** (PostgreSQL-backed job/outbox table + `202 Accepted` polling + dedicated worker) remains the recommended architecture when pilot concurrency/latency triggers are reached.

### Verified Current Call Path
- `backend/src/middleware/requestContext.js` (lines 80–129):
  - Default timeout: `REQUEST_TIMEOUT_MS` (`30,000 ms`).
  - Upload/OCR routes (`/api/prescription-uploads`, `/api/prescriptions/upload`): `Math.max(defaultTimeout, 90000)` (`>= 90 s`).
  - Currently sets `req.timedOut = true` and emits a single `504 GATEWAY_TIMEOUT`, but **does not signal cancellation**.
- `backend/src/services/ocr.service.js`:
  - `runPaddleOcr(imagePath)` (line 113): uses `AbortSignal.timeout(120000)` (`120 s`) — **30 s longer than the 90 s Express route timeout**.
  - `runImageOcr(imagePath)` (line 175): dispatches to custom engine, Tesseract, or PaddleOCR (no `signal` parameter today).
  - PDF multi-page loop (line 417): calls `runImageOcr` sequentially per page (no `signal` check between pages).
- Callers:
  - `backend/src/controllers/prescriptionUploads.controller.js:502` (`runImageOcr(preprocessedPath)`).
  - `backend/src/controllers/prescriptions.controller.js:168` (`runImageOcr(preprocessedPath)`).

### Proposed Option B Design

1. **Aligned Timeout Policy (single source of truth):**
   - Route timeout for OCR/upload routes: `OCR_ROUTE_TIMEOUT_MS` (default `90,000 ms`, configurable).
   - Upstream OCR timeout (`PADDLEOCR_TIMEOUT_MS`): default `80,000 ms`, clamped strictly `< OCR_ROUTE_TIMEOUT_MS` (e.g., `Math.min(configured, Math.max(5000, routeTimeoutMs - 5000))` — leaving `>= 5 s` headroom for persistence/error response).
   - Standard non-OCR routes keep `REQUEST_TIMEOUT_MS` (`30,000 ms`).

2. **Real `AbortController` Cancellation Propagation:**
   - In `requestContextMiddleware`, attach `req.abortController = new AbortController()` and `req.signal = req.abortController.signal`.
   - Call `req.abortController.abort(reason)` on **both**:
     - Route timeout (`GATEWAY_TIMEOUT`), and
     - Client disconnect (`res.on('close', () => { if (!res.writableEnded) controller.abort(...); })`).
   - Thread `{ signal }` (optional, backward-compatible) through:
     - `prescriptionUploads.controller.js:502` → `runImageOcr(path, { signal })`
     - `prescriptions.controller.js:168` → `runImageOcr(path, { signal })`
     - `runPdfExtraction` page loop (`ocr.service.js:417`) — check `signal?.aborted` before each page render/OCR step.
     - `runPaddleOcr(path, { signal })` — combine caller signal + timeout via `AbortSignal.any([signal, AbortSignal.timeout(paddleTimeoutMs)])` (Node >= 20; fallback listener for Node 18).
   - **Tesseract / Ghostscript honesty note:** `execFileAsync` (Ghostscript) accepts `{ signal }` for real subprocess termination. `tesseract.js` worker API does not support mid-page abort cleanly, so check `signal?.aborted` before dispatching and before persisting results (do not claim mid-page Tesseract abort).
   - **DB persistence guard:** Check `signal?.aborted` immediately before creating/updating upload records so timed-out/disconnected requests do not commit orphaned `ocr_complete` rows after returning `504`.

3. **Bounded In-Process OCR Concurrency Semaphore:**
   - Add a lightweight zero-dependency semaphore helper (e.g., `backend/src/utils/concurrencyLimiter.js` or inside `ocr.service.js`):
     - `MAX_CONCURRENT_OCR` (env var, default `2`, min `1`).
     - `MAX_OCR_QUEUE_WAIT_MS` (env var, default `15,000 ms`).
   - Acquire slot **only around OCR execution** (not while waiting on DB/auth), release in `finally`.
   - If the waiter's `signal` aborts or queue wait expires, fail fast with `503 OCR_BUSY` (retryable, `Retry-After` header) instead of piling up memory/DB connections.
   - Expose current `activeOcrJobs` and `queuedOcrJobs` counters in admin-only `/api/health/metrics`.

4. **Safe Error Handling & Observability:**
   - Log sanitized abort reason (`timeout` / `client_disconnect` / `queue_timeout`), `requestId`, elapsed ms, and active OCR slots — never PHI or raw OCR text.
   - Guarantee no double-response (`504` guard from M6 preserved).

### Required Evidence & Regression Coverage (Before M5 Can Close)
New/updated unit & integration tests (all runnable without live PaddleOCR via mock HTTP server / test seams):
1. **Timeout alignment test:** Verify `runPaddleOcr` aborts at `<= 85 s` (or configured `< routeTimeoutMs`), strictly before route timeout.
2. **Real HTTP abort test:** Start local stub HTTP server holding `POST /ocr` open; abort via `req.abortController` (route timeout AND simulated client disconnect) and assert the stub server receives connection abort/close promptly and `runPaddleOcr` rejects with abort error (does not hang for 120 s).
3. **Multi-page PDF abort test:** Abort after page 1 and verify page 2 OCR is never started.
4. **Post-abort persistence guard test:** Confirm timed-out request does not write a late `ocr_complete` row or double-send response.
5. **Bounded concurrency test:** Send `MAX_CONCURRENT_OCR + 3` concurrent mocked OCR jobs; verify peak concurrent executions never exceed `MAX_CONCURRENT_OCR`, slot release occurs on both success and error, and wait-timeout returns `503 OCR_BUSY`.
6. **Existing suite:** `ocrService.test.js`, `prescriptionOcrPhase1.test.js`, `prescriptionUploads.unit.test.js`, and full `npm --prefix backend test` remain green.

### Long-Term Architecture Note (Option C)
Revisit **Option C** (PostgreSQL outbox/job table + `202 Accepted` + polling + dedicated worker) when any trigger in [MODULE_1_ARCHITECTURE_EXCEPTIONS.md](file:///E:/MediCare-Pro/smart-healthcare-dashboard/MODULE_1_ARCHITECTURE_EXCEPTIONS.md#L60-L71) occurs (multi-instance scaling, frequent `> 60 s` jobs, durable retry/batch requirements, or guaranteed post-disconnect completion).

---

## Plan 4 — DEP-1: Keycloak Staging K8s Manifests & Verification Plan

**Status:** Blocked on external staging Keycloak provisioning. **No production realm edits; no secrets in Git.**

### External Prerequisites (Infra / Identity Owner)
- Non-production Keycloak instance URL, realm (`medicare-pro`), API audience (`medicare-pro-api`), public PKCE frontend client.
- Role mappers (`realm_access.roles`, `resource_access.medicare-pro-api.roles`) and tenant/patient claims (`hospital_id`, `patient_id`).
- Non-production test users (doctor, pharmacist, admin, patient A/B, hospital A/B).

### Repository Changes (Pending Staging Config & Separate Review)
1. Add non-secret keys to `deploy/k8s/00-namespace-config.yaml` (`ConfigMap/medicare-pro-config`) — **no default production bypass**:
   - `AUTH_ENABLED: "true"`
   - `KEYCLOAK_ISSUER: "<staging-issuer-placeholder>"`
   - `KEYCLOAK_AUDIENCE: "medicare-pro-api"`
   - `KEYCLOAK_JWKS_URI: "<staging-jwks-uri-placeholder>"`
   - `KEYCLOAK_ROLES_CLAIM: "realm_access.roles"`
   - `KEYCLOAK_CLIENT_ROLES_CLAIM: "resource_access.medicare-pro-api.roles"`
2. Confirm `deploy/k8s/20-backend.yaml` inherits `envFrom: configMapRef: medicare-pro-config` (already present at line 19).
3. Document staging build-time `VITE_KEYCLOAK_*` args for `deploy/k8s/30-frontend.yaml` (never secrets).
4. Validate manifests with `kubectl apply --dry-run=client` (when cluster/CLI available) and review diff before applying to staging.

### Live Staging Verification Criteria
- JWKS discovery endpoint returns HTTP `200`.
- Valid RS256 token succeeds (`200`).
- Expired/malformed/wrong-audience token returns `401`.
- Revoked token (after logout) returns `401 TOKEN_REVOKED`.
- Cross-hospital request returns `403 CROSS_TENANT_ACCESS`.
- `AUTH_ENABLED=false` + `NODE_ENV=production` returns `503 AUTH_REQUIRED`.

---

## Plan 5 — DEP-2: PaddleOCR K8s Manifests & Live Acceptance Plan

**Status:** Blocked on external PaddleOCR service provisioning. **No secrets in Git; no unrelated OCR implementation introduced.**

### External Prerequisites (OCR / Infra Owner)
- Designated service owner and deployed internal `PADDLEOCR_URL`.
- Verified contract: `GET /health` (`200`), `POST /ocr` (`multipart/form-data` `file` + `X-API-Key`, returns `{ success: true, text, confidence, line_count }`, rejects bad/missing key with `401`), completes within aligned timeout (`<= 80 s` recommended under Option B / `<= 120 s` current).
- Out-of-band secret provisioning path for `PADDLEOCR_API_TOKEN`.

### Repository Changes (Pending External URL/Token Delivery & Review)
1. Add non-secret keys to `deploy/k8s/00-namespace-config.yaml`:
   - `OCR_ENGINE: "paddleocr"`
   - `OCR_FALLBACK_TO_TESSERACT: "false"`
   - `PADDLEOCR_URL: "<staging-paddleocr-url-placeholder>"`
2. Add placeholder key `PADDLEOCR_API_TOKEN: "REPLACE_ME"` to `Secret/medicare-pro-secrets` comments/template only (real value injected out-of-band via secret store).
3. Confirm `deploy/k8s/20-backend.yaml` inherits both `configMapRef` and `secretRef` (already present at lines 19–20).

### Live Acceptance Criteria
Run against disposable PostgreSQL + authorized live PaddleOCR service:
```powershell
$env:TEST_DATABASE_URL = '<disposable-pg-url>'
$env:PADDLEOCR_URL = '<staging-paddleocr-url>'
$env:PADDLEOCR_API_TOKEN = '<out-of-band-token>'
node --import ./backend/tests/helpers/testEnv.js --test backend/tests/prescriptionUploads.live.test.js
```
Must exit `0` with **`4 passed, 0 failed, 0 skipped`**.

---

## Final Authorization Checklist

Please authorize individually which plan(s) may proceed to execution:

- [ ] **Plan 1 (L6):** Execute `git rm backend/schema_enterprise.sql` + docs note + backend tests.
- [ ] **Plan 2A (L7 #1–#9):** Execute `git rm` of the 9 verified unreferenced root artifacts + frontend build/tests.
- [ ] **Plan 2B (L7 #10–#11):** Provide external archive destination path to copy & verify `#10–#11` (no deletion yet).
- [ ] **Plan 3 (M5 Option B):** Approve implementation of aligned timeouts (`<= 80 s` vs `90 s`), `AbortController` propagation, post-abort persistence guard, bounded OCR semaphore, and all 6 regression test groups.
- [ ] **Plan 4 (DEP-1):** Confirm staging Keycloak details to authorize K8s manifest updates (staging review only; no prod realm changes).
- [ ] **Plan 5 (DEP-2):** Confirm PaddleOCR owner/URL/secret-delivery details to authorize K8s manifest updates and live acceptance run.

**Module 2 remains paused until Module 1 receives final acceptance.**
