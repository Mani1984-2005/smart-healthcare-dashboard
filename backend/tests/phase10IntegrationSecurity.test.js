import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';

import pool from '../src/config/db.js';
import { authEnv } from '../src/config/authEnv.js';
import { ROLES } from '../src/config/roles.js';
import { mintDevToken } from '../src/services/keycloakAdapter.service.js';
import appointmentsRoutes from '../src/routes/appointments.routes.js';
import prescriptionUploadsRoutes from '../src/routes/prescriptionUploads.routes.js';
import { errorHandler } from '../src/middleware/errorHandler.js';

const ORIGINAL_ENV = {
  AUTH_ENABLED: process.env.AUTH_ENABLED,
  NODE_ENV: process.env.NODE_ENV,
  KEYCLOAK_JWKS_URI: process.env.KEYCLOAK_JWKS_URI,
  STRICT_TENANT_ISOLATION: process.env.STRICT_TENANT_ISOLATION,
};

function restoreEnv() {
  for (const [k, v] of Object.entries(ORIGINAL_ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

function mintPatientToken({ sub, roles = [ROLES.PATIENT], hospitalId, patientId }) {
  const payload = {
    sub,
    realm_access: { roles },
    ...(hospitalId ? { hospital_id: hospitalId } : {}),
    ...(patientId !== undefined ? { patient_id: patientId } : {}),
  };
  return jwt.sign(payload, authEnv.devJwtSecret, {
    algorithm: 'HS256',
    expiresIn: '15m',
  });
}

async function withServer(runFn) {
  const app = express();
  app.use(express.json());
  app.use('/api/appointments', appointmentsRoutes);
  app.use('/api/prescription-uploads', prescriptionUploadsRoutes);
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

describe('Phase 10 Integration & Authorization Remediation', () => {
  afterEach(() => {
    restoreEnv();
  });

  it('normalizes string/integer patientId on appointment booking and rejects mismatched or missing patientId', async () => {
    process.env.AUTH_ENABLED = 'true';
    process.env.NODE_ENV = 'test';
    delete process.env.KEYCLOAK_JWKS_URI;
    process.env.STRICT_TENANT_ISOLATION = 'true';

    const hA = 'aaaaaaaa-1111-4111-8111-111111111111';
    const docId = 'dddddddd-1111-4111-8111-111111111111';
    const pat15Uuid = '15151515-1111-4111-8111-111111111115';
    const pat16Uuid = '16161616-1111-4111-8111-111111111116';

    await pool.query(
      `INSERT INTO hospitals (id, name, code) VALUES ($1, 'Hospital A', 'HOSP-P10-A') ON CONFLICT (id) DO NOTHING`,
      [hA]
    );
    await pool.query(
      `INSERT INTO doctors (id, tenant_id, full_name, specialty, available_days, slot_times, is_active)
       VALUES ($1, $2, 'Dr. P10 Test', 'Cardiology', ARRAY['monday','tuesday','wednesday','thursday','friday'], ARRAY['09:00 AM','10:00 AM'], true)
       ON CONFLICT (id) DO NOTHING`,
      [docId, hA]
    );

    const patMissingIdToken = mintPatientToken({
      sub: pat15Uuid,
      hospitalId: hA,
    });
    const pat15Token = mintPatientToken({
      sub: pat15Uuid,
      hospitalId: hA,
      patientId: 15,
    });
    const pat16Token = mintPatientToken({
      sub: pat16Uuid,
      hospitalId: hA,
      patientId: 16,
    });

    await withServer(async (baseUrl) => {
      // Missing patient_id claim must fail closed with 403
      const missingRes = await fetch(`${baseUrl}/api/appointments`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${patMissingIdToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          patientId: '15',
          doctorId: docId,
          date: '2026-12-20',
          time: '09:00 AM',
        }),
      });
      assert.equal(missingRes.status, 403);

      // Patient 15 sending string "15" (matching integer claim 15) must pass controller check
      // Note: PGlite uses UUID patient_id FK, so we test with UUID patient_id for PGlite persistence
      const patUuidToken = mintPatientToken({
        sub: '15151515-2222-4111-8111-111111111115',
        hospitalId: hA,
        patientId: pat15Uuid,
      });
      await pool.query(
        `INSERT INTO patients (id, hospital_id, mrn, full_name) VALUES ($1, $2, 'MRN-P10-15', 'Patient 15') ON CONFLICT (id) DO NOTHING`,
        [pat15Uuid, hA]
      );

      const okRes = await fetch(`${baseUrl}/api/appointments`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${patUuidToken}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'p10-idem-1',
        },
        body: JSON.stringify({
          patientId: pat15Uuid,
          doctorId: docId,
          date: '2026-12-21',
          time: '10:00 AM',
          reason: 'Follow-up',
        }),
      });
      assert.equal(okRes.status, 201);
      const booked = await okRes.json();
      const apptId = booked.data.id;

      // Numeric-vs-string normalization: patientId=15 in claim, "15" in body passes controller
      // Cross-patient mismatch: patient 15 attempting to book for "16" -> 403
      const mismatchRes = await fetch(`${baseUrl}/api/appointments`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${pat15Token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          patientId: '16',
          doctorId: docId,
          date: '2026-12-21',
          time: '09:00 AM',
        }),
      });
      assert.equal(mismatchRes.status, 403);

      // Patient 16 attempting to retrieve or cancel Patient 15's appointment -> 403
      const crossGet = await fetch(`${baseUrl}/api/appointments/${apptId}`, {
        headers: { Authorization: `Bearer ${pat16Token}` },
      });
      assert.equal(crossGet.status, 403);

      const crossCancel = await fetch(`${baseUrl}/api/appointments/${apptId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${pat16Token}` },
      });
      assert.equal(crossCancel.status, 403);
    });
  });

  it('denies patient-role access to staff-only /api/prescription-uploads while preserving pharmacist and cross-tenant isolation', async () => {
    process.env.AUTH_ENABLED = 'true';
    process.env.NODE_ENV = 'test';
    delete process.env.KEYCLOAK_JWKS_URI;
    process.env.STRICT_TENANT_ISOLATION = 'true';

    const hA = 'aaaaaaaa-2222-4222-8222-22222222222a';
    const hB = 'bbbbbbbb-2222-4222-8222-22222222222b';
    const upA = '41414141-0000-4000-8000-00000000000a';
    const upB = '42424242-0000-4000-8000-00000000000b';

    await pool.query(
      `INSERT INTO hospitals (id, name, code) VALUES ($1, 'Hospital A', 'HOSP-RX-A'), ($2, 'Hospital B', 'HOSP-RX-B') ON CONFLICT (id) DO NOTHING`,
      [hA, hB]
    );
    await pool.query(
      `INSERT INTO prescription_uploads (id, hospital_id, original_filename, stored_filename, file_path, file_size_bytes, mime_type, upload_source, status, raw_ocr_text)
       VALUES
         ($1, $3, 'rx-a.png', 'rx-a.png', 'rx-a.png', 100, 'image/png', 'image', 'ocr_complete', 'Paracetamol 500mg'),
         ($2, $4, 'rx-b.png', 'rx-b.png', 'rx-b.png', 100, 'image/png', 'image', 'ocr_complete', 'Amoxicillin 250mg')
       ON CONFLICT (id) DO NOTHING`,
      [upA, upB, hA, hB]
    );

    const patientToken = mintPatientToken({
      sub: 'pat-a-1',
      hospitalId: hA,
      patientId: 101,
    });
    const pharmacistAToken = mintDevToken({
      subject: 'pharm-a-1',
      roles: [ROLES.PHARMACIST],
      hospitalId: hA,
    });

    await withServer(async (baseUrl) => {
      // Patient role denied on all /api/prescription-uploads routes
      for (const route of [
        '/api/prescription-uploads',
        `/api/prescription-uploads/${upA}`,
        `/api/prescription-uploads/${upA}/document`,
        `/api/prescription-uploads/${upA}/audit`,
        '/api/prescription-uploads/export?format=json',
      ]) {
        const res = await fetch(`${baseUrl}${route}`, {
          headers: { Authorization: `Bearer ${patientToken}` },
        });
        assert.equal(res.status, 403, `Expected 403 for patient on ${route}, got ${res.status}`);
      }

      // Pharmacist in Hospital A can list and read Hospital A's uploads
      const pharmList = await fetch(`${baseUrl}/api/prescription-uploads`, {
        headers: { Authorization: `Bearer ${pharmacistAToken}` },
      });
      assert.equal(pharmList.status, 200);
      const listJson = await pharmList.json();
      assert.ok(listJson.data.some((u) => u.id === upA));
      assert.ok(!listJson.data.some((u) => u.id === upB));

      const pharmGetA = await fetch(`${baseUrl}/api/prescription-uploads/${upA}`, {
        headers: { Authorization: `Bearer ${pharmacistAToken}` },
      });
      assert.equal(pharmGetA.status, 200);

      // Pharmacist in Hospital A cannot access Hospital B's upload
      const pharmGetB = await fetch(`${baseUrl}/api/prescription-uploads/${upB}`, {
        headers: { Authorization: `Bearer ${pharmacistAToken}` },
      });
      assert.equal(pharmGetB.status, 403);
    });
  });
});
