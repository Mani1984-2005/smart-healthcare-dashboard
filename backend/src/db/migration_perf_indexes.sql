-- =========================================================
-- MEDICARE PRO — Phase 1.3B Performance Indexes (Additive)
-- Eliminates Seq Scan + top-N heapsort on paginated patient lists.
-- =========================================================

CREATE INDEX IF NOT EXISTS idx_patients_hospital_created_at
  ON patients (hospital_id, created_at DESC);
