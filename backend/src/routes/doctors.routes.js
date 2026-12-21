import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { requireRole } from '../middleware/authorize.js';
import { requireHospitalContextForStaff } from '../services/tenantGuard.service.js';
import { ROLES } from '../config/roles.js';
import { listDoctors, listSpecialties } from '../controllers/appointments.controller.js';

const router = Router();

router.use(authenticate);
router.use(requireRole(ROLES.HOSPITAL_ADMIN, ROLES.ADMIN, ROLES.DOCTOR, ROLES.NURSE, ROLES.RECEPTIONIST, ROLES.PATIENT, ROLES.SYSTEM));
router.use(requireHospitalContextForStaff);

router.get('/', listDoctors);
router.get('/specialties', listSpecialties);

export default router;
