-- =========================================================
-- MEDICARE PRO — PostgreSQL Schema (Part 4: Doctors & Appointments)
-- Safe, additive, idempotent migration extending Part 1-3B schemas.
-- =========================================================

-- Extend audit_action enum safely
ALTER TYPE audit_action ADD VALUE IF NOT EXISTS 'DOCTOR_VIEWED';
ALTER TYPE audit_action ADD VALUE IF NOT EXISTS 'APPOINTMENT_BOOKED';
ALTER TYPE audit_action ADD VALUE IF NOT EXISTS 'APPOINTMENT_CANCELLED';
ALTER TYPE audit_action ADD VALUE IF NOT EXISTS 'APPOINTMENT_RESCHEDULED';

-- ---------------------------------------------------------
-- DOCTORS DIRECTORY
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS doctors (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  user_id        UUID REFERENCES users(id) ON DELETE SET NULL,
  full_name      VARCHAR(150) NOT NULL,
  specialty      VARCHAR(100) NOT NULL,
  department     VARCHAR(100),
  available_days TEXT[] NOT NULL DEFAULT ARRAY['monday','tuesday','wednesday','thursday','friday'],
  slot_times     TEXT[] NOT NULL DEFAULT ARRAY['09:00 AM','10:00 AM','11:00 AM','02:00 PM','03:00 PM','04:00 PM'],
  is_active      BOOLEAN NOT NULL DEFAULT true,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_doctors_tenant_specialty ON doctors(tenant_id, LOWER(specialty));
CREATE INDEX IF NOT EXISTS idx_doctors_name ON doctors(LOWER(full_name));
CREATE INDEX IF NOT EXISTS idx_doctors_active ON doctors(is_active);

DROP TRIGGER IF EXISTS trg_doctors_updated_at ON doctors;
CREATE TRIGGER trg_doctors_updated_at
BEFORE UPDATE ON doctors
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------
-- APPOINTMENTS (with double-booking & idempotency protection)
-- ---------------------------------------------------------
DO $$ BEGIN
  CREATE TYPE appointment_status AS ENUM ('scheduled', 'confirmed', 'cancelled', 'rescheduled', 'completed');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS appointments (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  patient_id       UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  doctor_id        UUID NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
  appointment_date DATE NOT NULL,
  appointment_time VARCHAR(20) NOT NULL,
  status              appointment_status NOT NULL DEFAULT 'scheduled',
  reason              TEXT,
  cancellation_reason TEXT,
  idempotency_key     VARCHAR(64),
  created_by       UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_appointments_tenant_patient ON appointments(tenant_id, patient_id);
CREATE INDEX IF NOT EXISTS idx_appointments_doctor_date ON appointments(doctor_id, appointment_date);

-- Prevent double-booking the same doctor at the same date & time for active appointments
CREATE UNIQUE INDEX IF NOT EXISTS uq_appointments_doctor_slot_active
  ON appointments (tenant_id, doctor_id, appointment_date, appointment_time)
  WHERE status IN ('scheduled', 'confirmed', 'rescheduled');

-- Database-level idempotency protection for duplicate booking submissions
CREATE UNIQUE INDEX IF NOT EXISTS uq_appointments_idempotency
  ON appointments (tenant_id, patient_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

DROP TRIGGER IF EXISTS trg_appointments_updated_at ON appointments;
CREATE TRIGGER trg_appointments_updated_at
BEFORE UPDATE ON appointments
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS public.appointment_reschedule_idempotency (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         TEXT NOT NULL,
  appointment_id    TEXT NOT NULL,
  idempotency_key   VARCHAR(255) NOT NULL,
  payload_hash      VARCHAR(64) NOT NULL,
  target_date       DATE NOT NULL,
  target_time       VARCHAR(32) NOT NULL,
  status            VARCHAR(32) NOT NULL DEFAULT 'completed',
  response_snapshot JSONB NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at        TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '24 hours')
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_appt_resched_idem_key
  ON public.appointment_reschedule_idempotency (tenant_id, appointment_id, idempotency_key);

CREATE INDEX IF NOT EXISTS idx_appt_resched_idem_expires
  ON public.appointment_reschedule_idempotency (expires_at);
