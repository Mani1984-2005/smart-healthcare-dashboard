import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';

import { mintDevToken, verifyAccessToken } from '../src/services/keycloakAdapter.service.js';
import { clearRevokedTokensForTests } from '../src/services/tokenRevocation.service.js';
import { assertTenantOwnership } from '../src/services/tenantGuard.service.js';
import { createMedGemmaProvider, isDisallowedProductionHost } from '../src/services/medgemmaProvider.service.js';
import { validateProductionConfig } from '../src/config/env.js';
import { redactSensitiveMeta } from '../src/utils/logger.js';
import { requestContextMiddleware } from '../src/middleware/requestContext.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { ROLES, DEFAULT_ROLE_PERMISSIONS } from '../src/config/roles.js';

import rbacRoutes from '../src/routes/rbac.routes.js';
import healthRoutes from '../src/routes/health.routes.js';
import patientsRoutes from '../src/routes/patients.routes.js';
import approvalRoutes from '../src/routes/approval.routes.js';
import clinicalAssistantRoutes from '../src/routes/clinicalAssistant.routes.js';

const ORIGINAL_ENV = {
  AUTH_ENABLED: process.env.AUTH_ENABLED,
  NODE_ENV: process.env.NODE_ENV,
  KEYCLOAK_JWKS_URI: process.env.KEYCLOAK_JWKS_URI,
  KEYCLOAK_ISSUER: process.env.KEYCLOAK_ISSUER,
  KEYCLOAK_AUDIENCE: process.env.KEYCLOAK_AUDIENCE,
  PGPASSWORD: process.env.PGPASSWORD,
  CLIENT_ORIGIN: process.env.CLIENT_ORIGIN,
  STRICT_TENANT_ISOLATION: process.env.STRICT_TENANT_ISOLATION,
  DB_MODE: process.env.DB_MODE,
};

function restoreEnv() {
  for (const [k, v] of Object.entries(ORIGINAL_ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

async function withTestServer(mountFn, runFn) {
  const app = express();
  app.disable('x-powered-by');
  app.use(requestContextMiddleware);
  app.use(express.json());
  mountFn(app);
  app.use(errorHandler);

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await runFn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

describe('Phase 4.6 Enterprise Security, Multi-Tenant Isolation & Observability Suite', () => {
  afterEach(async () => {
    restoreEnv();
    await clearRevokedTokensForTests();
  });

  it('revokes JWT tokens on POST /api/auth/logout and rejects subsequent reuse with 401 TOKEN_REVOKED', async () => {
    process.env.AUTH_ENABLED = 'true';
    process.env.NODE_ENV = 'test';
    delete process.env.KEYCLOAK_JWKS_URI;

    const token = mintDevToken({
      subject: 'doc-logout-1',
      email: 'dr.logout@hospital.local',
      fullName: 'Dr. Logout',
      roles: [ROLES.DOCTOR],
      hospitalId: 'hosp-alpha',
    });

    await withTestServer(
      (app) => app.use('/api/auth', rbacRoutes),
      async (baseUrl) => {
        // 1. Valid token succeeds on /me and exposes verified hospitalId
        const meRes = await fetch(`${baseUrl}/api/auth/me`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(meRes.status, 200);
        const meJson = await meRes.json();
        assert.equal(meJson.data.hospitalId, 'hosp-alpha');
        assert.ok(meRes.headers.get('x-request-id'));

        // 2. Logout revokes token
        const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(logoutRes.status, 200);
        const logoutJson = await logoutRes.json();
        assert.equal(logoutJson.data.loggedOut, true);

        // 3. Replaying revoked token is blocked with 401 TOKEN_REVOKED
        const replayRes = await fetch(`${baseUrl}/api/auth/me`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(replayRes.status, 401);
        const replayJson = await replayRes.json();
        assert.equal(replayJson.error.code, 'TOKEN_REVOKED');
        assert.ok(replayJson.error.requestId);

        // 4. Verify durable PostgreSQL storage: hash-only (no raw token), persists across workers
        const { default: pool } = await import('../src/config/db.js');
        const { getRevocationStats, isTokenRevoked } = await import('../src/services/tokenRevocation.service.js');
        const dbRows = await pool.query(`SELECT token_hash, jti, expires_at FROM revoked_tokens`);
        assert.equal(dbRows.rows.length, 1);
        assert.equal(dbRows.rows[0].token_hash.length, 64);
        assert.notEqual(dbRows.rows[0].token_hash, token);
        assert.equal(await isTokenRevoked(token, null, pool), true);
        const stats = await getRevocationStats(pool);
        assert.equal(stats.storage, 'postgresql');
        assert.equal(stats.activeRevocations, 1);
      }
    );
  });

  it('rejects expired JWT tokens with 401 UNAUTHORIZED', async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.KEYCLOAK_JWKS_URI;

    const expiredToken = mintDevToken({
      subject: 'doc-expired',
      email: 'expired@hospital.local',
      roles: [ROLES.DOCTOR],
      expiresIn: '-10s',
    });

    await assert.rejects(
      () => verifyAccessToken(expiredToken),
      (err) => err.statusCode === 401 && err.code === 'UNAUTHORIZED'
    );
  });

  it('blocks cross-tenant X-Hospital-Id header, query, and body tampering with 403 CROSS_TENANT_ACCESS', async () => {
    process.env.AUTH_ENABLED = 'true';
    process.env.NODE_ENV = 'test';
    delete process.env.KEYCLOAK_JWKS_URI;

    const tenantAToken = mintDevToken({
      subject: 'doc-tenant-a',
      email: 'a@hosp-a.local',
      roles: [ROLES.DOCTOR],
      hospitalId: 'hosp-a',
    });

    const platformAdminToken = mintDevToken({
      subject: 'platform-admin-1',
      email: 'ops@medicare.local',
      roles: [ROLES.PLATFORM_ADMIN],
      hospitalId: 'hosp-a',
    });

    await withTestServer(
      (app) => {
        app.use('/api/auth', rbacRoutes);
        app.use('/api/patients', patientsRoutes);
      },
      async (baseUrl) => {
        // Header tampering rejected
        const hdrRes = await fetch(`${baseUrl}/api/auth/me`, {
          headers: {
            Authorization: `Bearer ${tenantAToken}`,
            'X-Hospital-Id': 'hosp-b',
          },
        });
        assert.equal(hdrRes.status, 403);
        const hdrJson = await hdrRes.json();
        assert.equal(hdrJson.error.code, 'CROSS_TENANT_ACCESS');

        // Query param tampering rejected
        const qryRes = await fetch(`${baseUrl}/api/auth/me?hospitalId=hosp-b`, {
          headers: { Authorization: `Bearer ${tenantAToken}` },
        });
        assert.equal(qryRes.status, 403);
        const qryJson = await qryRes.json();
        assert.equal(qryJson.error.code, 'CROSS_TENANT_ACCESS');

        // Matching tenant passes
        const okRes = await fetch(`${baseUrl}/api/auth/me`, {
          headers: {
            Authorization: `Bearer ${tenantAToken}`,
            'X-Hospital-Id': 'hosp-a',
          },
        });
        assert.equal(okRes.status, 200);

        // Platform admin can inspect across tenants
        const adminRes = await fetch(`${baseUrl}/api/auth/me`, {
          headers: {
            Authorization: `Bearer ${platformAdminToken}`,
            'X-Hospital-Id': 'hosp-b',
          },
        });
        assert.equal(adminRes.status, 200);
      }
    );
  });

  it('assertTenantOwnership blocks cross-hospital resource access and enforces strict mode', () => {
    const reqA = { hospitalId: 'hosp-a', roles: [ROLES.DOCTOR] };
    const reqPlatform = { hospitalId: 'hosp-a', roles: [ROLES.PLATFORM_ADMIN] };

    // Same hospital allowed
    assert.doesNotThrow(() =>
      assertTenantOwnership(reqA, { id: 'p1', hospital_id: 'hosp-a' }, 'patient')
    );

    // Different hospital denied
    assert.throws(
      () => assertTenantOwnership(reqA, { id: 'p2', hospital_id: 'hosp-b' }, 'patient'),
      (err) => err.statusCode === 403 && err.code === 'CROSS_TENANT_ACCESS'
    );

    // Platform admin allowed across tenants
    assert.doesNotThrow(() =>
      assertTenantOwnership(reqPlatform, { id: 'p2', hospital_id: 'hosp-b' }, 'patient')
    );

    // Strict mode denies unassigned records
    process.env.STRICT_TENANT_ISOLATION = 'true';
    assert.throws(
      () => assertTenantOwnership(reqA, { id: 'p3', hospital_id: null }, 'patient'),
      (err) => err.statusCode === 403 && err.code === 'CROSS_TENANT_ACCESS'
    );
  });

  it('enforces enterprise RBAC matrix across clinical, administrative, and patient roles', async () => {
    process.env.AUTH_ENABLED = 'true';
    process.env.NODE_ENV = 'test';
    delete process.env.KEYCLOAK_JWKS_URI;

    // Verify full role vocabulary is mapped
    const expectedRoles = [
      ROLES.PLATFORM_ADMIN,
      ROLES.HOSPITAL_ADMIN,
      ROLES.ADMIN,
      ROLES.DOCTOR,
      ROLES.NURSE,
      ROLES.PHARMACIST,
      ROLES.LAB_TECHNICIAN,
      ROLES.RADIOLOGIST,
      ROLES.BILLING_CLERK,
      ROLES.BILLING_STAFF,
      ROLES.RECEPTIONIST,
      ROLES.AUDITOR,
      ROLES.PATIENT,
      ROLES.SYSTEM,
    ];
    for (const r of expectedRoles) {
      assert.ok(Array.isArray(DEFAULT_ROLE_PERMISSIONS[r]), `Role ${r} must have permissions`);
    }

    const patientToken = mintDevToken({ subject: 'pat-1', roles: [ROLES.PATIENT] });
    const billingToken = mintDevToken({ subject: 'bill-1', roles: [ROLES.BILLING_STAFF] });

    await withTestServer(
      (app) => {
        app.use('/api/approvals', approvalRoutes);
        app.use('/api/clinical-assistant', clinicalAssistantRoutes);
        app.use('/api/health', healthRoutes);
      },
      async (baseUrl) => {
        // Patient cannot submit staff approval requests
        const appRes = await fetch(`${baseUrl}/api/approvals`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${patientToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ entityType: 'invoice', entityId: '00000000-0000-0000-0000-000000000001', action: 'void' }),
        });
        assert.equal(appRes.status, 403);

        // Billing staff cannot access clinical AI assistant
        const aiRes = await fetch(`${baseUrl}/api/clinical-assistant/status`, {
          headers: { Authorization: `Bearer ${billingToken}` },
        });
        assert.equal(aiRes.status, 403);

        // Non-admin cannot access operational metrics
        const metricsRes = await fetch(`${baseUrl}/api/health/metrics`, {
          headers: { Authorization: `Bearer ${billingToken}` },
        });
        assert.equal(metricsRes.status, 403);
      }
    );
  });

  it('blocks SSRF targets (cloud metadata, loopback, private IP ranges) for MedGemma in production', async () => {
    assert.equal(isDisallowedProductionHost('169.254.169.254'), true);
    assert.equal(isDisallowedProductionHost('metadata.google.internal'), true);
    assert.equal(isDisallowedProductionHost('127.0.0.1'), true);
    assert.equal(isDisallowedProductionHost('localhost'), true);
    assert.equal(isDisallowedProductionHost('10.0.0.5'), true);
    assert.equal(isDisallowedProductionHost('172.16.0.12'), true);
    assert.equal(isDisallowedProductionHost('192.168.1.10'), true);
    assert.equal(isDisallowedProductionHost('medgemma.hospital-ai.example.org'), false);

    process.env.NODE_ENV = 'production';
    const provider = createMedGemmaProvider({
      apiUrl: 'https://169.254.169.254/latest/meta-data/',
    });

    await assert.rejects(
      () => provider.ask({ question: 'Check aspirin interaction' }),
      (err) => err.code === 'MEDGEMMA_INVALID_URL'
    );
  });

  it('redacts sensitive credentials, JWTs, and PII keys in structured logger metadata', () => {
    const sanitized = redactSensitiveMeta({
      authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature123',
      password: 'super-secret-password',
      apiKey: 'sk-live-secret',
      patientName: 'Aarav Sharma',
      phone: '+91-9876543210',
      safeField: 'Token was Bearer abc123def456',
      statusCode: 200,
    });

    assert.equal(sanitized.authorization, '[REDACTED]');
    assert.equal(sanitized.password, '[REDACTED]');
    assert.equal(sanitized.apiKey, '[REDACTED]');
    assert.equal(sanitized.patientName, '[REDACTED]');
    assert.equal(sanitized.phone, '[REDACTED]');
    assert.equal(sanitized.safeField, 'Token was Bearer [REDACTED]');
    assert.equal(sanitized.statusCode, 200);
  });

  it('fails closed on production config validation when mandatory security variables are missing', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.DB_MODE;
    process.env.AUTH_ENABLED = 'false';
    delete process.env.KEYCLOAK_JWKS_URI;
    delete process.env.KEYCLOAK_ISSUER;
    delete process.env.KEYCLOAK_AUDIENCE;
    process.env.STRICT_TENANT_ISOLATION = 'false';
    process.env.PGPASSWORD = 'postgres';
    process.env.CLIENT_ORIGIN = '*';

    const invalid = validateProductionConfig();
    assert.equal(invalid.ok, false);
    assert.ok(invalid.errors.length >= 4);
    assert.ok(invalid.errors.some((e) => /AUTH_ENABLED/.test(e)));
    assert.ok(invalid.errors.some((e) => /KEYCLOAK_JWKS_URI/.test(e)));
    assert.ok(invalid.errors.some((e) => /KEYCLOAK_ISSUER/.test(e)));
    assert.ok(invalid.errors.some((e) => /KEYCLOAK_AUDIENCE/.test(e)));
    assert.ok(invalid.errors.some((e) => /STRICT_TENANT_ISOLATION/.test(e)));

    process.env.AUTH_ENABLED = 'true';
    process.env.KEYCLOAK_JWKS_URI = 'https://sso.hospital.org/realms/medicare/protocol/openid-connect/certs';
    process.env.KEYCLOAK_ISSUER = 'https://sso.hospital.org/realms/medicare';
    process.env.KEYCLOAK_AUDIENCE = 'medicare-pro-api';
    process.env.STRICT_TENANT_ISOLATION = 'true';
    process.env.PGPASSWORD = 'strong-unique-prod-password';
    process.env.CLIENT_ORIGIN = 'https://medicare.hospital.org';

    const valid = validateProductionConfig();
    assert.equal(valid.ok, true);
    assert.equal(valid.errors.length, 0);
  });

  it('exposes /api/health/live, /api/health/ready, and admin-only /api/health/metrics with correlation IDs', async () => {
    process.env.AUTH_ENABLED = 'true';
    process.env.NODE_ENV = 'test';
    delete process.env.KEYCLOAK_JWKS_URI;

    const adminToken = mintDevToken({ subject: 'hosp-admin-1', roles: [ROLES.HOSPITAL_ADMIN] });

    await withTestServer(
      (app) => app.use('/api/health', healthRoutes),
      async (baseUrl) => {
        const liveRes = await fetch(`${baseUrl}/api/health/live`, {
          headers: { 'X-Request-Id': 'req-trace-123456' },
        });
        assert.equal(liveRes.status, 200);
        assert.equal(liveRes.headers.get('x-request-id'), 'req-trace-123456');
        const liveJson = await liveRes.json();
        assert.equal(liveJson.status, 'alive');

        const readyRes = await fetch(`${baseUrl}/api/health/ready`);
        assert.ok([200, 503].includes(readyRes.status));
        const readyJson = await readyRes.json();
        assert.ok(readyJson.checks.database);
        assert.ok(readyJson.checks.ocr);
        assert.ok(readyJson.checks.clinicalAi);

        const metricsRes = await fetch(`${baseUrl}/api/health/metrics`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        assert.equal(metricsRes.status, 200);
        const metricsJson = await metricsRes.json();
        assert.ok(metricsJson.data.http);
        assert.ok(metricsJson.data.databasePool);
      }
    );
  });

  it('registers idempotent schema_multitenant.sql with enterprise role_permissions and audit_action seeds', () => {
    const migrateSrc = fs.readFileSync(new URL('../src/db/migrate.js', import.meta.url), 'utf-8');
    const mtSql = fs.readFileSync(new URL('../src/db/schema_multitenant.sql', import.meta.url), 'utf-8');
    assert.match(migrateSrc, /schema_multitenant\.sql/);
    assert.match(mtSql, /CREATE TABLE IF NOT EXISTS hospitals/);
    assert.match(mtSql, /ADD COLUMN IF NOT EXISTS hospital_id UUID REFERENCES hospitals\(id\)/);
    assert.match(mtSql, /CREATE TABLE IF NOT EXISTS revoked_tokens/);
    assert.match(mtSql, /INSERT INTO role_permissions/);
    assert.match(mtSql, /ALTER TYPE audit_action ADD VALUE IF NOT EXISTS 'USER_LOGGED_OUT'/);
    assert.match(mtSql, /ALTER TYPE audit_action ADD VALUE IF NOT EXISTS 'PATIENT_EXPORTED'/);
    assert.match(mtSql, /ALTER TYPE audit_action ADD VALUE IF NOT EXISTS 'PRESCRIPTION_EXPORTED'/);
  });

  it('enforces lockfile-only dev dependency restoration and blocks production auto-install in scripts/dev.mjs', () => {
    const devScript = fs.readFileSync(new URL('../../scripts/dev.mjs', import.meta.url), 'utf-8');
    const rootPkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf-8'));
    assert.match(devScript, /NODE_ENV.*production/);
    assert.match(devScript, /'ci',\s*'--no-audit',\s*'--no-fund'/);
    assert.doesNotMatch(devScript, /'install',\s*'--no-audit'/);
    assert.match(rootPkg.scripts.postinstall, /NODE_ENV==='production'/);
    assert.match(rootPkg.scripts.postinstall, /backend\/package-lock\.json/);
  });
});
