// Part 3B — Auth/RBAC environment config. Isolated from config/env.js so
// Part 1-3A modules remain untouched; imported only by auth-aware modules.
import crypto from 'crypto';
import dotenv from 'dotenv';
dotenv.config();

// Ephemeral in-memory signing key used ONLY in non-production when
// DEV_JWT_SECRET is unset. Never persisted and never used in production.
const ephemeralDevJwtSecret = crypto.randomBytes(32).toString('hex');

export function isProductionEnv() {
  return (process.env.NODE_ENV || 'development').trim().toLowerCase() === 'production';
}

export const authEnv = {
  // Master switch. Read dynamically so runtime environment and tests are accurate.
  get authEnabled() {
    return (process.env.AUTH_ENABLED || 'false').trim().toLowerCase() === 'true';
  },

  get isProduction() {
    return isProductionEnv();
  },

  // Keycloak / OIDC - standard realm export values.
  keycloak: {
    get issuer() {
      return (process.env.KEYCLOAK_ISSUER || '').trim();
    },
    get audience() {
      return (process.env.KEYCLOAK_AUDIENCE || 'medicare-pro-api').trim();
    },
    get jwksUri() {
      return (process.env.KEYCLOAK_JWKS_URI || '').trim();
    },
    get rolesClaimPath() {
      return (process.env.KEYCLOAK_ROLES_CLAIM || 'realm_access.roles').trim();
    },
    get clientRolesClaimPath() {
      return (process.env.KEYCLOAK_CLIENT_ROLES_CLAIM || 'resource_access.medicare-pro-api.roles').trim();
    },
  },

  // Local dev fallback so the API is testable before Keycloak is wired up.
  // Refused entirely in production or when KEYCLOAK_JWKS_URI is configured.
  get devJwtSecret() {
    return (process.env.DEV_JWT_SECRET || '').trim() || ephemeralDevJwtSecret;
  },

  get jwksCacheMaxAgeMs() {
    return Number(process.env.JWKS_CACHE_MAX_AGE_MS || 10 * 60 * 1000);
  },
};
