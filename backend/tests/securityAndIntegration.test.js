// backend/tests/securityAndIntegration.test.js
// Security, RBAC, private upload isolation, schema reconciliation, and
// Clinical AI / MedGemma integration verification tests.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const origNodeEnv = process.env.NODE_ENV;
const origAuthEnabled = process.env.AUTH_ENABLED;
const origDevSecret = process.env.DEV_JWT_SECRET;
const origJwksUri = process.env.KEYCLOAK_JWKS_URI;
const origDevTokenEnabled = process.env.ENABLE_DEV_TOKEN_ENDPOINT;
const origPgHost = process.env.PGHOST;
const origPgPort = process.env.PGPORT;

process.env.PGHOST = '127.0.0.1';
process.env.PGPORT = '1';

let server;
let baseUrl;
let mintDevToken;
let authenticateOptional;
let createMedGemmaProvider;
let MedGemmaProviderError;
let findMedicinesInText;
let detectInteractions;
let computeRiskLevel;

before(async () => {
  const patientsRoutes = (await import('../src/routes/patients.routes.js')).default;
  const clinicalAssistantRoutes = (await import('../src/routes/clinicalAssistant.routes.js')).default;
  const analyticsRoutes = (await import('../src/routes/analytics.routes.js')).default;
  const prescriptionsRoutes = (await import('../src/routes/prescriptions.routes.js')).default;
  const searchRoutes = (await import('../src/routes/search.routes.js')).default;
  const rbacRoutes = (await import('../src/routes/rbac.routes.js')).default;
  const { errorHandler, notFoundHandler } = await import('../src/middleware/errorHandler.js');
  ({ authenticateOptional } = await import('../src/middleware/auth.js'));
  ({ mintDevToken } = await import('../src/services/keycloakAdapter.service.js'));
  ({ createMedGemmaProvider, MedGemmaProviderError } = await import('../src/services/medgemmaProvider.service.js'));
  ({ findMedicinesInText } = await import('../src/services/medicineLookup.service.js'));
  ({ detectInteractions, computeRiskLevel } = await import('../src/services/drugSafety.service.js'));

  const app = express();
  app.use(express.json());

  app.use('/api/auth', rbacRoutes);
  app.use('/api/patients', patientsRoutes);
  app.use('/api/clinical-assistant', clinicalAssistantRoutes);
  app.use('/api/analytics', analyticsRoutes);
  app.use('/api/prescriptions', prescriptionsRoutes);
  app.use('/api/search', searchRoutes);

  app.get('/test/optional-auth', authenticateOptional, (req, res) => {
    res.json({
      user: req.user,
      roles: req.roles,
      permissions: req.permissions,
      authMode: req.authMode,
    });
  });

  app.use(notFoundHandler);
  app.use(errorHandler);

  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (origNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = origNodeEnv;
  if (origAuthEnabled === undefined) delete process.env.AUTH_ENABLED;
  else process.env.AUTH_ENABLED = origAuthEnabled;
  if (origDevSecret === undefined) delete process.env.DEV_JWT_SECRET;
  else process.env.DEV_JWT_SECRET = origDevSecret;
  if (origJwksUri === undefined) delete process.env.KEYCLOAK_JWKS_URI;
  else process.env.KEYCLOAK_JWKS_URI = origJwksUri;
  if (origDevTokenEnabled === undefined) delete process.env.ENABLE_DEV_TOKEN_ENDPOINT;
  else process.env.ENABLE_DEV_TOKEN_ENDPOINT = origDevTokenEnabled;
  if (origPgHost === undefined) delete process.env.PGHOST;
  else process.env.PGHOST = origPgHost;
  if (origPgPort === undefined) delete process.env.PGPORT;
  else process.env.PGPORT = origPgPort;
  if (server) await new Promise((resolve) => server.close(resolve));
});

describe('Security & RBAC enforcement across protected routes', () => {
  test('production fails closed (503 AUTH_REQUIRED) on clinical & hospital routes when AUTH_ENABLED=false', async () => {
    process.env.NODE_ENV = 'production';
    process.env.AUTH_ENABLED = 'false';

    for (const endpoint of [
      '/api/patients',
      '/api/clinical-assistant/status',
      '/api/analytics/dashboard',
      '/api/prescriptions',
      '/api/search?q=asha',
    ]) {
      const res = await fetch(`${baseUrl}${endpoint}`);
      assert.equal(res.status, 503, `${endpoint} must fail closed in production`);
      const json = await res.json();
      assert.equal(json.success, false);
      assert.equal(json.error.code, 'AUTH_REQUIRED');
    }
  });

  test('returns 401 UNAUTHORIZED when AUTH_ENABLED=true without valid Bearer token', async () => {
    process.env.NODE_ENV = 'development';
    process.env.AUTH_ENABLED = 'true';
    delete process.env.KEYCLOAK_JWKS_URI;

    const noTokenRes = await fetch(`${baseUrl}/api/clinical-assistant/status`);
    assert.equal(noTokenRes.status, 401);
    const noTokenJson = await noTokenRes.json();
    assert.equal(noTokenJson.error.code, 'UNAUTHORIZED');

    const badTokenRes = await fetch(`${baseUrl}/api/patients`, {
      headers: { Authorization: 'Bearer not-a-valid-jwt' },
    });
    assert.equal(badTokenRes.status, 401);
  });

  test('enforces RBAC permissions when AUTH_ENABLED=true (patient denied clinical writes, doctor allowed)', async () => {
    process.env.NODE_ENV = 'development';
    process.env.AUTH_ENABLED = 'true';
    delete process.env.KEYCLOAK_JWKS_URI;
    process.env.DEV_JWT_SECRET = 'test-rbac-ephemeral-secret-for-unit-tests';

    const patientToken = await mintDevToken({
      subject: 'patient-test-1',
      email: 'patient@medicare-pro.local',
      fullName: 'Test Patient',
      roles: ['patient'],
    });
    const doctorToken = await mintDevToken({
      subject: 'doctor-test-1',
      email: 'doctor@medicare-pro.local',
      fullName: 'Dr. Test',
      roles: ['doctor'],
    });

    // Patient denied patient creation, deactivation, clinical assistant, and analytics
    const patientCreateRes = await fetch(`${baseUrl}/api/patients`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${patientToken}`,
      },
      body: JSON.stringify({ fullName: 'Blocked Patient', gender: 'female' }),
    });
    assert.equal(patientCreateRes.status, 403);

    const patientDeleteRes = await fetch(
      `${baseUrl}/api/patients/00000000-0000-4000-8000-000000000001`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${patientToken}` },
      }
    );
    assert.equal(patientDeleteRes.status, 403);

    const patientAssistantRes = await fetch(`${baseUrl}/api/clinical-assistant/query`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${patientToken}`,
      },
      body: JSON.stringify({ query: 'Check interactions for Warfarin and Aspirin' }),
    });
    assert.equal(patientAssistantRes.status, 403);

    // Doctor allowed Clinical Assistant status endpoint
    const doctorStatusRes = await fetch(`${baseUrl}/api/clinical-assistant/status`, {
      headers: { Authorization: `Bearer ${doctorToken}` },
    });
    assert.equal(doctorStatusRes.status, 200);
    const doctorStatusJson = await doctorStatusRes.json();
    assert.equal(doctorStatusJson.success, true);
    assert.equal(doctorStatusJson.data.requiresHumanReview, true);
    assert.equal(typeof doctorStatusJson.data.activeProvider, 'string');
    assert.equal(doctorStatusJson.data.apiKey, undefined);
  });

  test('authenticateOptional never grants SYSTEM_USER when AUTH_ENABLED=true and header is absent', async () => {
    process.env.NODE_ENV = 'development';
    process.env.AUTH_ENABLED = 'true';

    const res = await fetch(`${baseUrl}/test/optional-auth`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.user, null);
    assert.deepEqual(body.roles, []);
    assert.deepEqual(body.permissions, []);
    assert.equal(body.authMode, 'anonymous');
  });

  test('dev-token endpoint is disabled in production and rejects system role in development', async () => {
    process.env.NODE_ENV = 'production';
    process.env.AUTH_ENABLED = 'true';
    // Even an explicit opt-in must not enable the endpoint in production.
    process.env.ENABLE_DEV_TOKEN_ENDPOINT = 'true';
    const prodRes = await fetch(`${baseUrl}/api/auth/dev-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roles: ['doctor'] }),
    });
    assert.equal(prodRes.status, 403);

    process.env.NODE_ENV = 'development';
    process.env.AUTH_ENABLED = 'false';
    const sysRes = await fetch(`${baseUrl}/api/auth/dev-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roles: ['system'] }),
    });
    assert.equal(sysRes.status, 400);
  });

  test('dev-token endpoint is disabled by default outside production', async () => {
    process.env.NODE_ENV = 'development';
    process.env.AUTH_ENABLED = 'false';
    delete process.env.KEYCLOAK_JWKS_URI;
    delete process.env.ENABLE_DEV_TOKEN_ENDPOINT;

    const res = await fetch(`${baseUrl}/api/auth/dev-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roles: ['doctor'] }),
    });
    assert.equal(res.status, 403);
    const json = await res.json();
    assert.equal(json.success, false);
    assert.equal(json.error.code, 'FORBIDDEN');
    assert.match(json.error.message, /ENABLE_DEV_TOKEN_ENDPOINT/);
  });

  test('dev-token endpoint issues tokens when explicitly opted in for local development', async () => {
    process.env.NODE_ENV = 'development';
    process.env.AUTH_ENABLED = 'false';
    delete process.env.KEYCLOAK_JWKS_URI;
    process.env.ENABLE_DEV_TOKEN_ENDPOINT = 'true';

    const res = await fetch(`${baseUrl}/api/auth/dev-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        roles: ['doctor'],
        hospitalId: '11111111-1111-4111-8111-111111111111',
      }),
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.success, true);
    assert.equal(typeof json.data.accessToken, 'string');
    assert.ok(json.data.accessToken.length > 0);
    assert.deepEqual(json.data.roles, ['doctor']);
    assert.equal(json.data.hospitalId, '11111111-1111-4111-8111-111111111111');
  });

  test('dev-token endpoint is unavailable when Keycloak JWKS is configured', async () => {
    process.env.NODE_ENV = 'development';
    process.env.AUTH_ENABLED = 'true';
    process.env.KEYCLOAK_JWKS_URI = 'https://sso.example.org/realms/medicare/protocol/openid-connect/certs';
    process.env.ENABLE_DEV_TOKEN_ENDPOINT = 'true';

    const res = await fetch(`${baseUrl}/api/auth/dev-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roles: ['doctor'] }),
    });
    assert.equal(res.status, 403);
    const json = await res.json();
    assert.equal(json.success, false);
    assert.equal(json.error.code, 'FORBIDDEN');
    assert.match(json.error.message, /KEYCLOAK_JWKS_URI/);

    delete process.env.KEYCLOAK_JWKS_URI;
  });

  test('dev-token endpoint rejects privileged roles even when enabled', async () => {
    process.env.NODE_ENV = 'development';
    process.env.AUTH_ENABLED = 'false';
    delete process.env.KEYCLOAK_JWKS_URI;
    process.env.ENABLE_DEV_TOKEN_ENDPOINT = 'true';

    for (const role of ['platform_admin', 'admin', 'system']) {
      const res = await fetch(`${baseUrl}/api/auth/dev-token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roles: [role] }),
      });
      assert.equal(res.status, 400, `role "${role}" must not be issuable via dev-token`);
      const json = await res.json();
      assert.equal(json.success, false);
      assert.equal(json.error.code, 'BAD_REQUEST');
      assert.ok(!json.data, 'no token may be returned for rejected roles');
    }
  });
});

describe('Private upload isolation, schema reconciliation & clinical safety guards', () => {
  test('server.js no longer serves /uploads publicly via express.static', () => {
    const serverSrc = fs.readFileSync(
      path.join(__dirname, '../src/server.js'),
      'utf8'
    );
    assert.ok(
      !serverSrc.includes("app.use('/uploads'"),
      'server.js must not mount unauthenticated static /uploads hosting'
    );
  });

  test('ocr_schema.sql uses UUID foreign keys matching schema.sql and is included in migrate.js', () => {
    const ocrSchema = fs.readFileSync(
      path.join(__dirname, '../src/db/ocr_schema.sql'),
      'utf8'
    );
    const migrateSrc = fs.readFileSync(
      path.join(__dirname, '../src/db/migrate.js'),
      'utf8'
    );

    assert.match(ocrSchema, /patient_id\s+UUID\s+REFERENCES\s+public\.patients\(id\)/i);
    assert.match(ocrSchema, /doctor_id\s+UUID\s+REFERENCES\s+public\.users\(id\)/i);
    assert.ok(!/patient_id\s+INTEGER/i.test(ocrSchema));
    assert.ok(migrateSrc.includes("'ocr_schema.sql'"));
  });

  test('deterministic medicine intelligence detects Warfarin + Aspirin interaction', () => {
    const matches = findMedicinesInText('Tab Warfarin 5mg OD and Tab Aspirin 75mg OD');
    const recognized = matches.map((m) => ({
      medicineId: m.medicine.id,
      genericName: m.medicine.genericName,
      category: m.medicine.category,
      allergyClass: m.medicine.allergyClass,
      isHighRisk: Boolean(m.medicine.isHighRisk),
      isControlled: Boolean(m.medicine.isControlled),
      rawText: m.matchedName,
    }));
    const interactions = detectInteractions(recognized);
    const riskLevel = computeRiskLevel({
      interactions,
      allergyWarnings: [],
      contraindications: [],
      highRiskMedicines: [],
    });

    assert.ok(recognized.length >= 2, 'should recognize both Warfarin and Aspirin');
    assert.ok(interactions.length >= 1, 'should detect Warfarin-Aspirin bleeding interaction');
    assert.ok(['high', 'critical', 'medium'].includes(riskLevel));
  });

  test('MedGemmaProvider rejects invalid or insecure endpoint URLs in production', async () => {
    process.env.NODE_ENV = 'production';
    const insecureHttp = createMedGemmaProvider({
      apiUrl: 'http://medgemma.internal/v1/chat/completions',
      apiKey: 'dummy',
    });
    await assert.rejects(
      () => insecureHttp.ask({ question: 'Check interaction' }),
      (err) => err instanceof MedGemmaProviderError && err.code === 'MEDGEMMA_INVALID_URL'
    );

    const fileUrl = createMedGemmaProvider({
      apiUrl: 'file:///etc/passwd',
      apiKey: 'dummy',
    });
    await assert.rejects(
      () => fileUrl.ask({ question: 'Check interaction' }),
      (err) => err instanceof MedGemmaProviderError && err.code === 'MEDGEMMA_INVALID_URL'
    );
  });
});
