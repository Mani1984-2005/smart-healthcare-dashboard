import { authEnv, isProductionEnv } from '../config/authEnv.js';
import { verifyAccessToken } from '../services/keycloakAdapter.service.js';
import { getOrProvisionUser, resolvePermissions } from '../services/rbac.service.js';
import { enforceTenantBoundary } from '../services/tenantGuard.service.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';

const SYSTEM_USER = {
  id: '00000000-0000-0000-0000-000000000001',
  full_name: 'System User',
  email: 'system@medicare-pro.local',
};

/**
 * Resolves the verified hospital/tenant binding for the request.
 * The server-side users.hospital_id (populated from a trusted claim at first
 * login) is authoritative; the JWT claim only fills a binding that does not
 * exist yet. A claim conflicting with the verified server-side binding is
 * rejected, mirroring the patient_id conflict check below (V-1/P-2).
 */
function resolveHospitalContext(user, claims) {
  const dbHospitalId = user?.hospital_id ?? null;
  const claimHospitalId = claims?.hospitalId ?? null;
  const hasDb =
    dbHospitalId !== null && dbHospitalId !== undefined && String(dbHospitalId).trim() !== '';
  const hasClaim =
    claimHospitalId !== null &&
    claimHospitalId !== undefined &&
    String(claimHospitalId).trim() !== '';
  if (hasDb && hasClaim && String(dbHospitalId).trim() !== String(claimHospitalId).trim()) {
    throw new AppError(
      'Forbidden: token hospital identity conflicts with verified user mapping.',
      403,
      'FORBIDDEN'
    );
  }
  if (hasDb) return String(dbHospitalId).trim();
  if (hasClaim) return String(claimHospitalId).trim();
  return null;
}

/**
 * Populates req.user / req.roles / req.permissions / req.hospitalId from a Bearer JWT.
 *
 * - AUTH_ENABLED=true: enforces verified Bearer token (401 on missing/invalid/revoked).
 * - AUTH_ENABLED=false + NODE_ENV=production: FAILS CLOSED with 503 AUTH_REQUIRED.
 * - AUTH_ENABLED=false + non-production: development-only compatibility mode
 *   attaching SYSTEM_USER so local workflows remain testable before OIDC setup.
 */
export const authenticate = asyncHandler(async (req, res, next) => {
  if (!authEnv.authEnabled) {
    if (isProductionEnv()) {
      return next(
        new AppError(
          'Service authentication is not configured. Provision OIDC/Keycloak and set AUTH_ENABLED=true before enabling API access in production.',
          503,
          'AUTH_REQUIRED'
        )
      );
    }

    req.user = SYSTEM_USER;
    req.roles = ['system'];
    req.permissions = await resolvePermissions(['system']);
    req.hospitalId = null;
    req.authMode = 'disabled';
    return next();
  }

  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) {
    return next(new AppError('Missing or malformed Authorization header', 401, 'UNAUTHORIZED'));
  }

  const claims = await verifyAccessToken(token);
  const { user, roles } = await getOrProvisionUser({
    subject: claims.subject,
    email: claims.email,
    fullName: claims.fullName,
    tokenRoles: claims.roles,
    hospitalId: claims.hospitalId,
  });

  if (user?.is_active === false) {
    return next(new AppError('Account is disabled. Contact your administrator.', 403, 'USER_DISABLED'));
  }

  const hasPatientIdColumn =
    Boolean(user) && Object.prototype.hasOwnProperty.call(user, 'patient_id');
  const dbPatientId = user?.patient_id ?? null;
  const claimPatientId = claims.patientId ?? null;
  const hasDbPatientId =
    dbPatientId !== null && dbPatientId !== undefined && String(dbPatientId).trim() !== '';
  const hasClaimPatientId =
    claimPatientId !== null && claimPatientId !== undefined && String(claimPatientId).trim() !== '';

  if (
    hasDbPatientId &&
    hasClaimPatientId &&
    String(dbPatientId).trim() !== String(claimPatientId).trim()
  ) {
    return next(
      new AppError(
        'Forbidden: token patient identity conflicts with verified user mapping.',
        403,
        'FORBIDDEN'
      )
    );
  }

  // Never fall back to JWT patient_id when users.patient_id is NULL (or in production).
  const allowClaimFallback = !isProductionEnv() && !hasPatientIdColumn;
  const resolvedPatientId = hasDbPatientId
    ? dbPatientId
    : (allowClaimFallback && hasClaimPatientId ? claimPatientId : null);

  req.user = {
    ...user,
    tenantId: claims.tenantId || null,
    patientId: resolvedPatientId,
  };
  req.roles = roles;
  req.permissions = await resolvePermissions(roles);
  // Server-side users.hospital_id is authoritative; the JWT claim only fills
  // a binding that does not exist yet (rejected above on conflict).
  req.hospitalId = resolveHospitalContext(user, claims);
  req.authToken = token;
  req.tokenClaims = claims;
  req.authMode = 'keycloak';
  return enforceTenantBoundary(req, res, next);
});

/**
 * Same as `authenticate` but allows anonymous callers without rejecting.
 * Never grants elevated SYSTEM_USER privileges when AUTH_ENABLED=true or in
 * production.
 */
export const authenticateOptional = asyncHandler(async (req, res, next) => {
  if (!authEnv.authEnabled) {
    if (isProductionEnv()) {
      req.user = null;
      req.roles = [];
      req.permissions = [];
      req.authMode = 'unauthenticated';
      return next();
    }
    req.user = SYSTEM_USER;
    req.roles = ['system'];
    req.permissions = await resolvePermissions(['system']);
    req.authMode = 'disabled';
    return next();
  }

  if (!req.headers.authorization) {
    req.user = null;
    req.roles = [];
    req.permissions = [];
    req.authMode = 'anonymous';
    return next();
  }

  const [scheme, token] = req.headers.authorization.split(' ');
  if (scheme !== 'Bearer' || !token) {
    req.user = null;
    req.roles = [];
    req.permissions = [];
    req.authMode = 'anonymous';
    return next();
  }

  try {
    const claims = await verifyAccessToken(token);
    const { user, roles } = await getOrProvisionUser({
      subject: claims.subject,
      email: claims.email,
      fullName: claims.fullName,
      tokenRoles: claims.roles,
      hospitalId: claims.hospitalId,
    });
    if (user?.is_active === false) {
      return next(new AppError('Account is disabled. Contact your administrator.', 403, 'USER_DISABLED'));
    }
    const hasPatientIdColumn =
      Boolean(user) && Object.prototype.hasOwnProperty.call(user, 'patient_id');
    const dbPatientId = user?.patient_id ?? null;
    const claimPatientId = claims.patientId ?? null;
    const hasDbPatientId =
      dbPatientId !== null && dbPatientId !== undefined && String(dbPatientId).trim() !== '';
    const hasClaimPatientId =
      claimPatientId !== null && claimPatientId !== undefined && String(claimPatientId).trim() !== '';
    if (
      hasDbPatientId &&
      hasClaimPatientId &&
      String(dbPatientId).trim() !== String(claimPatientId).trim()
    ) {
      throw new AppError(
        'Forbidden: token patient identity conflicts with verified user mapping.',
        403,
        'FORBIDDEN'
      );
    }
    const allowClaimFallback = !isProductionEnv() && !hasPatientIdColumn;
    const resolvedPatientId = hasDbPatientId
      ? dbPatientId
      : (allowClaimFallback && hasClaimPatientId ? claimPatientId : null);
    req.user = {
      ...user,
      tenantId: claims.tenantId || null,
      patientId: resolvedPatientId,
    };
    req.hospitalId = resolveHospitalContext(user, claims);
    req.roles = roles;
    req.permissions = await resolvePermissions(roles);
    req.authMode = 'keycloak';
  } catch (err) {
    logger.debug('Optional auth failed, continuing unauthenticated', { error: err.message });
    req.user = null;
    req.roles = [];
    req.permissions = [];
    req.authMode = 'anonymous';
  }
  next();
});
