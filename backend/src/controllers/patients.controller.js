import { asyncHandler } from '../utils/asyncHandler.js';
import { recordAudit, auditContextFromRequest } from '../services/audit.service.js';
import {
  assertPrescriptionAccess,
  assertTenantOwnership,
  isPatientScopedCaller,
  isPlatformAdmin,
  requireVerifiedPatientId,
} from '../services/tenantGuard.service.js';
import { AppError } from '../utils/AppError.js';
import * as patientsService from '../services/patients.service.js';
import {
  MAX_EXPORT_RECORDS,
  resolveExportFormat,
  toCsv,
  toJsonBackup,
  sendExportResponse,
} from '../utils/dataExport.js';

const PATIENT_EXPORT_COLUMNS = [
  { key: 'id', header: 'ID' },
  { key: 'mrn', header: 'MRN' },
  { key: 'fullName', header: 'Full Name' },
  { key: 'dateOfBirth', header: 'Date of Birth' },
  { key: 'gender', header: 'Gender' },
  { key: 'phone', header: 'Phone' },
  { key: 'email', header: 'Email' },
  { key: 'address', header: 'Address' },
  { key: 'bloodType', header: 'Blood Type' },
  { key: 'knownAllergies', header: 'Known Allergies' },
  { key: 'chronicConditions', header: 'Chronic Conditions' },
  { key: 'primaryPhysician', header: 'Primary Physician' },
  { key: 'emergencyContactName', header: 'Emergency Contact Name' },
  { key: 'emergencyContactPhone', header: 'Emergency Contact Phone' },
  { key: 'isActive', header: 'Active' },
  { key: 'createdAt', header: 'Created At' },
  { key: 'updatedAt', header: 'Updated At' },
];

export const createPatient = asyncHandler(async (req, res) => {
  const authHospitalId = req.hospitalId || req.user?.hospital_id || null;
  const platformAdmin = isPlatformAdmin(req.roles);
  const strictMode = (process.env.STRICT_TENANT_ISOLATION || 'false').trim().toLowerCase() === 'true';

  if (strictMode && req.authMode === 'keycloak' && !platformAdmin && !authHospitalId) {
    throw new AppError('Access denied: hospital tenant context is required.', 403, 'CROSS_TENANT_ACCESS');
  }

  // Never trust client-supplied hospitalId when an authenticated hospital context exists.
  const effectiveHospitalId = authHospitalId
    ? authHospitalId
    : platformAdmin
    ? req.body?.hospitalId || req.body?.hospital_id || null
    : null;

  const patient = await patientsService.createPatient({
    ...req.body,
    hospitalId: effectiveHospitalId,
  });
  await recordAudit({
    userId: req.user?.id,
    action: 'PATIENT_CREATED',
    details: { patientId: patient.id, mrn: patient.mrn, hospitalId: patient.hospital_id || null },
    ...auditContextFromRequest(req),
  });
  res.status(201).json({ success: true, data: patientsService.serializePatient(patient) });
});

function assertPatientSelfAccess(req, patientId) {
  if (!isPatientScopedCaller(req)) return;
  const verifiedPatientId = requireVerifiedPatientId(req);
  if (String(patientId) !== verifiedPatientId) {
    throw new AppError('Forbidden: you are not authorized to access this patient record.', 403, 'FORBIDDEN');
  }
}

export const updatePatient = asyncHandler(async (req, res) => {
  const existing = await patientsService.getPatient(req.params.id);
  assertPatientSelfAccess(req, existing.id);
  assertTenantOwnership(req, existing, 'patient record');
  const patient = await patientsService.updatePatient(req.params.id, req.body);
  await recordAudit({
    userId: req.user?.id,
    action: 'PATIENT_UPDATED',
    details: { patientId: patient.id },
    ...auditContextFromRequest(req),
  });
  res.json({ success: true, data: patientsService.serializePatient(patient) });
});

export const deletePatient = asyncHandler(async (req, res) => {
  const existing = await patientsService.getPatient(req.params.id);
  assertPatientSelfAccess(req, existing.id);
  assertTenantOwnership(req, existing, 'patient record');
  const patient = await patientsService.deactivatePatient(req.params.id);
  await recordAudit({
    userId: req.user?.id,
    action: 'PATIENT_DELETED',
    details: { patientId: patient.id, deactivated: true },
    ...auditContextFromRequest(req),
  });
  res.json({ success: true, data: patientsService.serializePatient(patient) });
});

export const getPatient = asyncHandler(async (req, res) => {
  const patient = await patientsService.getPatient(req.params.id);
  assertPatientSelfAccess(req, patient.id);
  assertTenantOwnership(req, patient, 'patient record');
  await recordAudit({
    userId: req.user?.id,
    action: 'PATIENT_VIEWED',
    details: { patientId: patient.id },
    ...auditContextFromRequest(req),
  });
  res.json({ success: true, data: patientsService.serializePatient(patient) });
});

export const listPatients = asyncHandler(async (req, res) => {
  const { page, limit } = req.pagination;
  const { search, isActive } = req.query;
  const resolvedIsActive =
    isActive === 'all'
      ? undefined
      : isActive === undefined
      ? true
      : isActive === 'true';

  const authHospitalId = req.hospitalId || req.user?.hospital_id || null;
  const platformAdmin = isPlatformAdmin(req.roles);
  const strictMode = (process.env.STRICT_TENANT_ISOLATION || 'false').trim().toLowerCase() === 'true';

  if (strictMode && req.authMode === 'keycloak' && !platformAdmin && !authHospitalId) {
    throw new AppError('Access denied: hospital tenant context is required.', 403, 'CROSS_TENANT_ACCESS');
  }

  const patientId = isPatientScopedCaller(req) ? requireVerifiedPatientId(req) : undefined;
  const result = await patientsService.listPatients({
    search,
    isActive: resolvedIsActive,
    hospitalId: authHospitalId,
    isPlatformAdmin: platformAdmin,
    patientId,
    page,
    limit,
  });
  res.json({
    success: true,
    data: result.patients.map(patientsService.serializePatient),
    pagination: result.pagination,
  });
});

export const exportPatients = asyncHandler(async (req, res) => {
  const format = resolveExportFormat(req.query.format || 'csv');
  const { search, isActive } = req.query;
  const resolvedIsActive =
    isActive === 'all'
      ? undefined
      : isActive === undefined
      ? true
      : isActive === 'true';

  const authHospitalId = req.hospitalId || req.user?.hospital_id || null;
  const platformAdmin = isPlatformAdmin(req.roles);
  const strictMode = (process.env.STRICT_TENANT_ISOLATION || 'false').trim().toLowerCase() === 'true';

  if (strictMode && req.authMode === 'keycloak' && !platformAdmin && !authHospitalId) {
    throw new AppError('Access denied: hospital tenant context is required.', 403, 'CROSS_TENANT_ACCESS');
  }

  const patientId = isPatientScopedCaller(req) ? requireVerifiedPatientId(req) : undefined;
  const result = await patientsService.listPatients({
    search,
    isActive: resolvedIsActive,
    hospitalId: authHospitalId,
    isPlatformAdmin: platformAdmin,
    patientId,
    page: 1,
    limit: MAX_EXPORT_RECORDS,
  });
  const records = result.patients.map(patientsService.serializePatient);

  await recordAudit({
    userId: req.user?.id,
    action: 'PATIENT_EXPORTED',
    details: { format, recordCount: records.length, search: search || null },
    ...auditContextFromRequest(req),
  });

  const payload =
    format === 'json'
      ? toJsonBackup({
          resource: 'patients',
          records,
          filters: { search: search || null, isActive: isActive ?? 'true' },
        })
      : toCsv(records, PATIENT_EXPORT_COLUMNS);

  sendExportResponse(res, {
    prefix: 'medicare-patients-backup',
    format,
    payload,
  });
});

export const linkPrescriptionToPatient = asyncHandler(async (req, res) => {
  const { id: prescriptionId } = req.params;
  const { patientId } = req.body;
  await assertPrescriptionAccess(req, prescriptionId, 'prescription record');
  await patientsService.assertPatientTenantAccess(req, patientId);
  const result = await patientsService.linkPrescription(prescriptionId, patientId);
  await recordAudit({
    userId: req.user?.id,
    prescriptionId,
    action: 'PATIENT_LINKED_TO_PRESCRIPTION',
    details: { patientId },
    ...auditContextFromRequest(req),
  });
  res.json({ success: true, data: { prescriptionId: result.id, patientId: result.patient_id } });
});
