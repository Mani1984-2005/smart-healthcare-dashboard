-- Read-only audit of legacy records missing hospital_id tenant ownership.
-- Safe to run in any environment; performs zero mutations.
-- Never assign unknown records to an arbitrary hospital automatically.

SELECT 'users' AS table_name, COUNT(*) AS null_hospital_rows FROM users WHERE hospital_id IS NULL
UNION ALL
SELECT 'patients', COUNT(*) FROM patients WHERE hospital_id IS NULL
UNION ALL
SELECT 'prescriptions', COUNT(*) FROM prescriptions WHERE hospital_id IS NULL
UNION ALL
SELECT 'prescription_uploads', COUNT(*) FROM prescription_uploads WHERE hospital_id IS NULL
UNION ALL
SELECT 'lab_reports', COUNT(*) FROM lab_reports WHERE hospital_id IS NULL
UNION ALL
SELECT 'invoices', COUNT(*) FROM invoices WHERE hospital_id IS NULL
UNION ALL
SELECT 'audit_logs', COUNT(*) FROM audit_logs WHERE hospital_id IS NULL
ORDER BY table_name;
