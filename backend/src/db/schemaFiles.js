// Single source of truth for the ordered SQL schema/migration set shared by
// the external PostgreSQL migrator and the embedded PGlite bootstrap.
export const STANDARD_SCHEMA_FILES = [
  'schema.sql',
  'schema_ai.sql',
  'schema_enterprise.sql',
  'schema_workflow.sql',
  'ocr_schema.sql',
  'schema_multitenant.sql',
  'schema_appointments.sql',
  'migration_reschedule_idempotency.sql',
  'migration_perf_indexes.sql',
  'migration_prescriptions_perf_indexes.sql',
];

export const LEGACY_RECONCILE_SCHEMA_FILES = [
  'reconcile_medicare_pro.sql',
  'migration_reschedule_idempotency.sql',
];
