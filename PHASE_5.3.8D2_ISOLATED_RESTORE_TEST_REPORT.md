# PHASE 5.3.8D.2 — Isolated PostgreSQL Backup Restore Test Report

**Project:** MediCare Pro  
**Original Backup:** `E:\backups\medicare_pro_pre_cutover_20261216_160025.dump`  
**Target Disposable Database:** `medicare_pro_restore_verify_20261216`  
**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Date:** 2026-12-16  
**Final Result:** **PASS**

---

## 1. Isolation Preflight Evidence

- **Existing PostgreSQL service:** `postgresql-x64-18` (`Running`), data directory `C:\Program Files\PostgreSQL\18\data`, listening on `127.0.0.1:5432`.
- **Disposable cluster path:** `E:\pg_restore_verify_20261216` (confirmed `DISP_DIR_EXISTS=False` prior to initialization, outside the repository and outside `C:\Program Files\PostgreSQL\18\data`).
- **Disposable port:** `5433` (confirmed `PORT_5433_OCCUPIED=False` prior to start).
- **Network binding:** `listen_addresses = '127.0.0.1'`, `port = 5433` (localhost-only, zero remote access).
- **PostgreSQL tools & server version:** `PostgreSQL 18.4 on x86_64-windows` (`pg_restore (PostgreSQL) 18.4`, `psql (PostgreSQL) 18.4`).

---

## 2. Original Backup Integrity (Before & After)

| Check | Before Restore | After Restore & Cleanup |
| :--- | :--- | :--- |
| **File Exists** | `True` | `True` |
| **Size (bytes)** | `158,340` | `158,340` |
| **SHA-256** | `0cd585c8bf615516162b9cdd99aed1a186053105a208ae74475be83a1f257493` | `0cd585c8bf615516162b9cdd99aed1a186053105a208ae74475be83a1f257493` |
| **`pg_restore --list`** | Exit `0` | N/A |

---

## 3. Restore Execution

- **Command structure (credentials passed via temporary `--pwfile` / in-process `PGPASSWORD`, never CLI args):**
  ```powershell
  pg_restore --no-owner --no-privileges --exit-on-error `
    -h 127.0.0.1 -p 5433 -U restore_admin `
    -d medicare_pro_restore_verify_20261216 `
    "E:\backups\medicare_pro_pre_cutover_20261216_160025.dump"
  ```
- **Restore exit code:** `0` (`PG_RESTORE_EXIT=0`)
- **Warnings / errors:** None (`CLEAN_NO_WARNINGS_OR_ERRORS`). No application migrations were executed after restore.

---

## 4. Restored Object & Integrity Validation (`VALIDATION_PSQL_EXIT=0`)

| Validation Check | Restored Value | Status |
| :--- | :--- | :---: |
| **Schemas** | `public` | **PASS** |
| **Tables (`public`)** | `56` (all `9` key tables verified present) | **PASS** |
| **Sequences / Owned** | `5` / `5` | **PASS** |
| **Indexes (`public`)** | `103` | **PASS** |
| **Primary Keys / Foreign Keys** | `56` / `77` | **PASS** |
| **Total Constraints / Unvalidated** | `492` / `0` | **PASS** |
| **Functions / Triggers / Enums** | `2` / `7` / `14` | **PASS** |
| **Encoding / Extensions** | `UTF8` / `plpgsql:1.0` | **PASS** |
| **Orphaned `"Appointment"."doctorId"`** | `0` | **PASS** |

### Baseline vs. Restored Row Counts (Aggregate Counts Only)

| Table | Live Baseline | Restored (`medicare_pro_restore_verify_20261216`) | Match |
| :--- | :---: | :---: | :---: |
| `patients` | `15` | `15` | **PASS** |
| `"Doctor"` | `4` | `4` | **PASS** |
| `"Appointment"` | `9` | `9` | **PASS** |
| `users` | — | `1` | Verified |
| `custom_sql_migrations` | — | `1` | Verified |
| `_prisma_migrations` | — | `4` | Verified |
| `revoked_tokens` | — | `0` | Verified |
| `prescriptions` | — | `0` | Verified |
| `invoices` | — | `0` | Verified |

---

## 5. Compatibility Notes

- Because the restore used `--no-owner --no-privileges` into a fresh disposable cluster, objects in `medicare_pro_restore_verify_20261216` were owned by `restore_admin` rather than `medicare_migrator`. In a full disaster-recovery rebuild, `medicare_migrator` and `medicare_app` roles and their least-privilege ownership/grants must be applied after `pg_restore` (as noted in Phase 5.3.8D).

---

## 6. Cleanup Evidence

- `pg_ctl -D E:\pg_restore_verify_20261216 -m fast stop`: exit `0` (`PG_CTL_STOP_EXIT=0`).
- `PORT_5433_OCCUPIED_AFTER = False`.
- `DISP_DIR_EXISTS_AFTER = False` (`E:\pg_restore_verify_20261216` and temporary credential/SQL files removed).

---

## 7. Explicit Safety Confirmations

- Existing `medicare_pro` database on `127.0.0.1:5432` was **never** targeted, connected to for restore, or modified.
- Existing PostgreSQL roles, privileges, passwords, and `.env` files were **not** modified.
- Original backup `E:\backups\medicare_pro_pre_cutover_20261216_160025.dump` was **not** modified (`158,340` bytes, SHA-256 unchanged).
- **No** application migrations, Docker/Kubernetes deployments, or Git commits occurred.

**Stopping here for Rose's review before Phase 5.3.8E.**
