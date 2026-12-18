# Module 1 — Cleanup Approval Request (No Deletion Performed)

**Date:** 2026-12-19  
**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Branch:** `feat/medicare-voice-intelligence-integration`  
**Protected checkpoint:** `491dbfb783f9af402bf4921ffd03b9a41dd0696d`  
**Status:** Investigation only. **Nothing has been deleted, moved, renamed, or modified by this audit.** All candidates below are tracked in Git unless stated otherwise.

This document supports **H5** (legacy queue/Firebase stack and deprecated directories), **L6** (duplicate schema), and **L7** (stray root artifacts). Each candidate requires an explicit owner decision before any destructive action.

---

## 1. Legacy queue / Firebase backend stack (H5)

### Candidate files

| Exact path | Size | Tracked | SHA-256 prefix | Notes |
|---|---:|---|---|---|
| `backend/routes/queue.js` | 1,325 B | Yes | `14E19D65D1AA91D5` | Express router; imports `../middleware/authMiddleware.js` and `../controllers/queueController.js`. |
| `backend/controllers/queueController.js` | 3,611 B | Yes | `C0E7CEF78C14D565` | Queue HTTP handlers. |
| `backend/services/queueService.js` | 9,289 B | Yes | `23A58232FF713B73` | Queue workflow service. |
| `backend/middleware/authMiddleware.js` | 4,530 B | Yes | `A6FFE86E4C055473` | Legacy Firebase-based `authenticate`/`authorize`; differs from live `backend/src/middleware/auth.js`. |
| `backend/config/firebaseAdmin.js` | 1,986 B | Yes | `3AF7218BE952CEF1` | Legacy Firebase Admin initialization. |
| `backend/tests/queueWorkflow.test.js` | — | Yes | — | Unit test for `queueService`; included in `backend/package.json` `test:unit` lane. |
| `backend/tests/queueHttp.test.js` | — | Yes | — | HTTP test for legacy queue router; runs in default `tests/*.test.js` lane. |

### Evidence

- **Imported by live runtime?** No. `backend/src/app.js` and `backend/src/server.js` contain no references to `queue`, `queueController`, `queueService`, `authMiddleware`, or `firebaseAdmin`. The canonical auth stack is `backend/src/middleware/auth.js` + `authorize.js`. `backend/src/app.js` does not mount `backend/routes/queue.js`.
- **Build scripts:** None. Root `package.json` scripts (`dev`, `build`, `lint`, `test`, `preview`) and `vite.config.js` do not reference these files.
- **Tests:** Yes, two test files import/exercise this stack:
  - `backend/tests/queueWorkflow.test.js` is listed in `backend/package.json` `test:unit`.
  - `backend/tests/queueHttp.test.js` is executed by default `npm test` via `tests/*.test.js`.
  - `backend/tests/navigationConsolidation.test.js` explicitly asserts the seven files above **must exist** (`Phase 2 Queue Security and Workflow files remain preserved and intact`). Deleting any of them without updating that test will fail the default backend suite.
- **Deployment references:** None found in `deploy/`, `.github/`, `docker-compose.yml`, `backend/Dockerfile`, or `frontend/Dockerfile`.
- **Git history / documentation:** Introduced in baseline commits (`e859f9d`, `936444f`); captured as archived baseline content in tracked root artifacts `0001-feat-sync-AI-Studio-navigation-improvements.patch` and `navigation-sync-20261010.bundle`. Described in `MODULE_1_BACKEND_ARCHITECTURE_API_AUDIT.md` and `docs/ARCHITECTURE_CONSOLIDATION.md` as legacy/deprecated.
- **Unique data or implementation:** Yes, it contains a distinct Firestore/Firebase-backed queue implementation and legacy Firebase auth that is not duplicated in `backend/src/`. Quarantine/archive is safer than deletion if historical reference is desirable.
- **Also note:** The root frontend has an **active** Firebase client path: `src/firebase.js` imports `firebase-applet-config.json`, and `src/pages/LoginPage.jsx`, `src/context/AuthContext.jsx`, and `src/App.jsx` use `firebase/auth`. This is separate from the legacy **backend** Firebase Admin queue stack. **Do not remove root frontend Firebase client dependencies based on this cleanup.**

### Risks

- Deleting the backend queue stack requires also updating/removing `queueHttp.test.js`, `queueWorkflow.test.js`, the `test:unit` script entry, and the preservation assertion in `navigationConsolidation.test.js`. Leaving the files in place causes no runtime exposure because they are not mounted.
- Unapproved deletion would break the current green backend test suite and destroy the only copy of the legacy queue workflow.

### Recommended action

**Retain as deprecated (no action) OR approve an atomic cleanup work package** that (a) removes the 5 legacy backend files, (b) removes/updates the 3 affected test files/assertions and `test:unit` entry, (c) records the change in `docs/ARCHITECTURE_CONSOLIDATION.md`, and (d) re-runs backend tests. Do not delete before explicit approval.

---

## 2. Deprecated `voice-intelligence/` directory (H5)

### Candidate path

`voice-intelligence/` — **33 tracked files**, 63 files on disk (the extra 30 are ignored cache/pyc files under `.pytest_cache/` and `__pycache__/`, covered by `.gitignore`), ~745,716 bytes total. Layout: `mvi/` (29 `.py` files), `tests/`, `scripts/`, `requirements.txt`, `pyproject.toml`, `.env.example`, `README.md`.

### Evidence

- **Imported by live runtime/build/tests?** No references from `backend/`, `src/`, `scripts/`, `package.json`, `vite.config.js`, `deploy/`, `.github/`, `docker-compose.yml`, or active tests. Only `docs/ARCHITECTURE_CONSOLIDATION.md` mentions it (as deprecated) and `.gitignore` ignores `voice-intelligence/mvi/models/` and `voice-intelligence/data/`.
- **Canonical replacement:** `medicare-voice-intelligence/` is the active service (MVI pytest now passes using its `.venv`). `medicare-voice-intelligence/requirements.txt` and source are the maintained implementation.
- **Tests:** No active test imports `voice-intelligence/`.
- **Deployment:** None.
- **Git history/documentation:** Tracked in Git; listed as deprecated in `docs/ARCHITECTURE_CONSOLIDATION.md`; historical reports mention it.
- **Unique data/implementation:** It is an earlier snapshot of the voice assistant; content differs from the canonical directory and may hold historical implementation details not present later. No tracked model/data artifacts live under it (models/data paths are gitignored).

### Risks

- Low runtime risk if removed, but destructive deletion loses the earlier snapshot (recoverable only from Git history) and may invalidate historical reports referencing exact paths.
- Ignored cache files would need cleanup if the directory is removed.

### Recommended action

**Approve either:** (a) retain as deprecated, or (b) `git rm -r voice-intelligence` plus removal of the two `.gitignore` entries referencing it, in a dedicated commit. Recommended: **archive outside the active tree or retain** until owner confirms no historical comparison is needed.

---

## 3. `part1/`, `part2/`, `part3a/`, `part3b/`, `part3c/` (H5)

### Candidate paths and inventory

| Path | Tracked files | Source files (excl. caches) | Bytes | Content |
|---|---:|---:|---:|---|
| `part1/` | 48 | 48 | 87,873 | `part1/medicare-pro/` earlier course snapshot. |
| `part2/` | 76 | 76 | 253,505 | `part2/medicare-pro/` next snapshot. |
| `part3a/` | 98 | 98 | 317,805 | `part3a/output/` next snapshot. |
| `part3b/` | 42 | 42 | 105,344 | Backend-focused phase snapshot. |
| `part3c/` | 17 | 17 | 39,842 | Deployment/container phase snapshot. |

Total: **281 tracked files**, ~804 KB.

### Evidence

- **Imported by live runtime?** No. No imports/references from active backend, frontend, MVI, scripts, tests, build config, deployment config, or CI. The only repo reference is a deprecation note in `docs/ARCHITECTURE_CONSOLIDATION.md`.
- **Build scripts:** None.
- **Tests:** No active test references these directories.
- **Deployment:** No `deploy/`, `.github/`, or Docker references.
- **Git history/documentation:** Tracked in baseline history; root tracked ZIP archives (`medicare-pro-part*.zip`) and the patch/bundle artifacts appear to preserve the same phase snapshots; historical reports (`PHASE_*`, `SPRINT_*`) reference the work conceptually, not via these paths in active tooling.
- **Unique data/implementation:** Content-hash comparison against active files: `part1` 38/48 files, `part2` 59/76, `part3a` 76/98, `part3b` 28/42, `part3c` 15/17 are unique/changed compared with active files (earlier versions). They are superseded by `backend/`, `src/`, `medicare-voice-intelligence/`, and `deploy/` but are the only working-tree copies of those earlier snapshots.

### Risks

- Deleting removes historical snapshots from the working tree (still recoverable from Git). No live impact expected.
- Some historical audit reports may quote these paths.

### Recommended action

**Approve removal from active tree** (e.g., `git rm -r part1 part2 part3a part3b part3c`) **or retain as archive.** Because they are tracked and recoverable from Git, removal is reversible via Git history; however no deletion is performed without explicit approval. Recommended: **remove in a single dedicated cleanup commit after owner confirms Git-history reliance is sufficient**, or move to an external archive first.

---

## 4. Duplicate `backend/schema_enterprise.sql` (L6)

### Candidate path

`backend/schema_enterprise.sql` — 12,284 bytes, tracked, SHA-256 `DFA5CEA77986F4EB3F56110004DF50EB2E9F0C8B40048C29C73C2EE2FA5E8033`.

### Evidence

- **Duplicate status:** Byte-identical to canonical `backend/src/db/schema_enterprise.sql` (same SHA-256; `git diff --no-index --stat` exit 0).
- **Imported / build / tests / deployment:** Not referenced by any live code, script, test, or deployment file. Migrator and PGlite use the ordered file list `backend/src/db/schemaFiles.js` -> `backend/src/db/schema_enterprise.sql`; `docs/API.md` documents the canonical path.
- **Git history:** Present since baseline commit `e859f9d`; no later changes found.
- **Unique data/implementation:** None — exact duplicate of canonical file.

### Risks

- Keeping a duplicate stale schema invites accidental edits to the wrong file and confusion about migration authority. Removal risk is very low because content is identical and referenced only in historical audit text.

### Recommended action

**Approve deletion of `backend/schema_enterprise.sql`** (canonical `backend/src/db/schema_enterprise.sql` remains). No runtime/test impact expected; re-run backend repository/schema tests after removal. Until approved, retained untouched.

---

## 5. Stray root artifacts (L7)

### Candidate paths

| Exact path | Bytes | Tracked | Referenced in active repo? | Evidence / contents |
|---|---:|---|---|---|
| `patch.zlib.b64` | 41,464 | Yes | No | Base64 patch payload; no active references. |
| `0001-feat-sync-AI-Studio-navigation-improvements.patch` | 153,524 | Yes | No | Git format-patch for AI Studio navigation sync; includes legacy queue test paths as patch text only. |
| `navigation-sync-20261010.bundle` | 2,815,685 | Yes | No | Git bundle verified OK; ref `refs/heads/feat/ai-studio-navigation-sync-20261010` @ `c4c18cd59854aeea9c09d4a1b067583f755d0e7b`. |
| `part1-tree.txt` | 6,116 | Yes | No | Directory tree listing of old local path `.../PART1`. |
| `src-tree.txt` | 12,488 | Yes | No | Directory tree listing of old local `SRC`. |
| `redeploy.txt` | 28 | Yes | No | Contains only `// redeploy`. |
| `medicare-pro-part1(1).zip` | 50,446 | Yes | No | Archive of part1 snapshot. |
| `medicare-pro-part2(1).zip` | 101,577 | Yes | No | Archive of part2 snapshot. |
| `medicare-pro-part3a.zip` | 124,520 | Yes | No | Archive of part3a snapshot. |
| `medicare-pro-part3b(1).zip` | 44,972 | Yes | No | Archive of part3b snapshot. |
| `medicare-pro-part3c-2.zip` | 22,812 | Yes | No | Archive of part3c snapshot. |
| `metadata.json` | 257 | Yes | No | AI Studio app metadata (`MAJOR_CAPABILITY_SERVER_SIDE_GEMINI_API`); no repo references. |
| `firebase-blueprint.json` | 1,872 | Yes | No | AI Studio Firebase blueprint; no repo references. |
| `firestore.rules` | 1,856 | Yes | No | Legacy Firestore rules; no repo references or deploy config. |

### Explicitly NOT stray / must retain

| Path | Reason |
|---|---|
| `firebase-applet-config.json` | **Imported by active `src/firebase.js`** and used by `LoginPage.jsx` / `AuthContext.jsx` / `App.jsx` for Firebase authentication. Deleting it breaks the frontend build. **Do not delete.** |

### Evidence notes

- No active source, test, build, CI, or deployment reference exists for the 14 artifacts above outside patch/bundle payload text and historical reports.
- All are tracked in Git; the `.zip` files and patch/bundle may be redundant with `part1/`–`part3c/` and Git history, but the bundle contains a branch ref (`feat/ai-studio-navigation-sync-20261010`) that may or may not exist in the main repository remote — confirm before deleting. `git bundle list-heads` and `git bundle verify` confirm it is a complete-history bundle.
- `0001-...patch` and `metadata.json`/blueprint reference the older AI Studio/Firebase architecture; `firebase-applet-config.json` is the only Firebase root file actively used.

### Risks

- Deleting the Git bundle could remove the only offline copy of branch `feat/ai-studio-navigation-sync-20261010` if it was never pushed (the patch file encodes the same commit `c4c18cd...`; verify remote/ref availability first).
- Deleting ZIPs/tree text/`redeploy.txt`/`patch.zlib.b64` is low risk (redundant historical artifacts, recoverable from Git).
- Deleting `firebase-blueprint.json`, `firestore.rules`, or `metadata.json` could matter if Firebase/AI Studio deployment is still planned.

### Recommended action

1. **Safe-to-remove candidate set (after approval):** `patch.zlib.b64`, `part1-tree.txt`, `src-tree.txt`, `redeploy.txt`, and the five `medicare-pro-part*.zip` archives (verify bundle/patch preserved if desired).
2. **Archive before removal:** `navigation-sync-20261010.bundle`, `0001-feat-sync-AI-Studio-navigation-improvements.patch`, `firebase-blueprint.json`, `firestore.rules`, `metadata.json` — confirm whether branch `feat/ai-studio-navigation-sync-20261010` and Firebase/AI Studio deployment remain relevant.
3. **Retain:** `firebase-applet-config.json` (active frontend import).

---

## 6. Approval Checklist

Owner, please explicitly approve or reject each independent item (no action will be taken until written approval):

- [ ] **A. Legacy backend queue/Firebase stack** (5 source files + 2 tests + `navigationConsolidation` assertion update + `test:unit` script) — remove / retain.
- [ ] **B. `voice-intelligence/` legacy directory** — remove / retain.
- [ ] **C. `part1/`–`part3c/` snapshots** — remove / retain.
- [ ] **D. Duplicate `backend/schema_enterprise.sql`** — remove / retain.
- [ ] **E. Stray root artifacts** — approve removal of safe set E1; approve archive/removal of E2; confirm retain of `firebase-applet-config.json`.
- [ ] **F. Commit strategy** — separate cleanup commit(s) vs combined with Module 1 remediation.

**No files have been deleted or moved. Module 2 must not begin until Module 1 receives final acceptance.**
