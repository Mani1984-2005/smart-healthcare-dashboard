import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/authorize.js';
import { PERMISSIONS } from '../config/roles.js';
import { validateUuidParam, validateDispensationUpdate } from '../middleware/validate.js';
import { listPharmacies, updateDispensation } from '../controllers/pharmacy.controller.js';

const router = Router();

router.use(authenticate);

router.get('/', requirePermission(PERMISSIONS.PRESCRIPTION_READ), listPharmacies);
router.patch('/dispensations/:dispensationId', requirePermission(PERMISSIONS.PHARMACY_DISPENSE), validateUuidParam('dispensationId'), validateDispensationUpdate, updateDispensation);

export default router;
