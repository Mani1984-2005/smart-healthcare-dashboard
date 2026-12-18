import { asyncHandler } from '../utils/asyncHandler.js';
import { recordAudit, auditContextFromRequest } from '../services/audit.service.js';
import {
  assertPatientSelfScope,
  assertPrescriptionAccess,
  assertTenantOwnership,
  resolveTenantListContext,
} from '../services/tenantGuard.service.js';
import * as labService from '../services/labReports.service.js';
import { assertPatientTenantAccess } from '../services/patients.service.js';
import { AppError } from '../utils/AppError.js';

export const createLabReport = asyncHandler(async (req, res) => {
  const patient = await assertPatientTenantAccess(req, req.body.patientId);
  if (req.body.prescriptionId) {
    const prescription = await assertPrescriptionAccess(req, req.body.prescriptionId, 'prescription');
    if (prescription.patient_id && String(prescription.patient_id) !== String(patient.id)) {
      throw new AppError('"prescriptionId" does not belong to the specified patient.', 400, 'BAD_REQUEST');
    }
  }
  const tenant = resolveTenantListContext(req);
  const hospitalId = tenant.hospitalId
    || (tenant.platformAdmin ? patient.hospital_id || req.body.hospitalId || null : null)
    || patient.hospital_id
    || null;
  const { report, safetyFlags } = await labService.createLabReport(req.body, { hospitalId });

  await recordAudit({
    prescriptionId: report.prescription_id,
    action: 'LAB_REPORT_CREATED',
    details: { labReportId: report.id, testName: report.test_name, abnormalFlag: report.abnormal_flag, safetyFlagsRaised: safetyFlags.length },
    ...auditContextFromRequest(req),
  });

  res.status(201).json({
    success: true,
    data: labService.serializeLabReport(report),
    safetyFlags: safetyFlags.map(labService.serializeSafetyFlag),
  });
});

export const getLabReport = asyncHandler(async (req, res) => {
  const { report, safetyFlags } = await labService.getLabReport(req.params.id);
  assertTenantOwnership(req, report, 'lab report');
  assertPatientSelfScope(req, report.patient_id, 'lab report');
  await recordAudit({
    prescriptionId: report.prescription_id,
    action: 'LAB_REPORT_VIEWED',
    details: { labReportId: report.id },
    ...auditContextFromRequest(req),
  });
  res.json({
    success: true,
    data: labService.serializeLabReport(report),
    safetyFlags: safetyFlags.map(labService.serializeSafetyFlag),
  });
});

export const listPatientLabReports = asyncHandler(async (req, res) => {
  await assertPatientTenantAccess(req, req.params.patientId);
  const rows = await labService.listPatientLabReports(req.params.patientId, req.pagination);
  res.json({ success: true, data: rows.map(labService.serializeLabReport) });
});

export const listPrescriptionLabReports = asyncHandler(async (req, res) => {
  await assertPrescriptionAccess(req, req.params.id, 'prescription lab reports');
  const rows = await labService.listPrescriptionLabReports(req.params.id);
  res.json({ success: true, data: rows.map(labService.serializeLabReport) });
});
