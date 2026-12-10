import { AppError } from '../utils/AppError.js';
import { ROLES } from '../config/roles.js';

const PLATFORM_WIDE_ROLES = new Set([ROLES.PLATFORM_ADMIN, ROLES.SYSTEM]);

export function isPlatformAdmin(roles = []) {
  return Array.isArray(roles) && roles.some((role) => PLATFORM_WIDE_ROLES.has(role));
}

/**
 * Extracts verified hospital/tenant scope strictly from validated JWT claims
 * or server-side user records. Never trusts client-supplied headers or query
 * parameters as a source of tenant identity.
 */
export function extractTenantIdFromClaims(claims) {
  if (!claims || typeof claims !== 'object') return null;
  const candidate =
    claims.hospital_id ??
    claims.hospitalId ??
    claims.tenant_id ??
    claims.tenantId ??
    claims.raw?.hospital_id ??
    claims.raw?.hospitalId ??
    claims.raw?.tenant_id ??
    null;

  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  return trimmed || null;
}

/**
 * Express middleware that blocks cross-tenant parameter or header tampering.
 * If an authenticated, hospital-scoped user attempts to override their tenant
 * via `X-Hospital-Id`, query `hospitalId`/`hospital_id`, or body
 * `hospitalId`/`hospital_id`, the request is rejected immediately with 403.
 */
export function enforceTenantBoundary(req, res, next) {
  const userHospitalId = req.hospitalId || req.user?.hospital_id || null;
  if (!userHospitalId || isPlatformAdmin(req.roles)) {
    return next();
  }

  const headerTenant = req.headers?.['x-hospital-id'];
  const queryTenant = req.query?.hospitalId ?? req.query?.hospital_id;
  const bodyTenant =
    req.body && typeof req.body === 'object'
      ? req.body.hospitalId ?? req.body.hospital_id
      : undefined;

  const supplied = [headerTenant, queryTenant, bodyTenant]
    .filter((v) => v !== undefined && v !== null && String(v).trim() !== '')
    .map((v) => String(v).trim());

  for (const candidate of supplied) {
    if (candidate !== userHospitalId) {
      return next(
        new AppError(
          'Cross-tenant access denied: requested hospital scope does not match authenticated tenant.',
          403,
          'CROSS_TENANT_ACCESS'
        )
      );
    }
  }

  return next();
}

/**
 * Verifies that a retrieved domain record belongs to the authenticated user's
 * hospital tenant. Platform admins and system service accounts bypass tenant
 * scoping; single-tenant legacy records without `hospital_id` remain readable
 * during staged migration unless strict mode (`STRICT_TENANT_ISOLATION=true`)
 * is enabled.
 */
export function assertTenantOwnership(req, resource, resourceLabel = 'resource') {
  if (!resource || isPlatformAdmin(req?.roles)) return;

  const userHospitalId = req?.hospitalId || req?.user?.hospital_id || null;
  const resourceHospitalId = resource.hospital_id ?? resource.hospitalId ?? null;
  const strictMode = (process.env.STRICT_TENANT_ISOLATION || 'false').trim().toLowerCase() === 'true';

  if (userHospitalId && resourceHospitalId && userHospitalId !== resourceHospitalId) {
    throw new AppError(
      `Access denied: ${resourceLabel} belongs to a different hospital tenant.`,
      403,
      'CROSS_TENANT_ACCESS'
    );
  }

  if (strictMode && userHospitalId && !resourceHospitalId) {
    throw new AppError(
      `Access denied: ${resourceLabel} is missing hospital tenant ownership.`,
      403,
      'CROSS_TENANT_ACCESS'
    );
  }
}
