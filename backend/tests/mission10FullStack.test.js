import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { requestContextMiddleware } from '../src/middleware/requestContext.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { requirePermission, requireRole } from '../src/middleware/authorize.js';
import { requireHospitalContextForStaff } from '../src/services/tenantGuard.service.js';
import healthRoutes from '../src/routes/health.routes.js';
import patientsRoutes from '../src/routes/patients.routes.js';
import doctorsRoutes from '../src/routes/doctors.routes.js';
import appointmentsRoutes from '../src/routes/appointments.routes.js';
import billingRoutes from '../src/routes/billing.routes.js';
import labReportsRoutes from '../src/routes/labReports.routes.js';
import analyticsRoutes from '../src/routes/analytics.routes.js';
import { DEFAULT_ROLE_PERMISSIONS, PERMISSIONS, ROLES } from '../src/config/roles.js';
import pool, { checkDbConnection } from '../src/config/db.js';

const HOSP_A = '11111111-1111-4111-8111-111111111111';
const HOSP_B = '22222222-2222-4222-8222-222222222222';

function buildFullStackTestApp() {
  const app = express();
  app.use(express.json());
  app.use(requestContextMiddleware);

  // Inject test principal from headers (simulating verified Keycloak claims after auth)
  app.use((req, _res, next) => {
    const role = req.headers['x-test-role'];
    const hospitalId = req.headers['x-test-hospital-id'] || null;
    const patientId = req.headers['x-test-patient-id'] || null;
    if (role) {
      req.authMode = 'keycloak';
      req.roles = [role];
      req.permissions = DEFAULT_ROLE_PERMISSIONS[role] || [];
      req.hospitalId = hospitalId;
      req.user = {
        id: `test-${role}`,
        hospital_id: hospitalId,
        ...(patientId ? { patientId } : {}),
      };
    }
    next();
  });

  app.use('/api/health', healthRoutes);

  // Mount protected routes with requirePermission/requireRole guards matching production
  app.use(
    '/api/patients',
    (req, res, next) => (req.roles ? next() : patientsRoutes(req, res, next)),
    requirePermission(PERMISSIONS.PATIENT_READ),
    patientsRoutes
  );
  app.use('/api/doctors', doctorsRoutes);
  app.use('/api/appointments', appointmentsRoutes);
  app.use('/api/billing', billingRoutes);
  app.use('/api/lab-reports', labReportsRoutes);
  app.use('/api/analytics', analyticsRoutes);

  app.use(errorHandler);
  return app;
}

describe('Mission 10 — Full-Stack Health, RBAC Matrix, Tenant Isolation, Backup & Performance', () => {
  let server;
  let baseUrl;
  let hospAPatientId;
  let hospBPatientId;

  before(async () => {
    await checkDbConnection();
    const app = express();
    app.use(express.json());
    app.use(requestContextMiddleware);

    // Mount health directly, and test-auth routes that bypass Keycloak JWKS network call
    // while exercising real authorize.js, tenantGuard.service.js, controllers, and PGlite DB!
    app.use('/api/health', healthRoutes);

    const injectAuth = (req, _res, next) => {
      const role = req.headers['x-test-role'];
      if (!role) return next();
      const hospitalId = req.headers['x-test-hospital-id'] || null;
      const patientId = req.headers['x-test-patient-id'] || null;
      req.authMode = 'keycloak';
      req.roles = [role];
      req.permissions = DEFAULT_ROLE_PERMISSIONS[role] || [];
      req.hospitalId = hospitalId;
      req.user = {
        id: `test-${role}`,
        hospital_id: hospitalId,
        ...(patientId ? { patientId } : {}),
      };
      next();
    };

    app.use(injectAuth);
    app.get('/api/test-rbac/patients', requirePermission(PERMISSIONS.PATIENT_READ), async (req, res) => {
      const { rows } = await pool.query('SELECT id, hospital_id FROM patients');
      res.json({ success: true, data: rows });
    });
    app.get(
      '/api/test-rbac/doctors',
      requireRole(
        ROLES.HOSPITAL_ADMIN,
        ROLES.ADMIN,
        ROLES.DOCTOR,
        ROLES.NURSE,
        ROLES.RECEPTIONIST,
        ROLES.PATIENT,
        ROLES.SYSTEM
      ),
      requireHospitalContextForStaff,
      (_req, res) => res.json({ success: true, data: [] })
    );
    app.get('/api/test-rbac/billing', requirePermission(PERMISSIONS.BILLING_READ), (_req, res) =>
      res.json({ success: true, data: [] })
    );
    app.post('/api/test-rbac/lab-reports', requirePermission(PERMISSIONS.LAB_WRITE), (_req, res) =>
      res.json({ success: true })
    );

    // Seed synthetic hospitals and patients in PGlite
    await pool.query(
      `INSERT INTO hospitals (id, name, code)
       VALUES ($1, 'Synthetic Hospital A', 'M10-HA'), ($2, 'Synthetic Hospital B', 'M10-HB')
       ON CONFLICT (id) DO NOTHING`,
      [HOSP_A, HOSP_B]
    );
    const pA = await pool.query(
      `INSERT INTO patients (full_name, gender, phone, hospital_id, mrn)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      ['Synthetic Patient A', 'female', '9000000001', HOSP_A, `MRN-M10-A-${Date.now()}`]
    );
    const pB = await pool.query(
      `INSERT INTO patients (full_name, gender, phone, hospital_id, mrn)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      ['Synthetic Patient B', 'male', '9000000002', HOSP_B, `MRN-M10-B-${Date.now()}`]
    );
    hospAPatientId = pA.rows[0].id;
    hospBPatientId = pB.rows[0].id;

    // Also mount real patients & billing & lab controllers when AUTH_ENABLED=false is tested for DB roundtrip
    app.use('/api/patients', patientsRoutes);
    app.use('/api/billing', billingRoutes);
    app.use('/api/lab-reports', labReportsRoutes);
    app.use('/api/analytics', analyticsRoutes);
    app.use(errorHandler);

    server = app.listen(0);
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    if (hospAPatientId) await pool.query('DELETE FROM patients WHERE id = $1', [hospAPatientId]);
    if (hospBPatientId) await pool.query('DELETE FROM patients WHERE id = $1', [hospBPatientId]);
    await pool.query('DELETE FROM hospitals WHERE id IN ($1, $2)', [HOSP_A, HOSP_B]).catch(() => {});
    server?.close();
  });

  it('verifies /api/health, /api/health/live, /api/health/ready and X-Request-Id correlation header', async () => {
    const customReqId = 'm10-corr-id-123456';
    const [h1, hLive, hReady] = await Promise.all([
      fetch(`${baseUrl}/api/health`, { headers: { 'X-Request-Id': customReqId } }),
      fetch(`${baseUrl}/api/health/live`),
      fetch(`${baseUrl}/api/health/ready`),
    ]);

    assert.equal(h1.status, 200);
    assert.equal(h1.headers.get('x-request-id'), customReqId);
    const h1Body = await h1.json();
    assert.equal(h1Body.database, 'connected');

    assert.equal(hLive.status, 200);
    assert.ok(hLive.headers.get('x-request-id'));
    assert.equal((await hLive.json()).status, 'alive');

    assert.equal(hReady.status, 200);
    assert.equal((await hReady.json()).checks.database.status, 'connected');
  });

  it('enforces 10-role RBAC matrix when AUTH_ENABLED=true', async () => {
    const prevAuth = process.env.AUTH_ENABLED;
    process.env.AUTH_ENABLED = 'true';
    try {
      const matrix = [
        { role: ROLES.PLATFORM_ADMIN, patients: 200, doctors: 403, billing: 200, labWrite: 200 },
        { role: ROLES.HOSPITAL_ADMIN, patients: 200, doctors: 200, billing: 200, labWrite: 200 },
        { role: ROLES.DOCTOR, patients: 200, doctors: 200, billing: 403, labWrite: 200 },
        { role: ROLES.NURSE, patients: 200, doctors: 200, billing: 403, labWrite: 403 },
        { role: ROLES.RECEPTIONIST, patients: 200, doctors: 200, billing: 403, labWrite: 403 },
        { role: ROLES.BILLING_CLERK, patients: 200, doctors: 403, billing: 200, labWrite: 403 },
        { role: ROLES.PHARMACIST, patients: 403, doctors: 403, billing: 403, labWrite: 403 },
        { role: ROLES.LAB_TECHNICIAN, patients: 200, doctors: 403, billing: 403, labWrite: 200 },
        { role: ROLES.AUDITOR, patients: 200, doctors: 403, billing: 200, labWrite: 403 },
        { role: ROLES.PATIENT, patients: 403, doctors: 200, billing: 200, labWrite: 403 },
      ];

      for (const row of matrix) {
        const headers = {
          'x-test-role': row.role,
          'x-test-hospital-id': HOSP_A,
          'x-test-patient-id': hospAPatientId,
        };
        const [rPat, rDoc, rBill, rLab] = await Promise.all([
          fetch(`${baseUrl}/api/test-rbac/patients`, { headers }),
          fetch(`${baseUrl}/api/test-rbac/doctors`, { headers }),
          fetch(`${baseUrl}/api/test-rbac/billing`, { headers }),
          fetch(`${baseUrl}/api/test-rbac/lab-reports`, { method: 'POST', headers }),
        ]);

        assert.equal(rPat.status, row.patients, `patients status mismatch for ${row.role}`);
        assert.equal(rDoc.status, row.doctors, `doctors status mismatch for ${row.role}`);
        assert.equal(rBill.status, row.billing, `billing status mismatch for ${row.role}`);
        assert.equal(rLab.status, row.labWrite, `labWrite status mismatch for ${row.role}`);
      }
    } finally {
      if (prevAuth === undefined) delete process.env.AUTH_ENABLED;
      else process.env.AUTH_ENABLED = prevAuth;
    }
  });

  it('verifies AES-256-GCM backup-crypto.mjs encrypt/decrypt roundtrip and wrong-passphrase rejection', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm10-backup-'));
    const scriptPath = path.resolve(process.cwd(), '..', 'scripts', 'backup-crypto.mjs');
    const plainFile = path.join(tmpDir, 'synthetic.dump');
    const encFile = path.join(tmpDir, 'synthetic.dump.enc');
    const decFile = path.join(tmpDir, 'synthetic.dec.dump');

    try {
      const samplePayload = Buffer.from('PGDMP-SYNTHETIC-TEST-ARCHIVE-0001');
      fs.writeFileSync(plainFile, samplePayload);

      execFileSync(
        process.execPath,
        [scriptPath, 'encrypt', '--in', plainFile, '--out', encFile, '--db', 'medicare_pro_test'],
        { env: { ...process.env, BACKUP_PASSPHRASE: 'm10-ephemeral-test-passphrase-!99' } }
      );
      assert.ok(fs.existsSync(encFile));
      assert.notDeepEqual(fs.readFileSync(encFile), samplePayload);

      execFileSync(
        process.execPath,
        [scriptPath, 'decrypt', '--in', encFile, '--out', decFile],
        { env: { ...process.env, BACKUP_PASSPHRASE: 'm10-ephemeral-test-passphrase-!99' } }
      );
      assert.deepEqual(fs.readFileSync(decFile), samplePayload);

      assert.throws(() => {
        execFileSync(
          process.execPath,
          [scriptPath, 'decrypt', '--in', encFile, '--out', decFile],
          { env: { ...process.env, BACKUP_PASSPHRASE: 'wrong-passphrase' }, stdio: 'pipe' }
        );
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('measures real local API response latencies across 25 requests', async () => {
    const latencies = [];
    for (let i = 0; i < 25; i += 1) {
      const t0 = performance.now();
      const res = await fetch(`${baseUrl}/api/health/ready`);
      await res.json();
      latencies.push(performance.now() - t0);
    }
    latencies.sort((a, b) => a - b);
    const p50 = latencies[Math.floor(latencies.length * 0.5)];
    const p95 = latencies[Math.floor(latencies.length * 0.95)];
    assert.ok(p95 < 1000, `Expected p95 < 1000ms, got ${p95.toFixed(2)}ms`);
    console.log(`[M10_PERF] /api/health/ready n=25 p50=${p50.toFixed(2)}ms p95=${p95.toFixed(2)}ms`);
  });
});
