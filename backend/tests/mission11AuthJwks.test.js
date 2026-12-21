import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import * as jose from 'jose';

import { verifyAccessToken } from '../src/services/keycloakAdapter.service.js';
import { revokeToken } from '../src/services/tokenRevocation.service.js';
import { authEnv } from '../src/config/authEnv.js';

describe('Mission 11 — Cryptographic JWT/JWKS Verification, Key Rotation & Revocation', () => {
  let jwksServer;
  let jwksUrl;
  let keyPair1;
  let keyPair2;
  let activeKids = [];

  const ISSUER = 'https://sso.medicare-test.local/realms/medicare-pro';
  const AUDIENCE = 'medicare-web';

  let prevAuthEnabled;
  let prevIssuer;
  let prevAudience;
  let prevJwksUri;

  before(async () => {
    keyPair1 = await jose.generateKeyPair('RS256');
    keyPair2 = await jose.generateKeyPair('RS256');

    const jwk1 = { ...(await jose.exportJWK(keyPair1.publicKey)), kid: 'kid-v1', use: 'sig', alg: 'RS256' };
    const jwk2 = { ...(await jose.exportJWK(keyPair2.publicKey)), kid: 'kid-v2', use: 'sig', alg: 'RS256' };
    activeKids = [jwk1];

    jwksServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ keys: activeKids }));
    });
    await new Promise((resolve) => jwksServer.listen(0, '127.0.0.1', resolve));
    const { port } = jwksServer.address();
    jwksUrl = `http://127.0.0.1:${port}/certs`;

    prevAuthEnabled = process.env.AUTH_ENABLED;
    prevIssuer = process.env.KEYCLOAK_ISSUER;
    prevAudience = process.env.KEYCLOAK_AUDIENCE;
    prevJwksUri = process.env.KEYCLOAK_JWKS_URI;

    process.env.AUTH_ENABLED = 'true';
    process.env.KEYCLOAK_ISSUER = ISSUER;
    process.env.KEYCLOAK_AUDIENCE = AUDIENCE;
    process.env.KEYCLOAK_JWKS_URI = jwksUrl;
  });

  after(() => {
    jwksServer?.close();
    if (prevAuthEnabled === undefined) delete process.env.AUTH_ENABLED;
    else process.env.AUTH_ENABLED = prevAuthEnabled;
    if (prevIssuer === undefined) delete process.env.KEYCLOAK_ISSUER;
    else process.env.KEYCLOAK_ISSUER = prevIssuer;
    if (prevAudience === undefined) delete process.env.KEYCLOAK_AUDIENCE;
    else process.env.KEYCLOAK_AUDIENCE = prevAudience;
    if (prevJwksUri === undefined) delete process.env.KEYCLOAK_JWKS_URI;
    else process.env.KEYCLOAK_JWKS_URI = prevJwksUri;
  });

  async function signJwt(privateKey, kid, overrides = {}) {
    const now = Math.floor(Date.now() / 1000);
    return new jose.SignJWT({
      sub: 'oidc-user-1',
      email: 'doctor@hospital-a.local',
      name: 'Dr. Test',
      realm_access: { roles: ['doctor'] },
      hospital_id: '11111111-1111-4111-8111-111111111111',
      jti: crypto.randomUUID(),
      ...overrides,
    })
      .setProtectedHeader({ alg: 'RS256', kid })
      .setIssuer(overrides.iss ?? ISSUER)
      .setAudience(overrides.aud ?? AUDIENCE)
      .setIssuedAt(now)
      .setExpirationTime(overrides.exp ?? now + 300)
      .sign(privateKey);
  }

  it('verifies a valid RS256 JWT against JWKS and extracts roles and hospitalId', async () => {
    assert.equal(authEnv.authEnabled, true);
    const token = await signJwt(keyPair1.privateKey, 'kid-v1');
    const claims = await verifyAccessToken(token);
    assert.equal(claims.subject, 'oidc-user-1');
    assert.deepEqual(claims.roles, ['doctor']);
    assert.equal(claims.hospitalId, '11111111-1111-4111-8111-111111111111');
  });

  it('supports JWKS key rotation when a new kid is published', async () => {
    const jwk1 = { ...(await jose.exportJWK(keyPair1.publicKey)), kid: 'kid-v1', use: 'sig', alg: 'RS256' };
    const jwk2 = { ...(await jose.exportJWK(keyPair2.publicKey)), kid: 'kid-v2', use: 'sig', alg: 'RS256' };
    activeKids = [jwk1, jwk2];
    process.env.KEYCLOAK_JWKS_URI = `${jwksUrl}?rot=2`;

    const rotatedToken = await signJwt(keyPair2.privateKey, 'kid-v2');
    const claims = await verifyAccessToken(rotatedToken);
    assert.equal(claims.subject, 'oidc-user-1');
  });

  it('rejects expired JWT, wrong issuer, wrong audience, and tampered signature with 401', async () => {
    const now = Math.floor(Date.now() / 1000);
    const expired = await signJwt(keyPair1.privateKey, 'kid-v1', { exp: now - 60 });
    const wrongIss = await signJwt(keyPair1.privateKey, 'kid-v1', { iss: 'https://evil.example' });
    const wrongAud = await signJwt(keyPair1.privateKey, 'kid-v1', { aud: 'other-client' });
    const valid = await signJwt(keyPair1.privateKey, 'kid-v1');
    const tampered = `${valid.slice(0, -4)}AAAA`;

    for (const bad of [expired, wrongIss, wrongAud, tampered, 'not-a-jwt']) {
      await assert.rejects(() => verifyAccessToken(bad), (err) => err.statusCode === 401);
    }
  });

  it('rejects revoked JWTs immediately after logout/revocation', async () => {
    const jti = crypto.randomUUID();
    const token = await signJwt(keyPair1.privateKey, 'kid-v1', { jti });

    const ok = await verifyAccessToken(token);
    assert.equal(ok.jti, jti);

    await revokeToken(token, ok);
    await assert.rejects(() => verifyAccessToken(token), (err) => err.statusCode === 401);
  });
});
