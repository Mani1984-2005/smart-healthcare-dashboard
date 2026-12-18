-- =============================================================================
-- MediCare Pro — Phase 1.1: Transactional Reschedule Idempotency Table
-- =============================================================================
-- Additive, idempotent migration. Safe to run as `medicare_migrator` on
-- reconciled PostgreSQL databases without altering `reconcile_medicare_pro.sql`.
-- Works uniformly for both Prisma `"Appointment"` (TEXT ID) and SQL
-- `appointments` (UUID ID).
-- =============================================================================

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

DO $$
BEGIN
  REVOKE ALL ON TABLE public.appointment_reschedule_idempotency FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'medicare_app') THEN
    GRANT SELECT, INSERT ON TABLE public.appointment_reschedule_idempotency TO medicare_app;
  END IF;
END
$$;
