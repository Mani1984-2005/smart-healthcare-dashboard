# PHASE 5.3.8F4 — PostgreSQL Role & Grant Recovery Report (Workstream B)

**Project:** MediCare Pro  
**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Date:** 2026-12-17  
**Verdict:** **PASS**

---

## 1. Work Performed & Files Created/Inspected
- Audited live `medicare_pro` table/sequence/function ownership and `medicare_app` privilege tiers (`SELECT`, `SELECT/INSERT`, `SELECT/INSERT/UPDATE`, `SELECT/INSERT/UPDATE/DELETE`, `NONE`) via read-only catalog queries.
- Created idempotent post-restore reconstruction script: [`scripts/reconstruct-roles-grants.sql`](file:///E:/MediCare-Pro/smart-healthcare-dashboard/scripts/reconstruct-roles-grants.sql).

## 2. Idempotent Reconstruction Design (`scripts/reconstruct-roles-grants.sql`)
1. Creates `medicare_migrator`, `medicare_app`, and `medicare_backup` (`CONNECTION LIMIT 3`) if absent (`NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION`).
2. Revokes `PUBLIC` database/schema `CREATE` privileges and grants `CONNECT` + `USAGE`.
3. Transfers ownership of `public` schema, all `56` tables, all `5` sequences, and all `2` trigger functions to `medicare_migrator`.
4. Resets `PUBLIC` and `medicare_app` object grants, then applies the exact 4 least-privilege tiers (`7` read-only, `4` append-only, `19` standard CRUD, `8` full DML, `18` `NONE` including `custom_sql_migrations` and `_prisma_migrations`), `USAGE, SELECT` on all `5` sequences, and `ALTER DEFAULT PRIVILEGES FOR ROLE medicare_migrator`.
5. Grants `pg_read_all_data` to `medicare_backup`.

## 3. Isolated Validation Results (Disposable PG 18.4 `127.0.0.1:5433`)
- Executed `scripts/reconstruct-roles-grants.sql` **twice** consecutively: `STEP5A_RECONSTRUCT_EXIT_1=0`, `STEP5B_RECONSTRUCT_EXIT_2=0` (idempotency proven).
- Verified ownership & least privilege:
  - `TABLES_TOTAL=56`, `TABLES_OWNED_BY_MIGRATOR=56`, `SEQ_OWNED_BY_MIGRATOR=5`, `FUNC_OWNED_BY_MIGRATOR=2`
  - `APP_CSM_SELECT=false`, `APP_PUBLIC_CREATE=false`, `APP_PATIENTS_SELECT=true`
  - `BKP_CSM_SELECT=true`, `BKP_PATIENTS_INSERT=false`
- Verified `medicare_app` runtime pool connectivity (`STEP7_BACKEND_CHECK_DB=true`, `current_user="medicare_app"`).

## 4. Remaining Risks & Next Action
- **Remaining risk:** Passwords for the three roles are intentionally excluded from `reconstruct-roles-grants.sql` and must be set via stdin or interactive `\password` during DR rebuild.
- **Recommended next action:** Retain `scripts/reconstruct-roles-grants.sql` in the DR runbook and commit when approved.
