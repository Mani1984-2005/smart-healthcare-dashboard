import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/authorize.js';
import { PERMISSIONS } from '../config/roles.js';
import { validatePagination, validateSearchQuery } from '../middleware/validate.js';
import { advancedSearch } from '../controllers/search.controller.js';

const router = Router();

router.get(
  '/',
  authenticate,
  requirePermission(PERMISSIONS.PRESCRIPTION_READ),
  validatePagination,
  validateSearchQuery,
  advancedSearch
);

export default router;
