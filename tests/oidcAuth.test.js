import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { getAccessToken } from '../src/api/client.js';
import {
  buildAuthorizationUrl,
  buildLogoutUrl,
  clearOidcSession,
  getInMemoryRefreshTokenForTest,
  getOidcConfig,
  handleOidcCallback,
  isAccessTokenExpiringSoon,
  isLocalDemoEnabled,
  isOidcConfigured,
  refreshOidcSession,
} from '../src/auth/oidcClient.js';

function makeJwt(payload) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64(payload)}.fakesig`;
}

const TEST_CFG = getOidcConfig({
  VITE_KEYCLOAK_URL: 'http://127.0.0.1:8080',
  VITE_KEYCLOAK_REALM: 'medicare-pro',
  VITE_KEYCLOAK_CLIENT_ID: 'medicare-pro-web',
  VITE_KEYCLOAK_REDIRECT_URI: 'http://127.0.0.1:3000/auth/callback',
});

describe('Keycloak OIDC PKCE & Demo Isolation Suite', () => {
  test('demo mode is disabled by default and always disabled in production', () => {
    assert.equal(isLocalDemoEnabled({}), false);
    assert.equal(isLocalDemoEnabled({ VITE_ENABLE_LOCAL_DEMO: 'false' }), false);
    assert.equal(isLocalDemoEnabled({ VITE_ENABLE_LOCAL_DEMO: 'true' }), true);
    assert.equal(isLocalDemoEnabled({ VITE_ENABLE_LOCAL_DEMO: 'true', PROD: true }), false);
    assert.equal(isLocalDemoEnabled({ VITE_ENABLE_LOCAL_DEMO: 'true', NODE_ENV: 'production' }), false);
  });

  test('successful OIDC PKCE callback exchanges code without client_secret and stores token in memory only', async () => {
    clearOidcSession();
    assert.equal(isOidcConfigured(TEST_CFG), true);

    const authUrl = await buildAuthorizationUrl(TEST_CFG);
    const parsedAuth = new URL(authUrl);
    assert.equal(parsedAuth.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(parsedAuth.searchParams.get('code_challenge'));
    const state = parsedAuth.searchParams.get('state');
    const nonce = parsedAuth.searchParams.get('nonce');

    const accessJwt = makeJwt({
      sub: 'doc-101',
      name: 'Dr. Test',
      email: 'doc@medicare.local',
      realm_access: { roles: ['doctor'] },
      tenant_id: 'hosp-1',
    });
    const nowSec = Math.floor(Date.now() / 1000);
    const idJwt = makeJwt({
      sub: 'doc-101',
      nonce,
      iss: TEST_CFG.authority,
      aud: TEST_CFG.clientId,
      exp: nowSec + 300,
    });

    let capturedBody = '';
    const mockFetch = async (_url, init) => {
      capturedBody = init.body;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: accessJwt,
          id_token: idJwt,
          refresh_token: 'refresh-xyz',
          expires_in: 300,
        }),
      };
    };

    const user = await handleOidcCallback(
      `http://127.0.0.1:3000/auth/callback?code=auth-code-1&state=${encodeURIComponent(state)}`,
      TEST_CFG,
      { fetchFn: mockFetch }
    );

    assert.equal(user.uid, 'doc-101');
    assert.equal(user.tenantId, 'hosp-1');
    assert.equal(user.authMode, 'oidc');
    assert.equal(getAccessToken(), accessJwt);
    assert.equal(getInMemoryRefreshTokenForTest(), 'refresh-xyz');
    assert.equal(isAccessTokenExpiringSoon(1000), false);
    assert.ok(!capturedBody.includes('client_secret'));
    assert.ok(capturedBody.includes('code_verifier='));

    const logoutUrl = buildLogoutUrl(TEST_CFG, 'http://127.0.0.1:3000/');
    assert.ok(logoutUrl.includes('id_token_hint='));

    // Callback replay must be rejected
    await assert.rejects(
      () =>
        handleOidcCallback(
          `http://127.0.0.1:3000/auth/callback?code=auth-code-1&state=${encodeURIComponent(state)}`,
          TEST_CFG,
          { fetchFn: mockFetch }
        ),
      /Invalid or missing OIDC state/i
    );

    clearOidcSession();
    assert.equal(getAccessToken(), null);
    assert.equal(getInMemoryRefreshTokenForTest(), null);
  });

  test('rejects invalid state and invalid nonce and clears session', async () => {
    clearOidcSession();
    await buildAuthorizationUrl(TEST_CFG);

    await assert.rejects(
      () =>
        handleOidcCallback(
          'http://127.0.0.1:3000/auth/callback?code=c1&state=wrong-state',
          TEST_CFG,
          { fetchFn: async () => ({ ok: true, json: async () => ({}) }) }
        ),
      /Invalid or missing OIDC state/i
    );
    assert.equal(getAccessToken(), null);

    const authUrl = await buildAuthorizationUrl(TEST_CFG);
    const state = new URL(authUrl).searchParams.get('state');
    const nowSec = Math.floor(Date.now() / 1000);
    await assert.rejects(
      () =>
        handleOidcCallback(
          `http://127.0.0.1:3000/auth/callback?code=c2&state=${encodeURIComponent(state)}`,
          TEST_CFG,
          {
            fetchFn: async () => ({
              ok: true,
              json: async () => ({
                access_token: makeJwt({ sub: 'u1' }),
                id_token: makeJwt({
                  sub: 'u1',
                  nonce: 'tampered-nonce',
                  iss: TEST_CFG.authority,
                  aud: TEST_CFG.clientId,
                  exp: nowSec + 300,
                }),
              }),
            }),
          }
        ),
      /Invalid OIDC ID token/i
    );
    assert.equal(getAccessToken(), null);

    // Reject wrong issuer / audience / expired ID token / redirect URI mismatch
    for (const badIdClaims of [
      { iss: 'https://wrong-issuer.example', aud: TEST_CFG.clientId, exp: nowSec + 300 },
      { iss: TEST_CFG.authority, aud: 'wrong-client', exp: nowSec + 300 },
      { iss: TEST_CFG.authority, aud: TEST_CFG.clientId, exp: nowSec - 10 },
    ]) {
      const u = await buildAuthorizationUrl(TEST_CFG);
      const p = new URL(u);
      const s = p.searchParams.get('state');
      const n = p.searchParams.get('nonce');
      await assert.rejects(
        () =>
          handleOidcCallback(
            `http://127.0.0.1:3000/auth/callback?code=c-bad&state=${encodeURIComponent(s)}`,
            TEST_CFG,
            {
              fetchFn: async () => ({
                ok: true,
                json: async () => ({
                  access_token: makeJwt({ sub: 'u1' }),
                  id_token: makeJwt({ sub: 'u1', nonce: n, ...badIdClaims }),
                }),
              }),
            }
          ),
        /Invalid OIDC ID token/i
      );
    }

    const uRedir = await buildAuthorizationUrl(TEST_CFG);
    const sRedir = new URL(uRedir).searchParams.get('state');
    await assert.rejects(
      () =>
        handleOidcCallback(
          `http://127.0.0.1:3000/wrong-path?code=c-r&state=${encodeURIComponent(sRedir)}`,
          TEST_CFG,
          { fetchFn: async () => ({ ok: true, json: async () => ({}) }) }
        ),
      /redirect_uri mismatch/i
    );
  });

  test('concurrent refresh deduplicates requests and failed refresh clears session', async () => {
    clearOidcSession();
    const authUrl = await buildAuthorizationUrl(TEST_CFG);
    const parsed = new URL(authUrl);
    const state = parsed.searchParams.get('state');
    const nonce = parsed.searchParams.get('nonce');
    const nowSec = Math.floor(Date.now() / 1000);

    await handleOidcCallback(
      `http://127.0.0.1:3000/auth/callback?code=c3&state=${encodeURIComponent(state)}`,
      TEST_CFG,
      {
        fetchFn: async () => ({
          ok: true,
          json: async () => ({
            access_token: makeJwt({ sub: 'u2' }),
            id_token: makeJwt({
              sub: 'u2',
              nonce,
              iss: TEST_CFG.authority,
              aud: TEST_CFG.clientId,
              exp: nowSec + 300,
            }),
            refresh_token: 'refresh-old',
            expires_in: 1,
          }),
        }),
      }
    );

    let refreshCalls = 0;
    const rotatedJwt = makeJwt({ sub: 'u2', rotated: true });
    const concurrentFetch = async () => {
      refreshCalls += 1;
      await new Promise((r) => setTimeout(r, 15));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: rotatedJwt,
          refresh_token: 'refresh-rotated',
          expires_in: 300,
        }),
      };
    };

    const [ok1, ok2] = await Promise.all([
      refreshOidcSession(TEST_CFG, { fetchFn: concurrentFetch }),
      refreshOidcSession(TEST_CFG, { fetchFn: concurrentFetch }),
    ]);
    assert.equal(ok1, true);
    assert.equal(ok2, true);
    assert.equal(refreshCalls, 1);
    assert.equal(getAccessToken(), rotatedJwt);
    assert.equal(getInMemoryRefreshTokenForTest(), 'refresh-rotated');

    const refreshed = await refreshOidcSession(TEST_CFG, {
      fetchFn: async () => ({
        ok: false,
        status: 400,
        json: async () => ({ error_description: 'Token expired' }),
      }),
    });
    assert.equal(refreshed, false);
    assert.equal(getAccessToken(), null);
    assert.equal(getInMemoryRefreshTokenForTest(), null);
  });

  test('oidcClient never persists access or refresh tokens to localStorage', () => {
    const src = fs.readFileSync(path.resolve('src/auth/oidcClient.js'), 'utf8');
    assert.ok(!src.includes('localStorage.'));
    assert.ok(!src.includes('client_secret'));
  });
});
