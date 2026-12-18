# PHASE 5.3.8F3 — First Live Encrypted Backup & Isolated Restore Report

**Project:** MediCare Pro  
**Source Database:** `medicare_pro` (PostgreSQL 18.4 on `127.0.0.1:5432`)  
**Backup Role:** `medicare_backup` (`pg_read_all_data`)  
**Date:** 2026-12-17  
**Final Result:** **PASS**

---

## 1. Stage 1 — Pre-Backup Checks (`PASS`)

- **PostgreSQL service:** `postgresql-x64-18` = `Running` (`127.0.0.1:5432`).
- **Storage:** Drive `E:\` free space = `54.81` GB.
- **Secret files:** `E:\MediCare-Secrets\.medicare_backup.env` and `E:\MediCare-Secrets\.backup_encryption.key` both `EXISTS=True`.
- **Source baseline (`medicare_backup` connection to `medicare_pro`):**
  - `patients`: `15`, `"Doctor"`: `4`, `"Appointment"`: `9`, `users`: `1`, `custom_sql_migrations`: `1`, `_prisma_migrations`: `4`.

---

## 2. Stage 2 — First Live AES-256-GCM Backup (`PASS`)

Executed `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\backup-postgres.ps1`:
- **Exit code:** `0` (`LIVE_BACKUP_EXIT=0`)
- **Archive:** `E:\backups\medicare-pro-medicare_pro-20261217T182006Z.dump.enc`
- **Timestamp (UTC):** `2026-12-17T18:20:07.2170295Z`
- **Encrypted size:** `162,396` bytes (`162,235` bytes decrypted custom-format dump)
- **Format & AEAD:** `HEADER_MAGIC=MCPG1`, `HEADER_VERSION=1` (AES-256-GCM, PBKDF2-SHA256 `210,000` iterations, unique 12-byte nonce, 16-byte auth tag, authenticated AAD metadata)
- **SHA-256 checksum:** `c4579fd51e7cbc6c1c40bf5c81a08e56282f96c7bc2a11a907373fe5291ca0cc` (`SHA256_MATCH=True` against `.sha256` sidecar)
- **ACL & cleanup:** `ENC_ACL_UNAUTH=0`, `TMP_FILES_IN_BACKUPS=0`
- **Logs (`E:\backups\logs\backup.log`):** Secret-free structured log lines verified.

---

## 3. Stage 3 — Isolated Restore & Integrity Validation (`PASS`)

Restored `E:\backups\medicare-pro-medicare_pro-20261217T182006Z.dump.enc` into an isolated disposable PostgreSQL `18.4` cluster (`E:\pg_f3_restore_verify`, `127.0.0.1:5433`, database `medicare_pro_f3_restore_verify`):
- **GCM decryption (`scripts/backup-crypto.mjs decrypt`):** `DECRYPT_EXIT=0` (`162,235` bytes)
- **`pg_restore --list`:** `PG_RESTORE_LIST_EXIT=0`
- **`pg_restore --no-owner --no-privileges --exit-on-error`:** `PG_RESTORE_EXIT=0`
- **Measured total decrypt + cluster init + restore time:** **`3.63` seconds** (well within `RTO <= 60 minutes`)
- **Database integrity checks (`VALIDATION_EXIT=0`):**
  - `TABLE_COUNT=56`, `SEQUENCE_COUNT=5`, `INDEX_COUNT=103`
  - `PK_COUNT=56`, `FK_COUNT=77`, `TOTAL_CONSTRAINTS=492`, `UNVALIDATED_CONSTRAINTS=0`
  - `ORPHAN_APPT_DOCTOR=0`

### Source vs. Restored Record-Count Comparison (Aggregate Counts Only)

| Table | Source (`medicare_pro`) | Restored (`medicare_pro_f3_restore_verify`) | Match |
| :--- | :---: | :---: | :---: |
| `patients` | `15` | `15` | **PASS** |
| `"Doctor"` | `4` | `4` | **PASS** |
| `"Appointment"` | `9` | `9` | **PASS** |
| `users` | `1` | `1` | **PASS** |
| `custom_sql_migrations` | `1` | `1` | **PASS** |
| `_prisma_migrations` | `4` | `4` | **PASS** |

---

## 4. Temporary-File Cleanup & Safety Confirmations

- Disposable cluster `E:\pg_f3_restore_verify` stopped and removed (`DISP_CLEAN=True`, `PORT_5433_FREE=True`).
- Temporary decrypted dump and work directory removed (`WORK_CLEAN=True`, `TMP_IN_BACKUPS=0`).
- Zero warnings or failures observed.
- `medicare_pro`, `medicare_app`, existing pre-cutover/pre-reconcile dumps, Windows Task Scheduler, retention deletion, and offsite replication were **not** modified.

**Stopping here for review before proceeding to Phase F4.**
