# PHASE 5.3.8F2 — Post-Provisioning Verification Report

**Project:** MediCare Pro  
**Database:** `medicare_pro` (PostgreSQL 18.4 on `127.0.0.1:5432`)  
**Secret Directory:** `E:\MediCare-Secrets`  
**Date:** 2026-12-17  
**Mode:** STRICTLY READ-ONLY (No backups executed, no credentials or roles modified)

---

## 1. Verification Summary (`9 / 9` PASS)

| # | Check | Verdict | Evidence (Redacted) |
| :-: | :--- | :---: | :--- |
| **1** | `medicare_backup` exists in `medicare_pro` | **PASS** | `pg_roles` returned `rolname = "medicare_backup"`. |
| **2** | Role attributes match least-privilege design | **PASS** | `rolcanlogin=true`, `rolsuper=false`, `rolcreatedb=false`, `rolcreaterole=false`, `rolbypassrls=false`, `rolreplication=false`, `rolinherit=true`, `rolconnlimit=3`. |
| **3** | Read privileges match approved design | **PASS** | `pg_auth_members` shows `pg_read_all_data`; `db_connect=true`, `pub_usage=true`, `csm_sel=true`, `pm_sel=true`, `unreadable_tables=0` across all `56` `public` tables; live `medicare_backup` connection succeeded (`csm_count=1`). |
| **4** | Cannot perform DDL or write operations | **PASS** | `db_create=false`, `pub_create=false`, `writable_tables=0` (`INSERT`/`UPDATE`/`DELETE` = `false` on all `56` `public` tables). |
| **5** | `medicare_app` credentials & privileges unchanged | **PASS** | `APP_LIVE_CONN`: `user="medicare_app"`, `csm_sel=false` (denied `custom_sql_migrations`), `patients=15`, `Doctor=4`, `Appointment=9`. |
| **6** | Secret files exist outside repository | **PASS** | `E:\MediCare-Secrets\.medicare_backup.env` (`124` bytes) and `E:\MediCare-Secrets\.backup_encryption.key` (`47` bytes) both `EXISTS=True`. |
| **7** | Restricted NTFS ACLs & ownership | **PASS** | Both files have `OWNER=NAMANKUMAR\naman`, `PROTECTED=True` (`/inheritance:r`), `UNAUTH=0`, and explicit `FullControl` restricted solely to `BUILTIN\Administrators`, `NT AUTHORITY\SYSTEM`, and `NAMANKUMAR\naman`. |
| **8** | No secrets in CLI args, logs, or output | **PASS** | `provision-backup-secrets.ps1` piped SQL over stdin; `backup-postgres.ps1` uses `$env:PGPASSWORD` and `--key-file`; zero secret values logged or displayed. |
| **9** | Application connectivity normal | **PASS** | `medicare_app` runtime pool from `.env` connects cleanly and reads `patients=15`, `Doctor=4`, `Appointment=9`. |

---

## 2. Safety Confirmations

- **No** live backup was executed.
- **No** credentials, roles, privileges, ACLs, or `.env` files were modified during this verification.
- Ready for your authorization to execute the **first live AES-256-GCM backup & isolated restore test** (Step 4 & 5 of Phase 5.3.8F2).
