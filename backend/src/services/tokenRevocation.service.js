import crypto from 'crypto';
import defaultPool from '../config/db.js';
import { isProductionEnv } from '../config/authEnv.js';
import { AppError } from '../utils/AppError.js';
import { DATABASE_UNAVAILABLE_MESSAGE, isDatabaseConnectionError } from '../utils/dbError.js';
import { logger } from '../utils/logger.js';

// Process-local fallback store used ONLY in non-production when the database
// or revoked_tokens table is unavailable (e.g. isolated unit tests without DB).
const memoryRevokedStore = new Map();
const DEFAULT_REVOCATION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const MAX_STORE_SIZE = 50000;
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000;
let lastCleanupAt = 0;

function hashToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken || '')).digest('hex');
}

function pruneMemoryExpired(now = Date.now()) {
  for (const [key, expiresAt] of memoryRevokedStore.entries()) {
    if (expiresAt <= now) {
      memoryRevokedStore.delete(key);
    }
  }
}

function resolveExpiresAtMs(claims, now = Date.now()) {
  const expSeconds = Number(claims?.exp || claims?.raw?.exp);
  return Number.isFinite(expSeconds) && expSeconds * 1000 > now
    ? expSeconds * 1000
    : now + DEFAULT_REVOCATION_TTL_MS;
}

function isMissingTableOrUnavailable(err) {
  return (
    err?.code === '42P01' ||
    err?.code === 'DATABASE_UNAVAILABLE' ||
    err?.code === 'ECONNREFUSED'
  );
}

async function cleanupExpiredDbTokens(dbPool) {
  const now = Date.now();
  if (now - lastCleanupAt < CLEANUP_INTERVAL_MS) return;
  lastCleanupAt = now;
  await dbPool.query(`DELETE FROM revoked_tokens WHERE expires_at <= NOW()`);
}

export async function revokeToken(rawToken, claims = null, userId = null, dbPool = defaultPool) {
  const now = Date.now();
  const expiresAtMs = resolveExpiresAtMs(claims, now);
  const expiresAtIso = new Date(expiresAtMs).toISOString();
  const tokenHash = rawToken ? hashToken(rawToken) : null;
  const rawJti = claims?.jti || claims?.raw?.jti;
  const jti = typeof rawJti === 'string' && rawJti.trim() ? rawJti.trim() : null;

  if (!tokenHash && !jti) {
    return { revokedUntil: expiresAtIso };
  }

  // Always compute a deterministic primary key hash; never store raw tokens.
  const effectiveHash = tokenHash || hashToken(`jti:${jti}`);
  const validUuid =
    typeof userId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)
      ? userId
      : null;

  try {
    await dbPool.query(
      `INSERT INTO revoked_tokens (token_hash, jti, user_id, revoked_at, expires_at)
       VALUES ($1, $2, $3, NOW(), $4::timestamptz)
       ON CONFLICT (token_hash) DO UPDATE
         SET jti = COALESCE(EXCLUDED.jti, revoked_tokens.jti),
             expires_at = GREATEST(revoked_tokens.expires_at, EXCLUDED.expires_at)`,
      [effectiveHash, jti, validUuid, expiresAtIso]
    );
    await cleanupExpiredDbTokens(dbPool);
    return { revokedUntil: expiresAtIso };
  } catch (err) {
    if (isProductionEnv() || !isMissingTableOrUnavailable(err)) {
      if (err?.code === 'DATABASE_UNAVAILABLE') {
        throw err;
      }
      if (isDatabaseConnectionError(err)) {
        throw new AppError(DATABASE_UNAVAILABLE_MESSAGE, 503, 'DATABASE_UNAVAILABLE', { cause: err });
      }
      logger.error('Failed to persist token revocation to PostgreSQL', { error: err.message });
      throw new AppError('Token revocation service unavailable.', 503, 'AUTH_UNAVAILABLE');
    }
  }

  // Non-production fallback when DB/table is absent in isolated unit tests
  pruneMemoryExpired(now);
  if (memoryRevokedStore.size >= MAX_STORE_SIZE) {
    const firstKey = memoryRevokedStore.keys().next().value;
    if (firstKey) memoryRevokedStore.delete(firstKey);
  }
  if (tokenHash) memoryRevokedStore.set(`hash:${tokenHash}`, expiresAtMs);
  if (jti) memoryRevokedStore.set(`jti:${jti}`, expiresAtMs);

  return { revokedUntil: expiresAtIso };
}

export async function isTokenRevoked(rawToken, claims = null, dbPool = defaultPool) {
  const now = Date.now();
  const tokenHash = rawToken ? hashToken(rawToken) : null;
  const rawJti = claims?.jti || claims?.raw?.jti;
  const jti = typeof rawJti === 'string' && rawJti.trim() ? rawJti.trim() : null;

  if (!tokenHash && !jti) return false;

  try {
    const { rows } = await dbPool.query(
      `SELECT 1 FROM revoked_tokens
       WHERE expires_at > NOW()
         AND (
           ($1::varchar IS NOT NULL AND token_hash = $1)
           OR ($2::varchar IS NOT NULL AND jti = $2)
         )
       LIMIT 1`,
      [tokenHash, jti]
    );
    if (rows.length > 0) return true;
  } catch (err) {
    if (isProductionEnv() || !isMissingTableOrUnavailable(err)) {
      if (err?.code === 'DATABASE_UNAVAILABLE') {
        throw err;
      }
      if (isDatabaseConnectionError(err)) {
        throw new AppError(DATABASE_UNAVAILABLE_MESSAGE, 503, 'DATABASE_UNAVAILABLE', { cause: err });
      }
      logger.error('Token revocation check failed against PostgreSQL', { error: err.message });
      throw new AppError('Token revocation verification unavailable.', 503, 'AUTH_UNAVAILABLE');
    }
  }

  if (tokenHash) {
    const exp = memoryRevokedStore.get(`hash:${tokenHash}`);
    if (exp !== undefined) {
      if (exp > now) return true;
      memoryRevokedStore.delete(`hash:${tokenHash}`);
    }
  }
  if (jti) {
    const exp = memoryRevokedStore.get(`jti:${jti}`);
    if (exp !== undefined) {
      if (exp > now) return true;
      memoryRevokedStore.delete(`jti:${jti}`);
    }
  }

  return false;
}

export async function getRevocationStats(dbPool = defaultPool) {
  try {
    await dbPool.query(`DELETE FROM revoked_tokens WHERE expires_at <= NOW()`);
    const { rows } = await dbPool.query(
      `SELECT COUNT(*)::int AS cnt FROM revoked_tokens WHERE expires_at > NOW()`
    );
    return { activeRevocations: rows[0]?.cnt ?? 0, storage: 'postgresql' };
  } catch {
    pruneMemoryExpired();
    return { activeRevocations: memoryRevokedStore.size, storage: 'memory' };
  }
}

export async function clearRevokedTokensForTests(dbPool = defaultPool) {
  memoryRevokedStore.clear();
  lastCleanupAt = 0;
  try {
    await dbPool.query(`DELETE FROM revoked_tokens`);
  } catch {
    // Ignore when DB/table is not initialized in unit tests
  }
}
