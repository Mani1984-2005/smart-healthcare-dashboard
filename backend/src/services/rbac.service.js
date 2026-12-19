import { AppError } from '../utils/AppError.js';
import { isDatabaseConnectionError } from '../utils/dbError.js';
import { logger } from '../utils/logger.js';
import { DEFAULT_ROLE_PERMISSIONS, ROLES } from '../config/roles.js';
import * as rbacRepo from '../repositories/rbac.repository.js';

const ASSIGNABLE_ROLES = new Set(
  Object.values(ROLES).filter((r) => r !== ROLES.SYSTEM)
);

// Privileged roles may be asserted by a signed token for the CURRENT session
// but are never persisted into user_roles: first-login seeding must not turn
// an unvetted token into permanent, database-backed authority (P-1).
const PRIVILEGED_TOKEN_ROLES = new Set([ROLES.PLATFORM_ADMIN, ROLES.ADMIN]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeHospitalClaim(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return UUID_RE.test(trimmed) ? trimmed : null;
}

const DEFAULT_PERMISSION_CACHE_TTL_MS = 30_000;
const MAX_PERMISSION_CACHE_TTL_MS = 60_000;
const permissionsCache = new Map();

function getPermissionCacheTtlMs() {
  const raw = process.env.RBAC_PERMISSION_CACHE_TTL_MS;
  if (raw === undefined || String(raw).trim() === '') {
    return DEFAULT_PERMISSION_CACHE_TTL_MS;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.min(parsed, MAX_PERMISSION_CACHE_TTL_MS);
}

/**
 * Clears the in-memory role-to-permission cache (e.g., after RBAC matrix updates or in tests).
 */
export function invalidatePermissionsCache() {
  permissionsCache.clear();
}

/**
 * Resolves the effective permission set for a list of role names.
 * Reads the DB-curated role_permissions matrix first. Fails CLOSED:
 *  - DB error            -> deny (no permissions), never cached;
 *  - DB answered empty   -> deny, UNLESS the whole role_permissions table is
 *                           empty (fresh install before any matrix rows exist),
 *                           in which case the hardcoded least-privilege
 *                           defaults apply so a fresh install still works.
 * Rationale (V-9): falling back to defaults on error granted every
 * permission to admin roles during outages and silently undid deliberate
 * "revoke everything" configurations.
 */
export async function resolvePermissions(roleNames = []) {
  const names = roleNames.length ? roleNames : [ROLES.PATIENT];
  const ttlMs = getPermissionCacheTtlMs();
  const cacheKey = [...new Set(names.map(String))].sort().join(',');
  const now = Date.now();
  if (ttlMs > 0) {
    const cached = permissionsCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return [...cached.permissions];
    }
  }

  let permissions = [];
  try {
    permissions = await rbacRepo.listPermissionsForRoles(names);
  } catch (err) {
    logger.warn('RBAC permission lookup failed; denying permissions (fail closed)', { error: err.message });
    return [];
  }

  if (permissions.length === 0) {
    let matrixRows = 0;
    try {
      matrixRows = await rbacRepo.countRolePermissions();
    } catch (err) {
      logger.warn('RBAC matrix emptiness check failed; denying permissions (fail closed)', {
        error: err.message,
      });
      return [];
    }
    if (matrixRows > 0) {
      // The curated matrix exists but grants these roles nothing: honour the
      // configuration instead of silently restoring defaults.
      permissions = [];
    } else {
      const fallback = new Set();
      names.forEach((n) => (DEFAULT_ROLE_PERMISSIONS[n] || []).forEach((p) => fallback.add(p)));
      permissions = [...fallback];
    }
  }

  if (ttlMs > 0) {
    permissionsCache.set(cacheKey, {
      permissions: Object.freeze([...permissions]),
      expiresAt: now + ttlMs,
    });
  }
  return [...permissions];
}

export async function getOrProvisionUser({ subject, email, fullName, tokenRoles, hospitalId = null }) {
  if (!subject) throw AppError.badRequest('Token is missing a subject (sub) claim.');

  const assignableTokenRoles = Array.isArray(tokenRoles)
    ? [...new Set(tokenRoles.filter((r) => ASSIGNABLE_ROLES.has(r)))]
    : [];
  // Roles that may be seeded into user_roles on first login. Privileged roles
  // (platform_admin/admin) are deliberately excluded: an unvetted token must
  // not become permanent database-backed authority (P-1). `system` is already
  // excluded by ASSIGNABLE_ROLES.
  const seedableRoles = assignableTokenRoles.filter((r) => !PRIVILEGED_TOKEN_ROLES.has(r));
  const claimedHospitalId = normalizeHospitalClaim(hospitalId);

  try {
    let user = null;
    let roles = null;
    const withRoles = await rbacRepo.findUserWithRolesBySubject(subject);
    if (withRoles) {
      user = withRoles.user;
      roles = withRoles.roles;
    } else if (email) {
      // Migration path: a Part-1 user row created before Keycloak existed.
      const byEmail = await rbacRepo.findUserByEmail(email);
      if (byEmail) user = byEmail;
    }
    if (!user) {
      user = await rbacRepo.upsertUserFromToken({ subject, email, fullName });
    }

    // Server-side tenant binding (V-1 root cause): persist the verified
    // hospital claim into users.hospital_id on first login so tenant scope no
    // longer depends on a manually-configured Keycloak protocol mapper.
    // Conflicting claims are rejected by the auth middleware; here we only
    // fill a NULL binding, and tolerate FK/type failures (claim unusable for
    // persistence but still usable as session context).
    if (claimedHospitalId && !user.hospital_id) {
      try {
        const updated = await rbacRepo.setUserHospitalId(user.id, claimedHospitalId);
        if (updated) user = updated;
      } catch (err) {
        logger.warn('Could not persist users.hospital_id from token claim; keeping session scope only', {
          error: err.message,
        });
      }
    }

    if (roles === null) {
      roles = await rbacRepo.listRolesForUser(user.id);
    }
    if (roles.length === 0 && seedableRoles.length) {
      // First login: seed local, NON-privilege-escalating role assignments from
      // the Keycloak token so the approval/notification/audit modules have
      // something to key off before an admin curates roles in this app's own
      // admin console. Privileged token roles are never persisted.
      for (const roleName of seedableRoles) {
        // eslint-disable-next-line no-await-in-loop
        await rbacRepo.assignRoleToUser(user.id, roleName);
      }
      roles = await rbacRepo.listRolesForUser(user.id);
    }

    // Session roles: server-side assignments win whenever they exist (stale
    // token roles can never re-escalate a curated account, P-1). Only while an
    // account has NO server-side roles yet does the signed token's role set
    // bootstrap the session; privileged roles from the token are used here but
    // never written to user_roles.
    if (roles.length) return { user, roles };
    if (assignableTokenRoles.length) return { user, roles: assignableTokenRoles };
    return { user, roles: [ROLES.PATIENT] };
  } catch (err) {
    if (err?.code === 'DATABASE_UNAVAILABLE' || isDatabaseConnectionError(err)) {
      logger.warn('RBAC user provisioning unavailable during database outage; using verified token claims', {
        error: err.message,
      });
      return {
        user: {
          id: subject,
          email: email || null,
          full_name: fullName || email || 'Authenticated User',
          fromTokenFallback: true,
        },
        // Fail closed (P-5): privileged roles are never granted from the
        // outage fallback path.
        roles: seedableRoles.length ? seedableRoles : [ROLES.PATIENT],
      };
    }
    throw err;
  }
}

export async function getUserById(userId) {
  const user = await rbacRepo.findUserById(userId);
  if (!user) throw AppError.notFound('User not found.');
  return user;
}

export async function listRoles() {
  return rbacRepo.listRoles();
}

export async function assignRole(userId, roleName) {
  const role = await rbacRepo.assignRoleToUser(userId, roleName);
  if (!role) throw AppError.notFound(`Role "${roleName}" does not exist.`);
  invalidatePermissionsCache();
  return role;
}

export async function revokeRole(userId, roleName) {
  const revoked = await rbacRepo.revokeRoleFromUser(userId, roleName);
  if (!revoked) throw AppError.notFound(`User does not have role "${roleName}".`);
  invalidatePermissionsCache();
  return true;
}

export async function listRolesForUser(userId) {
  return rbacRepo.listRolesForUser(userId);
}
