import crypto from 'node:crypto';
import defaultPool from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import * as appointmentsRepo from '../repositories/appointments.repository.js';

export const DEFAULT_TENANT_ID = '00000000-0000-0000-0000-000000000000';
const DEFAULT_AVAILABLE_DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'];
const DEFAULT_SLOT_TIMES = ['09:00 AM', '10:00 AM', '11:00 AM', '02:00 PM', '03:00 PM', '04:00 PM'];
const STAFF_ROLES = new Set(['hospital_admin', 'admin', 'doctor', 'nurse', 'receptionist', 'system']);

const PRISMA_TABLE_CACHE_TTL_MS = 60_000;
const prismaTableCache = new WeakMap();

export function clearPrismaTableCache() {
  // WeakMap cannot be cleared globally; tests can pass a fresh pool or set __disableSchemaCache,
  // or we can replace/track via a generation counter.
  prismaCacheEpoch += 1;
}

let prismaCacheEpoch = 0;

export async function usesPrismaAppointmentTables(dbPool = defaultPool) {
  if (!dbPool || dbPool.__isPglite) return false;
  const now = Date.now();
  const cached = !dbPool.__disableSchemaCache ? prismaTableCache.get(dbPool) : null;
  if (cached && cached.epoch === prismaCacheEpoch && cached.expiresAt > now) {
    return cached.value;
  }
  try {
    const hasPrisma = await appointmentsRepo.hasPrismaAppointmentTables(dbPool);
    if (!dbPool.__disableSchemaCache) {
      prismaTableCache.set(dbPool, {
        value: hasPrisma,
        epoch: prismaCacheEpoch,
        expiresAt: now + PRISMA_TABLE_CACHE_TTL_MS,
      });
    }
    return hasPrisma;
  } catch {
    return false;
  }
}

function buildPrismaTenantCondition(colName, tenantId, values) {
  const effectiveTenant = tenantId && tenantId !== DEFAULT_TENANT_ID ? tenantId : null;
  if (!effectiveTenant) return null;
  const strict = (process.env.STRICT_TENANT_ISOLATION || 'false').trim().toLowerCase() === 'true';
  values.push(effectiveTenant);
  const idx = values.length;
  return strict ? `${colName} = $${idx}` : `(${colName} = $${idx} OR ${colName} IS NULL)`;
}

export function resolveTenantId(actor) {
  return actor?.tenantId || DEFAULT_TENANT_ID;
}

export function isStaffActor(actor) {
  const roles = actor?.roles || [];
  return roles.some((r) => STAFF_ROLES.has(String(r).toLowerCase()));
}

function requireVerifiedPatientId(actor) {
  const pid = actor?.patientId;
  if (pid === null || pid === undefined || String(pid).trim() === '') {
    throw new AppError('Forbidden: verified patient identity is required.', 403, 'FORBIDDEN');
  }
  return pid;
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

const NAMED_TIME_SLOTS = {
  morning: '09:00 AM',
  afternoon: '02:00 PM',
  evening: '04:00 PM',
};

export function normalizeAppointmentTime(rawTime) {
  if (!rawTime || typeof rawTime !== 'string') {
    throw AppError.badRequest('"time" is required.');
  }
  const cleaned = rawTime.trim().toLowerCase().replace(/\s+/g, ' ').replace(/a\.m\./g, 'am').replace(/p\.m\./g, 'pm');
  if (!cleaned) {
    throw AppError.badRequest('"time" is required.');
  }
  if (NAMED_TIME_SLOTS[cleaned]) {
    return NAMED_TIME_SLOTS[cleaned];
  }
  const ampm = cleaned.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/);
  if (ampm) {
    const hour = Number(ampm[1]);
    const minute = Number(ampm[2] ?? '0');
    if (hour >= 1 && hour <= 12 && minute >= 0 && minute <= 59) {
      return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} ${ampm[3].toUpperCase()}`;
    }
  }
  const h24 = cleaned.match(/^(\d{1,2}):(\d{2})$/);
  if (h24) {
    const hour = Number(h24[1]);
    const minute = Number(h24[2]);
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      const meridiem = hour < 12 ? 'AM' : 'PM';
      const hour12 = hour % 12 || 12;
      return `${String(hour12).padStart(2, '0')}:${String(minute).padStart(2, '0')} ${meridiem}`;
    }
  }
  return rawTime.trim();
}

export async function listDoctors({ tenantId = DEFAULT_TENANT_ID, specialty, name }, dbPool = defaultPool) {
  if (await usesPrismaAppointmentTables(dbPool)) {
    const conditions = ['"isAvailable" = true'];
    const values = [];
    const tenantCond = buildPrismaTenantCondition('hospital_id', tenantId, values);
    if (tenantCond) conditions.push(tenantCond);
    if (specialty && String(specialty).trim()) {
      values.push(String(specialty).trim());
      conditions.push(`LOWER(specialization) = LOWER($${values.length})`);
    }
    if (name && String(name).trim()) {
      values.push(`%${String(name).trim()}%`);
      conditions.push(`LOWER(name) LIKE LOWER($${values.length})`);
    }
    const rows = await appointmentsRepo.queryPrismaDoctors(dbPool, conditions, values);
    return rows.map((d) => ({
      id: d.id,
      tenantId: d.hospital_id || DEFAULT_TENANT_ID,
      name: d.name,
      specialty: d.specialization,
      department: d.department,
      availableDays: d.available_days || DEFAULT_AVAILABLE_DAYS,
      slots: d.slot_times || DEFAULT_SLOT_TIMES,
    }));
  }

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

  const rows = await appointmentsRepo.queryLegacyDoctors(dbPool, conditions, values);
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
  if (await usesPrismaAppointmentTables(dbPool)) {
    const conditions = ['"isAvailable" = true'];
    const values = [];
    const tenantCond = buildPrismaTenantCondition('hospital_id', tenantId, values);
    if (tenantCond) conditions.push(tenantCond);
    return appointmentsRepo.queryPrismaSpecialties(dbPool, conditions, values);
  }

  return appointmentsRepo.queryLegacySpecialties(dbPool, tenantId);
}

export async function checkAvailability(
  { tenantId = DEFAULT_TENANT_ID, specialty, doctorId, date },
  dbPool = defaultPool
) {
  const normalizedDate = normalizeAppointmentDate(date || 'tomorrow');
  if (await usesPrismaAppointmentTables(dbPool)) {
    const conditions = ['"isAvailable" = true'];
    const values = [];
    const tenantCond = buildPrismaTenantCondition('hospital_id', tenantId, values);
    if (tenantCond) conditions.push(tenantCond);
    if (doctorId) {
      values.push(doctorId);
      conditions.push(`id = $${values.length}`);
    }
    if (specialty) {
      values.push(String(specialty).trim());
      conditions.push(`LOWER(specialization) = LOWER($${values.length})`);
    }
    const doctors = await appointmentsRepo.queryPrismaAvailabilityDoctors(dbPool, conditions, values);
    if (doctors.length === 0) return [];
    const doctorIds = doctors.map((d) => d.id);
    const bookedRows = await appointmentsRepo.queryPrismaBookedSlots(dbPool, doctorIds, normalizedDate);
    const bookedByDoc = new Map();
    for (const row of bookedRows) {
      if (!bookedByDoc.has(row.doctorId)) bookedByDoc.set(row.doctorId, new Set());
      bookedByDoc.get(row.doctorId).add(normalizeAppointmentTime(String(row.timeSlot)).toLowerCase());
    }
    return doctors
      .map((doc) => {
        const taken = bookedByDoc.get(doc.id) || new Set();
        const slots = doc.slot_times || DEFAULT_SLOT_TIMES;
        return {
          id: doc.id,
          name: doc.name,
          specialty: doc.specialization,
          date: normalizedDate,
          slots: slots.filter((s) => !taken.has(normalizeAppointmentTime(String(s)).toLowerCase())),
        };
      })
      .filter((d) => d.slots.length > 0);
  }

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

  const doctorsQuery = appointmentsRepo.queryLegacyAvailabilityDoctors(dbPool, conditions, values);

  let doctors;
  let bookedRows;
  if (doctorId) {
    [doctors, bookedRows] = await Promise.all([
      doctorsQuery,
      appointmentsRepo.queryLegacyBookedSlots(dbPool, tenantId, [doctorId], normalizedDate),
    ]);
    if (doctors.length === 0) {
      return [];
    }
  } else {
    doctors = await doctorsQuery;
    if (doctors.length === 0) {
      return [];
    }
    const doctorIds = doctors.map((d) => d.id);
    bookedRows = await appointmentsRepo.queryLegacyBookedSlots(dbPool, tenantId, doctorIds, normalizedDate);
  }

  const bookedByDoc = new Map();
  for (const row of bookedRows) {
    if (!bookedByDoc.has(row.doctor_id)) bookedByDoc.set(row.doctor_id, new Set());
    bookedByDoc.get(row.doctor_id).add(normalizeAppointmentTime(String(row.appointment_time)).toLowerCase());
  }

  return doctors
    .map((doc) => {
      const taken = bookedByDoc.get(doc.id) || new Set();
      const openSlots = (doc.slot_times || []).filter((s) => !taken.has(normalizeAppointmentTime(String(s)).toLowerCase()));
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

function formatCalendarDate(rawDate) {
  if (rawDate === null || rawDate === undefined) return null;
  if (rawDate instanceof Date) {
    if (Number.isNaN(rawDate.getTime())) return null;
    const year = rawDate.getFullYear();
    const month = String(rawDate.getMonth() + 1).padStart(2, '0');
    const day = String(rawDate.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  return String(rawDate).slice(0, 10);
}

function assertIdempotentPayloadMatches(
  existingRow,
  { doctorId = null, doctorName = null, specialty = null, normalizedDate, normalizedTime }
) {
  const existingDate = formatCalendarDate(existingRow.appointment_date ?? existingRow.date) || '';
  const existingTime = normalizeAppointmentTime(
    String(existingRow.appointment_time ?? existingRow.timeSlot ?? '')
  );
  const existingDoctorId = existingRow.doctor_id ?? existingRow.doctorId;

  if (existingDate !== normalizedDate || existingTime.toLowerCase() !== normalizedTime.toLowerCase()) {
    throw AppError.conflict('Idempotency-Key was already used with a different appointment date or time.');
  }
  if (doctorId && String(existingDoctorId) !== String(doctorId)) {
    throw AppError.conflict('Idempotency-Key was already used with a different doctor.');
  }
  if (!doctorId && doctorName && existingRow.doctor_name) {
    if (!String(existingRow.doctor_name).toLowerCase().includes(String(doctorName).trim().toLowerCase())) {
      throw AppError.conflict('Idempotency-Key was already used with a different doctor.');
    }
  }
  if (!doctorId && !doctorName && specialty && existingRow.specialty) {
    if (String(existingRow.specialty).trim().toLowerCase() !== String(specialty).trim().toLowerCase()) {
      throw AppError.conflict('Idempotency-Key was already used with a different specialty.');
    }
  }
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
  const normalizedTime = normalizeAppointmentTime(time);
  const usePrisma = await usesPrismaAppointmentTables(dbPool);
  const client = await dbPool.connect();

  try {
    await appointmentsRepo.beginTransaction(client);

    if (usePrisma) {
      const numericPatientId = Number(patientId);
      if (!Number.isInteger(numericPatientId) || numericPatientId <= 0) {
        throw AppError.badRequest('"patientId" must be a positive integer.');
      }
      const effectiveHospitalId = tenantId && tenantId !== DEFAULT_TENANT_ID ? tenantId : null;

      if (idempotencyKey) {
        const dupRows = await appointmentsRepo.findPrismaAppointmentByIdempotency(
          client,
          numericPatientId,
          idempotencyKey
        );
        if (dupRows.length > 0) {
          assertIdempotentPayloadMatches(dupRows[0], {
            doctorId,
            doctorName,
            specialty,
            normalizedDate,
            normalizedTime,
          });
          await appointmentsRepo.commitTransaction(client);
          return { appointment: serializeAppointment(dupRows[0]), idempotentReplay: true };
        }
      }

      const docConds = ['"isAvailable" = true'];
      const docVals = [];
      const docTenantCond = buildPrismaTenantCondition('hospital_id', tenantId, docVals);
      if (docTenantCond) docConds.push(docTenantCond);

      let targetDoctor;
      if (doctorId) {
        const dRows = await appointmentsRepo.findPrismaDoctorById(client, docConds, docVals, doctorId);
        targetDoctor = dRows[0];
      } else if (doctorName) {
        const dRows = await appointmentsRepo.findPrismaDoctorsByName(client, docConds, docVals, doctorName);
        if (dRows.length > 1) {
          throw AppError.conflict('Multiple doctors match this name. Please specify an exact doctorId.');
        }
        targetDoctor = dRows[0];
      } else if (specialty) {
        const dRows = await appointmentsRepo.findPrismaDoctorsBySpecialty(client, docConds, docVals, specialty);
        if (dRows.length > 1) {
          throw AppError.conflict('Multiple doctors match this specialty. Please select a specific doctorId.');
        }
        targetDoctor = dRows[0];
      }
      if (!targetDoctor) {
        throw AppError.notFound('Requested doctor or specialty is not available.');
      }

      const conflictRows = await appointmentsRepo.findPrismaSlotConflict(
        client,
        targetDoctor.id,
        normalizedDate,
        normalizedTime
      );
      if (conflictRows.length > 0) {
        throw AppError.conflict('Selected doctor slot is already booked.');
      }

      const inserted = await appointmentsRepo.insertPrismaAppointment(client, {
        patientId: numericPatientId,
        doctorId: targetDoctor.id,
        normalizedDate,
        normalizedTime,
        reason,
        hospitalId: effectiveHospitalId,
        idempotencyKey,
        actorUserId,
      });
      await appointmentsRepo.commitTransaction(client);
      return {
        appointment: serializeAppointment({
          ...inserted,
          doctor_name: targetDoctor.name,
          specialty: targetDoctor.specialization,
        }),
        idempotentReplay: false,
      };
    }

    // 1. Idempotency check
    if (idempotencyKey) {
      const dupRows = await appointmentsRepo.findLegacyAppointmentByIdempotency(
        client,
        tenantId,
        patientId,
        idempotencyKey
      );
      if (dupRows.length > 0) {
        assertIdempotentPayloadMatches(dupRows[0], {
          doctorId,
          doctorName,
          specialty,
          normalizedDate,
          normalizedTime,
        });
        await appointmentsRepo.commitTransaction(client);
        return { appointment: serializeAppointment(dupRows[0]), idempotentReplay: true };
      }
    }

    // 2. Resolve doctor within same tenant
    let targetDoctor;
    if (doctorId) {
      const dRows = await appointmentsRepo.findLegacyDoctorById(client, doctorId, tenantId);
      targetDoctor = dRows[0];
    } else if (doctorName) {
      const dRows = await appointmentsRepo.findLegacyDoctorByName(
        client,
        tenantId,
        `%${doctorName.trim()}%`
      );
      if (dRows.length > 1) {
        throw AppError.conflict('Multiple doctors match this name. Please specify an exact doctorId.');
      }
      targetDoctor = dRows[0];
    } else if (specialty) {
      const dRows = await appointmentsRepo.findLegacyDoctorBySpecialty(client, tenantId, specialty.trim());
      if (dRows.length > 1) {
        throw AppError.conflict('Multiple doctors match this specialty. Please select a specific doctorId.');
      }
      targetDoctor = dRows[0];
    }

    if (!targetDoctor) {
      throw AppError.notFound('Requested doctor or specialty is not available.');
    }

    // 3. Check slot conflict with row-level lock
    const conflictRows = await appointmentsRepo.findLegacySlotConflict(
      client,
      tenantId,
      targetDoctor.id,
      normalizedDate,
      normalizedTime
    );
    if (conflictRows.length > 0) {
      throw AppError.conflict('Selected doctor slot is already booked.');
    }

    // 4. Insert appointment
    const inserted = await appointmentsRepo.insertLegacyAppointment(client, {
      tenantId,
      patientId,
      doctorId: targetDoctor.id,
      normalizedDate,
      normalizedTime,
      reason,
      idempotencyKey,
      actorUserId,
    });

    await appointmentsRepo.commitTransaction(client);
    const created = {
      ...inserted,
      doctor_name: targetDoctor.full_name,
      specialty: targetDoctor.specialty,
    };
    return { appointment: serializeAppointment(created), idempotentReplay: false };
  } catch (err) {
    await appointmentsRepo.rollbackTransaction(client);
    if (err.code === '23505') {
      if (idempotencyKey) {
        const dupRows = usePrisma
          ? await appointmentsRepo.findPrismaAppointmentByIdempotency(
              client,
              Number(patientId),
              idempotencyKey
            )
          : await appointmentsRepo.findLegacyAppointmentByIdempotency(
              client,
              tenantId,
              patientId,
              idempotencyKey
            );
        if (dupRows.length > 0) {
          assertIdempotentPayloadMatches(dupRows[0], {
            doctorId,
            doctorName,
            specialty,
            normalizedDate,
            normalizedTime,
          });
          return { appointment: serializeAppointment(dupRows[0]), idempotentReplay: true };
        }
      }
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
  const effectivePatientId = staff ? patientId : requireVerifiedPatientId(actor);
  if (!staff && patientId && String(patientId) !== String(effectivePatientId)) {
    throw new AppError('Forbidden: patients cannot access another patient\'s appointments.', 403, 'FORBIDDEN');
  }

  if (await usesPrismaAppointmentTables(dbPool)) {
    const conds = [];
    const values = [];
    const tenantCond = buildPrismaTenantCondition('a.hospital_id', tenantId, values);
    if (tenantCond) conds.push(tenantCond);

    if (appointmentId) {
      const rows = await appointmentsRepo.findPrismaAppointmentById(
        dbPool,
        appointmentId,
        tenantId,
        buildPrismaTenantCondition
      );
      if (rows.length === 0) throw AppError.notFound('Appointment not found.');
      const appt = rows[0];
      if (!staff && String(appt.patientId) !== String(effectivePatientId)) {
        throw new AppError('Forbidden: you do not own this appointment.', 403, 'FORBIDDEN');
      }
      return serializeAppointment(appt);
    }

    if (effectivePatientId) {
      values.push(Number(effectivePatientId));
      conds.push(`a."patientId" = $${values.length}`);
    }
    const rows = await appointmentsRepo.listPrismaAppointments(dbPool, conds, values);
    return rows.map(serializeAppointment);
  }

  if (appointmentId) {
    const rows = await appointmentsRepo.findLegacyAppointmentById(dbPool, appointmentId, tenantId);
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

  const rows = await appointmentsRepo.listLegacyAppointments(dbPool, conditions, values);
  return rows.map(serializeAppointment);
}

export async function cancelAppointment(
  { tenantId = DEFAULT_TENANT_ID, appointmentId, reason = null, actor },
  dbPool = defaultPool
) {
  const usePrisma = await usesPrismaAppointmentTables(dbPool);
  const client = await dbPool.connect();
  try {
    await appointmentsRepo.beginTransaction(client);
    if (usePrisma) {
      const conds = ['id = $1'];
      const vals = [appointmentId];
      const tenantCond = buildPrismaTenantCondition('hospital_id', tenantId, vals);
      if (tenantCond) conds.push(tenantCond);
      const rows = await appointmentsRepo.lockPrismaAppointment(client, conds, vals);
      if (rows.length === 0) throw AppError.notFound('Appointment not found.');
      const existing = rows[0];
      if (!isStaffActor(actor) && String(existing.patientId) !== String(requireVerifiedPatientId(actor))) {
        throw new AppError('Forbidden: cannot cancel another patient\'s appointment.', 403, 'FORBIDDEN');
      }
      if (String(existing.status).toUpperCase() === 'CANCELLED') {
        throw AppError.conflict('Appointment is already cancelled.');
      }
      const updated = await appointmentsRepo.cancelPrismaAppointment(client, appointmentId, reason);
      await appointmentsRepo.commitTransaction(client);
      return serializeAppointment(updated);
    }

    const rows = await appointmentsRepo.lockLegacyAppointment(client, appointmentId, tenantId);
    if (rows.length === 0) throw AppError.notFound('Appointment not found.');
    const existing = rows[0];

    if (!isStaffActor(actor) && String(existing.patient_id) !== String(requireVerifiedPatientId(actor))) {
      throw new AppError('Forbidden: cannot cancel another patient\'s appointment.', 403, 'FORBIDDEN');
    }
    if (existing.status === 'cancelled') {
      throw AppError.conflict('Appointment is already cancelled.');
    }

    const updated = await appointmentsRepo.cancelLegacyAppointment(client, appointmentId, tenantId, reason);
    await appointmentsRepo.commitTransaction(client);
    return serializeAppointment(updated);
  } catch (err) {
    await appointmentsRepo.rollbackTransaction(client);
    throw err;
  } finally {
    client.release();
  }
}

function computeReschedulePayloadHash(date, time) {
  return crypto.createHash('sha256').update(`${date}|${time}`).digest('hex');
}

async function findRescheduleIdempotencyRecord(client, { tenantId, appointmentId, idempotencyKey }) {
  return appointmentsRepo.findRescheduleIdempotencyRecord(client, tenantId, appointmentId, idempotencyKey);
}

async function insertRescheduleIdempotencyRecord(client, record) {
  await appointmentsRepo.insertRescheduleIdempotencyRecord(client, record);
}

function attachReplayFlag(appointment, isReplay) {
  if (appointment && typeof appointment === 'object') {
    Object.defineProperty(appointment, 'idempotentReplay', {
      value: Boolean(isReplay),
      enumerable: false,
      configurable: true,
    });
  }
  return appointment;
}

export async function rescheduleAppointment(
  { tenantId = DEFAULT_TENANT_ID, appointmentId, date, time, idempotencyKey = null, actor },
  dbPool = defaultPool
) {
  if (!time || !String(time).trim()) throw AppError.badRequest('"time" is required.');
  const normalizedDate = normalizeAppointmentDate(date);
  const normalizedTime = normalizeAppointmentTime(time);
  const cleanIdemKey = idempotencyKey ? String(idempotencyKey).trim() : null;
  const payloadHash = cleanIdemKey ? computeReschedulePayloadHash(normalizedDate, normalizedTime) : null;
  const usePrisma = await usesPrismaAppointmentTables(dbPool);

  const client = await dbPool.connect();
  try {
    await appointmentsRepo.beginTransaction(client);
    if (usePrisma) {
      const conds = ['id = $1'];
      const vals = [appointmentId];
      const tenantCond = buildPrismaTenantCondition('hospital_id', tenantId, vals);
      if (tenantCond) conds.push(tenantCond);
      const rows = await appointmentsRepo.lockPrismaAppointment(client, conds, vals);
      if (rows.length === 0) throw AppError.notFound('Appointment not found.');
      const existing = rows[0];
      if (!isStaffActor(actor) && String(existing.patientId) !== String(requireVerifiedPatientId(actor))) {
        throw new AppError('Forbidden: cannot reschedule another patient\'s appointment.', 403, 'FORBIDDEN');
      }
      if (String(existing.status).toUpperCase() === 'CANCELLED') {
        throw AppError.conflict('Cancelled appointments cannot be rescheduled.');
      }
      if (cleanIdemKey) {
        const prev = await findRescheduleIdempotencyRecord(client, {
          tenantId,
          appointmentId,
          idempotencyKey: cleanIdemKey,
        });
        if (prev) {
          if (prev.payload_hash !== payloadHash) {
            throw AppError.conflict('Idempotency-Key was already used with a different reschedule payload.');
          }
          await appointmentsRepo.commitTransaction(client);
          const snapshot = typeof prev.response_snapshot === 'string'
            ? JSON.parse(prev.response_snapshot)
            : prev.response_snapshot;
          return attachReplayFlag(snapshot, true);
        }
      }
      const conflictRows = await appointmentsRepo.findPrismaSlotConflict(
        client,
        existing.doctorId,
        normalizedDate,
        normalizedTime,
        appointmentId
      );
      if (conflictRows.length > 0) {
        throw AppError.conflict('Requested new time slot is already booked.');
      }
      const updatedRow = await appointmentsRepo.updatePrismaAppointmentSchedule(
        client,
        appointmentId,
        normalizedDate,
        normalizedTime
      );
      const serialized = serializeAppointment(updatedRow);
      if (cleanIdemKey) {
        await insertRescheduleIdempotencyRecord(client, {
          tenantId,
          appointmentId,
          idempotencyKey: cleanIdemKey,
          payloadHash,
          normalizedDate,
          normalizedTime,
          serialized,
        });
      }
      await appointmentsRepo.commitTransaction(client);
      return attachReplayFlag(serialized, false);
    }

    const rows = await appointmentsRepo.lockLegacyAppointment(client, appointmentId, tenantId);
    if (rows.length === 0) throw AppError.notFound('Appointment not found.');
    const existing = rows[0];

    if (!isStaffActor(actor) && String(existing.patient_id) !== String(requireVerifiedPatientId(actor))) {
      throw new AppError('Forbidden: cannot reschedule another patient\'s appointment.', 403, 'FORBIDDEN');
    }
    if (existing.status === 'cancelled') {
      throw AppError.conflict('Cancelled appointments cannot be rescheduled.');
    }
    if (cleanIdemKey) {
      const prev = await findRescheduleIdempotencyRecord(client, {
        tenantId,
        appointmentId,
        idempotencyKey: cleanIdemKey,
      });
      if (prev) {
        if (prev.payload_hash !== payloadHash) {
          throw AppError.conflict('Idempotency-Key was already used with a different reschedule payload.');
        }
        await appointmentsRepo.commitTransaction(client);
        const snapshot = typeof prev.response_snapshot === 'string'
          ? JSON.parse(prev.response_snapshot)
          : prev.response_snapshot;
        return attachReplayFlag(snapshot, true);
      }
    }

    const conflictRows = await appointmentsRepo.findLegacySlotConflict(
      client,
      tenantId,
      existing.doctor_id,
      normalizedDate,
      normalizedTime,
      appointmentId
    );
    if (conflictRows.length > 0) {
      throw AppError.conflict('Requested new time slot is already booked.');
    }

    const updatedRow = await appointmentsRepo.updateLegacyAppointmentSchedule(
      client,
      appointmentId,
      tenantId,
      normalizedDate,
      normalizedTime
    );
    const serialized = serializeAppointment(updatedRow);
    if (cleanIdemKey) {
      await insertRescheduleIdempotencyRecord(client, {
        tenantId,
        appointmentId,
        idempotencyKey: cleanIdemKey,
        payloadHash,
        normalizedDate,
        normalizedTime,
        serialized,
      });
    }
    await appointmentsRepo.commitTransaction(client);
    return attachReplayFlag(serialized, false);
  } catch (err) {
    await appointmentsRepo.rollbackTransaction(client);
    if (err.code === '23505') {
      if (cleanIdemKey) {
        const dup = await findRescheduleIdempotencyRecord(client, {
          tenantId,
          appointmentId,
          idempotencyKey: cleanIdemKey,
        });
        if (dup) {
          if (dup.payload_hash !== payloadHash) {
            throw AppError.conflict('Idempotency-Key was already used with a different reschedule payload.');
          }
          const snapshot = typeof dup.response_snapshot === 'string'
            ? JSON.parse(dup.response_snapshot)
            : dup.response_snapshot;
          return attachReplayFlag(snapshot, true);
        }
      }
      throw AppError.conflict('Requested new time slot is already booked.');
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function cleanupExpiredRescheduleIdempotency(dbPool = defaultPool, { batchSize = 500 } = {}) {
  const safeBatchSize = Number.isInteger(batchSize) && batchSize > 0 ? Math.min(batchSize, 5000) : 500;
  const deletedCount = await appointmentsRepo.deleteExpiredRescheduleIdempotency(dbPool, safeBatchSize);
  const remainingExpired = await appointmentsRepo.countExpiredRescheduleIdempotency(dbPool);
  return { deletedCount, remainingExpired };
}

export function serializeAppointment(a) {
  if (!a) return null;
  const rawDate = a.appointment_date ?? a.date;
  return {
    id: a.id,
    tenantId: a.tenant_id ?? a.hospital_id ?? DEFAULT_TENANT_ID,
    patientId: a.patient_id ?? a.patientId,
    doctorId: a.doctor_id ?? a.doctorId,
    doctorName: a.doctor_name || null,
    specialty: a.specialty || null,
    date: formatCalendarDate(rawDate),
    time: a.appointment_time ?? a.timeSlot,
    status: a.status,
    reason: a.reason || null,
    cancellationReason: a.cancellation_reason ?? a.cancellationReason ?? null,
    createdAt: a.created_at ?? a.createdAt,
    updatedAt: a.updated_at ?? a.updatedAt,
  };
}
