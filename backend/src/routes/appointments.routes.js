import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { requireRole } from '../middleware/authorize.js';
import { validateEntityIdParam } from '../middleware/validate.js';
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
router.use(requireRole(ROLES.ADMIN, ROLES.DOCTOR, ROLES.NURSE, ROLES.RECEPTIONIST, ROLES.PATIENT, ROLES.SYSTEM));

router.get('/availability', checkAvailability);
router.get('/', listAppointments);
router.post('/', bookAppointment);
router.get('/:id', validateEntityIdParam('id', { allowUuid: true, allowInt: true, allowText: true }), getAppointment);
router.delete('/:id', validateEntityIdParam('id', { allowUuid: true, allowInt: true, allowText: true }), cancelAppointment);
router.patch('/:id/reschedule', validateEntityIdParam('id', { allowUuid: true, allowInt: true, allowText: true }), rescheduleAppointment);

export default router;
