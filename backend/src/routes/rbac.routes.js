import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { requireRole } from '../middleware/authorize.js';
import { validateUuidParam } from '../middleware/validate.js';
import { validateRoleNameParam, validateRoleAssignBody } from '../middleware/validateWorkflow.js';
import { ROLES } from '../config/roles.js';
import {
  whoAmI,
  logout,
  listRoles,
  listUserRoles,
  assignRole,
  revokeRole,
  issueDevToken,
} from '../controllers/rbac.controller.js';

const router = Router();
const ADMIN_ROLES = [ROLES.ADMIN, ROLES.HOSPITAL_ADMIN, ROLES.PLATFORM_ADMIN];

router.post('/dev-token', issueDevToken); // dev-only; disabled by default (ENABLE_DEV_TOKEN_ENDPOINT=true), blocked in production/JWKS mode
router.get('/me', authenticate, whoAmI);
router.post('/logout', authenticate, logout);
router.get('/roles', authenticate, requireRole(...ADMIN_ROLES), listRoles);
router.get('/users/:userId/roles', authenticate, requireRole(...ADMIN_ROLES), validateUuidParam('userId'), listUserRoles);
router.post('/users/:userId/roles', authenticate, requireRole(...ADMIN_ROLES), validateUuidParam('userId'), validateRoleAssignBody, assignRole);
router.delete('/users/:userId/roles/:roleName', authenticate, requireRole(...ADMIN_ROLES), validateUuidParam('userId'), validateRoleNameParam, revokeRole);

export default router;
