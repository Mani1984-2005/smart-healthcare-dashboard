import { asyncHandler } from '../utils/asyncHandler.js';
import { AppError } from '../utils/AppError.js';
import { PERMISSIONS, ROLES } from '../config/roles.js';
import { recordAudit, auditContextFromRequest } from '../services/audit.service.js';
import * as approvalService from '../services/approval.service.js';

const ADMIN_OVERRIDE_ROLES = new Set([ROLES.ADMIN, ROLES.HOSPITAL_ADMIN, ROLES.PLATFORM_ADMIN, ROLES.SYSTEM]);

export const createRequest = asyncHandler(async (req, res) => {
  const { entityType, entityId, action, requiredRole, payload, reason } = req.body || {};
  const request = await approvalService.createRequest({
    entityType, entityId, action, requiredRole, payload, reason, requestedBy: req.user?.id,
  });

  await recordAudit({
    userId: req.user?.id,
    action: 'APPROVAL_REQUESTED',
    details: { approvalRequestId: request.id, entityType, entityId, action: request.action },
    ...auditContextFromRequest(req),
  });

  res.status(201).json({ success: true, data: request });
});

export const getQueue = asyncHandler(async (req, res) => {
  const { status = 'pending', entityType } = req.query;
  const rows = await approvalService.getQueue({
    status, entityType, requiredRole: req.roles?.[0], limit: req.pagination?.limit, offset: req.pagination?.offset,
  });
  res.json({ success: true, data: rows });
});

export const getRequest = asyncHandler(async (req, res) => {
  const data = await approvalService.getRequest(req.params.id);
  const roles = req.roles || [];
  const permissions = new Set(req.permissions || []);
  const isPrivileged =
    permissions.has(PERMISSIONS.APPROVAL_DECIDE) ||
    roles.some((r) => ADMIN_OVERRIDE_ROLES.has(r) || r === ROLES.AUDITOR);
  const isOwner = Boolean(req.user?.id && data.request?.requested_by === req.user.id);

  if (req.authMode === 'keycloak' && !isPrivileged && !isOwner) {
    throw new AppError('You do not have permission to view this approval request.', 403, 'FORBIDDEN');
  }

  res.json({ success: true, data });
});

export const decide = asyncHandler(async (req, res) => {
  const { decision, note } = req.body || {};
  const existing = await approvalService.getRequest(req.params.id);
  const roles = req.roles || [];
  const isAdminOverride = roles.some((r) => ADMIN_OVERRIDE_ROLES.has(r));

  // Separation of duties: non-admin requester cannot self-approve their own request
  if (
    req.authMode === 'keycloak' &&
    !isAdminOverride &&
    req.user?.id &&
    existing.request?.requested_by === req.user.id
  ) {
    throw new AppError(
      'Separation of duties violation: requesters cannot decide their own approval requests.',
      403,
      'FORBIDDEN'
    );
  }

  const updated = await approvalService.decide(req.params.id, { decision, decidedBy: req.user?.id, note });

  await recordAudit({
    userId: req.user?.id,
    action: decision === 'approve' ? 'APPROVAL_GRANTED' : 'APPROVAL_REJECTED',
    details: { approvalRequestId: updated.id, entityType: updated.entity_type, entityId: updated.entity_id },
    ...auditContextFromRequest(req),
  });

  res.json({ success: true, data: updated });
});

export const escalate = asyncHandler(async (req, res) => {
  const { note, newRequiredRole } = req.body || {};
  const updated = await approvalService.escalate(req.params.id, { escalatedBy: req.user?.id, note, newRequiredRole });

  await recordAudit({
    userId: req.user?.id,
    action: 'APPROVAL_ESCALATED',
    details: { approvalRequestId: req.params.id, newRequiredRole },
    ...auditContextFromRequest(req),
  });

  res.json({ success: true, data: updated });
});
