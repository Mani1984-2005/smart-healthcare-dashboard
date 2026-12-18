import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { requirePermission, requireRole } from '../middleware/authorize.js';
import { validateUuidParam, validatePagination } from '../middleware/validate.js';
import {
  validateApprovalCreate,
  validateApprovalDecision,
  validateApprovalEscalation,
  validateApprovalQueueQuery,
} from '../middleware/validateWorkflow.js';
import { PERMISSIONS, ROLES } from '../config/roles.js';
import { createRequest, getQueue, getRequest, decide, escalate } from '../controllers/approval.controller.js';

const router = Router();
const STAFF_ROLES = [
  ROLES.PLATFORM_ADMIN,
  ROLES.HOSPITAL_ADMIN,
  ROLES.ADMIN,
  ROLES.DOCTOR,
  ROLES.NURSE,
  ROLES.PHARMACIST,
  ROLES.LAB_TECHNICIAN,
  ROLES.RADIOLOGIST,
  ROLES.BILLING_CLERK,
  ROLES.BILLING_STAFF,
  ROLES.RECEPTIONIST,
  ROLES.SYSTEM,
];

router.post('/', authenticate, requireRole(...STAFF_ROLES), validateApprovalCreate, createRequest);
router.get('/', authenticate, requirePermission(PERMISSIONS.APPROVAL_DECIDE), validatePagination, validateApprovalQueueQuery, getQueue);
router.get('/:id', authenticate, validateUuidParam('id'), getRequest);
router.post('/:id/decide', authenticate, requirePermission(PERMISSIONS.APPROVAL_DECIDE), validateUuidParam('id'), validateApprovalDecision, decide);
router.post('/:id/escalate', authenticate, requirePermission(PERMISSIONS.APPROVAL_DECIDE), validateUuidParam('id'), validateApprovalEscalation, escalate);

export default router;
