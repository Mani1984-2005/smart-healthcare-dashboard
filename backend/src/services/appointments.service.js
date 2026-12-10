import defaultPool from '../config/db.js';
import { AppError } from '../utils/AppError.js';

export const DEFAULT_TENANT_ID = '00000000-0000-0000-0000-000000000000';
const STAFF_ROLES = new Set(['admin', 'doctor', 'nurse', 'receptionist', 'system']);

export function resolveTenantId(actor) {
  return actor?.tenantId || DEFAULT_TENANT_ID;
}

export function isStaffActor(actor) {
  const roles = actor?.roles || [];
  return roles.some((r) => STAFF_ROLES.has(String(r).toLowerCase()));
}

export function normalizeAppointmentDate(rawDate) {
  if (!rawDate || typeof rawDate !== 'string') {
    throw AppError.badRequest('"date" is required.');
  }
  const trimmed = rawDate.trim().toLowerCase();
  const today = new Date();
  if (trimmed === 'today') {
    return today.toISOString().slice(0, 10);
  }
  if (trimmed === 'tomorrow') {
    const t = new Date(today.getTime() + 86400000);
    return t.toISOString().slice(0, 10);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  const parsed = new Date(rawDate);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  throw AppError.badRequest(`Invalid appointment date format: "${rawDate}". Use YYYY-MM-DD, today, or tomorrow.`);
}

export async function listDoctors({ tenantId = DEFAULT_TENANT_ID, specialty, name }, dbPool = defaultPool) {
  const conditions = ['tenant_id = $1', 'is_active = true'];
  const values = [tenantId];
  let idx = 2;

  if (specialty && String(specialty).trim()) {
    conditions.push(`LOWER(specialty) = LOWER($${idx++})`);
    values.push(String(specialty).trim());
  }
  if (name && String(name).trim()) {
    conditions.push(`LOWER(full_name) LIKE LOWER($${idx++})`);
    values.push(`%${String(name).trim()}%`);
  }

  const sql = `
    SELECT id, tenant_id, full_name, specialty, department, available_days, slot_times, is_active
    FROM doctors
    WHERE ${conditions.join(' AND ')}
    ORDER BY full_name ASC
  `;
  const { rows } = await dbPool.query(sql, values);
  return rows.map((d) => ({
    id: d.id,
    tenantId: d.tenant_id,
    name: d.full_name,
    specialty: d.specialty,
    department: d.department,
    availableDays: d.available_days || [],
    slots: d.slot_times || [],
  }));
}

export async function listSpecialties({ tenantId = DEFAULT_TENANT_ID }, dbPool = defaultPool) {
  const { rows } = await dbPool.query(
    `SELECT DISTINCT specialty FROM doctors WHERE tenant_id = $1 AND is_active = true ORDER BY specialty ASC`,
    [tenantId]
  );
  return rows.map((r) => r.specialty);
}

export async function checkAvailability(
  { tenantId = DEFAULT_TENANT_ID, specialty, doctorId, date },
  dbPool = defaultPool
) {
  const normalizedDate = normalizeAppointmentDate(date || 'tomorrow');
  const conditions = ['tenant_id = $1', 'is_active = true'];
  const values = [tenantId];
  let idx = 2;

  if (doctorId) {
    conditions.push(`id = $${idx++}`);
    values.push(doctorId);
  }
  if (specialty) {
    conditions.push(`LOWER(specialty) = LOWER($${idx++})`);
    values.push(String(specialty).trim());
  }

  const doctorsRes = await dbPool.query(
    `SELECT id, full_name, specialty, slot_times FROM doctors WHERE ${conditions.join(' AND ')} ORDER BY full_name ASC`,
    values
  );
  if (doctorsRes.rows.length === 0) {
    return [];
  }

  const doctorIds = doctorsRes.rows.map((d) => d.id);
  const bookedRes = await dbPool.query(
    `SELECT doctor_id, appointment_time
     FROM appointments
     WHERE tenant_id = $1
       AND doctor_id = ANY($2::uuid[])
       AND appointment_date = $3::date
       AND status IN ('scheduled', 'confirmed', 'rescheduled')`,
    [tenantId, doctorIds, normalizedDate]
  );

  const bookedByDoc = new Map();
  for (const row of bookedRes.rows) {
    if (!bookedByDoc.has(row.doctor_id)) bookedByDoc.set(row.doctor_id, new Set());
    bookedByDoc.get(row.doctor_id).add(row.appointment_time.toLowerCase());
  }

  return doctorsRes.rows
    .map((doc) => {
      const taken = bookedByDoc.get(doc.id) || new Set();
      const openSlots = (doc.slot_times || []).filter((s) => !taken.has(String(s).toLowerCase()));
      return {
        id: doc.id,
        name: doc.full_name,
        specialty: doc.specialty,
        date: normalizedDate,
        slots: openSlots,
      };
    })
    .filter((d) => d.slots.length > 0);
}

export async function bookAppointment(
  {
    tenantId = DEFAULT_TENANT_ID,
    patientId,
    doctorId,
    doctorName,
    specialty,
    date,
    time,
    reason,
    idempotencyKey,
    actorUserId,
  },
  dbPool = defaultPool
) {
  if (!patientId) throw AppError.badRequest('"patientId" is required.');
  if (!time || !String(time).trim()) throw AppError.badRequest('"time" is required.');

  const normalizedDate = normalizeAppointmentDate(date);
  const normalizedTime = String(time).trim();
  const client = await dbPool.connect();

  try {
    await client.query('BEGIN');

    // 1. Idempotency check
    if (idempotencyKey) {
      const dup = await client.query(
        `SELECT a.*, d.full_name AS doctor_name, d.specialty
         FROM appointments a
         JOIN doctors d ON d.id = a.doctor_id
         WHERE a.tenant_id = $1 AND a.patient_id = $2 AND a.idempotency_key = $3`,
        [tenantId, patientId, idempotencyKey]
      );
      if (dup.rows.length > 0) {
        await client.query('COMMIT');
        return { appointment: serializeAppointment(dup.rows[0]), idempotentReplay: true };
      }
    }

    // 2. Resolve doctor within same tenant
    let targetDoctor;
    if (doctorId) {
      const dRes = await client.query(
        `SELECT id, full_name, specialty FROM doctors WHERE id = $1 AND tenant_id = $2 AND is_active = true`,
        [doctorId, tenantId]
      );
      targetDoctor = dRes.rows[0];
    } else if (doctorName) {
      const dRes = await client.query(
        `SELECT id, full_name, specialty FROM doctors WHERE tenant_id = $1 AND LOWER(full_name) LIKE LOWER($2) AND is_active = true LIMIT 1`,
        [tenantId, `%${doctorName.trim()}%`]
      );
      targetDoctor = dRes.rows[0];
    } else if (specialty) {
      const dRes = await client.query(
        `SELECT id, full_name, specialty FROM doctors WHERE tenant_id = $1 AND LOWER(specialty) = LOWER($2) AND is_active = true ORDER BY full_name ASC LIMIT 1`,
        [tenantId, specialty.trim()]
      );
      targetDoctor = dRes.rows[0];
    }

    if (!targetDoctor) {
      throw AppError.notFound('Requested doctor or specialty is not available.');
    }

    // 3. Check slot conflict with row-level lock
    const conflict = await client.query(
      `SELECT id FROM appointments
       WHERE tenant_id = $1 AND doctor_id = $2 AND appointment_date = $3::date
         AND LOWER(appointment_time) = LOWER($4)
         AND status IN ('scheduled', 'confirmed', 'rescheduled')
       FOR UPDATE`,
      [tenantId, targetDoctor.id, normalizedDate, normalizedTime]
    );
    if (conflict.rows.length > 0) {
      throw AppError.conflict('Selected doctor slot is already booked.');
    }

    // 4. Insert appointment
    const insertRes = await client.query(
      `INSERT INTO appointments (
         tenant_id, patient_id, doctor_id, appointment_date, appointment_time,
         status, reason, idempotency_key, created_by
       ) VALUES ($1, $2, $3, $4::date, $5, 'confirmed', $6, $7, $8)
       RETURNING *`,
      [
        tenantId,
        patientId,
        targetDoctor.id,
        normalizedDate,
        normalizedTime,
        reason || null,
        idempotencyKey || null,
        actorUserId || null,
      ]
    );

    await client.query('COMMIT');
    const created = {
      ...insertRes.rows[0],
      doctor_name: targetDoctor.full_name,
      specialty: targetDoctor.specialty,
    };
    return { appointment: serializeAppointment(created), idempotentReplay: false };
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') {
      throw AppError.conflict('Selected appointment slot is already booked.');
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function listAppointments(
  { tenantId = DEFAULT_TENANT_ID, patientId, appointmentId, actor },
  dbPool = defaultPool
) {
  const staff = isStaffActor(actor);
  const effectivePatientId = staff ? patientId : (actor?.patientId || actor?.id);
  if (!staff && patientId && patientId !== effectivePatientId) {
    throw new AppError('Forbidden: patients cannot access another patient\'s appointments.', 403, 'FORBIDDEN');
  }

  if (appointmentId) {
    const { rows } = await dbPool.query(
      `SELECT a.*, d.full_name AS doctor_name, d.specialty
       FROM appointments a
       JOIN doctors d ON d.id = a.doctor_id
       WHERE a.id = $1 AND a.tenant_id = $2`,
      [appointmentId, tenantId]
    );
    if (rows.length === 0) throw AppError.notFound('Appointment not found.');
    const appt = rows[0];
    if (!staff && appt.patient_id !== effectivePatientId) {
      throw new AppError('Forbidden: you do not own this appointment.', 403, 'FORBIDDEN');
    }
    return serializeAppointment(appt);
  }

  const conditions = ['a.tenant_id = $1'];
  const values = [tenantId];
  let idx = 2;
  if (effectivePatientId) {
    conditions.push(`a.patient_id = $${idx++}`);
    values.push(effectivePatientId);
  }

  const { rows } = await dbPool.query(
    `SELECT a.*, d.full_name AS doctor_name, d.specialty
     FROM appointments a
     JOIN doctors d ON d.id = a.doctor_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY a.appointment_date ASC, a.appointment_time ASC`,
    values
  );
  return rows.map(serializeAppointment);
}

export async function cancelAppointment(
  { tenantId = DEFAULT_TENANT_ID, appointmentId, actor },
  dbPool = defaultPool
) {
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT * FROM appointments WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [appointmentId, tenantId]
    );
    if (rows.length === 0) throw AppError.notFound('Appointment not found.');
    const existing = rows[0];

    if (!isStaffActor(actor) && existing.patient_id !== (actor?.patientId || actor?.id)) {
      throw new AppError('Forbidden: cannot cancel another patient\'s appointment.', 403, 'FORBIDDEN');
    }
    if (existing.status === 'cancelled') {
      throw AppError.conflict('Appointment is already cancelled.');
    }

    const updated = await client.query(
      `UPDATE appointments SET status = 'cancelled' WHERE id = $1 AND tenant_id = $2 RETURNING *`,
      [appointmentId, tenantId]
    );
    await client.query('COMMIT');
    return serializeAppointment(updated.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function rescheduleAppointment(
  { tenantId = DEFAULT_TENANT_ID, appointmentId, date, time, actor },
  dbPool = defaultPool
) {
  if (!time || !String(time).trim()) throw AppError.badRequest('"time" is required.');
  const normalizedDate = normalizeAppointmentDate(date);
  const normalizedTime = String(time).trim();

  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT * FROM appointments WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [appointmentId, tenantId]
    );
    if (rows.length === 0) throw AppError.notFound('Appointment not found.');
    const existing = rows[0];

    if (!isStaffActor(actor) && existing.patient_id !== (actor?.patientId || actor?.id)) {
      throw new AppError('Forbidden: cannot reschedule another patient\'s appointment.', 403, 'FORBIDDEN');
    }
    if (existing.status === 'cancelled') {
      throw AppError.conflict('Cancelled appointments cannot be rescheduled.');
    }

    const conflict = await client.query(
      `SELECT id FROM appointments
       WHERE tenant_id = $1 AND doctor_id = $2 AND appointment_date = $3::date
         AND LOWER(appointment_time) = LOWER($4)
         AND id <> $5
         AND status IN ('scheduled', 'confirmed', 'rescheduled')
       FOR UPDATE`,
      [tenantId, existing.doctor_id, normalizedDate, normalizedTime, appointmentId]
    );
    if (conflict.rows.length > 0) {
      throw AppError.conflict('Requested new time slot is already booked.');
    }

    const updated = await client.query(
      `UPDATE appointments
       SET appointment_date = $1::date, appointment_time = $2, status = 'rescheduled'
       WHERE id = $3 AND tenant_id = $4
       RETURNING *`,
      [normalizedDate, normalizedTime, appointmentId, tenantId]
    );
    await client.query('COMMIT');
    return serializeAppointment(updated.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') {
      throw AppError.conflict('Requested new time slot is already booked.');
    }
    throw err;
  } finally {
    client.release();
  }
}

export function serializeAppointment(a) {
  if (!a) return null;
  return {
    id: a.id,
    tenantId: a.tenant_id,
    patientId: a.patient_id,
    doctorId: a.doctor_id,
    doctorName: a.doctor_name || null,
    specialty: a.specialty || null,
    date: a.appointment_date instanceof Date
      ? a.appointment_date.toISOString().slice(0, 10)
      : a.appointment_date,
    time: a.appointment_time,
    status: a.status,
    reason: a.reason || null,
    createdAt: a.created_at,
    updatedAt: a.updated_at,
  };
}
