import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/authorize.js';
import { PERMISSIONS } from '../config/roles.js';
import { advancedSearch } from '../controllers/search.controller.js';

const router = Router();

router.get('/', authenticate, requirePermission(PERMISSIONS.PRESCRIPTION_READ), advancedSearch);

export default router;
