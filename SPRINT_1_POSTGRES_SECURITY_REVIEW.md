# SPRINT 1 — PostgreSQL Recovery Script Security Review (Task 2)

**File Reviewed:** [`scripts/reconstruct-roles-grants.sql`](file:///E:/MediCare-Pro/smart-healthcare-dashboard/scripts/reconstruct-roles-grants.sql)  
**Test Target:** Disposable PostgreSQL `18.4` (`127.0.0.1:5433`, `medicare_pro_s1_t2`)  
**Verdict:** **PASS**

---

## 1. Security Verification Matrix

| Check | Result | Evidence |
| :--- | :---: | :--- |
| **Idempotence** | **PASS** | Executed twice consecutively (`RUN1_EXIT=0`, `RUN2_EXIT=0`). |
| **No Superuser / Elevated Role Attributes** | **PASS** | `SUPER_ROLES=0` across `medicare_app`, `medicare_migrator`, `medicare_backup`. |
| **Database & Schema Privileges** | **PASS** | `APP_DB_CREATE=false`, `PUB_DB_CONNECT=false`, `PUB_SCHEMA_CREATE=false`. |
| **No Unintended `PUBLIC` Grants** | **PASS** | `PUB_TABLE_GRANTS=0` across all `56` `public` tables. |
| **`18` `NONE`-Restricted Tables** | **PASS** | `NONE_TABLES_ALLOWED=0` for `medicare_app` (includes `custom_sql_migrations` and `_prisma_migrations`). |
| **Ownership & Default Privileges** | **PASS** | `medicare_migrator` owns `public`, `56` tables, `5` sequences, `2` functions; `DEFAULT_ACL_COUNT=2` (`SELECT, INSERT, UPDATE` on tables; `USAGE, SELECT` on sequences). |
| **Sequence Privileges** | **PASS** | `medicare_app` has `USAGE, SELECT` only (`UPDATE=false` verified in F4 rehearsal & live `medicare_pro`). |

## 2. Remaining Risks & Next Action
- **Remaining risk:** Role passwords are excluded from SQL and must be set via stdin or interactive `\password` during DR.
- **Recommended next action:** Approve `scripts/reconstruct-roles-grants.sql` for inclusion in the repository DR runbook.
