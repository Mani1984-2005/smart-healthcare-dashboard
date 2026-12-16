# PHASE 5.3.8D.1 — Backup Security & Recovery Readiness Remediation Report

**Project:** MediCare Pro  
**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Original Backup:** `E:\backups\medicare_pro_pre_cutover_20261216_160025.dump`  
**Date:** 2026-12-16  
**Verdict:** **PASS** (local ACL & documentation remediations complete; encryption/offsite/scheduled backup & `medicare_backup` role provisioning remain documented prerequisites)

---

## 1. Before-and-After ACL Evidence (`E:\backups\`)

### Before Remediation
`E:\backups\`, `medicare_pro_pre_cutover_20261216_160025.dump`, and `medicare_pro_pre_reconcile.dump` all inherited broad permissions from `E:\`:
- `BUILTIN\Administrators:(I)(F)`
- `NT AUTHORITY\SYSTEM:(I)(F)`
- `NT AUTHORITY\Authenticated Users:(I)(M)`
- `BUILTIN\Users:(I)(RX)`

### After Remediation
Inheritance disabled (`AreAccessRulesProtected = True` on both `E:\backups` and `E:\backups\medicare_pro_pre_cutover_20261216_160025.dump`); broad `Authenticated Users` and `BUILTIN\Users` ACEs removed:
- `E:\backups`: `BUILTIN\Administrators:(OI)(CI)(F)`, `NT AUTHORITY\SYSTEM:(OI)(CI)(F)`, `NAMANKUMAR\naman:(OI)(CI)(F)`
- `E:\backups\medicare_pro_pre_cutover_20261216_160025.dump`: `BUILTIN\Administrators:(F)`, `NT AUTHORITY\SYSTEM:(F)`, `NAMANKUMAR\naman:(F)`
- `E:\backups\medicare_pro_pre_reconcile.dump`: `BUILTIN\Administrators:(F)`, `NT AUTHORITY\SYSTEM:(F)`, `NAMANKUMAR\naman:(F)`

---

## 2. Exact Files & Directories Changed

| Target | Change |
| :--- | :--- |
| `E:\backups` | NTFS ACL inheritance disabled (`/inheritance:r`); restricted to `NAMANKUMAR\naman`, `NT AUTHORITY\SYSTEM`, `BUILTIN\Administrators`. |
| `E:\backups\medicare_pro_pre_cutover_20261216_160025.dump` | NTFS ACLs restricted (metadata only; file bytes untouched). |
| `E:\backups\medicare_pro_pre_reconcile.dump` | NTFS ACLs restricted (metadata only; file bytes untouched). |
| [`docs/BACKUP_AND_RECOVERY.md`](file:///E:/MediCare-Pro/smart-healthcare-dashboard/docs/BACKUP_AND_RECOVERY.md#L3-L28) | Marked current automated backup procedure as **UNVERIFIED** while `medicare_app` is replaced; replaced `PGUSER=medicare_app` with proposed `PGUSER=medicare_backup` (`PGPASSFILE`), explicitly noting `medicare_backup` does not exist yet. |

---

## 3. Encryption Readiness & Remaining Requirements

- **Available local tools:**
  - `C:\Program Files\Git\usr\bin\openssl.exe` (`GIT_OPENSSL_EXISTS=True`) — compatible with `scripts/backup-postgres.sh:34` (`openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt`).
  - `node` (`crypto`) and Windows `C:\WINDOWS\system32\cipher.exe` (EFS).
  - BitLocker status on `E:` returned `UNAVAILABLE_OR_REQUIRES_ADMIN`.
- **Key storage & recovery:** Any backup passphrase must be stored outside the repository in an ACL-restricted location (e.g. `E:\MediCare-Secrets\`) with offline escrow; if lost, AES-256-CBC `.dump.enc` archives cannot be decrypted.
- **Encrypted copy capability:** A new encrypted copy can be produced from `medicare_pro_pre_cutover_20261216_160025.dump` without modifying the original file, once approved.

---

## 4. Scheduling & Offsite Findings

- **Windows Task Scheduler:** `5` tasks matched `backup` (`\Microsoft\Windows\Application Experience\MareBackup`, `\Microsoft\Windows\AppListBackup\Backup`, `BackupNonMaintenance`, `\Microsoft\Windows\CloudRestore\Backup`, `\Microsoft\Windows\Registry\RegIdleBackup`). **Zero** MediCare Pro or PostgreSQL scheduled backup tasks exist.
- **Existing scripts & destinations:** `scripts/backup-postgres.sh` and `scripts/restore-postgres.sh` are Linux/POSIX shell scripts targeting `/backups` (`RETENTION_DAYS=30`). On Windows, backups currently reside only in `E:\backups\`.
- **Offsite backup configuration:** **None configured / verified** on this host.

---

## 5. Backup Credential Documentation Changes

Updated [`docs/BACKUP_AND_RECOVERY.md`](file:///E:/MediCare-Pro/smart-healthcare-dashboard/docs/BACKUP_AND_RECOVERY.md#L3-L28):
- Explicitly warns against using `medicare_app` (lacks `SELECT` on `18` tables) or `medicare_migrator` (DDL/schema owner) for backups.
- Documents the proposed dedicated least-privilege role `medicare_backup` (`LOGIN`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOBYPASSRLS`, `NOREPLICATION`, `pg_read_all_data` or explicit `SELECT` on all tables/sequences) using `PGPASSFILE` (never inline passwords).
- Clearly marks `medicare_backup` as **proposed / not yet provisioned**.

---

## 6. Validation Results

- **Original backup byte-for-byte integrity:**
  - `ORIG_LENGTH = 158340` bytes
  - `ORIG_SHA256 = 0cd585c8bf615516162b9cdd99aed1a186053105a208ae74475be83a1f257493` (exact match with Phase 5.3.5 / 5.3.8D).
- **ACL verification:** `DIR_PROTECTED=True`, `ORIG_PROTECTED=True`; zero `Users` or `Authenticated Users` ACEs remain.

---

## 7. Outstanding Approvals & Blockers

1. **Isolated restore test approval:** Pending Rose's authorization to run the Phase 5.3.8D Stage 3 isolated restore test (`medicare_pro_restore_verify_20261216`).
2. **Backup role & encryption/offsite rollout:** Provisioning `medicare_backup` in PostgreSQL, creating an encrypted backup copy + key escrow, and configuring scheduled/offsite backups require separate authorization.

---

## 8. Safety Confirmations

- Original backup `E:\backups\medicare_pro_pre_cutover_20261216_160025.dump` was **preserved byte-for-byte** (verified via SHA-256).
- `medicare_pro` was **not modified**.
- **No** PostgreSQL roles, privileges, passwords, `.env` files, migrations, restore tests, deployments, or Git commits were executed.

**Stopping here for Rose's review before any isolated restore test.**
