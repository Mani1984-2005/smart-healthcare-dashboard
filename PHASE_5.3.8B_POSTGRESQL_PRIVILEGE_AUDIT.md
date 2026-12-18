# PHASE 5.3.8B — PostgreSQL Role, Ownership & Privilege Audit

**Project:** MediCare Pro  
**Database:** `medicare_pro` (PostgreSQL 18 on `127.0.0.1:5432`)  
**Audit Date:** 2026-12-16  
**Mode:** STRICTLY READ-ONLY

---

## 1. Executive Summary

The `medicare_pro` PostgreSQL 18 cluster enforces strong least-privilege separation between runtime (`medicare_app`), schema migration (`medicare_migrator`), and database administration (`postgres`).

| Audit Area | Verdict | Findings / Risk |
| :--- | :--- | :--- |
| **1. Role Attributes** | **PASS** | `medicare_app` and `medicare_migrator` are both `LOGIN`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOBYPASSRLS`, `NOREPLICATION`. |
| **2. Role Memberships** | **PASS** | Zero role memberships (`pg_auth_members` is empty); `medicare_app` does not inherit `medicare_migrator` or `postgres`. |
| **3. Database Ownership & Privileges** | **PASS** | `medicare_pro` is owned by `postgres`; `medicare_app` and `medicare_migrator` have `CONNECT` only (`CREATE=false`, `TEMP=false`); `PUBLIC` has `CONNECT=false`, `CREATE=false`, `TEMP=false`. |
| **4. Schema Privileges** | **PASS** | `public` is owned by `medicare_migrator`; `medicare_app` has `USAGE=true`, `CREATE=false`. `PUBLIC` has `CREATE=false`. |
| **5. Table & Sequence Privileges** | **PASS** | All `56` tables and `5` sequences are owned by `medicare_migrator`. `PUBLIC` has zero table/sequence grants. `medicare_app` has zero privileges on `custom_sql_migrations`, `_prisma_migrations`, and `16` unused/legacy tables; append-only (`SELECT, INSERT`) on audit tables; no `TRUNCATE`/`REFERENCES`/`TRIGGER` anywhere. |
| **6. Function & Procedure Security** | **PASS (Low Observation)** | Both `public` trigger functions (`set_updated_at`, `touch_prescription_upload_updated_at`) are `SECURITY INVOKER` (`prosecdef=false`) owned by `medicare_migrator`. `PUBLIC` has default `EXECUTE` (`=X`) and `proconfig` (`search_path`) is unset — low/informational only because both are trigger-only functions. |
| **7. Default Privileges** | **PASS (Low Observation)** | `medicare_migrator` default ACLs in `public` grant `medicare_app` `SELECT, INSERT, UPDATE` on future tables and `SELECT, USAGE` on future sequences. Future migration-internal tables created in `public` would require explicit `REVOKE` if `medicare_app` should not access them. |
| **8. Effective Permission & Migration Isolation** | **PASS** | Verified over a live `medicare_app` connection: `custom_sql_migrations` and `_prisma_migrations` return `false` for `SELECT`/`INSERT`, `public` `CREATE` returns `false`, and runtime CRUD succeeds on `patients` and `"Appointment"`. |
| **9. Data Integrity Baseline** | **PASS** | `patients`: `15`, `Doctor`: `4`, `Appointment`: `9` (exact match with baseline). |

---

## 2. Role Attributes (`pg_roles`)

Query: `SELECT rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolcanlogin, rolreplication, rolbypassrls, rolconnlimit FROM pg_roles WHERE rolname NOT LIKE 'pg_%' ORDER BY rolname;`

| Role | `LOGIN` | `SUPERUSER` | `CREATEDB` | `CREATEROLE` | `REPLICATION` | `BYPASSRLS` | `INHERIT` | `CONNLIMIT` |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `medicare_app` | `true` | `false` | `false` | `false` | `false` | `false` | `true` | `-1` |
| `medicare_migrator` | `true` | `false` | `false` | `false` | `false` | `false` | `true` | `-1` |
| `postgres` | `true` | `true` | `true` | `true` | `true` | `true` | `true` | `-1` |

---

## 3. Role Memberships (`pg_auth_members`)

Query: `SELECT r.rolname AS role, m.rolname AS member, g.rolname AS grantor, am.admin_option FROM pg_auth_members am ...`

- **Result:** `0` rows (`[]`). No role inherits privileges from another role, eliminating membership-based privilege escalation.

---

## 4. Database Ownership & Privileges (`pg_database`)

Query: `SELECT d.datname, pg_get_userbyid(d.datdba) AS owner, d.datacl::text, has_database_privilege(...) FROM pg_database d WHERE d.datname = 'medicare_pro';`

- **Database:** `medicare_pro`
- **Owner:** `postgres`
- **ACL (`datacl`):** `{postgres=CTc/postgres,medicare_migrator=c/postgres,medicare_app=c/postgres}`

| Role | `CONNECT` | `CREATE` | `TEMP` |
| :--- | :---: | :---: | :---: |
| `medicare_app` | `true` | `false` | `false` |
| `medicare_migrator` | `true` | `false` | `false` |
| `PUBLIC` | `false` | `false` | `false` |

---

## 5. Schema Privileges (`pg_namespace`)

Query: `SELECT n.nspname, pg_get_userbyid(n.nspowner) AS owner, n.nspacl::text, has_schema_privilege(...) FROM pg_namespace n WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema';`

- **Schemas present:** `public` only (no separate `custom_sql_migrations` schema; `custom_sql_migrations` is a table in `public`).
- **Owner of `public`:** `medicare_migrator`
- **ACL (`nspacl`):** `{medicare_migrator=UC/medicare_migrator,=U/medicare_migrator,medicare_app=U/medicare_migrator}`

| Role | `USAGE` | `CREATE` |
| :--- | :---: | :---: |
| `medicare_app` | `true` | `false` |
| `medicare_migrator` | `true` | `true` |
| `PUBLIC` | `true` | `false` |

---

## 6. Table and Sequence Privileges (`pg_class`)

### 6.1 Ownership Summary
- **Tables (`relkind = 'r'`):** `56` in `public`, **all `56` owned by `medicare_migrator`**.
- **Sequences (`relkind = 'S'`):** `5` in `public`, **all `5` owned by `medicare_migrator`**.
- **Views / Materialized Views:** `0`.

### 6.2 `medicare_app` Table Privilege Tiers (All 56 Tables)
`PUBLIC` has `false` for `SELECT`, `INSERT`, `UPDATE`, `DELETE` on all `56` tables. `medicare_app` has `false` for `TRUNCATE`, `REFERENCES`, and `TRIGGER` on all `56` tables.

| Privilege Set (`medicare_app`) | Count | Tables |
| :--- | :---: | :--- |
| **No access** (`NONE`) | `18` | `_prisma_migrations`, `custom_sql_migrations`, `Bed`, `Department`, `Encounter`, `Invoice`, `LabTest`, `Medicine`, `Notification`, `Prescription`, `PrescriptionItem`, `Queue`, `billing`, `clinical_histories`, `conversation_messages`, `hospitals`, `intake_answers`, `intake_sessions` |
| **Read-only** (`SELECT`) | `7` | `Doctor`, `doctors`, `permissions`, `pharmacies`, `price_list`, `role_permissions`, `roles` |
| **Append-only** (`SELECT, INSERT`) | `4` | `audit_logs`, `entity_versions`, `prescription_upload_audit`, `scan_events` |
| **Standard CRUD (no delete)** (`SELECT, INSERT, UPDATE`) | `19` | `Appointment`, `ai_analyses`, `approval_actions`, `approval_requests`, `biometric_challenges`, `biometric_credentials`, `clinical_assistant_messages`, `clinical_assistant_sessions`, `dispensations`, `invoice_line_items`, `invoices`, `lab_medicine_flags`, `lab_reports`, `medicine_barcodes`, `notification_preferences`, `notifications`, `patients`, `prescription_uploads`, `users` |
| **Full DML** (`SELECT, INSERT, UPDATE, DELETE`) | `8` | `allergy_warnings`, `contraindication_flags`, `drug_interactions_detected`, `duplicate_medicine_flags`, `extracted_medicines`, `prescriptions`, `revoked_tokens`, `user_roles` |

### 6.3 Sequence Privileges (`medicare_app` & `PUBLIC`)
All 5 sequences (`billing_id_seq`, `doctors_id_seq`, `lab_reports_id_seq`, `patients_id_seq`, `prescriptions_id_seq`) are owned by `medicare_migrator` with `relacl = {medicare_migrator=rwU/medicare_migrator,medicare_app=rU/medicare_migrator}`:
- `medicare_app`: `USAGE=true`, `SELECT=true`, `UPDATE=false`
- `PUBLIC`: `USAGE=false`

---

## 7. Function Security (`pg_proc`)

Query: `SELECT n.nspname, p.proname, p.prokind, pg_get_userbyid(p.proowner) AS owner, p.prosecdef, p.proconfig, p.proacl::text, has_function_privilege(...) FROM pg_proc p ...`

| Function | Owner | `SECURITY DEFINER` | `proconfig` (`search_path`) | `medicare_app` `EXECUTE` | `PUBLIC` `EXECUTE` |
| :--- | :--- | :---: | :---: | :---: | :---: |
| `public.set_updated_at` | `medicare_migrator` | `false` | `null` | `true` | `true` |
| `public.touch_prescription_upload_updated_at` | `medicare_migrator` | `false` | `null` | `true` | `true` |

---

## 8. Default Privileges (`pg_default_acl`)

| Definer | Schema | Object Type | Default ACL (`defaclacl`) |
| :--- | :--- | :--- | :--- |
| `medicare_migrator` | `public` | Sequences (`S`) | `{medicare_app=rU/medicare_migrator}` (`SELECT, USAGE`) |
| `medicare_migrator` | `public` | Tables (`r`) | `{medicare_app=arw/medicare_migrator}` (`INSERT, SELECT, UPDATE`) |

---

## 9. Effective Permission Verification (Live `medicare_app` Session)

Authenticated directly as `medicare_app` (`SELECT current_user, session_user` -> `medicare_app`):

| Check | Function | Result |
| :--- | :--- | :---: |
| Database `CREATE` | `has_database_privilege(current_user, 'medicare_pro', 'CREATE')` | `false` |
| Database `TEMP` | `has_database_privilege(current_user, 'medicare_pro', 'TEMP')` | `false` |
| Schema `public` `USAGE` | `has_schema_privilege(current_user, 'public', 'USAGE')` | `true` |
| Schema `public` `CREATE` | `has_schema_privilege(current_user, 'public', 'CREATE')` | `false` |
| `custom_sql_migrations` `SELECT` / `INSERT` | `has_table_privilege(current_user, 'public.custom_sql_migrations', ...)` | `false` / `false` |
| `_prisma_migrations` `SELECT` / `INSERT` | `has_table_privilege(current_user, 'public._prisma_migrations', ...)` | `false` / `false` |
| `patients` `SELECT` / `INSERT` | `has_table_privilege(current_user, 'public.patients', ...)` | `true` / `true` |
| `"Appointment"` `SELECT` / `UPDATE` | `has_table_privilege(current_user, 'public."Appointment"', ...)` | `true` / `true` |

---

## 10. Migration Isolation Summary

- `medicare_app` cannot `CREATE` objects in `medicare_pro` or `public`, and has zero privileges on `custom_sql_migrations` and `_prisma_migrations`.
- `medicare_migrator` owns `public`, all `56` tables, all `5` sequences, and both trigger functions, and is `NOSUPERUSER` / `NOCREATEDB` / `NOCREATEROLE`.
- No role memberships exist between `medicare_app`, `medicare_migrator`, and `postgres`.

---

## 11. Data Integrity Baseline (Read-Only Counts)

Executed as `medicare_app`:
- `patients`: **`15`** (matches baseline `15`)
- `"Doctor"`: **`4`** (matches baseline `4`)
- `"Appointment"`: **`9`** (matches baseline `9`)

---

## 12. Classified Findings (All Non-Blocking)

- **Critical / High / Medium:** **None (`0`)**.
- **Low / Informational:**
  1. **Default `PUBLIC EXECUTE` on trigger functions (`set_updated_at`, `touch_prescription_upload_updated_at`):** Both are `SECURITY INVOKER` trigger functions (`prosecdef = false`) and cannot be invoked outside a trigger; however, revoking `PUBLIC EXECUTE` and setting `SET search_path = pg_catalog, public` is a clean defense-in-depth improvement for future functions.
  2. **Broad `pg_default_acl` in `public` for `medicare_migrator`:** Newly created tables in `public` automatically grant `SELECT, INSERT, UPDATE` to `medicare_app`. Any future migration-internal table in `public` should explicitly `REVOKE ALL ON TABLE ... FROM medicare_app`.

**Audit Complete.** No DDL, DML, role, grant, or configuration changes were made. Awaiting review before any optional hardening or next phase.
