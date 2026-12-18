import { AppError } from '../utils/AppError.js';
import { isDatabaseConnectionError } from '../utils/dbError.js';
import { logger } from '../utils/logger.js';
import { DEFAULT_ROLE_PERMISSIONS, ROLES } from '../config/roles.js';
import * as rbacRepo from '../repositories/rbac.repository.js';

const ASSIGNABLE_ROLES = new Set(
  Object.values(ROLES).filter((r) => r !== ROLES.SYSTEM)
);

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
 * Reads the DB-curated role_permissions matrix first; falls back to the
 * hardcoded DEFAULT_ROLE_PERMISSIONS for any role that has no rows yet,
 * so a fresh install (or a role added to Keycloak but not yet mapped in
 * the DB) still resolves to a sane, least-privilege permission set.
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
  let dbSucceeded = false;
  try {
    permissions = await rbacRepo.listPermissionsForRoles(names);
    dbSucceeded = true;
  } catch (err) {
    logger.warn('RBAC permission lookup failed, using in-memory defaults', { error: err.message });
  }

  if (permissions.length === 0) {
    const fallback = new Set();
    names.forEach((n) => (DEFAULT_ROLE_PERMISSIONS[n] || []).forEach((p) => fallback.add(p)));
    permissions = [...fallback];
  }

  if (dbSucceeded && ttlMs > 0) {
    permissionsCache.set(cacheKey, {
      permissions: Object.freeze([...permissions]),
      expiresAt: now + ttlMs,
    });
  }
  return [...permissions];
}

export async function getOrProvisionUser({ subject, email, fullName, tokenRoles }) {
  if (!subject) throw AppError.badRequest('Token is missing a subject (sub) claim.');

  const safeTokenRoles = Array.isArray(tokenRoles)
    ? [...new Set(tokenRoles.filter((r) => ASSIGNABLE_ROLES.has(r)))]
    : [];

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
    if (roles === null) {
      roles = await rbacRepo.listRolesForUser(user.id);
    }
    if (roles.length === 0 && safeTokenRoles.length) {
      // First login: seed local role assignments from the Keycloak token so
      // the approval/notification/audit modules have something to key off
      // before an admin curates roles in this app's own admin console.
      for (const roleName of safeTokenRoles) {
        // eslint-disable-next-line no-await-in-loop
        await rbacRepo.assignRoleToUser(user.id, roleName);
      }
      roles = await rbacRepo.listRolesForUser(user.id);
    }

    return { user, roles: roles.length ? roles : [ROLES.PATIENT] };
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
        roles: safeTokenRoles.length ? safeTokenRoles : [ROLES.PATIENT],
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
