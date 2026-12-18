-- =============================================================================
-- MediCare Pro — Dedicated Least-Privilege Backup Role Provisioning
-- =============================================================================
-- Interactive psql usage (zero passwords on command-line arguments):
--   psql -h 127.0.0.1 -p 5432 -U postgres -d medicare_pro -v ON_ERROR_STOP=1 -f scripts/provision-backup-role.sql
--   Then set the password interactively inside psql via: \password medicare_backup
--
-- Or invoke scripts/provision-backup-secrets.ps1, which pipes ALTER ROLE over
-- stdin without passing any credentials on process command-line arguments.
-- =============================================================================

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'medicare_backup') THEN
    CREATE ROLE medicare_backup
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOBYPASSRLS
      NOREPLICATION
      CONNECTION LIMIT 3;
  END IF;
END
$$;

SELECT format('GRANT CONNECT ON DATABASE %I TO medicare_backup', current_database()) \gexec
GRANT USAGE ON SCHEMA public TO medicare_backup;
GRANT pg_read_all_data TO medicare_backup;
