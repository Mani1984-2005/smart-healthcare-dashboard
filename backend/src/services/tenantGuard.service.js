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

/**
 * Resolves authenticated hospital context for list/export endpoints and
 * rejects missing tenant context when STRICT_TENANT_ISOLATION=true and
 * authentication is enabled.
 */
export function resolveTenantListContext(req) {
  const hospitalId = req?.hospitalId || req?.user?.hospital_id || null;
  const platformAdmin = isPlatformAdmin(req?.roles);
  const strictMode = (process.env.STRICT_TENANT_ISOLATION || 'false').trim().toLowerCase() === 'true';
  const authEnabled =
    req?.authMode === 'keycloak' ||
    (process.env.AUTH_ENABLED || 'false').trim().toLowerCase() === 'true';

  if (strictMode && authEnabled && !platformAdmin && !hospitalId) {
    throw new AppError(
      'Access denied: hospital tenant context is required.',
      403,
      'CROSS_TENANT_ACCESS'
    );
  }

  return { hospitalId, platformAdmin, strictMode };
}
