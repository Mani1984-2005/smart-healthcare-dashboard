import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/authorize.js';
import { PERMISSIONS } from '../config/roles.js';
import {
  validateEntityIdParam,
  validatePatientCreate,
  validatePatientUpdate,
  validatePagination,
  validateTimelineQuery,
} from '../middleware/validate.js';
import {
  createPatient,
  updatePatient,
  deletePatient,
  getPatient,
  listPatients,
  exportPatients,
} from '../controllers/patients.controller.js';
import { listPatientLabReports } from '../controllers/labReports.controller.js';
import { listPatientInvoices } from '../controllers/billing.controller.js';
import { getPatientTimeline } from '../controllers/timeline.controller.js';

const router = Router();

router.use(authenticate);

router.post('/', requirePermission(PERMISSIONS.PATIENT_WRITE), validatePatientCreate, createPatient);
router.get('/export', requirePermission(PERMISSIONS.PATIENT_READ), exportPatients);
router.get('/', requirePermission(PERMISSIONS.PATIENT_READ), validatePagination, listPatients);
router.get('/:id', requirePermission(PERMISSIONS.PATIENT_READ), validateEntityIdParam('id', { allowInt: true, allowUuid: true }), getPatient);
router.patch('/:id', requirePermission(PERMISSIONS.PATIENT_WRITE), validateEntityIdParam('id', { allowInt: true, allowUuid: true }), validatePatientUpdate, updatePatient);
router.delete('/:id', requirePermission(PERMISSIONS.PATIENT_WRITE), validateEntityIdParam('id', { allowInt: true, allowUuid: true }), deletePatient);

// Cross-module views scoped to a patient (Lab, Billing, Timeline integrations)
router.get('/:patientId/lab-reports', requirePermission(PERMISSIONS.PATIENT_READ), validateEntityIdParam('patientId', { allowInt: true, allowUuid: true }), validatePagination, listPatientLabReports);
router.get('/:patientId/invoices', requirePermission(PERMISSIONS.BILLING_READ), validateEntityIdParam('patientId', { allowInt: true, allowUuid: true }), listPatientInvoices);
router.get('/:patientId/timeline', requirePermission(PERMISSIONS.PATIENT_READ), validateEntityIdParam('patientId', { allowInt: true, allowUuid: true }), validateTimelineQuery, getPatientTimeline);

export default router;
