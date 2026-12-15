import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { authEnv, isProductionEnv } from '../config/authEnv.js';
import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';
import { isTokenRevoked } from './tokenRevocation.service.js';
import { extractTenantIdFromClaims } from './tenantGuard.service.js';

const ALLOWED_OIDC_ALGORITHMS = ['RS256', 'RS384', 'RS512', 'ES256', 'ES384', 'PS256'];

let cachedJwksUri = null;
let remoteJwks = null;

function getJwks() {
  const uri = authEnv.keycloak.jwksUri;
  if (!uri) return null;
  if (!remoteJwks || cachedJwksUri !== uri) {
    remoteJwks = createRemoteJWKSet(new URL(uri), {
      cacheMaxAge: authEnv.jwksCacheMaxAgeMs,
    });
    cachedJwksUri = uri;
  }
  return remoteJwks;
}

function readClaimPath(claims, path) {
  return path.split('.').reduce((acc, key) => (acc && typeof acc === 'object' ? acc[key] : undefined), claims);
}

/**
 * Verifies a Bearer token against the configured Keycloak realm's JWKS
 * endpoint (RS256). Falls back to a locally-signed HS256 dev token ONLY in
 * non-production when no JWKS URI is configured.
 * Enforces server-side token revocation checks and extracts normalized claims.
 */
export async function verifyAccessToken(rawToken) {
  const jwks = getJwks();

  let payload;
  if (jwks) {
    try {
      const { payload: verified } = await jwtVerify(rawToken, jwks, {
        algorithms: ALLOWED_OIDC_ALGORITHMS,
        issuer: authEnv.keycloak.issuer || undefined,
        audience: authEnv.keycloak.audience || undefined,
      });
      payload = verified;
    } catch (err) {
      logger.warn('Keycloak token verification failed', { error: err.message });
      throw new AppError('Invalid or expired access token', 401, 'UNAUTHORIZED');
    }
  } else {
    if (isProductionEnv()) {
      throw new AppError(
        'OIDC JWKS verification is required in production. Configure KEYCLOAK_JWKS_URI.',
        503,
        'AUTH_REQUIRED'
      );
    }
    // Non-production dev fallback — HS256 tokens minted by /api/auth/dev-token
    try {
      payload = jwt.verify(rawToken, authEnv.devJwtSecret, { algorithms: ['HS256'] });
    } catch {
      throw new AppError('Invalid or expired dev access token', 401, 'UNAUTHORIZED');
    }
  }

  if (await isTokenRevoked(rawToken, payload)) {
    throw new AppError('Access token has been revoked. Please sign in again.', 401, 'TOKEN_REVOKED');
  }
  if (!payload?.sub || typeof payload.sub !== 'string' || !payload.sub.trim()) {
    throw new AppError('Access token is missing a valid subject claim.', 401, 'UNAUTHORIZED');
  }

  const realmRoles = readClaimPath(payload, authEnv.keycloak.rolesClaimPath) || [];
  const clientRoles = readClaimPath(payload, authEnv.keycloak.clientRolesClaimPath) || [];
  const roles = [...new Set([...(realmRoles || []), ...(clientRoles || [])])];
  const hospitalId = extractTenantIdFromClaims(payload);

  return {
    subject: payload.sub,
    email: payload.email || null,
    fullName: payload.name || payload.preferred_username || null,
    tenantId: payload.tenant_id || payload.tenantId || null,
    patientId: payload.patient_id || payload.patientId || null,
    roles,
    hospitalId,
    jti: payload.jti || null,
    exp: payload.exp || null,
    raw: payload,
  };
}

/**
 * Dev-only helper: mints a short-lived HS256 token carrying the requested
 * roles (and optional hospitalId tenant claim), so RBAC/tenant/logout flows
 * can be exercised end to end without a running Keycloak instance.
 * Disabled in production.
 */
export function mintDevToken({
  subject,
  email,
  fullName,
  roles = [],
  hospitalId = null,
  tenantId = null,
  patientId = null,
  expiresIn = '8h',
}) {
  if (isProductionEnv()) {
    throw new AppError('Dev token minting is disabled in production.', 403, 'FORBIDDEN');
  }
  const claims = {
    sub: subject,
    email,
    name: fullName,
    jti: crypto.randomUUID(),
    realm_access: { roles },
  };
  if (hospitalId) {
    claims.hospital_id = String(hospitalId).trim();
  }
  if (tenantId) {
    claims.tenant_id = tenantId;
  }
  if (patientId) {
    claims.patient_id = patientId;
  }
  return jwt.sign(
    claims,
    authEnv.devJwtSecret,
    { algorithm: 'HS256', expiresIn }
  );
}
