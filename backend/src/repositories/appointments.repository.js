import pool from '../config/db.js';
import {
  beginTransaction,
  commitTransaction,
  rollbackTransaction,
} from '../db/transaction.js';

export { beginTransaction, commitTransaction, rollbackTransaction };

export async function hasPrismaAppointmentTables(runner) {
  const res = await runner.query(
    `SELECT to_regclass('public."Appointment"') IS NOT NULL AS has_prisma`
  );
  return res?.rows?.[0]?.has_prisma === true;
}

// ---------------------------------------------------------------------
// Doctors & availability
// ---------------------------------------------------------------------
export async function queryPrismaDoctors(runner, conditions, values) {
  const { rows } = await runner.query(
    `SELECT id, hospital_id, name, specialization, department, available_days, slot_times
     FROM "Doctor"
     WHERE ${conditions.join(' AND ')}
     ORDER BY name ASC`,
    values
  );
  return rows;
}

export async function queryLegacyDoctors(runner, conditions, values) {
  const { rows } = await runner.query(
    `SELECT id, tenant_id, full_name, specialty, department, available_days, slot_times, is_active
     FROM doctors
     WHERE ${conditions.join(' AND ')}
     ORDER BY full_name ASC`,
    values
  );
  return rows;
}

export async function queryPrismaSpecialties(runner, conditions, values) {
  const { rows } = await runner.query(
    `SELECT DISTINCT specialization AS specialty FROM "Doctor" WHERE ${conditions.join(' AND ')} ORDER BY specialization ASC`,
    values
  );
  return rows.map((r) => r.specialty);
}

export async function queryLegacySpecialties(runner, tenantId) {
  const { rows } = await runner.query(
    `SELECT DISTINCT specialty FROM doctors WHERE tenant_id = $1 AND is_active = true ORDER BY specialty ASC`,
    [tenantId]
  );
  return rows.map((r) => r.specialty);
}

export async function queryPrismaAvailabilityDoctors(runner, conditions, values) {
  const { rows } = await runner.query(
    `SELECT id, name, specialization, slot_times FROM "Doctor" WHERE ${conditions.join(' AND ')} ORDER BY name ASC`,
    values
  );
  return rows;
}

export async function queryPrismaBookedSlots(runner, doctorIds, normalizedDate) {
  const { rows } = await runner.query(
    `SELECT "doctorId", "timeSlot"
     FROM "Appointment"
     WHERE "doctorId" = ANY($1::text[])
       AND date::date = $2::date
       AND UPPER(status) IN ('SCHEDULED', 'CONFIRMED', 'RESCHEDULED', 'IN_PROGRESS')`,
    [doctorIds, normalizedDate]
  );
  return rows;
}

export async function queryLegacyAvailabilityDoctors(runner, conditions, values) {
  const { rows } = await runner.query(
    `SELECT id, full_name, specialty, slot_times FROM doctors WHERE ${conditions.join(' AND ')} ORDER BY full_name ASC`,
    values
  );
  return rows;
}

export async function queryLegacyBookedSlots(runner, tenantId, doctorIds, normalizedDate) {
  const { rows } = await runner.query(
    `SELECT doctor_id, appointment_time
     FROM appointments
     WHERE tenant_id = $1
       AND doctor_id = ANY($2::uuid[])
       AND appointment_date = $3::date
       AND status IN ('scheduled', 'confirmed', 'rescheduled')`,
    [tenantId, doctorIds, normalizedDate]
  );
  return rows;
}

// ---------------------------------------------------------------------
// Booking
// ---------------------------------------------------------------------
export async function findPrismaAppointmentByIdempotency(runner, patientId, idempotencyKey) {
  const { rows } = await runner.query(
    `SELECT a.*, d.name AS doctor_name, d.specialization AS specialty
     FROM "Appointment" a
     JOIN "Doctor" d ON d.id = a."doctorId"
     WHERE a."patientId" = $1 AND a.idempotency_key = $2`,
    [patientId, idempotencyKey]
  );
  return rows;
}

export async function findLegacyAppointmentByIdempotency(runner, tenantId, patientId, idempotencyKey) {
  const { rows } = await runner.query(
    `SELECT a.*, d.full_name AS doctor_name, d.specialty
     FROM appointments a
     JOIN doctors d ON d.id = a.doctor_id
     WHERE a.tenant_id = $1 AND a.patient_id = $2 AND a.idempotency_key = $3`,
    [tenantId, patientId, idempotencyKey]
  );
  return rows;
}

export async function findPrismaDoctorById(runner, conditions, values, doctorId) {
  values.push(doctorId);
  const { rows } = await runner.query(
    `SELECT id, name, specialization FROM "Doctor" WHERE ${conditions.join(' AND ')} AND id = $${values.length}`,
    values
  );
  return rows;
}

export async function findPrismaDoctorsByName(runner, conditions, values, doctorName) {
  values.push(`%${doctorName.trim()}%`);
  const { rows } = await runner.query(
    `SELECT id, name, specialization FROM "Doctor" WHERE ${conditions.join(' AND ')} AND LOWER(name) LIKE LOWER($${values.length}) ORDER BY name ASC LIMIT 2`,
    values
  );
  return rows;
}

export async function findPrismaDoctorsBySpecialty(runner, conditions, values, specialty) {
  values.push(specialty.trim());
  const { rows } = await runner.query(
    `SELECT id, name, specialization FROM "Doctor" WHERE ${conditions.join(' AND ')} AND LOWER(specialization) = LOWER($${values.length}) ORDER BY name ASC LIMIT 2`,
    values
  );
  return rows;
}

export async function findLegacyDoctorById(runner, doctorId, tenantId) {
  const { rows } = await runner.query(
    `SELECT id, full_name, specialty FROM doctors WHERE id = $1 AND tenant_id = $2 AND is_active = true`,
    [doctorId, tenantId]
  );
  return rows;
}

export async function findLegacyDoctorByName(runner, tenantId, namePattern) {
  const { rows } = await runner.query(
    `SELECT id, full_name, specialty FROM doctors WHERE tenant_id = $1 AND LOWER(full_name) LIKE LOWER($2) AND is_active = true ORDER BY full_name ASC LIMIT 2`,
    [tenantId, namePattern]
  );
  return rows;
}

export async function findLegacyDoctorBySpecialty(runner, tenantId, specialty) {
  const { rows } = await runner.query(
    `SELECT id, full_name, specialty FROM doctors WHERE tenant_id = $1 AND LOWER(specialty) = LOWER($2) AND is_active = true ORDER BY full_name ASC LIMIT 2`,
    [tenantId, specialty]
  );
  return rows;
}

export async function findPrismaSlotConflict(runner, doctorId, normalizedDate, normalizedTime, excludeId = null) {
  const params = [doctorId, normalizedDate, normalizedTime];
  let sql = `SELECT id FROM "Appointment"
     WHERE "doctorId" = $1 AND date::date = $2::date
       AND LOWER("timeSlot") = LOWER($3)`;
  if (excludeId) {
    params.push(excludeId);
    sql += ` AND id <> $${params.length}`;
  }
  sql += ` AND UPPER(status) IN ('SCHEDULED', 'CONFIRMED', 'RESCHEDULED', 'IN_PROGRESS') FOR UPDATE`;
  const { rows } = await runner.query(sql, params);
  return rows;
}

export async function findLegacySlotConflict(runner, tenantId, doctorId, normalizedDate, normalizedTime, excludeId = null) {
  const params = [tenantId, doctorId, normalizedDate, normalizedTime];
  let sql = `SELECT id FROM appointments
     WHERE tenant_id = $1 AND doctor_id = $2 AND appointment_date = $3::date
       AND LOWER(appointment_time) = LOWER($4)`;
  if (excludeId) {
    params.push(excludeId);
    sql += ` AND id <> $${params.length}`;
  }
  sql += ` AND status IN ('scheduled', 'confirmed', 'rescheduled') FOR UPDATE`;
  const { rows } = await runner.query(sql, params);
  return rows;
}

export async function insertPrismaAppointment(
  runner,
  { patientId, doctorId, normalizedDate, normalizedTime, reason, hospitalId, idempotencyKey, actorUserId }
) {
  const { rows } = await runner.query(
    `INSERT INTO "Appointment" (
       id, "patientId", "doctorId", date, "timeSlot", status, reason,
       "createdAt", "updatedAt", hospital_id, idempotency_key, created_by
     ) VALUES (
       gen_random_uuid()::text, $1, $2, $3::timestamp, $4, 'CONFIRMED', $5,
       now(), now(), $6, $7, $8
     ) RETURNING *`,
    [
      patientId,
      doctorId,
      normalizedDate,
      normalizedTime,
      reason || null,
      hospitalId,
      idempotencyKey || null,
      actorUserId || null,
    ]
  );
  return rows[0];
}

export async function insertLegacyAppointment(
  runner,
  { tenantId, patientId, doctorId, normalizedDate, normalizedTime, reason, idempotencyKey, actorUserId }
) {
  const { rows } = await runner.query(
    `INSERT INTO appointments (
       tenant_id, patient_id, doctor_id, appointment_date, appointment_time,
       status, reason, idempotency_key, created_by
     ) VALUES ($1, $2, $3, $4::date, $5, 'confirmed', $6, $7, $8)
     RETURNING *`,
    [
      tenantId,
      patientId,
      doctorId,
      normalizedDate,
      normalizedTime,
      reason || null,
      idempotencyKey || null,
      actorUserId || null,
    ]
  );
  return rows[0];
}

// ---------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------
export async function listPrismaAppointments(runner, conditions, values) {
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await runner.query(
    `SELECT a.*, d.name AS doctor_name, d.specialization AS specialty
     FROM "Appointment" a
     JOIN "Doctor" d ON d.id = a."doctorId"
     ${where}
     ORDER BY a.date ASC, a."timeSlot" ASC`,
    values
  );
  return rows;
}

export async function findPrismaAppointmentById(runner, appointmentId, tenantId, buildTenantCondition) {
  const values = [appointmentId];
  const conds = [`a.id = $${values.length}`];
  const tenantCond = buildTenantCondition('a.hospital_id', tenantId, values);
  if (tenantCond) conds.push(tenantCond);
  const { rows } = await runner.query(
    `SELECT a.*, d.name AS doctor_name, d.specialization AS specialty
     FROM "Appointment" a
     JOIN "Doctor" d ON d.id = a."doctorId"
     WHERE ${conds.join(' AND ')}`,
    values
  );
  return rows;
}

export async function listLegacyAppointments(runner, conditions, values) {
  const { rows } = await runner.query(
    `SELECT a.*, d.full_name AS doctor_name, d.specialty
     FROM appointments a
     JOIN doctors d ON d.id = a.doctor_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY a.appointment_date ASC, a.appointment_time ASC`,
    values
  );
  return rows;
}

export async function findLegacyAppointmentById(runner, appointmentId, tenantId) {
  const { rows } = await runner.query(
    `SELECT a.*, d.full_name AS doctor_name, d.specialty
     FROM appointments a
     JOIN doctors d ON d.id = a.doctor_id
     WHERE a.id = $1 AND a.tenant_id = $2`,
    [appointmentId, tenantId]
  );
  return rows;
}

// ---------------------------------------------------------------------
// Cancel / reschedule
// ---------------------------------------------------------------------
export async function lockPrismaAppointment(runner, conds, vals) {
  const { rows } = await runner.query(
    `SELECT * FROM "Appointment" WHERE ${conds.join(' AND ')} FOR UPDATE`,
    vals
  );
  return rows;
}

export async function lockLegacyAppointment(runner, appointmentId, tenantId) {
  const { rows } = await runner.query(
    `SELECT * FROM appointments WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
    [appointmentId, tenantId]
  );
  return rows;
}

export async function cancelPrismaAppointment(runner, appointmentId, reason) {
  const { rows } = await runner.query(
    `UPDATE "Appointment" SET status = 'CANCELLED', cancellation_reason = COALESCE($2, cancellation_reason), "updatedAt" = now() WHERE id = $1 RETURNING *`,
    [appointmentId, reason || null]
  );
  return rows[0];
}

export async function cancelLegacyAppointment(runner, appointmentId, tenantId, reason) {
  const { rows } = await runner.query(
    `UPDATE appointments SET status = 'cancelled', cancellation_reason = COALESCE($3, cancellation_reason) WHERE id = $1 AND tenant_id = $2 RETURNING *`,
    [appointmentId, tenantId, reason || null]
  );
  return rows[0];
}

export async function updatePrismaAppointmentSchedule(runner, appointmentId, normalizedDate, normalizedTime) {
  const { rows } = await runner.query(
    `UPDATE "Appointment"
     SET date = $1::timestamp, "timeSlot" = $2, status = 'RESCHEDULED', "updatedAt" = now()
     WHERE id = $3
     RETURNING *`,
    [normalizedDate, normalizedTime, appointmentId]
  );
  return rows[0];
}

export async function updateLegacyAppointmentSchedule(runner, appointmentId, tenantId, normalizedDate, normalizedTime) {
  const { rows } = await runner.query(
    `UPDATE appointments
     SET appointment_date = $1::date, appointment_time = $2, status = 'rescheduled'
     WHERE id = $3 AND tenant_id = $4
     RETURNING *`,
    [normalizedDate, normalizedTime, appointmentId, tenantId]
  );
  return rows[0];
}

export async function findRescheduleIdempotencyRecord(runner, tenantId, appointmentId, idempotencyKey) {
  const res = await runner.query(
    `SELECT payload_hash, response_snapshot
     FROM public.appointment_reschedule_idempotency
     WHERE tenant_id = $1 AND appointment_id = $2 AND idempotency_key = $3
       AND expires_at > now()
     LIMIT 1`,
    [String(tenantId), String(appointmentId), idempotencyKey]
  );
  return res.rows[0] || null;
}

export async function insertRescheduleIdempotencyRecord(
  runner,
  { tenantId, appointmentId, idempotencyKey, payloadHash, normalizedDate, normalizedTime, serialized }
) {
  await runner.query(
    `INSERT INTO public.appointment_reschedule_idempotency (
       tenant_id, appointment_id, idempotency_key, payload_hash,
       target_date, target_time, status, response_snapshot
     ) VALUES ($1, $2, $3, $4, $5::date, $6, 'completed', $7::jsonb)`,
    [
      String(tenantId),
      String(appointmentId),
      idempotencyKey,
      payloadHash,
      normalizedDate,
      normalizedTime,
      JSON.stringify(serialized),
    ]
  );
}

export async function deleteExpiredRescheduleIdempotency(runner, batchSize) {
  const deleted = await runner.query(
    `DELETE FROM public.appointment_reschedule_idempotency
     WHERE id IN (
       SELECT id
       FROM public.appointment_reschedule_idempotency
       WHERE expires_at <= now()
       ORDER BY expires_at ASC
       LIMIT $1
     )`,
    [batchSize]
  );
  return deleted.rowCount || 0;
}

export async function countExpiredRescheduleIdempotency(runner = pool) {
  const remaining = await runner.query(
    `SELECT COUNT(*)::int AS cnt
     FROM public.appointment_reschedule_idempotency
     WHERE expires_at <= now()`
  );
  return remaining.rows[0]?.cnt ?? 0;
}
