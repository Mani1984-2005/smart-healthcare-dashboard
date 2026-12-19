import pool from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { ROLES } from '../config/roles.js';

const PLATFORM_WIDE_ROLES = new Set([ROLES.PLATFORM_ADMIN, ROLES.SYSTEM]);
const STAFF_ROLES = new Set(
  Object.values(ROLES).filter((r) => r !== ROLES.PATIENT)
);

export function isPatientScopedCaller(req) {
  const roles = req?.roles;
  if (!Array.isArray(roles) || roles.length === 0) return true;
  return !roles.some((r) => STAFF_ROLES.has(String(r).toLowerCase()));
}

export function requireVerifiedPatientId(req) {
  const pid = req?.user?.patientId ?? req?.user?.patient_id ?? null;
  if (pid === null || pid === undefined || String(pid).trim() === '') {
    throw new AppError('Forbidden: verified patient identity is required.', 403, 'FORBIDDEN');
  }
  return String(pid).trim();
}

export async function assertPrescriptionAccess(req, prescriptionId, resourceLabel = 'prescription', dbPool = pool) {
  const patientScoped = isPatientScopedCaller(req);
  const verifiedPatientId = patientScoped ? requireVerifiedPatientId(req) : null;

  const result = await dbPool.query(
    `SELECT id, patient_id, hospital_id FROM prescriptions WHERE id = $1`,
    [prescriptionId]
  );
  const row = result.rows[0];

  if (patientScoped) {
    if (!row || row.patient_id === null || row.patient_id === undefined || String(row.patient_id) !== verifiedPatientId) {
      throw new AppError(`Forbidden: you are not authorized to access this ${resourceLabel}.`, 403, 'FORBIDDEN');
    }
  } else if (!row) {
    throw AppError.notFound('Prescription not found');
  }

  assertTenantOwnership(req, row, `${resourceLabel} record`);
  return row;
}

export function assertPatientSelfScope(req, resourcePatientId, resourceLabel = 'resource') {
  if (!isPatientScopedCaller(req)) return;
  const verifiedPatientId = requireVerifiedPatientId(req);
  if (
    resourcePatientId === null ||
    resourcePatientId === undefined ||
    String(resourcePatientId) !== verifiedPatientId
  ) {
    throw new AppError(
      `Forbidden: you are not authorized to access this ${resourceLabel}.`,
      403,
      'FORBIDDEN'
    );
  }
}

export function isPlatformAdmin(roles = []) {
  return Array.isArray(roles) && roles.some((role) => PLATFORM_WIDE_ROLES.has(role));
}

/**
 * True when the request carries a verified hospital/tenant binding from
 * JWT claims or the server-side users row.
 */
export function resolveCallerHospitalId(req) {
  return req?.hospitalId || req?.user?.hospital_id || null;
}

/**
 * Fail-closed guard for endpoints that operate on hospital-scoped data:
 * an authenticated, hospital-scoped STAFF caller without any tenant binding
 * is rejected (403) instead of falling through to unscoped queries.
 * Dev/disabled auth (authMode !== 'keycloak'), platform-wide roles and
 * patient-scoped callers (isolated by verified patientId instead) are exempt.
 */
export function requireHospitalContextForStaff(req, res, next) {
  try {
    if (req?.authMode === 'keycloak' && !isPlatformAdmin(req?.roles) && !isPatientScopedCaller(req)) {
      if (!resolveCallerHospitalId(req)) {
        throw new AppError(
          'Access denied: hospital tenant context is required.',
          403,
          'CROSS_TENANT_ACCESS'
        );
      }
    }
    return next();
  } catch (err) {
    return next(err);
  }
}

const ENTITY_ACCESS_QUERIES = Object.freeze({
  patient: `SELECT id, hospital_id, id AS patient_id FROM patients WHERE id = $1`,
  prescription: `SELECT id, hospital_id, patient_id FROM prescriptions WHERE id = $1`,
  invoice: `SELECT id, hospital_id, patient_id FROM invoices WHERE id = $1`,
  lab_report: `SELECT id, hospital_id, patient_id FROM lab_reports WHERE id = $1`,
  dispensation: `SELECT d.id, p.hospital_id, p.patient_id
                 FROM dispensations d
                 JOIN prescriptions p ON p.id = d.prescription_id
                 WHERE d.id = $1`,
});

export const APPROVAL_ENTITY_TYPES = Object.freeze(Object.keys(ENTITY_ACCESS_QUERIES));

/**
 * Resolves a versioned/approval target entity and enforces tenant ownership
 * (and patient self-scope for patient-scoped callers). Shared by approvals
 * and version history so both modules apply identical isolation rules.
 */
export async function assertEntityAccess(req, entityType, entityId, label = 'entity', dbPool = pool) {
  const query = ENTITY_ACCESS_QUERIES[entityType];
  if (!query) {
    throw AppError.badRequest(`Unsupported entityType "${entityType}".`);
  }
  const result = await dbPool.query(query, [entityId]);
  const row = result.rows[0];
  if (!row) throw AppError.notFound(`${label} not found`);
  assertTenantOwnership(req, row, `${label} record`);
  assertPatientSelfScope(req, row.patient_id, label);
  return row;
}

/**
 * Platform-wide or tenant-scoped list filter for tables carrying hospital_id.
 * Legacy rows with NULL hospital_id remain visible in non-strict mode and
 * are excluded in strict mode, matching other modules.
 */
export function buildHospitalScopeClause({ hospitalId, platformAdmin, strictMode, column = 'hospital_id', params = [] }) {
  if (platformAdmin || !hospitalId) {
    return { sql: '', params };
  }
  params.push(hospitalId);
  const placeholder = `$${params.length}`;
  return {
    sql: strictMode ? `${column} = ${placeholder}` : `(${column} = ${placeholder} OR ${column} IS NULL)`,
    params,
  };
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
  const userHospitalId = resolveCallerHospitalId(req);
  if (isPlatformAdmin(req.roles)) {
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

  if (!userHospitalId) {
    // A caller with no verified tenant binding must not be able to assert an
    // arbitrary tenant identity (self-selected tenant, V-1/P-2 adjacent).
    if (supplied.length > 0) {
      return next(
        new AppError(
          'Cross-tenant access denied: hospital tenant context is required to scope tenant parameters.',
          403,
          'CROSS_TENANT_ACCESS'
        )
      );
    }
    return next();
  }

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
 *
 * Fails closed (V-1): a hospital-scoped STAFF caller with NO tenant binding
 * is denied access to any tenant-owned record — previously this was a no-op
 * that exposed every hospital's records. Patient-scoped callers are exempt
 * from the missing-context rule because their isolation key is the verified
 * patientId (self-scope), not the tenant; tenant mismatch and strict-mode
 * rules still apply to them.
 */
export function assertTenantOwnership(req, resource, resourceLabel = 'resource') {
  if (!resource || isPlatformAdmin(req?.roles)) return;

  const userHospitalId = resolveCallerHospitalId(req);
  const resourceHospitalId = resource.hospital_id ?? resource.hospitalId ?? null;
  const strictMode = (process.env.STRICT_TENANT_ISOLATION || 'false').trim().toLowerCase() === 'true';
  const staffCaller = !isPatientScopedCaller(req);

  if (userHospitalId && resourceHospitalId && userHospitalId !== resourceHospitalId) {
    throw new AppError(
      `Access denied: ${resourceLabel} belongs to a different hospital tenant.`,
      403,
      'CROSS_TENANT_ACCESS'
    );
  }

  if (staffCaller && !userHospitalId && resourceHospitalId) {
    throw new AppError(
      `Access denied: hospital tenant context is required to access this ${resourceLabel}.`,
      403,
      'CROSS_TENANT_ACCESS'
    );
  }

  if (strictMode && staffCaller && !userHospitalId) {
    throw new AppError(
      'Access denied: hospital tenant context is required.',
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

/**
 * Resolves authenticated hospital context for list/export endpoints.
 * Fails closed: an authenticated (authMode 'keycloak'), non-platform caller
 * without hospital context is rejected — regardless of STRICT_TENANT_ISOLATION
 * — because dropping the hospital_id predicate would expose every tenant's
 * rows (V-1). Dev/disabled auth mode keeps the legacy permissive behaviour
 * so local workflows and legacy NULL-tenant migration outside production
 * remain possible.
 */
export function resolveTenantListContext(req) {
  const hospitalId = resolveCallerHospitalId(req);
  const platformAdmin = isPlatformAdmin(req?.roles);
  const strictMode = (process.env.STRICT_TENANT_ISOLATION || 'false').trim().toLowerCase() === 'true';
  const authEnabled =
    req?.authMode === 'keycloak' ||
    (process.env.AUTH_ENABLED || 'false').trim().toLowerCase() === 'true';

  // Patient-scoped callers with a verified patientId are isolated by their
  // own record key rather than the tenant, so a missing hospital binding does
  // not unscope their queries (controllers apply patientScopeId instead).
  const verifiedPatientScope =
    isPatientScopedCaller(req) &&
    req?.user?.patientId !== null &&
    req?.user?.patientId !== undefined &&
    String(req.user.patientId).trim() !== '';

  if (authEnabled && !platformAdmin && !hospitalId && !verifiedPatientScope) {
    throw new AppError(
      'Access denied: hospital tenant context is required.',
      403,
      'CROSS_TENANT_ACCESS'
    );
  }

  return { hospitalId, platformAdmin, strictMode };
}
