import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';

import pool from '../src/config/db.js';
import { mintDevToken, verifyAccessToken } from '../src/services/keycloakAdapter.service.js';
import { ROLES } from '../src/config/roles.js';
import rbacRoutes from '../src/routes/rbac.routes.js';
import { ocrAccess } from '../src/middleware/ocrAccess.js';
import { createRateLimiter } from '../src/middleware/rateLimiters.js';
import { errorHandler } from '../src/middleware/errorHandler.js';

const ORIGINAL_ENV = {
  AUTH_ENABLED: process.env.AUTH_ENABLED,
  NODE_ENV: process.env.NODE_ENV,
  KEYCLOAK_JWKS_URI: process.env.KEYCLOAK_JWKS_URI,
  KEYCLOAK_ISSUER: process.env.KEYCLOAK_ISSUER,
  KEYCLOAK_AUDIENCE: process.env.KEYCLOAK_AUDIENCE,
  STRICT_TENANT_ISOLATION: process.env.STRICT_TENANT_ISOLATION,
};

function restoreEnv() {
  for (const [k, v] of Object.entries(ORIGINAL_ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

async function withServer(mountFn, runFn) {
  const app = express();
  app.use(express.json());
  mountFn(app);
  app.use(errorHandler);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    await runFn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

describe('Phase 3.2.6 Production Hardening Regression Suite', () => {
  afterEach(() => {
    restoreEnv();
  });

  it('rejects disabled users (is_active=false) with 403 USER_DISABLED and blocks cross-hospital/privilege RBAC escalation', async () => {
    process.env.AUTH_ENABLED = 'true';
    process.env.NODE_ENV = 'test';
    delete process.env.KEYCLOAK_JWKS_URI;
    process.env.STRICT_TENANT_ISOLATION = 'true';

    const hA = 'aaaa1111-1111-4111-8111-111111111111';
    const hB = 'bbbb2222-2222-4222-8222-222222222222';
    const disabledUserId = 'dddd0000-0000-4000-8000-000000000001';
    const hospBUserId = 'bbbb0000-0000-4000-8000-000000000002';
    const hospAUserId = 'aaaa0000-0000-4000-8000-000000000003';

    await pool.query(
      `INSERT INTO hospitals (id, code, name) VALUES ($1, 'SEC-A', 'Sec A'), ($2, 'SEC-B', 'Sec B') ON CONFLICT DO NOTHING`,
      [hA, hB]
    );

    await pool.query(
      `INSERT INTO users (id, full_name, email, keycloak_subject_id, is_active, hospital_id) VALUES
         ($1, 'Disabled User', 'disabled@sec.local', 'sub-disabled-1', false, $4),
         ($2, 'Hosp B User', 'userb@sec.local', 'sub-hosp-b-1', true, $5),
         ($3, 'Hosp A User', 'usera@sec.local', 'sub-hosp-a-1', true, $4)
       ON CONFLICT (id) DO UPDATE SET is_active = EXCLUDED.is_active, hospital_id = EXCLUDED.hospital_id`,
      [disabledUserId, hospBUserId, hospAUserId, hA, hB]
    );

    const disabledToken = mintDevToken({ subject: 'sub-disabled-1', roles: [ROLES.DOCTOR], hospitalId: hA });
    const hospAAdminToken = mintDevToken({ subject: 'sub-admin-a', roles: [ROLES.HOSPITAL_ADMIN], hospitalId: hA });
    const platformAdminToken = mintDevToken({ subject: 'sub-platform-admin', roles: [ROLES.PLATFORM_ADMIN] });
    const legacyAdminToken = mintDevToken({ subject: 'sub-legacy-admin', roles: [ROLES.ADMIN], hospitalId: hA });
    const doctorToken = mintDevToken({ subject: 'sub-doctor-unauth', roles: [ROLES.DOCTOR], hospitalId: hA });

    await withServer(
      (app) => app.use('/api/rbac', rbacRoutes),
      async (baseUrl) => {
        // 1. Disabled user rejected with 403 USER_DISABLED
        const meRes = await fetch(`${baseUrl}/api/rbac/me`, {
          headers: { Authorization: `Bearer ${disabledToken}` },
        });
        assert.equal(meRes.status, 403);
        const meJson = await meRes.json();
        assert.equal(meJson.error.code, 'USER_DISABLED');

        // 2. Hospital A admin cannot view or assign roles on Hospital B user
        const crossGet = await fetch(`${baseUrl}/api/rbac/users/${hospBUserId}/roles`, {
          headers: { Authorization: `Bearer ${hospAAdminToken}` },
        });
        assert.equal(crossGet.status, 403);

        const crossAssign = await fetch(`${baseUrl}/api/rbac/users/${hospBUserId}/roles`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${hospAAdminToken}` },
          body: JSON.stringify({ roleName: ROLES.DOCTOR }),
        });
        assert.equal(crossAssign.status, 403);

        // 3. Hospital A admin cannot escalate a Hospital A user to platform_admin, admin, or system
        const escPlatform = await fetch(`${baseUrl}/api/rbac/users/${hospAUserId}/roles`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${hospAAdminToken}` },
          body: JSON.stringify({ roleName: ROLES.PLATFORM_ADMIN }),
        });
        assert.equal(escPlatform.status, 403);

        const escAdmin = await fetch(`${baseUrl}/api/rbac/users/${hospAUserId}/roles`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${hospAAdminToken}` },
          body: JSON.stringify({ roleName: ROLES.ADMIN }),
        });
        assert.equal(escAdmin.status, 403);

        const revokeAdminDenied = await fetch(`${baseUrl}/api/rbac/users/${hospAUserId}/roles/${ROLES.ADMIN}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${hospAAdminToken}` },
        });
        assert.equal(revokeAdminDenied.status, 403);

        const escSystem = await fetch(`${baseUrl}/api/rbac/users/${hospAUserId}/roles`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${hospAAdminToken}` },
          body: JSON.stringify({ roleName: ROLES.SYSTEM }),
        });
        assert.equal(escSystem.status, 403);

        // 4. Legitimate same-hospital role assignment & revocation succeed
        const validAssign = await fetch(`${baseUrl}/api/rbac/users/${hospAUserId}/roles`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${hospAAdminToken}` },
          body: JSON.stringify({ roleName: ROLES.DOCTOR }),
        });
        assert.equal(validAssign.status, 201);

        const validRevoke = await fetch(`${baseUrl}/api/rbac/users/${hospAUserId}/roles/${ROLES.DOCTOR}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${hospAAdminToken}` },
        });
        assert.equal(validRevoke.status, 200);

        // 5. Platform admin can assign and revoke ADMIN
        const platformAssignAdmin = await fetch(`${baseUrl}/api/rbac/users/${hospAUserId}/roles`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${platformAdminToken}` },
          body: JSON.stringify({ roleName: ROLES.ADMIN }),
        });
        assert.equal(platformAssignAdmin.status, 201);

        const platformRevokeAdmin = await fetch(`${baseUrl}/api/rbac/users/${hospAUserId}/roles/${ROLES.ADMIN}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${platformAdminToken}` },
        });
        assert.equal(platformRevokeAdmin.status, 200);

        // 6. Legacy ADMIN caller does not receive platform_admin privileges and cannot escalate
        for (const escalatedRole of [ROLES.PLATFORM_ADMIN, ROLES.ADMIN, ROLES.SYSTEM]) {
          const adminEsc = await fetch(`${baseUrl}/api/rbac/users/${hospAUserId}/roles`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${legacyAdminToken}` },
            body: JSON.stringify({ roleName: escalatedRole }),
          });
          assert.equal(adminEsc.status, 403);
        }

        // 7. Unauthorized users cannot assign or revoke roles
        const unauthAssign = await fetch(`${baseUrl}/api/rbac/users/${hospAUserId}/roles`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${doctorToken}` },
          body: JSON.stringify({ roleName: ROLES.NURSE }),
        });
        assert.equal(unauthAssign.status, 403);

        const unauthRevoke = await fetch(`${baseUrl}/api/rbac/users/${hospAUserId}/roles/${ROLES.DOCTOR}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${doctorToken}` },
        });
        assert.equal(unauthRevoke.status, 403);
      }
    );
  });

  it('verifies RS256 JWKS signatures with strict algorithm allowlist and rejects alg=none, expired, and wrong-issuer tokens', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwk = await exportJWK(publicKey);
    jwk.kid = 'kid-1';
    jwk.alg = 'RS256';
    jwk.use = 'sig';

    await withServer(
      (app) => {
        app.get('/certs', (_req, res) => res.json({ keys: [jwk] }));
      },
      async (baseUrl) => {
        process.env.KEYCLOAK_JWKS_URI = `${baseUrl}/certs`;
        process.env.KEYCLOAK_ISSUER = 'https://idp.medicare.test/realms/medicare';
        process.env.KEYCLOAK_AUDIENCE = 'medicare-pro-api';

        // Valid RS256 token
        const validJwt = await new SignJWT({ realm_access: { roles: ['doctor'] }, hospital_id: 'hosp-1' })
          .setProtectedHeader({ alg: 'RS256', kid: 'kid-1' })
          .setSubject('oidc-doc-1')
          .setIssuer(process.env.KEYCLOAK_ISSUER)
          .setAudience(process.env.KEYCLOAK_AUDIENCE)
          .setExpirationTime('5m')
          .sign(privateKey);

        const verified = await verifyAccessToken(validJwt);
        assert.equal(verified.subject, 'oidc-doc-1');
        assert.equal(verified.hospitalId, 'hosp-1');

        // Unsigned alg=none token rejected
        const hdr = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
        const pay = Buffer.from(JSON.stringify({ sub: 'attacker', iss: process.env.KEYCLOAK_ISSUER, aud: process.env.KEYCLOAK_AUDIENCE })).toString('base64url');
        await assert.rejects(() => verifyAccessToken(`${hdr}.${pay}.`), (e) => e.statusCode === 401);

        // Expired token rejected
        const expiredJwt = await new SignJWT({ realm_access: { roles: ['doctor'] } })
          .setProtectedHeader({ alg: 'RS256', kid: 'kid-1' })
          .setSubject('oidc-doc-1')
          .setIssuer(process.env.KEYCLOAK_ISSUER)
          .setAudience(process.env.KEYCLOAK_AUDIENCE)
          .setExpirationTime('-10m')
          .sign(privateKey);
        await assert.rejects(() => verifyAccessToken(expiredJwt), (e) => e.statusCode === 401);

        // Wrong issuer rejected
        const wrongIssJwt = await new SignJWT({ realm_access: { roles: ['doctor'] } })
          .setProtectedHeader({ alg: 'RS256', kid: 'kid-1' })
          .setSubject('oidc-doc-1')
          .setIssuer('https://evil.attacker.test')
          .setAudience(process.env.KEYCLOAK_AUDIENCE)
          .setExpirationTime('5m')
          .sign(privateKey);
        await assert.rejects(() => verifyAccessToken(wrongIssJwt), (e) => e.statusCode === 401);
      }
    );
  });

  it('enforces ocrAccess fail-closed on case-variant NODE_ENV=PRODUCTION and enforces rate limit 429 + Helmet/CORS headers', async () => {
    process.env.NODE_ENV = ' PRODUCTION ';
    process.env.AUTH_ENABLED = 'false';

    const limiter = createRateLimiter({ windowMs: 60000, max: 2, message: 'Rate limited' });

    await withServer(
      (app) => {
        app.use(
          helmet({
            frameguard: { action: 'deny' },
            referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
          })
        );
        const allowed = new Set(['https://allowed.medicare.test']);
        app.use(
          cors({
            origin: (origin, cb) => cb(null, !origin || allowed.has(origin)),
            credentials: true,
          })
        );
        app.get('/api/limited', limiter, (_req, res) => res.json({ ok: true }));
        app.get('/api/ocr-check', ocrAccess, (_req, res) => res.json({ ok: true }));
      },
      async (baseUrl) => {
        const ocrRes = await fetch(`${baseUrl}/api/ocr-check`);
        assert.equal(ocrRes.status, 503);

        const r1 = await fetch(`${baseUrl}/api/limited`, { headers: { Origin: 'https://allowed.medicare.test' } });
        assert.equal(r1.status, 200);
        assert.equal(r1.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(r1.headers.get('x-frame-options'), 'DENY');
        assert.equal(r1.headers.get('access-control-allow-origin'), 'https://allowed.medicare.test');

        const r2 = await fetch(`${baseUrl}/api/limited`, { headers: { Origin: 'https://evil.test' } });
        assert.equal(r2.status, 200);
        assert.equal(r2.headers.get('access-control-allow-origin'), null);

        // 3rd request hits 429 rate limit with Retry-After
        const r3 = await fetch(`${baseUrl}/api/limited`);
        assert.equal(r3.status, 429);
        assert.ok(r3.headers.get('retry-after'));
        const body3 = await r3.json();
        assert.equal(body3.error.code, 'RATE_LIMIT_EXCEEDED');
      }
    );
  });
});
