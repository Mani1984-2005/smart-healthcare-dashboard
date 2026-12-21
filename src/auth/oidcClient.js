// src/auth/oidcClient.js
// Zero-dependency Keycloak OIDC Authorization Code Flow with PKCE (S256).
// Access tokens and refresh tokens are kept strictly in memory (via client.js
// setAccessToken for the access token and a module-scoped variable for refresh).
// Never persists tokens to localStorage/sessionStorage or exposes client secrets.

import { getAccessToken, setAccessToken } from '../api/client.js';

let inMemoryRefreshToken = null;
let inMemoryTokenExpiresAt = 0;
let inMemoryIdToken = null;
let pendingPkceTx = null;
let inflightRefreshPromise = null;

const PKCE_TX_KEY = 'medicare_oidc_pkce_tx';

function toBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomBase64Url(byteLength = 32) {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

export function getOidcConfig(envOverride = null) {
  const env =
    envOverride ||
    (typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : {});

  const baseUrl = String(env.VITE_KEYCLOAK_URL || '').trim().replace(/\/+$/, '');
  const realm = String(env.VITE_KEYCLOAK_REALM || '').trim();
  const explicitAuthority = String(env.VITE_OIDC_AUTHORITY || '').trim().replace(/\/+$/, '');
  const authority =
    explicitAuthority || (baseUrl && realm ? `${baseUrl}/realms/${encodeURIComponent(realm)}` : '');

  const clientId = String(env.VITE_KEYCLOAK_CLIENT_ID || '').trim();
  const redirectUri =
    String(env.VITE_KEYCLOAK_REDIRECT_URI || '').trim() ||
    (typeof window !== 'undefined' ? `${window.location.origin}/auth/callback` : 'http://127.0.0.1:3000/auth/callback');

  return {
    authority,
    clientId,
    redirectUri,
    scope: String(env.VITE_KEYCLOAK_SCOPE || 'openid profile email').trim(),
  };
}

export function isOidcConfigured(config = null) {
  const cfg = config || getOidcConfig();
  return Boolean(cfg.authority && cfg.clientId);
}

export function isLocalDemoEnabled(envOverride = null) {
  const env =
    envOverride ||
    (typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : {});
  if (env.PROD === true || env.NODE_ENV === 'production') {
    return false;
  }
  return String(env.VITE_ENABLE_LOCAL_DEMO || '').trim().toLowerCase() === 'true';
}

export async function generatePkcePair() {
  const codeVerifier = randomBase64Url(48);
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(codeVerifier)
  );
  const codeChallenge = toBase64Url(new Uint8Array(digest));
  return {
    codeVerifier,
    codeChallenge,
    state: randomBase64Url(24),
    nonce: randomBase64Url(24),
  };
}

function savePendingPkceTx(tx) {
  pendingPkceTx = tx;
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(PKCE_TX_KEY, JSON.stringify(tx));
    }
  } catch {
    // in-memory fallback already set
  }
}

function consumePendingPkceTx() {
  let tx = pendingPkceTx;
  pendingPkceTx = null;
  try {
    if (typeof sessionStorage !== 'undefined') {
      const raw = sessionStorage.getItem(PKCE_TX_KEY);
      sessionStorage.removeItem(PKCE_TX_KEY);
      if (!tx && raw) {
        tx = JSON.parse(raw);
      }
    }
  } catch {
    // ignore storage errors
  }
  return tx;
}

export function decodeJwtPayloadUnsafe(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const padLen = (4 - (parts[1].length % 4)) % 4;
    const padded = parts[1].replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
    const json = atob(padded);
    return JSON.parse(json);
  } catch {
    return null;
  }
}

export function getTokenExpiresAt() {
  return inMemoryTokenExpiresAt;
}

export async function buildAuthorizationUrl(config = null, options = {}) {
  const cfg = config || getOidcConfig();
  if (!isOidcConfigured(cfg)) {
    throw new Error('Keycloak OIDC is not configured (VITE_KEYCLOAK_URL / VITE_KEYCLOAK_REALM / VITE_KEYCLOAK_CLIENT_ID).');
  }
  const pkce = await generatePkcePair();
  savePendingPkceTx({
    state: pkce.state,
    nonce: pkce.nonce,
    codeVerifier: pkce.codeVerifier,
    redirectUri: cfg.redirectUri,
  });

  const baseScopes = cfg.scope.split(/\s+/).filter(Boolean);
  if (options.rememberMe && !baseScopes.includes('offline_access')) {
    baseScopes.push('offline_access');
  }

  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: 'code',
    scope: baseScopes.join(' '),
    state: pkce.state,
    nonce: pkce.nonce,
    code_challenge: pkce.codeChallenge,
    code_challenge_method: 'S256',
  });
  if (options.idpHint) {
    params.set('kc_idp_hint', String(options.idpHint));
  }
  return `${cfg.authority}/protocol/openid-connect/auth?${params.toString()}`;
}

export async function startOidcLogin(config = null, options = {}) {
  const url = await buildAuthorizationUrl(config, options);
  if (typeof window !== 'undefined') {
    window.location.assign(url);
  }
  return url;
}

export async function handleOidcCallback(
  callbackUrl,
  config = null,
  { fetchFn = globalThis.fetch } = {}
) {
  const cfg = config || getOidcConfig();
  if (!isOidcConfigured(cfg)) {
    throw new Error('Keycloak OIDC is not configured.');
  }

  const parsed = new URL(callbackUrl, 'http://127.0.0.1:3000');
  const oauthError = parsed.searchParams.get('error');
  if (oauthError) {
    consumePendingPkceTx();
    throw new Error(parsed.searchParams.get('error_description') || `OIDC login failed: ${oauthError}`);
  }

  const code = parsed.searchParams.get('code');
  const returnedState = parsed.searchParams.get('state');
  const tx = consumePendingPkceTx();

  if (!code || !returnedState || !tx || returnedState !== tx.state) {
    clearOidcSession();
    throw new Error('Invalid or missing OIDC state parameter.');
  }

  const expectedRedirect = new URL(tx.redirectUri || cfg.redirectUri, 'http://127.0.0.1:3000');
  if (parsed.origin !== expectedRedirect.origin || parsed.pathname !== expectedRedirect.pathname) {
    clearOidcSession();
    throw new Error('OIDC callback redirect_uri mismatch.');
  }

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: cfg.clientId,
    code,
    redirect_uri: tx.redirectUri || cfg.redirectUri,
    code_verifier: tx.codeVerifier,
  });

  const res = await fetchFn(`${cfg.authority}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const tokenData = await res.json().catch(() => null);
  if (!res.ok || !tokenData?.access_token) {
    clearOidcSession();
    throw new Error(tokenData?.error_description || 'OIDC token exchange failed.');
  }

  if (!tokenData.id_token) {
    clearOidcSession();
    throw new Error('Missing OIDC id_token in token response.');
  }

  const idClaims = decodeJwtPayloadUnsafe(tokenData.id_token);
  const nowSec = Math.floor(Date.now() / 1000);
  const idAudList = Array.isArray(idClaims?.aud)
    ? idClaims.aud
    : idClaims?.aud
      ? [idClaims.aud]
      : [];
  if (
    !idClaims ||
    idClaims.nonce !== tx.nonce ||
    idClaims.iss !== cfg.authority ||
    !idAudList.includes(cfg.clientId) ||
    typeof idClaims.exp !== 'number' ||
    idClaims.exp <= nowSec
  ) {
    clearOidcSession();
    throw new Error('Invalid OIDC ID token claims (nonce, iss, aud, or exp).');
  }

  setAccessToken(tokenData.access_token);
  inMemoryIdToken = tokenData.id_token;
  inMemoryRefreshToken = tokenData.refresh_token || null;
  const expiresIn = Number(tokenData.expires_in || 300);
  inMemoryTokenExpiresAt = Date.now() + expiresIn * 1000;

  if (typeof window !== 'undefined' && window.history?.replaceState) {
    window.history.replaceState({}, document.title, '/');
  }

  const accessClaims = decodeJwtPayloadUnsafe(tokenData.access_token) || {};
  return {
    uid: accessClaims.sub || 'oidc-user',
    name: accessClaims.name || accessClaims.preferred_username || 'Authenticated User',
    email: accessClaims.email || null,
    patientId: accessClaims.patient_id || accessClaims.patientId || null,
    tenantId: accessClaims.tenant_id || accessClaims.tenantId || accessClaims.hospital_id || null,
    roles: accessClaims.realm_access?.roles || [],
    authMode: 'oidc',
  };
}

export async function refreshOidcSession(
  config = null,
  { fetchFn = globalThis.fetch } = {}
) {
  const cfg = config || getOidcConfig();
  if (!isOidcConfigured(cfg) || !inMemoryRefreshToken) {
    clearOidcSession();
    return false;
  }

  if (inflightRefreshPromise) {
    return inflightRefreshPromise;
  }

  const refreshTokenSnapshot = inMemoryRefreshToken;
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: cfg.clientId,
    refresh_token: refreshTokenSnapshot,
  });

  inflightRefreshPromise = (async () => {
    try {
      const res = await fetchFn(`${cfg.authority}/protocol/openid-connect/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      const tokenData = await res.json().catch(() => null);
      if (!res.ok || !tokenData?.access_token) {
        clearOidcSession();
        return false;
      }
      setAccessToken(tokenData.access_token);
      if (tokenData.id_token) {
        inMemoryIdToken = tokenData.id_token;
      }
      inMemoryRefreshToken = tokenData.refresh_token || refreshTokenSnapshot;
      const expiresIn = Number(tokenData.expires_in || 300);
      inMemoryTokenExpiresAt = Date.now() + expiresIn * 1000;
      return true;
    } catch {
      clearOidcSession();
      return false;
    } finally {
      inflightRefreshPromise = null;
    }
  })();

  return inflightRefreshPromise;
}

export function buildLogoutUrl(config = null, postLogoutRedirectUri = null) {
  const cfg = config || getOidcConfig();
  if (!isOidcConfigured(cfg)) return null;
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    post_logout_redirect_uri:
      postLogoutRedirectUri ||
      (typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3000'),
  });
  if (inMemoryIdToken) {
    params.set('id_token_hint', inMemoryIdToken);
  }
  return `${cfg.authority}/protocol/openid-connect/logout?${params.toString()}`;
}

export function isAccessTokenExpiringSoon(bufferMs = 30000) {
  if (!getAccessToken()) return true;
  if (!inMemoryTokenExpiresAt) return false;
  return Date.now() + bufferMs >= inMemoryTokenExpiresAt;
}

export function clearOidcSession() {
  setAccessToken(null);
  inMemoryRefreshToken = null;
  inMemoryTokenExpiresAt = 0;
  inMemoryIdToken = null;
  pendingPkceTx = null;
  inflightRefreshPromise = null;
}

export function getInMemoryRefreshTokenForTest() {
  return inMemoryRefreshToken;
}
