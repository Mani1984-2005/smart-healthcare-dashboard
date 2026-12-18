import { asyncHandler } from '../utils/asyncHandler.js';
import { recordAudit, auditContextFromRequest } from '../services/audit.service.js';
import * as scannerService from '../services/scanner.service.js';
import {
  assertPatientSelfScope,
  assertPrescriptionAccess,
  assertTenantOwnership,
} from '../services/tenantGuard.service.js';
import { assertPatientTenantAccess } from '../services/patients.service.js';

export const lookupBarcode = asyncHandler(async (req, res) => {
  const item = await scannerService.lookupBarcode(req.body.barcode, req.user?.id);
  res.json({ success: true, data: item });
});

export const registerBarcode = asyncHandler(async (req, res) => {
  const item = await scannerService.registerBarcode(req.body);
  res.status(201).json({ success: true, data: item });
});

export const lookupQr = asyncHandler(async (req, res) => {
  const result = await scannerService.lookupQr(req.body.token, req.user?.id, {
    authorize: async (resolved) => {
      if (resolved.entityType === 'patient') {
        assertTenantOwnership(req, resolved.entity, 'patient record');
        assertPatientSelfScope(req, resolved.entity.id, 'patient record');
      } else if (resolved.entityType === 'prescription') {
        assertTenantOwnership(req, resolved.entity, 'prescription record');
        assertPatientSelfScope(req, resolved.entity.patient_id, 'prescription record');
      }
    },
  });
  res.json({ success: true, data: result });
});

export const generatePatientQr = asyncHandler(async (req, res) => {
  await assertPatientTenantAccess(req, req.params.patientId);
  const result = await scannerService.generatePatientQr(req.params.patientId);
  await recordAudit({
    userId: req.user?.id,
    action: 'QR_CODE_GENERATED',
    details: { entityType: 'patient', entityId: req.params.patientId },
    ...auditContextFromRequest(req),
  });
  res.status(201).json({ success: true, data: result });
});

export const generatePrescriptionQr = asyncHandler(async (req, res) => {
  await assertPrescriptionAccess(req, req.params.id, 'prescription record');
  const result = await scannerService.generatePrescriptionQr(req.params.id);
  await recordAudit({
    prescriptionId: req.params.id,
    userId: req.user?.id,
    action: 'QR_CODE_GENERATED',
    details: { entityType: 'prescription', entityId: req.params.id },
    ...auditContextFromRequest(req),
  });
  res.status(201).json({ success: true, data: result });
});
