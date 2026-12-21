import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { requireRole } from '../middleware/authorize.js';
import { validateEntityIdParam } from '../middleware/validate.js';
import { requireHospitalContextForStaff } from '../services/tenantGuard.service.js';
import { ROLES } from '../config/roles.js';
import {
  bookAppointment,
  cancelAppointment,
  checkAvailability,
  getAppointment,
  listAppointments,
  rescheduleAppointment,
} from '../controllers/appointments.controller.js';

const router = Router();

router.use(authenticate);
router.use(requireRole(ROLES.HOSPITAL_ADMIN, ROLES.ADMIN, ROLES.DOCTOR, ROLES.NURSE, ROLES.RECEPTIONIST, ROLES.PATIENT, ROLES.SYSTEM));
// Staff without a verified hospital binding would otherwise resolve to the
// DEFAULT_TENANT_ID and receive unscoped (cross-hospital) appointment rows.
router.use(requireHospitalContextForStaff);

router.get('/availability', checkAvailability);
router.get('/', listAppointments);
router.post('/', bookAppointment);
router.get('/:id', validateEntityIdParam('id', { allowUuid: true, allowInt: true, allowText: true }), getAppointment);
router.delete('/:id', validateEntityIdParam('id', { allowUuid: true, allowInt: true, allowText: true }), cancelAppointment);
router.patch('/:id/reschedule', validateEntityIdParam('id', { allowUuid: true, allowInt: true, allowText: true }), rescheduleAppointment);

export default router;
