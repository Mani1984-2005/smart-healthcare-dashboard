import crypto from 'crypto';

// In-memory revocation store keyed by token fingerprint (jti or SHA-256 hash
// of the raw Bearer token) -> expiry epoch ms. Automatically pruned on writes
// and lookups so memory remains bounded.
const revokedStore = new Map();
const DEFAULT_REVOCATION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const MAX_STORE_SIZE = 50000;

function hashToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken || '')).digest('hex');
}

function pruneExpired(now = Date.now()) {
  for (const [key, expiresAt] of revokedStore.entries()) {
    if (expiresAt <= now) {
      revokedStore.delete(key);
    }
  }
}

export function revokeToken(rawToken, claims = null) {
  const now = Date.now();
  pruneExpired(now);

  // Evict oldest entries if memory cap reached
  if (revokedStore.size >= MAX_STORE_SIZE) {
    const firstKey = revokedStore.keys().next().value;
    if (firstKey) revokedStore.delete(firstKey);
  }

  const expSeconds = Number(claims?.exp || claims?.raw?.exp);
  const expiresAt =
    Number.isFinite(expSeconds) && expSeconds * 1000 > now
      ? expSeconds * 1000
      : now + DEFAULT_REVOCATION_TTL_MS;

  if (rawToken) {
    revokedStore.set(`hash:${hashToken(rawToken)}`, expiresAt);
  }
  const jti = claims?.jti || claims?.raw?.jti;
  if (typeof jti === 'string' && jti.trim()) {
    revokedStore.set(`jti:${jti.trim()}`, expiresAt);
  }

  return { revokedUntil: new Date(expiresAt).toISOString() };
}

export function isTokenRevoked(rawToken, claims = null) {
  const now = Date.now();

  if (rawToken) {
    const key = `hash:${hashToken(rawToken)}`;
    const exp = revokedStore.get(key);
    if (exp !== undefined) {
      if (exp > now) return true;
      revokedStore.delete(key);
    }
  }

  const jti = claims?.jti || claims?.raw?.jti;
  if (typeof jti === 'string' && jti.trim()) {
    const key = `jti:${jti.trim()}`;
    const exp = revokedStore.get(key);
    if (exp !== undefined) {
      if (exp > now) return true;
      revokedStore.delete(key);
    }
  }

  return false;
}

export function getRevocationStats() {
  pruneExpired();
  return { activeRevocations: revokedStore.size };
}

export function clearRevokedTokensForTests() {
  revokedStore.clear();
}
