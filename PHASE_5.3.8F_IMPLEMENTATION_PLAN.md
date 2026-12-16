# PHASE 5.3.8F — Backup & Disaster Recovery Remediation: Implementation Plan

**Project:** MediCare Pro  
**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Target Database:** `medicare_pro` (PostgreSQL 18.4 on `127.0.0.1:5432`)  
**Prerequisite Audit:** [`PHASE_5.3.8E_FINAL_BACKUP_RECOVERY_READINESS_REPORT.md`](file:///E:/MediCare-Pro/smart-healthcare-dashboard/PHASE_5.3.8E_FINAL_BACKUP_RECOVERY_READINESS_REPORT.md) (`33.3%` full / `50.0%` weighted)

---

## Safety & Approval Gate

Per Phase 5.3.8F safety rules, **no production-impacting operations** will be executed without explicit approval:
- Creating `medicare_backup` in `medicare_pro` (requires `postgres` admin)
- Generating/storing the production backup encryption key and running an encrypted backup against `medicare_pro`
- Registering a Windows Task Scheduler job
- Configuring or transmitting backups to an offsite destination

---

## Stage F1 — Automated Backups (RPO <= 6 Hours)

1. **Dedicated least-privilege `medicare_backup` role (requires approval):**
   - Attributes: `LOGIN`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOBYPASSRLS`, `NOREPLICATION`, `CONNECTION LIMIT 3`.
   - Privileges: `GRANT CONNECT ON DATABASE medicare_pro TO medicare_backup;`, `GRANT USAGE ON SCHEMA public TO medicare_backup;`, `GRANT pg_read_all_data TO medicare_backup;` (PostgreSQL 14+ built-in read-only role covering all tables & sequences without write/DDL rights, and without superuser).
   - Credentials stored solely in `E:\MediCare-Secrets\.medicare_backup.env` (`AreAccessRulesProtected = True`, owner `NAMANKUMAR\naman`, restricted to `naman`, `SYSTEM`, `Administrators`), completely separate from `.env` (`medicare_app`) and `.medicare_migrator.env`.
2. **Windows-native backup script (`scripts/backup-postgres.ps1`):**
   - Loads `E:\MediCare-Secrets\.medicare_backup.env` (or `$env:BACKUP_ENV_FILE`) and `E:\MediCare-Secrets\.backup_encryption.key` in-process (never via CLI arguments or logs).
   - Runs `pg_dump --format=custom --no-owner --no-privileges` -> temporary `.dump` -> encrypts to `.dump.enc` -> generates `.dump.enc.sha256` -> runs `pg_restore --list` verification on decrypted stream / pre-encryption dump -> deletes unencrypted temp `.dump`.
   - Writes structured, secret-free logs to `E:\backups\logs\backup.log` and exits non-zero on any failure.
3. **Docker Compose alignment (`docker-compose.yml`):**
   - Update `pg-backup` service to use `PGUSER: ${BACKUP_PGUSER:-medicare_backup}` and file-backed secret `backup_pg_password` instead of `medicare_app`.
4. **Scheduled execution (requires approval):**
   - Register Windows Scheduled Task `MediCarePro-PostgresBackup-6H` running every 6 hours (supporting `RPO <= 6 hours`) under `NAMANKUMAR\naman` / `SYSTEM` with non-interactive logging.

## Stage F2 — Encryption & Key Management

1. **Encryption mechanism:** AES-256-CBC with PBKDF2 (`-pbkdf2 -iter 200000 -salt`) via `C:\Program Files\Git\usr\bin\openssl.exe` (or Node `crypto` AES-256-GCM if preferred; `openssl` AES-256-CBC matches `scripts/backup-postgres.sh` and `scripts/restore-postgres.sh` cross-platform!).
2. **Key separation & storage:**
   - Generate a 32-byte cryptographic passphrase stored in `E:\MediCare-Secrets\.backup_encryption.key` (ACL-protected, separated from `E:\backups\`).
   - Document offline key escrow (operator must record/store a copy in an offline password manager / physical vault; without the key, `.dump.enc` is unrecoverable).
3. **Verification:** Verify SHA-256 checksum, decryption round-trip, and `pg_restore --list` without exposing keys or PHI.

## Stage F3 — Retention & Offsite Replication

1. **Safe retention policy (`scripts/backup-postgres.ps1`):**
   - Retain `30` days of daily backups (`RETENTION_DAYS = 30`), **with a hard safety guard**: never delete backups if fewer than `2` verified `.dump.enc` archives would remain (prevents deleting the only valid backup).
   - Preserve existing `E:\backups\medicare_pro_pre_cutover_20261216_160025.dump` and `medicare_pro_pre_reconcile.dump` untouched.
2. **Offsite replication (requires approval & destination choice):**
   - Copy only encrypted `.dump.enc` and `.dump.enc.sha256` (never `.key` or `.env` files!) to an approved secondary/offsite destination (e.g., secondary local/external drive, LAN NAS/SMB share, or an approved private cloud bucket — no unexpected paid services).
   - Verify remote SHA-256 matches local `.dump.enc.sha256`.

## Stage F4 — Full Encrypted Disaster Recovery Drill

1. Restore a newly created encrypted `.dump.enc` (via `medicare_backup`) into a fresh disposable PostgreSQL `18.4` cluster on `127.0.0.1:5433` (`medicare_pro_dr_drill_20261216`).
2. Re-apply `medicare_migrator` ownership and `medicare_app` least-privilege grants inside the disposable cluster.
3. Validate all `56` tables, `5` sequences, `492` constraints (`0` unvalidated), and baseline row counts (`patients=15`, `Doctor=4`, `Appointment=9`).
4. Verify backend application connectivity (`medicare_app`) against the restored disposable database in test/read-only mode.
5. Measure actual elapsed restoration time against `RTO <= 60 minutes` and verify `RPO <= 6 hours`.
6. Clean up disposable cluster cleanly.

## Stage F5 — Final Audit & Report

- Produce `PHASE_5.3.8F_FINAL_DR_REMEDIATION_REPORT.md` with all implemented controls, measured RTO/RPO, test evidence, PASS/PARTIAL PASS/FAIL verdicts, updated `docs/BACKUP_AND_RECOVERY.md`, and overall Phase 5.3.8 completion percentage.

---

## Decisions / Approvals Needed Before Execution

1. **Approve Stage F1/F2 production setup:** Authorize creating `medicare_backup` in `medicare_pro`, generating `E:\MediCare-Secrets\.backup_encryption.key`, and running the first encrypted backup.
2. **Approve Windows Task Scheduler registration:** Authorize registering the 6-hour scheduled backup task.
3. **Specify/approve offsite destination:** Confirm where encrypted `.dump.enc` + `.sha256` copies should be replicated (e.g., a secondary drive/folder, NAS path, or defer offsite to a later infrastructure milestone).
