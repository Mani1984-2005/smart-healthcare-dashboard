# PHASE 5.3.8A — PostgreSQL Final Security Audit: Connection & Credential Inventory

**Project:** MediCare Pro  
**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Database:** `medicare_pro` (PostgreSQL 18 on `127.0.0.1:5432`)  
**Audit Date:** 2026-12-16  
**Mode:** STRICTLY READ-ONLY

---

## Executive Summary & Category Verdicts

| Audit Category | Verdict | Summary |
| :--- | :--- | :--- |
| **1. Connection Consumer Discovery** | **PASS** | All active runtime PostgreSQL connections route through `backend/src/config/db.js` (`pg.Pool` or test/dev PGlite fallback). No uninventoried runtime pools exist. |
| **2. Credential Reference Audit** | **PASS** | Local `.env` uses `PGUSER=medicare_app`; `medicare_migrator` credentials reside exclusively in `E:\MediCare-Secrets\.medicare_migrator.env` (outside repo, ACL-restricted) with zero repo occurrences. |
| **3. Repository Exposure Audit** | **NEEDS VERIFICATION** | `.env`, `.env.*`, and `database-backups/*.dump` are excluded by `.gitignore` and absent from Git history. However, 70 files in `backend/.pgdata/` (embedded PGlite data dir) are tracked in Git and currently modified in the working tree. |
| **4. Migration Execution Isolation** | **PASS (Local) / NEEDS VERIFICATION (Container/K8s)** | `backend/src/server.js` never invokes `runMigrations()`; runtime processes using `medicare_app` fail closed (`42501`) on DDL and `custom_sql_migrations`. However, `docker-compose.yml` (`migrate` profile) and `deploy/k8s/40-migrate-job.yaml` default to `medicare_app` / `medicare-pro-secrets` rather than a dedicated migrator secret. |

---

## 1. Connection Consumer Inventory

### Active Backend & Test Consumers

| Consumer | File & Line | Mechanism | Credential Source (Variables Only) | Role Used | Classification |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Primary PostgreSQL Pool (via URL) | `backend/src/config/db.js:95` | `new pg.Pool({ connectionString })` | `DATABASE_URL` (overridden by `TEST_DATABASE_URL` in test helper) | Determined by URL (none set in `.env`) | Runtime / Migration |
| Primary PostgreSQL Pool (via `PG*`) | `backend/src/config/db.js:123` | `new pg.Pool({ host, port, user, password, database })` | `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` (from root `.env` via `env.js:21`) | `medicare_app` (runtime `.env`); `medicare_migrator` when injected externally | Runtime / Migration |
| Embedded PGlite Fallback | `backend/src/config/db.js:323` | `new PGlite(dataDir)` wrapped as pool | `PGLITE_DATA_DIR` / `DB_MODE=pglite` (no external credentials; prohibited in prod at `db.js:299`) | N/A (in-process WASM) | Development / Testing |
| Disposable PG Integration Test Pool | `backend/tests/appointments.test.js:654` | `new pg.Pool({ connectionString: testDbUrl })` | `TEST_DATABASE_URL` (guarded against `medicare_pro`) | Determined by `TEST_DATABASE_URL` | Testing |
| Legacy Queue Service (Orphaned ORM ref) | `backend/services/queueService.js:29-39` | Dynamic `import('../db.js')` (Prisma-style client) | `DATABASE_URL` (note: `backend/db.js` does not exist on disk; returns `503 DATABASE_UNAVAILABLE` unless `explicitPrisma` is injected) | N/A | Legacy / Testing |

### Non-PostgreSQL / Archived Directory Consumers (For Completeness)
- **MVI Session & Rate-Limit Store (SQLite, not PostgreSQL):**
  - `medicare-voice-intelligence/mvi/state_store.py:43` (`sqlite3.connect(...)`)
  - `medicare-voice-intelligence/mvi/api.py:174` (SQLite eviction helper)
  - `medicare-voice-intelligence/tests/test_state_persistence.py:60,162` (test SQLite inspection)
- **Archived Snapshot Directories (`part1/`, `part2/`, `part3a/` — not active runtime):**
  - `part1/medicare-pro/backend/src/config/db.js:7` (`new Pool(...)`)
  - `part2/medicare-pro/backend/src/config/db.js:7` (`new Pool(...)`)
  - `part3a/output/backend/src/config/db.js:7` (`new Pool(...)`)

---

## 2. Credential Reference Audit

*(No password values or full connection strings are included.)*

### 2.1 Active Local Environment (`.env`)
- Loaded deterministically once by `backend/src/config/env.js:17-25` from `REPO_ROOT/.env`.
- Database variables present in `.env`:
  - `PGHOST` (`.env:17`, `127.0.0.1`)
  - `PGPORT` (`.env:18`)
  - `PGDATABASE` (`.env:19`, `medicare_pro`)
  - `PGUSER` (`.env:20`, `medicare_app`)
  - `PGPASSWORD` (`.env:21`, `<REDACTED>`)
- `DATABASE_URL` and `medicare_migrator` are **not** present in `.env`.

### 2.2 Protected Migrator Secret (External to Repository)
- Location: `E:\MediCare-Secrets\.medicare_migrator.env`
- Contains `PGHOST`, `PGPORT`, `PGDATABASE=medicare_pro`, `PGUSER=medicare_migrator`, `PGPASSWORD=<REDACTED>`.
- Protected with NTFS inheritance disabled (`AreAccessRulesProtected = True`), owner `NAMANKUMAR\naman`, explicit `FullControl` restricted to `NAMANKUMAR\naman`, `NT AUTHORITY\SYSTEM`, and `BUILTIN\Administrators`.
- **Zero references** to `medicare_migrator` or `MediCare-Secrets` exist anywhere in `E:\MediCare-Pro\smart-healthcare-dashboard`.

### 2.3 Repository Credential & Fallback References
- **Environment defaults (`backend/src/config/env.js:116-122`):**
  - `connectionString`: `DATABASE_URL` (optional, `null` if unset)
  - `host`: `required('PGHOST', 'localhost')`
  - `port`: `parsePort(process.env.PGPORT, 5432, 'PGPORT')`
  - `user`: `required('PGUSER', 'postgres')`
  - `password`: `required('PGPASSWORD', 'postgres')`
  - `database`: `required('PGDATABASE', 'medicare_pro')`
  - *Mitigation:* `validateProductionConfig()` (`env.js:198-200`) rejects production startup if `DATABASE_URL` is unset and `PGPASSWORD` is missing or `'postgres'`. Additionally, `db.js:111-115` throws if external PostgreSQL is explicitly configured without `PGPASSWORD`.
- **Archived snapshot defaults:** `part1/medicare-pro/backend/src/config/env.js:18-22`, `part2/medicare-pro/backend/src/config/env.js:18-22`, `part3a/output/backend/src/config/env.js:18-22` retain legacy `postgres`/`postgres` fallbacks.
- **Deployment templates & CI:**
  - `docker-compose.yml:17-19,41-45,100-104,114-118`: `PGUSER: ${PGUSER:-medicare_app}`, `PGPASSWORD: ${PGPASSWORD:?PGPASSWORD is required}`, `PGDATABASE: ${PGDATABASE:-medicare_pro}`.
  - `.github/workflows/ci-cd.yml:53,73-76,83-86`: Ephemeral CI Postgres container using `medicare_app` and CI-only test password on `medicare_pro_test`.
  - `deploy/k8s/00-namespace-config.yaml:14,16,38-39` and `deploy/k8s/10-postgres.yaml:25-29`: `PGUSER: "medicare_app"`, `PGPASSWORD` placeholder in K8s `Secret` template.
  - `scripts/backup-postgres.sh:9,19` and `scripts/restore-postgres.sh:49-53`: Rely on standard libpq env vars (`PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`).
- **Test guards & synthetic fixtures:**
  - `backend/tests/helpers/testEnv.js:31-69` and `backend/src/config/db.js:47-70`: Block `medicare_pro` in `NODE_ENV=test` across `TEST_DATABASE_URL`, `DATABASE_URL`, and `PGDATABASE`.
  - `backend/tests/configIntegrity.test.js`, `enterpriseSecurity.test.js`, `errorHandler.test.js`, `prescriptionUploads.dbFailure.test.js`, `prescriptionUploads.unit.test.js`, `securityAndIntegration.test.js`: Use synthetic test-only placeholder passwords (`PGDATABASE=medicare_pro_unreachable_test` or `medicare_pro_test`).

### 2.4 Verification Checks
- Application runtime uses `medicare_app`: **PASS** (`.env:20`, verified `SELECT current_user` = `medicare_app`).
- Migration execution uses protected migrator secret: **PASS** (stored in `E:\MediCare-Secrets\.medicare_migrator.env`; not auto-loaded by Express).
- No migrator credentials embedded in repository files: **PASS** (0 matches for `medicare_migrator` or `MediCare-Secrets` in repo).
- No unexpected secret copies exist: **PASS** (`E:\backups\.medicare_migrator.env` removed; only `.env` and `.env.example` files exist in repo).

---

## 3. Repository Exposure Audit

- **`.gitignore` (lines 26-39):** Properly excludes `.env`, `.env.*` (except `!.env.example`), `**/.env`, `**/.env.*` (except `!**/.env.example`), `backend/private-prescription-uploads/`, `private-prescription-uploads/`, `uploads/`, and `database-backups/*.dump`.
- **Git tracked secret scan (`git ls-files`):** Only `.env.example`, `medicare-voice-intelligence/.env.example`, and `voice-intelligence/.env.example` are tracked. Zero `.env`, `.dump`, `*migrator*`, or `*secret*` files are tracked.
- **Git history scan (`git log --all --stat --oneline -- '**/.env' '.env' '*.dump' '*migrator*' '*secret*'`):** Empty (zero commits touching `.env`, `.dump`, or migrator/secret files).
- **Finding — Embedded PGlite Directory Tracked (`backend/.pgdata/`):**
  - `70` files under `backend/.pgdata/` are tracked in Git and `backend/.pgdata` is **not** listed in `.gitignore`.
  - `git status --short` currently shows 23 modified files under `backend/.pgdata/`. While this is embedded local PGlite test/dev data (not live `medicare_pro`), tracking binary database files risks noisy diffs and accidental local data commits.

---

## 4. Migration Execution Audit

### 4.1 Migration Entry Points
1. **CLI:** `npm --prefix backend run migrate` -> `node src/db/migrate.js` (`backend/package.json:13`, `backend/src/db/migrate.js:124-136`).
2. **Programmatic export:** `runMigrations(dbPool, schemaDir)` (`backend/src/db/migrate.js:49`), invoked by tests (`backend/tests/appointments.test.js:656`, `backend/tests/migrationAndTenantSafety.test.js:192`).
3. **Container / Kubernetes jobs:**
   - `docker-compose.yml:90-106` (`migrate` profile, `command: ["node", "src/db/migrate.js"]`)
   - `deploy/k8s/40-migrate-job.yaml:18` (`command: ["node", "src/db/migrate.js"]`)

### 4.2 Startup Separation & Privilege Isolation
- **Application startup (`backend/src/server.js:156-181`):** Calls `validateProductionConfig()` and `checkDbConnection()` (`SELECT 1`). It **never** imports or invokes `runMigrations()` or `migrate.js`.
- **Runtime fail-closed enforcement:** Because `.env` sets `PGUSER=medicare_app`, even an accidental invocation of `npm --prefix backend run migrate` without overriding `PGUSER`/`PGPASSWORD` from `E:\MediCare-Secrets\.medicare_migrator.env` connects as `medicare_app` and is rejected by PostgreSQL with `42501` (`permission denied for table custom_sql_migrations` / DDL denied).
- **Embedded PGlite dev/test auto-migration:** `backend/src/config/db.js:275-287,325` calls `applyMigrationsToPglite()` only when falling back to in-process PGlite (prohibited in production by `db.js:299` and `env.js:180-182`).

---

## 5. Security Gaps & Recommendations (Read-Only Observations)

1. **Container & Kubernetes Migration Jobs Default to `medicare_app` (Medium — Deployment Config):**
   - `docker-compose.yml:102` defaults `migrate` service `PGUSER` to `${PGUSER:-medicare_app}`, and `deploy/k8s/40-migrate-job.yaml:21` mounts `medicare-pro-secrets` (which defines `PGUSER: "medicare_app"` in `deploy/k8s/00-namespace-config.yaml:38`).
   - **Impact:** Automated container/K8s migrations will fail with `42501` against a least-privilege PostgreSQL instance unless `medicare_migrator` credentials are supplied separately to the migration job.
2. **Default `postgres`/`postgres` Fallbacks in `env.js` (Low — Mitigated in Prod):**
   - `backend/src/config/env.js:119-120` defaults `PGUSER` and `PGPASSWORD` to `'postgres'` when unset. Mitigated in production by `validateProductionConfig()` (`env.js:198-200`) and `db.js:111-115`, but `PGUSER` should ideally not default to `'postgres'`.
3. **Tracked `backend/.pgdata/` Directory (Low — Hygiene):**
   - `70` binary/catalog files in `backend/.pgdata/` are tracked in Git and missing from `.gitignore`.

---

**Audit Complete.** No files (other than this report), database objects, roles, passwords, `.env` files, or Git history were modified. Awaiting approval before Phase 5.3.8B.
