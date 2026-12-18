-- =============================================================================
-- MediCare Pro — Idempotent Post-Restore Role & Grant Reconstruction
-- =============================================================================
-- Run as PostgreSQL superuser against a freshly restored database AFTER
-- `pg_restore --no-owner --no-privileges`.
-- Passwords are NOT hardcoded here; set/rotate them separately via stdin or
-- interactive `\password` without placing credentials in CLI args or Git.
-- =============================================================================

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'medicare_migrator') THEN
    CREATE ROLE medicare_migrator
      LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'medicare_app') THEN
    CREATE ROLE medicare_app
      LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'medicare_backup') THEN
    CREATE ROLE medicare_backup
      LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION
      CONNECTION LIMIT 3;
  END IF;
END
$$;

SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database()) \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO medicare_migrator, medicare_app, medicare_backup', current_database()) \gexec

ALTER SCHEMA public OWNER TO medicare_migrator;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO medicare_migrator;
GRANT USAGE ON SCHEMA public TO medicare_app, medicare_backup;

-- Transfer ownership of all public tables, sequences, and functions to medicare_migrator
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO medicare_migrator', r.tablename);
  END LOOP;

  FOR r IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'S'
  LOOP
    EXECUTE format('ALTER SEQUENCE public.%I OWNER TO medicare_migrator', r.relname);
  END LOOP;

  FOR r IN
    SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
  LOOP
    EXECUTE format('ALTER FUNCTION public.%I(%s) OWNER TO medicare_migrator', r.proname, r.args);
  END LOOP;
END
$$;

-- Reset public & runtime privileges before applying least-privilege tiers
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, medicare_app;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, medicare_app;

-- Tier 1: Read-only directory / RBAC reference tables
GRANT SELECT ON TABLE
  public."Doctor",
  public.doctors,
  public.permissions,
  public.pharmacies,
  public.price_list,
  public.role_permissions,
  public.roles
TO medicare_app;

-- Tier 2: Append-only audit & versioning tables
GRANT SELECT, INSERT ON TABLE
  public.audit_logs,
  public.entity_versions,
  public.prescription_upload_audit,
  public.scan_events
TO medicare_app;

-- Tier 3: Standard operational CRUD (no DELETE)
GRANT SELECT, INSERT, UPDATE ON TABLE
  public."Appointment",
  public.ai_analyses,
  public.approval_actions,
  public.approval_requests,
  public.biometric_challenges,
  public.biometric_credentials,
  public.clinical_assistant_messages,
  public.clinical_assistant_sessions,
  public.dispensations,
  public.invoice_line_items,
  public.invoices,
  public.lab_medicine_flags,
  public.lab_reports,
  public.medicine_barcodes,
  public.notification_preferences,
  public.notifications,
  public.patients,
  public.prescription_uploads,
  public.users
TO medicare_app;

-- Tier 4: Full DML (clinical flags, prescriptions, token revocation, user_roles)
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.allergy_warnings,
  public.contraindication_flags,
  public.drug_interactions_detected,
  public.duplicate_medicine_flags,
  public.extracted_medicines,
  public.prescriptions,
  public.revoked_tokens,
  public.user_roles
TO medicare_app;

-- Sequences: USAGE + SELECT only (no UPDATE)
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO medicare_app;

-- Default privileges for future objects created by medicare_migrator
ALTER DEFAULT PRIVILEGES FOR ROLE medicare_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE ON TABLES TO medicare_app;
ALTER DEFAULT PRIVILEGES FOR ROLE medicare_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO medicare_app;

-- Backup role: read-only across all data
GRANT pg_read_all_data TO medicare_backup;
