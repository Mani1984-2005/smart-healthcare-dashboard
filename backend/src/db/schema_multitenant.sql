-- =============================================================================
-- Medicare Pro — Additive Multi-Tenant & Security Hardening Schema (Phase 4.6)
-- =============================================================================
-- Safe, additive-only, idempotent migration designed to run after:
--   schema.sql -> schema_ai.sql -> schema_enterprise.sql ->
--   schema_workflow.sql -> ocr_schema.sql
--
-- Rollback guidance:
--   Columns and tables added here are nullable/additive so a backend binary
--   rollback does not require destructive down-migrations. To undo explicitly
--   in a non-production database, drop `revoked_tokens`, drop the `hospital_id`
--   columns, and drop `hospitals`.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Hospital Tenants Registry
CREATE TABLE IF NOT EXISTS hospitals (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code            VARCHAR(64) NOT NULL UNIQUE,
  name            VARCHAR(255) NOT NULL,
  registration_no VARCHAR(128),
  contact_email   VARCHAR(255),
  contact_phone   VARCHAR(40),
  address         TEXT,
  timezone        VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  settings        JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Additive hospital_id tenant ownership across core clinical tables
ALTER TABLE IF EXISTS users
  ADD COLUMN IF NOT EXISTS hospital_id UUID REFERENCES hospitals(id) ON DELETE RESTRICT;

ALTER TABLE IF EXISTS patients
  ADD COLUMN IF NOT EXISTS hospital_id UUID REFERENCES hospitals(id) ON DELETE RESTRICT;

ALTER TABLE IF EXISTS prescriptions
  ADD COLUMN IF NOT EXISTS hospital_id UUID REFERENCES hospitals(id) ON DELETE RESTRICT;

ALTER TABLE IF EXISTS prescription_uploads
  ADD COLUMN IF NOT EXISTS hospital_id UUID REFERENCES hospitals(id) ON DELETE RESTRICT;

ALTER TABLE IF EXISTS invoices
  ADD COLUMN IF NOT EXISTS hospital_id UUID REFERENCES hospitals(id) ON DELETE RESTRICT;

ALTER TABLE IF EXISTS lab_reports
  ADD COLUMN IF NOT EXISTS hospital_id UUID REFERENCES hospitals(id) ON DELETE RESTRICT;

ALTER TABLE IF EXISTS audit_logs
  ADD COLUMN IF NOT EXISTS hospital_id UUID REFERENCES hospitals(id) ON DELETE SET NULL;

ALTER TABLE IF EXISTS clinical_assistant_sessions
  ADD COLUMN IF NOT EXISTS hospital_id UUID REFERENCES hospitals(id) ON DELETE RESTRICT;

ALTER TABLE IF EXISTS approval_requests
  ADD COLUMN IF NOT EXISTS hospital_id UUID REFERENCES hospitals(id) ON DELETE RESTRICT;

ALTER TABLE IF EXISTS entity_versions
  ADD COLUMN IF NOT EXISTS hospital_id UUID REFERENCES hospitals(id) ON DELETE RESTRICT;

-- 3. Tenant-scoping indexes for predictable multi-hospital query performance
CREATE INDEX IF NOT EXISTS idx_users_hospital_id                ON users (hospital_id);
CREATE INDEX IF NOT EXISTS idx_patients_hospital_id             ON patients (hospital_id, is_active, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_prescriptions_hospital_id        ON prescriptions (hospital_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_prescription_uploads_hospital_id ON prescription_uploads (hospital_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_hospital_id             ON invoices (hospital_id, status);
CREATE INDEX IF NOT EXISTS idx_lab_reports_hospital_id          ON lab_reports (hospital_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_hospital_id           ON audit_logs (hospital_id, created_at DESC);

-- 4. Enterprise roles & permissions seed (additive, idempotent)
INSERT INTO roles (name, description) VALUES
  ('platform_admin', 'Cross-hospital platform administrator'),
  ('hospital_admin', 'Single-hospital administrator with full tenant control'),
  ('radiologist',    'Imaging and radiology clinician'),
  ('billing_staff',  'Hospital billing and invoicing operator')
ON CONFLICT (name) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.name IN ('platform_admin', 'hospital_admin')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key IN (
  'lab:write', 'patient:read', 'prescription:read', 'version_history:read'
) WHERE r.name = 'radiologist'
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key IN (
  'billing:read', 'billing:write', 'patient:read', 'version_history:read'
) WHERE r.name = 'billing_staff'
ON CONFLICT DO NOTHING;

-- 4b. Extend audit_action enum for enterprise security & export events (idempotent)
ALTER TYPE audit_action ADD VALUE IF NOT EXISTS 'USER_LOGGED_OUT';
ALTER TYPE audit_action ADD VALUE IF NOT EXISTS 'PATIENT_EXPORTED';
ALTER TYPE audit_action ADD VALUE IF NOT EXISTS 'PRESCRIPTION_EXPORTED';
ALTER TYPE audit_action ADD VALUE IF NOT EXISTS 'PATIENT_DELETED';

-- 5. Revoked tokens persistence table (for multi-replica JWT revocation)
CREATE TABLE IF NOT EXISTS revoked_tokens (
  token_hash  VARCHAR(64) PRIMARY KEY,
  jti         VARCHAR(128),
  user_id     UUID REFERENCES users(id) ON DELETE SET NULL,
  revoked_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at  TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_revoked_tokens_expires_at ON revoked_tokens (expires_at);
CREATE INDEX IF NOT EXISTS idx_revoked_tokens_jti        ON revoked_tokens (jti) WHERE jti IS NOT NULL;
