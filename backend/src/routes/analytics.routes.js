import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/authorize.js';
import { PERMISSIONS } from '../config/roles.js';
import { getAnalyticsDashboard } from '../controllers/analytics.controller.js';

const router = Router();

router.get('/dashboard', authenticate, requirePermission(PERMISSIONS.PATIENT_READ), getAnalyticsDashboard);

export default router;
