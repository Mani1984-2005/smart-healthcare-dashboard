-- =============================================================================
-- MEDICARE PRO — Additive Reconciliation Migration for Live PostgreSQL 18
-- =============================================================================
-- Safe, idempotent, zero-drop migration designed for the existing `medicare_pro`
-- database where:
--   - `patients`, `doctors`, `prescriptions`, `lab_reports` use INTEGER PKs
--   - Prisma `"Doctor"` and `"Appointment"` use TEXT PKs
--   - `prescription_uploads` uses UUID PK with INTEGER `patient_id`/`doctor_id`
--
-- Preserves all existing tables, `_prisma_migrations`, SIH Voice Intelligence
-- tables, and all existing rows. Never drops, truncates, or renames tables.
-- Transaction ownership is managed by `backend/src/db/migrate.js` (per-file
-- BEGIN / COMMIT / ROLLBACK); no embedded BEGIN/COMMIT here.
-- PostgreSQL 18 provides gen_random_uuid() natively without pgcrypto.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Trigger helper
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- -----------------------------------------------------------------------------
-- 2. ENUM types (all Part 1–4 values)
-- -----------------------------------------------------------------------------
DO $$ BEGIN
  CREATE TYPE upload_source AS ENUM ('image', 'pdf', 'camera');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE processing_status AS ENUM ('uploaded', 'preprocessing', 'ocr_running', 'ocr_complete', 'ocr_failed');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE audit_action AS ENUM (
    'FILE_UPLOADED', 'FILE_DELETED', 'OCR_STARTED', 'OCR_COMPLETED',
    'OCR_FAILED', 'PRESCRIPTION_VIEWED', 'PRESCRIPTION_LIST_VIEWED',
    'AI_ANALYSIS_STARTED', 'AI_ANALYSIS_COMPLETED', 'AI_ANALYSIS_FAILED',
    'ANALYSIS_VIEWED', 'ANALYTICS_VIEWED', 'SEARCH_PERFORMED',
    'PATIENT_CREATED', 'PATIENT_UPDATED', 'PATIENT_VIEWED', 'PATIENT_LINKED_TO_PRESCRIPTION',
    'DISPENSATION_CREATED', 'DISPENSATION_UPDATED',
    'LAB_REPORT_CREATED', 'LAB_REPORT_VIEWED',
    'INVOICE_CREATED', 'INVOICE_STATUS_CHANGED', 'INVOICE_VIEWED', 'TIMELINE_VIEWED',
    'ROLE_ASSIGNED', 'ROLE_REVOKED', 'QR_CODE_GENERATED',
    'BIOMETRIC_CREDENTIAL_REGISTERED', 'BIOMETRIC_AUTH_SUCCEEDED', 'BIOMETRIC_CREDENTIAL_REVOKED',
    'CLINICAL_ASSISTANT_QUERIED', 'APPROVAL_REQUESTED', 'APPROVAL_GRANTED',
    'APPROVAL_REJECTED', 'APPROVAL_ESCALATED', 'ENTITY_VERSION_RESTORED',
    'USER_LOGGED_OUT', 'PATIENT_EXPORTED', 'PRESCRIPTION_EXPORTED',
    'DOCTOR_VIEWED', 'APPOINTMENT_BOOKED', 'APPOINTMENT_CANCELLED', 'APPOINTMENT_RESCHEDULED'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE risk_level AS ENUM ('low', 'medium', 'high', 'critical');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE interaction_severity AS ENUM ('minor', 'moderate', 'major', 'contraindicated');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE gender_type AS ENUM ('male', 'female', 'other', 'unspecified');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE dispensation_status AS ENUM ('pending', 'partially_dispensed', 'dispensed', 'rejected', 'cancelled');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE lab_abnormal_flag AS ENUM ('normal', 'low', 'high', 'critical_low', 'critical_high');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE invoice_status AS ENUM ('draft', 'pending', 'paid', 'partially_paid', 'void', 'refunded');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE invoice_line_item_type AS ENUM ('medicine', 'lab_test', 'consultation', 'service', 'other');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE scan_type AS ENUM ('barcode', 'qr');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE clinical_message_role AS ENUM ('user', 'assistant', 'system');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE approval_status AS ENUM ('pending', 'approved', 'rejected');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE appointment_status AS ENUM ('scheduled', 'confirmed', 'cancelled', 'rescheduled', 'completed');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- -----------------------------------------------------------------------------
-- 3. Multi-tenant Hospitals + Users + RBAC + Revoked Tokens
-- -----------------------------------------------------------------------------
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

CREATE TABLE IF NOT EXISTS users (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name           VARCHAR(150) NOT NULL DEFAULT 'Anonymous User',
  email               VARCHAR(255) UNIQUE,
  role                VARCHAR(50) NOT NULL DEFAULT 'staff',
  keycloak_subject_id VARCHAR(255) UNIQUE,
  is_active           BOOLEAN NOT NULL DEFAULT true,
  hospital_id         UUID REFERENCES hospitals(id) ON DELETE RESTRICT,
  patient_id          INTEGER REFERENCES patients(id) ON DELETE SET NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_users_hospital_id ON users(hospital_id);

INSERT INTO users (id, full_name, email, role)
VALUES ('00000000-0000-0000-0000-000000000001', 'System User', 'system@medicare-pro.local', 'system')
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS roles (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        VARCHAR(50) NOT NULL UNIQUE,
  description VARCHAR(255),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS permissions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key         VARCHAR(100) NOT NULL UNIQUE,
  description VARCHAR(255)
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id       UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id UUID NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS user_roles (
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id    UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role_id)
);

INSERT INTO roles (name, description) VALUES
  ('admin', 'Full system access'),
  ('doctor', 'Prescribing clinician'),
  ('nurse', 'Clinical support staff'),
  ('pharmacist', 'Dispensing and pharmacy operations'),
  ('lab_technician', 'Lab result entry'),
  ('billing_clerk', 'Billing and invoicing'),
  ('receptionist', 'Front-desk / patient intake'),
  ('auditor', 'Read-only compliance access'),
  ('patient', 'Patient portal access'),
  ('system', 'Internal service account'),
  ('platform_admin', 'Cross-hospital platform administrator'),
  ('hospital_admin', 'Single-hospital administrator with full tenant control'),
  ('radiologist', 'Imaging and radiology clinician'),
  ('billing_staff', 'Hospital billing and invoicing operator')
ON CONFLICT (name) DO NOTHING;

INSERT INTO permissions (key, description) VALUES
  ('prescription:read', 'View prescriptions'),
  ('prescription:write', 'Create/edit prescriptions'),
  ('prescription:approve', 'Approve prescription-related workflow steps'),
  ('patient:read', 'View patient records'),
  ('patient:write', 'Create/edit patient records'),
  ('billing:read', 'View invoices'),
  ('billing:write', 'Create/edit invoices'),
  ('billing:approve', 'Approve billing actions (e.g. void/refund)'),
  ('pharmacy:dispense', 'Dispense medicines, manage barcode catalog'),
  ('lab:write', 'Enter lab reports'),
  ('clinical_assistant:use', 'Query the AI clinical assistant'),
  ('notification:manage', 'Manage notification templates/preferences'),
  ('approval:decide', 'Approve/reject/escalate review requests'),
  ('version_history:read', 'View entity version history'),
  ('version_history:restore', 'Restore an entity to a prior version'),
  ('rbac:manage', 'Manage roles and role assignments'),
  ('biometric:manage', 'Manage biometric credential enrollment')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.name IN ('admin', 'system', 'platform_admin', 'hospital_admin')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key IN (
  'prescription:read','prescription:write','prescription:approve','patient:read','patient:write',
  'lab:write','clinical_assistant:use','approval:decide','version_history:read'
) WHERE r.name = 'doctor' ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key IN (
  'prescription:read','patient:read','patient:write','clinical_assistant:use','version_history:read'
) WHERE r.name = 'nurse' ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key IN (
  'prescription:read','pharmacy:dispense','approval:decide','version_history:read'
) WHERE r.name = 'pharmacist' ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key IN (
  'lab:write','patient:read','version_history:read'
) WHERE r.name = 'lab_technician' ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key IN (
  'lab:write','patient:read','prescription:read','version_history:read'
) WHERE r.name = 'radiologist' ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key IN (
  'billing:read','billing:write','patient:read','version_history:read'
) WHERE r.name IN ('billing_clerk', 'billing_staff') ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key IN (
  'patient:read','patient:write','prescription:read'
) WHERE r.name = 'receptionist' ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key IN (
  'prescription:read','billing:read','patient:read','version_history:read'
) WHERE r.name = 'auditor' ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key IN (
  'prescription:read','billing:read'
) WHERE r.name = 'patient' ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS revoked_tokens (
  token_hash  VARCHAR(64) PRIMARY KEY,
  jti         VARCHAR(128),
  user_id     UUID REFERENCES users(id) ON DELETE SET NULL,
  revoked_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at  TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_revoked_tokens_expires_at ON revoked_tokens(expires_at);
CREATE INDEX IF NOT EXISTS idx_revoked_tokens_jti ON revoked_tokens(jti) WHERE jti IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 4. Additive columns on existing INTEGER-keyed & Prisma tables
-- -----------------------------------------------------------------------------
ALTER TABLE patients ADD COLUMN IF NOT EXISTS mrn VARCHAR(32);
ALTER TABLE patients ADD COLUMN IF NOT EXISTS full_name VARCHAR(150);
ALTER TABLE patients ADD COLUMN IF NOT EXISTS date_of_birth DATE;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS blood_type VARCHAR(10);
ALTER TABLE patients ADD COLUMN IF NOT EXISTS known_allergies TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE patients ADD COLUMN IF NOT EXISTS chronic_conditions TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE patients ADD COLUMN IF NOT EXISTS primary_physician VARCHAR(150);
ALTER TABLE patients ADD COLUMN IF NOT EXISTS emergency_contact_name VARCHAR(150);
ALTER TABLE patients ADD COLUMN IF NOT EXISTS emergency_contact_phone VARCHAR(30);
ALTER TABLE patients ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS qr_token VARCHAR(64);
ALTER TABLE patients ADD COLUMN IF NOT EXISTS hospital_id UUID REFERENCES hospitals(id) ON DELETE RESTRICT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

UPDATE patients
SET
  mrn = COALESCE(mrn, 'MRN-' || LPAD(id::text, 6, '0')),
  full_name = COALESCE(full_name, name),
  blood_type = COALESCE(blood_type, "bloodGroup")
WHERE mrn IS NULL OR full_name IS NULL OR (blood_type IS NULL AND "bloodGroup" IS NOT NULL);

CREATE UNIQUE INDEX IF NOT EXISTS uq_patients_mrn ON patients(mrn) WHERE mrn IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_patients_qr_token ON patients(qr_token) WHERE qr_token IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_patients_hospital_id ON patients(hospital_id, is_active, created_at DESC);

ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS original_filename VARCHAR(500);
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS stored_filename VARCHAR(500);
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS file_path TEXT;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS file_size_bytes BIGINT;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS mime_type VARCHAR(100);
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS upload_source upload_source NOT NULL DEFAULT 'image';
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS checksum_sha256 VARCHAR(64);
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS preprocessed_path TEXT;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS image_width INTEGER;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS image_height INTEGER;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS status processing_status NOT NULL DEFAULT 'uploaded';
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS raw_ocr_text TEXT;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS ocr_confidence NUMERIC(5,2);
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS ocr_engine VARCHAR(50) DEFAULT 'tesseract.js';
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS ocr_language VARCHAR(20) DEFAULT 'eng';
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS ocr_duration_ms INTEGER;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS error_message TEXT;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS qr_token VARCHAR(64);
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS hospital_id UUID REFERENCES hospitals(id) ON DELETE RESTRICT;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS uq_prescriptions_qr_token ON prescriptions(qr_token) WHERE qr_token IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_prescriptions_hospital_id ON prescriptions(hospital_id, created_at DESC);

ALTER TABLE lab_reports ADD COLUMN IF NOT EXISTS prescription_id INTEGER REFERENCES prescriptions(id) ON DELETE SET NULL;
ALTER TABLE lab_reports ADD COLUMN IF NOT EXISTS test_code VARCHAR(50);
ALTER TABLE lab_reports ADD COLUMN IF NOT EXISTS panel_name VARCHAR(150);
ALTER TABLE lab_reports ADD COLUMN IF NOT EXISTS result_value VARCHAR(50);
ALTER TABLE lab_reports ADD COLUMN IF NOT EXISTS unit VARCHAR(30);
ALTER TABLE lab_reports ADD COLUMN IF NOT EXISTS reference_range VARCHAR(50);
ALTER TABLE lab_reports ADD COLUMN IF NOT EXISTS abnormal_flag lab_abnormal_flag NOT NULL DEFAULT 'normal';
ALTER TABLE lab_reports ADD COLUMN IF NOT EXISTS ordered_by VARCHAR(150);
ALTER TABLE lab_reports ADD COLUMN IF NOT EXISTS performed_by_lab VARCHAR(150);
ALTER TABLE lab_reports ADD COLUMN IF NOT EXISTS report_date DATE NOT NULL DEFAULT CURRENT_DATE;
ALTER TABLE lab_reports ADD COLUMN IF NOT EXISTS notes TEXT;
ALTER TABLE lab_reports ADD COLUMN IF NOT EXISTS hospital_id UUID REFERENCES hospitals(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_lab_reports_hospital_id ON lab_reports(hospital_id, created_at DESC);

ALTER TABLE prescription_uploads ADD COLUMN IF NOT EXISTS hospital_id UUID REFERENCES hospitals(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_prescription_uploads_hospital_id ON prescription_uploads(hospital_id, created_at DESC);

-- Additive multi-tenant & scheduling metadata on Prisma "Doctor" and "Appointment"
ALTER TABLE "Doctor" ADD COLUMN IF NOT EXISTS hospital_id UUID REFERENCES hospitals(id) ON DELETE RESTRICT;
ALTER TABLE "Doctor" ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE "Doctor" ADD COLUMN IF NOT EXISTS available_days TEXT[] NOT NULL DEFAULT ARRAY['monday','tuesday','wednesday','thursday','friday'];
ALTER TABLE "Doctor" ADD COLUMN IF NOT EXISTS slot_times TEXT[] NOT NULL DEFAULT ARRAY['09:00 AM','10:00 AM','11:00 AM','02:00 PM','03:00 PM','04:00 PM'];

ALTER TABLE "Appointment" ADD COLUMN IF NOT EXISTS hospital_id UUID REFERENCES hospitals(id) ON DELETE RESTRICT;
ALTER TABLE "Appointment" ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(64);
ALTER TABLE "Appointment" ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE "Appointment" ADD COLUMN IF NOT EXISTS cancellation_reason TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_prisma_appointment_doctor_slot_active
  ON "Appointment" ("doctorId", (date::date), "timeSlot")
  WHERE UPPER(status) IN ('SCHEDULED', 'CONFIRMED', 'RESCHEDULED', 'IN_PROGRESS');

CREATE UNIQUE INDEX IF NOT EXISTS uq_prisma_appointment_idempotency
  ON "Appointment" ("patientId", idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 5. Dependent enterprise tables (FKs aligned to INTEGER PKs where applicable)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audit_logs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID REFERENCES users(id) ON DELETE SET NULL,
  prescription_id INTEGER REFERENCES prescriptions(id) ON DELETE CASCADE,
  hospital_id     UUID REFERENCES hospitals(id) ON DELETE SET NULL,
  action          audit_action NOT NULL,
  details         JSONB DEFAULT '{}'::jsonb,
  ip_address      VARCHAR(64),
  user_agent      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_prescription_id ON audit_logs(prescription_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_hospital_id ON audit_logs(hospital_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_analyses (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  prescription_id         INTEGER NOT NULL UNIQUE REFERENCES prescriptions(id) ON DELETE CASCADE,
  patient_name            VARCHAR(150),
  patient_name_confidence NUMERIC(4,2),
  doctor_name             VARCHAR(150),
  doctor_name_confidence  NUMERIC(4,2),
  diagnosis               VARCHAR(300),
  diagnosis_confidence    NUMERIC(4,2),
  summary                 TEXT,
  overall_confidence      NUMERIC(4,2) NOT NULL DEFAULT 0,
  risk_level              risk_level NOT NULL DEFAULT 'low',
  medicines_count         INTEGER NOT NULL DEFAULT 0,
  interactions_count      INTEGER NOT NULL DEFAULT 0,
  duplicates_count        INTEGER NOT NULL DEFAULT 0,
  allergy_warnings_count  INTEGER NOT NULL DEFAULT 0,
  contraindications_count INTEGER NOT NULL DEFAULT 0,
  high_risk_count         INTEGER NOT NULL DEFAULT 0,
  analysis_version        VARCHAR(50) NOT NULL DEFAULT 'part2-rule-engine-v1',
  known_allergies_input   TEXT[],
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS extracted_medicines (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  analysis_id   UUID NOT NULL REFERENCES ai_analyses(id) ON DELETE CASCADE,
  raw_text      TEXT NOT NULL,
  medicine_key  VARCHAR(100) NOT NULL,
  generic_name  VARCHAR(150) NOT NULL,
  matched_as    VARCHAR(150),
  match_kind    VARCHAR(20),
  category      VARCHAR(150),
  dosage        VARCHAR(50),
  dosage_amount NUMERIC(10,2),
  dosage_unit   VARCHAR(20),
  frequency     VARCHAR(80),
  frequency_code VARCHAR(20),
  duration      VARCHAR(50),
  duration_days INTEGER,
  route         VARCHAR(30),
  is_high_risk  BOOLEAN NOT NULL DEFAULT false,
  is_controlled BOOLEAN NOT NULL DEFAULT false,
  allergy_class VARCHAR(50),
  confidence    NUMERIC(4,2) NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS drug_interactions_detected (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  analysis_id UUID NOT NULL REFERENCES ai_analyses(id) ON DELETE CASCADE,
  medicine_a  VARCHAR(150) NOT NULL,
  medicine_b  VARCHAR(150) NOT NULL,
  severity    interaction_severity NOT NULL,
  description TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS duplicate_medicine_flags (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  analysis_id      UUID NOT NULL REFERENCES ai_analyses(id) ON DELETE CASCADE,
  medicine_name    VARCHAR(150) NOT NULL,
  occurrence_count INTEGER NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS allergy_warnings (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  analysis_id     UUID NOT NULL REFERENCES ai_analyses(id) ON DELETE CASCADE,
  medicine_name   VARCHAR(150) NOT NULL,
  allergy_class   VARCHAR(100),
  matched_allergy VARCHAR(150),
  severity        interaction_severity NOT NULL DEFAULT 'contraindicated',
  description     TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS contraindication_flags (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  analysis_id   UUID NOT NULL REFERENCES ai_analyses(id) ON DELETE CASCADE,
  medicine_name VARCHAR(150) NOT NULL,
  condition     VARCHAR(150) NOT NULL,
  severity      interaction_severity NOT NULL DEFAULT 'major',
  description   TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS pharmacies (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name           VARCHAR(150) NOT NULL,
  license_number VARCHAR(64) UNIQUE,
  phone          VARCHAR(30),
  email          VARCHAR(255),
  address        TEXT,
  is_active      BOOLEAN NOT NULL DEFAULT true,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO pharmacies (id, name, license_number)
VALUES ('00000000-0000-0000-0000-0000000000f1', 'Medicare Pro In-House Pharmacy', 'INHOUSE-0001')
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS dispensations (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  prescription_id       INTEGER NOT NULL REFERENCES prescriptions(id) ON DELETE CASCADE,
  extracted_medicine_id UUID REFERENCES extracted_medicines(id) ON DELETE SET NULL,
  pharmacy_id           UUID NOT NULL REFERENCES pharmacies(id),
  medicine_name         VARCHAR(150) NOT NULL,
  quantity_prescribed   NUMERIC(10,2),
  quantity_dispensed    NUMERIC(10,2) NOT NULL DEFAULT 0,
  unit                  VARCHAR(20),
  status                dispensation_status NOT NULL DEFAULT 'pending',
  dispensed_by          VARCHAR(150),
  dispensed_at          TIMESTAMPTZ,
  substitution_of       VARCHAR(150),
  notes                 TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS lab_medicine_flags (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_report_id   INTEGER NOT NULL REFERENCES lab_reports(id) ON DELETE CASCADE,
  prescription_id INTEGER NOT NULL REFERENCES prescriptions(id) ON DELETE CASCADE,
  medicine_name   VARCHAR(150) NOT NULL,
  severity        interaction_severity NOT NULL DEFAULT 'moderate',
  description     TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS invoices (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number  VARCHAR(32) NOT NULL UNIQUE,
  patient_id      INTEGER NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  prescription_id INTEGER REFERENCES prescriptions(id) ON DELETE SET NULL,
  hospital_id     UUID REFERENCES hospitals(id) ON DELETE RESTRICT,
  status          invoice_status NOT NULL DEFAULT 'draft',
  currency        VARCHAR(3) NOT NULL DEFAULT 'USD',
  subtotal_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  tax_rate        NUMERIC(5,4) NOT NULL DEFAULT 0,
  tax_amount      NUMERIC(12,2) NOT NULL DEFAULT 0,
  discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  total_amount    NUMERIC(12,2) NOT NULL DEFAULT 0,
  amount_paid     NUMERIC(12,2) NOT NULL DEFAULT 0,
  due_date        DATE,
  notes           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS invoice_line_items (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id   UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  item_type    invoice_line_item_type NOT NULL DEFAULT 'other',
  reference_id UUID,
  description  VARCHAR(300) NOT NULL,
  quantity     NUMERIC(10,2) NOT NULL DEFAULT 1,
  unit_price   NUMERIC(12,2) NOT NULL DEFAULT 0,
  amount       NUMERIC(12,2) NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS price_list (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item_type    invoice_line_item_type NOT NULL,
  item_key     VARCHAR(100) NOT NULL,
  display_name VARCHAR(150) NOT NULL,
  unit_price   NUMERIC(12,2) NOT NULL,
  currency     VARCHAR(3) NOT NULL DEFAULT 'USD',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (item_type, item_key)
);

INSERT INTO price_list (item_type, item_key, display_name, unit_price, currency) VALUES
  ('service', 'consultation_standard', 'Standard Consultation Fee', 25.00, 'USD'),
  ('lab_test', 'lab_test_default', 'Laboratory Test (default)', 15.00, 'USD'),
  ('medicine', 'medicine_default', 'Prescribed Medicine (default unit price)', 5.00, 'USD'),
  ('medicine', 'paracetamol', 'Paracetamol', 2.00, 'USD'),
  ('medicine', 'ibuprofen', 'Ibuprofen', 3.00, 'USD'),
  ('medicine', 'metformin', 'Metformin', 4.50, 'USD'),
  ('medicine', 'amoxicillin', 'Amoxicillin', 6.00, 'USD')
ON CONFLICT (item_type, item_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS medicine_barcodes (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  barcode      VARCHAR(64) NOT NULL UNIQUE,
  item_key     VARCHAR(100) NOT NULL,
  display_name VARCHAR(150) NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS scan_events (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scan_type            scan_type NOT NULL,
  code_value           VARCHAR(128) NOT NULL,
  resolved_entity_type VARCHAR(50),
  resolved_entity_id   TEXT,
  scanned_by           UUID REFERENCES users(id) ON DELETE SET NULL,
  device_info          JSONB DEFAULT '{}'::jsonb,
  was_successful       BOOLEAN NOT NULL DEFAULT false,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS biometric_credentials (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id VARCHAR(255) NOT NULL UNIQUE,
  public_key    TEXT NOT NULL,
  device_label  VARCHAR(150),
  modality      VARCHAR(30) NOT NULL DEFAULT 'platform',
  sign_count    INTEGER NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at  TIMESTAMPTZ,
  revoked_at    TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS biometric_challenges (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose     VARCHAR(30) NOT NULL,
  challenge   VARCHAR(255) NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS clinical_assistant_sessions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  prescription_id INTEGER REFERENCES prescriptions(id) ON DELETE SET NULL,
  patient_id      INTEGER REFERENCES patients(id) ON DELETE SET NULL,
  started_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS clinical_assistant_messages (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id     UUID NOT NULL REFERENCES clinical_assistant_sessions(id) ON DELETE CASCADE,
  role           clinical_message_role NOT NULL,
  content        TEXT NOT NULL,
  provider       VARCHAR(50),
  grounding_refs JSONB DEFAULT '[]'::jsonb,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notifications (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category    VARCHAR(50) NOT NULL,
  title       VARCHAR(200) NOT NULL,
  body        TEXT,
  entity_type VARCHAR(50),
  entity_id   TEXT,
  priority    VARCHAR(10) NOT NULL DEFAULT 'normal',
  read_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id          UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  channels         JSONB NOT NULL DEFAULT '["in_app"]'::jsonb,
  categories_muted JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS approval_requests (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type   VARCHAR(50) NOT NULL,
  entity_id     TEXT NOT NULL,
  action        VARCHAR(100) NOT NULL,
  requested_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  required_role VARCHAR(50),
  payload       JSONB DEFAULT '{}'::jsonb,
  reason        TEXT,
  status        approval_status NOT NULL DEFAULT 'pending',
  decided_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  decision_note TEXT,
  decided_at    TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS approval_actions (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  approval_request_id UUID NOT NULL REFERENCES approval_requests(id) ON DELETE CASCADE,
  actor_id            UUID REFERENCES users(id) ON DELETE SET NULL,
  action              VARCHAR(30) NOT NULL,
  note                TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS entity_versions (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type    VARCHAR(50) NOT NULL,
  entity_id      TEXT NOT NULL,
  version_number INTEGER NOT NULL,
  payload        JSONB NOT NULL DEFAULT '{}'::jsonb,
  changed_by     UUID REFERENCES users(id) ON DELETE SET NULL,
  change_reason  VARCHAR(200),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_type, entity_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_entity_versions_entity ON entity_versions(entity_type, entity_id);

-- -----------------------------------------------------------------------------
-- 6. Automatic updated_at triggers (idempotent)
-- -----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_hospitals_updated_at ON hospitals;
CREATE TRIGGER trg_hospitals_updated_at
BEFORE UPDATE ON hospitals
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_patients_updated_at ON patients;
CREATE TRIGGER trg_patients_updated_at
BEFORE UPDATE ON patients
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_prescriptions_updated_at ON prescriptions;
CREATE TRIGGER trg_prescriptions_updated_at
BEFORE UPDATE ON prescriptions
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_ai_analyses_updated_at ON ai_analyses;
CREATE TRIGGER trg_ai_analyses_updated_at
BEFORE UPDATE ON ai_analyses
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_dispensations_updated_at ON dispensations;
CREATE TRIGGER trg_dispensations_updated_at
BEFORE UPDATE ON dispensations
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_invoices_updated_at ON invoices;
CREATE TRIGGER trg_invoices_updated_at
BEFORE UPDATE ON invoices
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
