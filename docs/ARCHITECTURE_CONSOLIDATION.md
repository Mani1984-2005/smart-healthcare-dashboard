# MediCare Pro — Canonical vs. Legacy Module Ownership (Phase 1 Gap 5)

**Canonical Voice Intelligence:** `medicare-voice-intelligence/`  
**Legacy Voice Intelligence (DEPRECATED):** `voice-intelligence/`  
**Archived Course/Phase Snapshots (DEPRECATED):** `part1/`, `part2/`, `part3a/`, `part3b/`, `part3c/`

---

## 1. Voice Intelligence Ownership
- **Active runtime & tests:** `medicare-voice-intelligence/` is the sole canonical Voice Intelligence service (`158` passing pytest tests, Stage 1 integration correctness, Stage 2 SQLite persistence, RS256/JWKS fail-closed security, query-param + body cancellation reason, and reschedule `Idempotency-Key`).
- **Legacy `voice-intelligence/`:** Retained in-tree temporarily for historical reference only; **do not start or route production traffic to `voice-intelligence/`**.

## 2. Dual Doctor & Appointment Schema Compatibility (`backend/src/services/appointments.service.js`)
- **Production PostgreSQL (`medicare_pro`):** Uses Prisma PascalCase tables `"Doctor"` and `"Appointment"` (integer `patientId`, text `id`, `hospital_id` tenant column).
- **Embedded PGlite / Legacy SQL Schema (`schema_appointments.sql`):** Uses snake_case `doctors` and `appointments` tables (UUID `id`, `tenant_id`).
- `appointments.service.js` detects `"Doctor"` / `"Appointment"` via `usesPrismaAppointmentTables(dbPool)` and preserves both branches so production PostgreSQL and PGlite test suites both operate safely without destructive migrations.
