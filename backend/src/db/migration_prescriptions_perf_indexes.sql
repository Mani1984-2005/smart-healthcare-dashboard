-- =========================================================
-- MEDICARE PRO — Phase 1.3E Stage 4B Prescriptions Index (Additive)
-- Note: idx_prescriptions_hospital_id(hospital_id, created_at DESC)
-- already exists in schema_multitenant.sql / reconcile_medicare_pro.sql.
-- This adds (hospital_id, status) for tenant-scoped status filters/counts.
-- =========================================================

CREATE INDEX IF NOT EXISTS idx_prescriptions_hospital_status
  ON prescriptions (hospital_id, status);
