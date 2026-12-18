import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/authorize.js';
import { PERMISSIONS } from '../config/roles.js';
import { upload } from '../middleware/upload.js';
import { validateUploadRequest, validateUuidParam, validatePagination, validatePrescriptionListQuery } from '../middleware/validate.js';
import {
  uploadPrescription,
  listPrescriptions,
  exportPrescriptions,
  getPrescription,
  getPrescriptionDocument,
  deletePrescription,
  getPrescriptionAuditTrail,
} from '../controllers/prescriptions.controller.js';

const router = Router();

router.use(authenticate);

router.post('/upload', requirePermission(PERMISSIONS.PRESCRIPTION_WRITE), upload.single('prescription'), validateUploadRequest, uploadPrescription);
router.get('/export', requirePermission(PERMISSIONS.PRESCRIPTION_READ), exportPrescriptions);
router.get('/', requirePermission(PERMISSIONS.PRESCRIPTION_READ), validatePagination, validatePrescriptionListQuery, listPrescriptions);
router.get('/:id/document', requirePermission(PERMISSIONS.PRESCRIPTION_READ), validateUuidParam('id'), getPrescriptionDocument);
router.get('/:id/audit', requirePermission(PERMISSIONS.PRESCRIPTION_READ), validateUuidParam('id'), getPrescriptionAuditTrail);
router.get('/:id', requirePermission(PERMISSIONS.PRESCRIPTION_READ), validateUuidParam('id'), getPrescription);
router.delete('/:id', requirePermission(PERMISSIONS.PRESCRIPTION_WRITE), validateUuidParam('id'), deletePrescription);

export default router;
