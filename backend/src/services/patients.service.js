import pool from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { dbConnect, dbQuery } from '../utils/dbError.js';
import * as patientsRepo from '../repositories/patients.repository.js';
import { assertTenantOwnership } from './tenantGuard.service.js';

export async function createPatient(input) {
  const client = await dbConnect(pool);
  try {
    await dbQuery(client, 'BEGIN');
    const mrn = await patientsRepo.nextMrn(client);
    const patient = await patientsRepo.insertPatient({ ...input, mrn }, client);
    await dbQuery(client, 'COMMIT');
    return patient;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Connection may already be broken; preserve the original error.
    }
    if (err.code === '23505') {
      throw AppError.conflict('A patient with this MRN already exists.');
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function updatePatient(id, input) {
  const existing = await patientsRepo.findPatientById(id);
  if (!existing) throw AppError.notFound('Patient not found');
  return patientsRepo.updatePatient(id, input);
}

export async function deactivatePatient(id) {
  const existing = await patientsRepo.findPatientById(id);
  if (!existing) throw AppError.notFound('Patient not found');
  return patientsRepo.updatePatient(id, { isActive: false });
}

export async function assertPatientTenantAccess(req, patientId) {
  const patient = await patientsRepo.findPatientById(patientId);
  if (!patient) throw AppError.notFound('Patient not found');
  assertTenantOwnership(req, patient, 'patient record');
  return patient;
}

export async function getPatient(id) {
  const patient = await patientsRepo.findPatientById(id);
  if (!patient) throw AppError.notFound('Patient not found');
  const prescriptions = await patientsRepo.findPrescriptionsByPatient(id);
  return { ...patient, prescriptions };
}

export async function listPatients(query) {
  const { search, isActive, hospitalId = null, isPlatformAdmin = false, page = 1, limit = 20 } = query;
  const offset = (page - 1) * limit;
  const strictTenantIsolation = (process.env.STRICT_TENANT_ISOLATION || 'false').trim().toLowerCase() === 'true';
  const { rows, total } = await patientsRepo.listPatients({
    search,
    isActive,
    hospitalId,
    isPlatformAdmin,
    strictTenantIsolation,
    limit,
    offset,
  });
  return { patients: rows, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

export async function linkPrescription(prescriptionId, patientId) {
  const patient = await patientsRepo.findPatientById(patientId);
  if (!patient) throw AppError.notFound('Patient not found');

  const rxCheck = await dbQuery(pool, `SELECT id FROM prescriptions WHERE id = $1`, [prescriptionId]);
  if (rxCheck.rows.length === 0) throw AppError.notFound('Prescription not found');

  const result = await patientsRepo.linkPrescriptionToPatient(prescriptionId, patientId);
  return result;
}

export function serializePatient(p) {
  if (!p) return null;
  return {
    id: p.id,
    mrn: p.mrn || null,
    fullName: p.full_name ?? p.name ?? null,
    dateOfBirth: p.date_of_birth || null,
    gender: p.gender,
    phone: p.phone,
    email: p.email,
    address: p.address,
    bloodType: p.blood_type ?? p.bloodGroup ?? null,
    hospitalId: p.hospital_id ?? null,
    knownAllergies: p.known_allergies || [],
    chronicConditions: p.chronic_conditions || [],
    primaryPhysician: p.primary_physician || null,
    emergencyContactName: p.emergency_contact_name,
    emergencyContactPhone: p.emergency_contact_phone,
    isActive: p.is_active,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
    prescriptions: p.prescriptions,
  };
}
