import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { requireRole } from '../middleware/authorize.js';
import { validateUuidParam } from '../middleware/validate.js';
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
router.get('/:id', validateUuidParam('id'), getAppointment);
router.delete('/:id', validateUuidParam('id'), cancelAppointment);
router.patch('/:id/reschedule', validateUuidParam('id'), rescheduleAppointment);

export default router;
