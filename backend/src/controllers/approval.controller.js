import { asyncHandler } from '../utils/asyncHandler.js';
import { AppError } from '../utils/AppError.js';
import { PERMISSIONS, ROLES } from '../config/roles.js';
import { recordAudit, auditContextFromRequest } from '../services/audit.service.js';
import * as approvalService from '../services/approval.service.js';
import {
  assertEntityAccess,
  assertTenantOwnership,
  resolveTenantListContext,
} from '../services/tenantGuard.service.js';

const ADMIN_OVERRIDE_ROLES = new Set([ROLES.ADMIN, ROLES.HOSPITAL_ADMIN, ROLES.PLATFORM_ADMIN, ROLES.SYSTEM]);

function isPrivilegedActor(req) {
  const roles = req.roles || [];
  const permissions = new Set(req.permissions || []);
  return (
    permissions.has(PERMISSIONS.APPROVAL_DECIDE) ||
    roles.some((r) => ADMIN_OVERRIDE_ROLES.has(r) || r === ROLES.AUDITOR)
  );
}

function isRequestOwner(req, request) {
  return Boolean(req.user?.id && request?.requested_by && String(request.requested_by) === String(req.user.id));
}

async function loadAccessibleRequest(req, id) {
  const data = await approvalService.getRequest(id);
  assertTenantOwnership(req, data.request, 'approval request');
  await assertEntityAccess(req, data.request.entity_type, data.request.entity_id, 'approval target');
  if (!isPrivilegedActor(req) && !isRequestOwner(req, data.request)) {
    throw new AppError('You do not have permission to access this approval request.', 403, 'FORBIDDEN');
  }
  return data;
}

export const createRequest = asyncHandler(async (req, res) => {
  const { entityType, entityId, action, requiredRole, payload, reason } = req.body || {};
  const entity = await assertEntityAccess(req, entityType, entityId, 'approval target');
  const tenant = resolveTenantListContext(req);
  const hospitalId = tenant.hospitalId
    || (tenant.platformAdmin ? req.body?.hospitalId || req.body?.hospital_id || entity.hospital_id || null : null)
    || entity.hospital_id
    || null;
  const request = await approvalService.createRequest({
    entityType, entityId, action, requiredRole, payload, reason,
    requestedBy: req.user?.id, hospitalId,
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
  const { page = 1, limit = 20, offset = 0 } = req.pagination || {};
  const { hospitalId, platformAdmin, strictMode } = resolveTenantListContext(req);
  const { requests, total } = await approvalService.getQueue({
    status,
    entityType,
    requiredRoles: req.roles || [],
    hospitalId,
    platformAdmin,
    strictTenantIsolation: strictMode,
    limit,
    offset,
  });
  res.json({
    success: true,
    data: requests,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  });
});

export const getRequest = asyncHandler(async (req, res) => {
  const data = await loadAccessibleRequest(req, req.params.id);
  res.json({ success: true, data });
});

export const decide = asyncHandler(async (req, res) => {
  const { decision, note } = req.body || {};
  const existing = await loadAccessibleRequest(req, req.params.id);
  const roles = req.roles || [];
  const isAdminOverride = roles.some((r) => ADMIN_OVERRIDE_ROLES.has(r));

  // Separation of duties: non-admin requester cannot self-approve their own request
  if (
    !isAdminOverride &&
    req.user?.id &&
    existing.request?.requested_by &&
    String(existing.request.requested_by) === String(req.user.id)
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
  await loadAccessibleRequest(req, req.params.id);
  const updated = await approvalService.escalate(req.params.id, { escalatedBy: req.user?.id, note, newRequiredRole });

  await recordAudit({
    userId: req.user?.id,
    action: 'APPROVAL_ESCALATED',
    details: { approvalRequestId: req.params.id, newRequiredRole },
    ...auditContextFromRequest(req),
  });

  res.json({ success: true, data: updated });
});
