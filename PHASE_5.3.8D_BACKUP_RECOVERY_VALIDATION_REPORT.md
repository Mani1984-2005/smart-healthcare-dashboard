# PHASE 5.3.8D — PostgreSQL Backup & Recovery Validation Report

**Project:** MediCare Pro  
**Backup File:** `E:\backups\medicare_pro_pre_cutover_20261216_160025.dump`  
**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Source Database:** `medicare_pro` (PostgreSQL 18.4)  
**Audit Date:** 2026-12-16

---

## 1. Executive Result: **PARTIAL PASS**

- **Archive Integrity & Readability (`PASS`):** `E:\backups\medicare_pro_pre_cutover_20261216_160025.dump` exists, matches its verified SHA-256 checksum, and passes `pg_restore --list` (`exit 0`) with all `56` tables, `5` sequences, `14` enum types, `2` trigger functions, `7` triggers, `33` indexes, `70` constraints, and `77` foreign keys present.
- **Why PARTIAL PASS (not full PASS):**
  1. `pg_restore --list` proves archive readability, **not** end-to-end recoverability — an isolated restore test has **not** yet been executed in Phase 5.3.8D (awaiting explicit approval of the Stage 3 plan below).
  2. The backup file is **unencrypted** and stored in `E:\backups\`, which currently inherits broad `Authenticated Users` / `BUILTIN\Users` ACLs from `E:\`.
  3. No automated local Windows backup schedule or offsite copy is verified on this host.

---

## 2. Backup Metadata & SHA-256

| Property | Observed Value |
| :--- | :--- |
| **Path** | `E:\backups\medicare_pro_pre_cutover_20261216_160025.dump` |
| **Exists** | `True` |
| **Size** | `158,340` bytes |
| **Last Modified (UTC)** | `2026-12-16T10:30:26.0669213Z` |
| **SHA-256** | `0cd585c8bf615516162b9cdd99aed1a186053105a208ae74475be83a1f257493` |
| **Client / Server Tools** | `pg_restore (PostgreSQL) 18.4`, `psql (PostgreSQL) 18.4` |

---

## 3. Archive Readability & Structural Findings

- **`pg_restore --list` exit code:** `0`
- **Archive header:**
  - `Archive created at 2026-12-16 16:00:25`
  - `dbname: medicare_pro`
  - `Format: CUSTOM` (`Compression: gzip`, `Dump Version: 1.16-0`)
  - `Dumped from database version: 18.4` / `Dumped by pg_dump version: 18.4`
  - `TOC Entries: 339` (`335` selected TOC entries)
- **Archive sections & object counts:**
  - `TABLE`: `56` | `TABLE DATA`: `56`
  - `SEQUENCE`: `5` | `SEQUENCE OWNED BY`: `5` | `SEQUENCE SET`: `5`
  - `TYPE`: `14` | `FUNCTION`: `2` | `TRIGGER`: `7`
  - `INDEX`: `33` | `CONSTRAINT`: `70` | `FK CONSTRAINT`: `77` | `DEFAULT`: `5`

---

## 4. Expected Object Coverage

- **All `56` `public` tables present**, including `patients`, `Doctor`, `Appointment`, `users`, `revoked_tokens`, `custom_sql_migrations`, `_prisma_migrations`, `prescriptions`, and `invoices`.
- **All `5` sequences present:** `billing_id_seq`, `doctors_id_seq`, `lab_reports_id_seq`, `patients_id_seq`, `prescriptions_id_seq`.
- **No warnings or errors** emitted by `pg_restore --list`.

---

## 5. Recovery Prerequisites & Gaps

| Area | Status / Evidence | Gap / Finding |
| :--- | :--- | :--- |
| **Backup creation procedure** | `scripts/backup-postgres.sh:25-42` (`pg_dump --format=custom --no-owner --no-privileges`, optional AES-256-CBC + `.sha256`). | Local backup was created manually pre-cutover; no `.sha256` sidecar exists in `E:\backups\`. |
| **Backup storage & ACLs** | `E:\backups\` (`DIR_OWNER=NAMANKUMAR\naman`, `PROTECTED=False`). Inherits `Authenticated Users: (I)(M)` and `BUILTIN\Users: (I)(RX)` from `E:\`. | **Gap (Medium):** Unencrypted dump is readable by local `Users` / `Authenticated Users`. `E:\backups\` should have ACL inheritance disabled or backups encrypted. |
| **Backup encryption status** | **UNENCRYPTED** (`.dump` custom-format archive, not `.dump.enc`). | **Gap (Medium):** Relies on host filesystem access controls alone. |
| **Off-machine / offsite backup** | **NOT VERIFIED / NONE EVIDENCED** on local Windows host. | **Gap (Medium):** Single-machine storage only. |
| **PostgreSQL version & extensions** | PostgreSQL `18.4` (`pg_restore` / `psql` `18.4`); no third-party extensions required in TOC. | `docs/BACKUP_AND_RECOVERY.md` references PostgreSQL 16 containers; local host is 18.4. |
| **Credential & role prerequisites** | Backup was taken **pre-cutover** (before `medicare_migrator` & `medicare_app` existed). | Restoring into a fresh DB with `--no-owner --no-privileges` requires `postgres` admin privileges, followed by re-applying `medicare_migrator` ownership and `medicare_app` least-privilege grants. Also note `docs/BACKUP_AND_RECOVERY.md:25` lists `PGUSER=medicare_app` for cron `pg_dump`, which would fail on the `18` tables where `medicare_app` has no `SELECT` privilege. |
| **Documented recovery sequence** | `docs/BACKUP_AND_RECOVERY.md:31-56` (`createdb`, `restore-postgres.sh`, integrity checks, drill checklist). | Linux shell script (`scripts/restore-postgres.sh`) targets Linux/Docker, not native PowerShell. |

---

## 6. RTO / RPO & Retention Findings

- **Defined Pilot Targets (`docs/BACKUP_AND_RECOVERY.md:5-11`):**
  - **RPO:** `<= 6 hours` (`<= 15 min` with WAL archiving)
  - **RTO:** `<= 60 minutes`
  - **Retention:** `30 days daily, 12 monthly encrypted archives`
- **Local Windows Host Enforcement:** **NOT VERIFIED / NOT CONFIGURED** (no scheduled Windows backup task or offsite replication evidenced; `E:\backups\` currently holds 2 manual point-in-time dumps).

---

## 7. Proposed Isolated Restore Test Plan (DO NOT EXECUTE WITHOUT APPROVAL)

1. **Disposable target database name:** `medicare_pro_restore_verify_20261216` (explicitly distinct from `medicare_pro`).
2. **Pre-checks & credential handling:**
   - Verify `medicare_pro_restore_verify_20261216` does not already exist.
   - Authenticate as `postgres` administrator interactively or via `PGPASSFILE` / libpq prompt (never pass passwords on CLI or store in repo).
   - Verify SHA-256 of `E:\backups\medicare_pro_pre_cutover_20261216_160025.dump` before restore.
3. **Create & restore into disposable database:**
   ```powershell
   createdb -h 127.0.0.1 -p 5432 -U postgres medicare_pro_restore_verify_20261216
   pg_restore --no-owner --no-privileges --exit-on-error -h 127.0.0.1 -p 5432 -U postgres -d medicare_pro_restore_verify_20261216 "E:\backups\medicare_pro_pre_cutover_20261216_160025.dump"
   ```
4. **Post-restore validation queries (counts & metadata only — zero PII output):**
   ```sql
   SELECT count(*) AS table_count FROM pg_tables WHERE schemaname = 'public'; -- expect 56
   SELECT count(*) AS seq_count FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'S'; -- expect 5
   SELECT 'patients' AS tbl, count(*) FROM patients
   UNION ALL SELECT 'Doctor', count(*) FROM "Doctor"
   UNION ALL SELECT 'Appointment', count(*) FROM "Appointment"
   UNION ALL SELECT 'custom_sql_migrations', count(*) FROM custom_sql_migrations;
   -- Expected: patients=15, Doctor=4, Appointment=9, custom_sql_migrations=1
   ```
5. **Cleanup:**
   - Confirm target is `medicare_pro_restore_verify_20261216` (never `medicare_pro`), then execute:
     ```powershell
     dropdb -h 127.0.0.1 -p 5432 -U postgres medicare_pro_restore_verify_20261216
     ```
6. **Untouched proof:** Re-verify `Get-FileHash` on `E:\backups\medicare_pro_pre_cutover_20261216_160025.dump` (`0cd585c8...`) and verify `medicare_pro` baseline counts (`15 / 4 / 9`) remain unchanged.

---

## 8. Commands Executed & Exit Codes

| Command | Exit Code | Notes |
| :--- | :---: | :--- |
| `Get-Item` / `Get-FileHash -Algorithm SHA256` on `E:\backups\medicare_pro_pre_cutover_20261216_160025.dump` | `0` | `158,340` bytes, SHA-256 verified |
| `pg_restore --version` & `psql --version` | `0` | Both `18.4` |
| `Get-Acl 'E:\backups'` & `icacls 'E:\backups'` | `0` | Inherited `Authenticated Users` / `Users` observed |
| `pg_restore --list E:\backups\medicare_pro_pre_cutover_20261216_160025.dump` | `0` | `335` selected TOC entries, `56` tables, `5` sequences |

---

## 9. Safety Confirmations

- Original backup `E:\backups\medicare_pro_pre_cutover_20261216_160025.dump` was **not modified, moved, or deleted**.
- `medicare_pro` was **not modified** or connected to for writes.
- **No restore or migration** was executed.
- **No credentials or `.env` files** were changed.
- **No deployments or Git commits** occurred.

**Stopping here for review and approval before executing any isolated restore test.**
