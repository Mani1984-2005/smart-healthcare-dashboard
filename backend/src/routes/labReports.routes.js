import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/authorize.js';
import { PERMISSIONS } from '../config/roles.js';
import { validateUuidParam, validateLabReportCreate } from '../middleware/validate.js';
import { createLabReport, getLabReport } from '../controllers/labReports.controller.js';

const router = Router();

router.use(authenticate);

router.post('/', requirePermission(PERMISSIONS.LAB_WRITE), validateLabReportCreate, createLabReport);
router.get('/:id', requirePermission(PERMISSIONS.PATIENT_READ), validateUuidParam('id'), getLabReport);

export default router;
