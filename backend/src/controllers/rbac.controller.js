import { asyncHandler } from '../utils/asyncHandler.js';
import { AppError } from '../utils/AppError.js';
import { authEnv, isProductionEnv } from '../config/authEnv.js';
import { mintDevToken } from '../services/keycloakAdapter.service.js';
import { revokeToken } from '../services/tokenRevocation.service.js';
import { ROLES } from '../config/roles.js';
import * as rbacService from '../services/rbac.service.js';
import { recordAudit, auditContextFromRequest } from '../services/audit.service.js';
import { assertTenantOwnership, isPlatformAdmin } from '../services/tenantGuard.service.js';

// Deliberate safe allowlist for the dev-only token endpoint. Platform-wide
// roles (platform_admin, system) and the unrestricted "admin" role are
// excluded so an unauthenticated endpoint can never mint cross-tenant or
// all-permissions privilege. hospital_admin remains available for testing
// admin flows within a single tenant.
const ALLOWED_DEV_ROLES = new Set([
  ROLES.HOSPITAL_ADMIN,
  ROLES.DOCTOR,
  ROLES.NURSE,
  ROLES.PHARMACIST,
  ROLES.LAB_TECHNICIAN,
  ROLES.RADIOLOGIST,
  ROLES.BILLING_CLERK,
  ROLES.BILLING_STAFF,
  ROLES.RECEPTIONIST,
  ROLES.AUDITOR,
  ROLES.PATIENT,
]);

export const whoAmI = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: {
      user: req.user,
      roles: req.roles,
      permissions: req.permissions,
      hospitalId: req.hospitalId || null,
      authMode: req.authMode || 'disabled',
    },
  });
});

export const logout = asyncHandler(async (req, res) => {
  const result = req.authToken
    ? await revokeToken(req.authToken, req.tokenClaims, req.user?.id)
    : { revokedUntil: new Date().toISOString() };

  await recordAudit({
    userId: req.user?.id,
    action: 'USER_LOGGED_OUT',
    details: { authMode: req.authMode || 'disabled' },
    ...auditContextFromRequest(req),
  });

  res.json({
    success: true,
    data: { loggedOut: true, revokedUntil: result.revokedUntil },
  });
});

export const listRoles = asyncHandler(async (req, res) => {
  const roles = await rbacService.listRoles();
  res.json({ success: true, data: roles });
});

const PRIVILEGED_PLATFORM_ROLES = new Set([ROLES.PLATFORM_ADMIN, ROLES.ADMIN, ROLES.SYSTEM]);

export const listUserRoles = asyncHandler(async (req, res) => {
  const targetUser = await rbacService.getUserById(req.params.userId);
  assertTenantOwnership(req, targetUser, 'user account');
  const roles = await rbacService.listRolesForUser(req.params.userId);
  res.json({ success: true, data: roles });
});

export const assignRole = asyncHandler(async (req, res) => {
  const { roleName } = req.body || {};
  if (!roleName) throw AppError.badRequest('"roleName" is required.');
  if (roleName === ROLES.SYSTEM) {
    throw new AppError('The "system" role cannot be assigned via API.', 403, 'FORBIDDEN');
  }
  if (PRIVILEGED_PLATFORM_ROLES.has(roleName) && !isPlatformAdmin(req.roles)) {
    throw new AppError('Only platform administrators may assign platform-wide roles.', 403, 'FORBIDDEN');
  }
  const targetUser = await rbacService.getUserById(req.params.userId);
  assertTenantOwnership(req, targetUser, 'user account');

  const role = await rbacService.assignRole(req.params.userId, roleName);
  await recordAudit({
    userId: req.user?.id,
    action: 'ROLE_ASSIGNED',
    details: { targetUserId: req.params.userId, role: role.name },
    ...auditContextFromRequest(req),
  });
  res.status(201).json({ success: true, data: role });
});

export const revokeRole = asyncHandler(async (req, res) => {
  if (PRIVILEGED_PLATFORM_ROLES.has(req.params.roleName) && !isPlatformAdmin(req.roles)) {
    throw new AppError('Only platform administrators may revoke platform-wide roles.', 403, 'FORBIDDEN');
  }
  const targetUser = await rbacService.getUserById(req.params.userId);
  assertTenantOwnership(req, targetUser, 'user account');

  await rbacService.revokeRole(req.params.userId, req.params.roleName);
  await recordAudit({
    userId: req.user?.id,
    action: 'ROLE_REVOKED',
    details: { targetUserId: req.params.userId, role: req.params.roleName },
    ...auditContextFromRequest(req),
  });
  res.json({ success: true, data: { revoked: true } });
});

/**
 * DEV-ONLY endpoint: mints a locally-signed JWT so the rest of the API
 * (approvals, notifications, scanner, biometrics, clinical assistant) can
 * be exercised with realistic roles before Keycloak is provisioned.
 * Disabled by default (requires ENABLE_DEV_TOKEN_ENDPOINT=true), always
 * disabled in production, and disabled whenever a real Keycloak JWKS
 * endpoint is configured. Roles are restricted to a safe allowlist.
 */
export const issueDevToken = asyncHandler(async (req, res) => {
  if (isProductionEnv()) {
    throw new AppError('Dev token issuance is disabled in production.', 403, 'FORBIDDEN');
  }
  if (authEnv.keycloak.jwksUri) {
    throw new AppError(
      'Dev token issuance is disabled once KEYCLOAK_JWKS_URI is configured.',
      403,
      'FORBIDDEN'
    );
  }
  if (!authEnv.devTokenEndpointEnabled) {
    throw new AppError(
      'Dev token endpoint is disabled. Set ENABLE_DEV_TOKEN_ENDPOINT=true to opt in for local development.',
      403,
      'FORBIDDEN'
    );
  }
  const {
    subject = 'dev-user-1',
    email = 'dev@medicare-pro.local',
    fullName = 'Dev User',
    roles = [ROLES.DOCTOR],
    hospitalId = null,
  } = req.body || {};
  if (!Array.isArray(roles) || roles.length === 0 || roles.some((r) => !ALLOWED_DEV_ROLES.has(r))) {
    throw AppError.badRequest(`Invalid "roles". Allowed: ${[...ALLOWED_DEV_ROLES].join(', ')}.`);
  }
  const token = mintDevToken({ subject, email, fullName, roles, hospitalId });
  res.json({ success: true, data: { accessToken: token, expiresIn: '8h', roles, hospitalId } });
});
