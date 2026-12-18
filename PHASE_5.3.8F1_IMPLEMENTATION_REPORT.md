# PHASE 5.3.8F1 — Infrastructure Inspection and Automated Backups Report

**Project:** MediCare Pro  
**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Starting Checkpoint:** `08c54794c84c8ba9194d38fd78e0c164dfc423fe` (`feat/medicare-voice-intelligence-integration`)  
**Date:** 2026-12-17  
**Verdict:** **PASS (Automation & Role Template Implemented and Verified on Disposable PG 18.4; Live `medicare_pro` Role Provisioning & Task Scheduler Registration Pending Interactive `postgres` Admin Auth)**

---

## 1. Infrastructure & Git Inspection Findings

- **PostgreSQL `medicare_pro` roles:** `medicare_app`, `medicare_migrator`, `postgres` (`medicare_backup` not yet created; `psql -w -U postgres` fails closed with `fe_sendauth: no password supplied` as superuser credentials are not stored in repo or `.env`).
- **Git index & working tree:** `HEAD = 08c54794c84c8ba9194d38fd78e0c164dfc423fe`; all `70` staged `D` entries for `backend/.pgdata/*` and all unrelated working-tree modifications/untracked files were preserved intact.

---

## 2. Changes Implemented & Files Modified

| File | Change |
| :--- | :--- |
| [`scripts/backup-postgres.ps1`](file:///E:/MediCare-Pro/smart-healthcare-dashboard/scripts/backup-postgres.ps1) *(New)* | Windows-native automated backup script: reads `E:\MediCare-Secrets\.medicare_backup.env` and `.backup_encryption.key` in-process, refuses `medicare_app`, runs `pg_dump --format=custom --no-owner --no-privileges`, verifies `pg_restore --list`, encrypts via `openssl.exe` (`aes-256-cbc -pbkdf2 -iter 200000 -salt`), verifies decryption + `pg_restore --list` round-trip, writes `.sha256` sidecar, prunes `> 30` days while preserving at least `2` encrypted archives, and logs secret-free events to `E:\backups\logs\backup.log`. |
| [`scripts/provision-backup-role.sql`](file:///E:/MediCare-Pro/smart-healthcare-dashboard/scripts/provision-backup-role.sql) *(New)* | Idempotent `psql` provisioning script for `medicare_backup` (`LOGIN`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOBYPASSRLS`, `NOREPLICATION`, `CONNECTION LIMIT 3`, `pg_read_all_data`) using `-v backup_password=...` (zero hardcoded credentials). |
| [`scripts/backup-postgres.sh`](file:///E:/MediCare-Pro/smart-healthcare-dashboard/scripts/backup-postgres.sh) | Added `PGPASSWORD_FILE` support, fail-closed rejection of `PGUSER=medicare_app`, and minimum-2-backups guard on retention pruning. |
| [`docker-compose.yml`](file:///E:/MediCare-Pro/smart-healthcare-dashboard/docker-compose.yml#L116-L144) | Updated `pg-backup` service to use `PGUSER: ${BACKUP_PGUSER:-medicare_backup}` and `PGPASSWORD_FILE: /run/secrets/backup_pg_password` via top-level `secrets.backup_pg_password`, decoupling it from runtime `medicare_app`. |

---

## 3. Validation Results

### 3.1 Docker Compose Backup Profile (`PASS`)
- `docker compose --profile backup --env-file <tmp> -f docker-compose.yml config -q`: exit `0` (`DC_BACKUP_CONFIG_EXIT=0`).
- `DC_BACKUP_USER_IS_MEDICARE_BACKUP=True`, `DC_BACKUP_HAS_PGPASSWORD_FILE=True`, `DC_BACKUP_LEAKS_SECRET=False`.

### 3.2 Disposable PostgreSQL 18.4 End-to-End Validation (`PASS`)
Executed against isolated `127.0.0.1:5433` (`E:\pg_f1_verify_20261217`, seeded from `E:\backups\medicare_pro_pre_cutover_20261216_160025.dump`):
- **Role provisioning (`scripts/provision-backup-role.sql`):** `PROVISION_ROLE_SQL_EXIT=0`; `medicare_backup` read `custom_sql_migrations` (`BACKUP_ROLE_SELECT_MIGRATIONS=1`) and was denied DDL (`BACKUP_ROLE_DDL_BLOCKED=True`).
- **Fail-closed checks (`scripts/backup-postgres.ps1`):** `FAIL_CLOSED_APP_ROLE=True`, `FAIL_CLOSED_MISSING_KEY=True`.
- **Encrypted backup execution:** `BACKUP_PS1_EXIT=0` (`2s` duration, `160,064` bytes `.dump.enc`, `ENC_FILE_COUNT=1`, `TMP_LEFTOVER_COUNT=0`).
- **Log security:** `LOG_CONTAINS_ROLE_PW=False`, `LOG_CONTAINS_ENC_KEY=False`.
- **Recovery compatibility:** `OPENSSL_DECRYPT_EXIT=0`, `RECOVERED_RESTORE_EXIT=0` into `medicare_pro_f1_restored`.
- **Cleanup & state preservation:** `DISP_DIR_CLEAN=True`, `WORK_DIR_CLEAN=True`, `ORIG_BACKUP_SHA256=0cd585c8bf615516162b9cdd99aed1a186053105a208ae74475be83a1f257493`, `STAGED_D_COUNT=70`.

---

## 4. Remaining Risks & Next Recommended Phase

1. **Live `medicare_backup` provisioning:** Needs interactive `postgres` superuser execution of `scripts/provision-backup-role.sql` against `medicare_pro` and saving credentials to `E:\MediCare-Secrets\.medicare_backup.env` (ACL-protected).
2. **Encryption key & live scheduled task:** Pending Phase 5.3.8F2/F3 authorization (`E:\MediCare-Secrets\.backup_encryption.key`, `MediCarePro-PostgresBackup-6H` 6-hour scheduled task, and offsite replication target).

**Next Recommended Phase:** Provision `medicare_backup` on `medicare_pro` with `postgres` admin credentials, then proceed to **Phase 5.3.8F2 (Encryption Key Provisioning & First Live Encrypted Backup)** and **F3 (Retention & Offsite)**.

Stopping here after F1 for review.
