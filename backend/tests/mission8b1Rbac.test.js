import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import doctorsRoutes from '../src/routes/doctors.routes.js';
import appointmentsRoutes from '../src/routes/appointments.routes.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { requireRole } from '../src/middleware/authorize.js';
import { requireHospitalContextForStaff } from '../src/services/tenantGuard.service.js';
import { isStaffActor } from '../src/services/appointments.service.js';
import { ROLES } from '../src/config/roles.js';

function withAuthEnabled(value, fn) {
  const prev = process.env.AUTH_ENABLED;
  if (value === undefined) delete process.env.AUTH_ENABLED;
  else process.env.AUTH_ENABLED = value;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prev === undefined) delete process.env.AUTH_ENABLED;
      else process.env.AUTH_ENABLED = prev;
    });
}

function buildProtectedTestRouter({ roles, hospitalId = null, patientId = null, authMode = 'keycloak' }) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.roles = roles;
    req.hospitalId = hospitalId;
    req.authMode = authMode;
    req.user = {
      id: 'user-test-1',
      hospital_id: hospitalId,
      ...(patientId ? { patientId } : {}),
    };
    next();
  });

  const doctorGate = [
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
  ];

  app.get('/api/doctors', ...doctorGate, (_req, res) => res.json({ success: true, data: [] }));
  app.get('/api/appointments', ...doctorGate, (_req, res) => res.json({ success: true, data: [] }));
  app.use(errorHandler);
  return app;
}

async function requestJson(app, path) {
  const server = app.listen(0);
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}${path}`);
    const body = await res.json();
    return { status: res.status, body };
  } finally {
    server.close();
  }
}

describe('Mission 8B.1 — RBAC Compatibility on Doctors & Appointments', () => {
  it('isStaffActor recognizes hospital_admin and clinical staff but excludes patient and platform_admin', () => {
    assert.equal(isStaffActor({ roles: [ROLES.HOSPITAL_ADMIN] }), true);
    assert.equal(isStaffActor({ roles: [ROLES.ADMIN] }), true);
    assert.equal(isStaffActor({ roles: [ROLES.DOCTOR] }), true);
    assert.equal(isStaffActor({ roles: [ROLES.NURSE] }), true);
    assert.equal(isStaffActor({ roles: [ROLES.RECEPTIONIST] }), true);
    assert.equal(isStaffActor({ roles: [ROLES.SYSTEM] }), true);
    assert.equal(isStaffActor({ roles: [ROLES.PATIENT] }), false);
    assert.equal(isStaffActor({ roles: [ROLES.PLATFORM_ADMIN] }), false);
  });

  it('allows hospital_admin with verified hospitalId on doctors and appointments when AUTH_ENABLED=true', async () => {
    await withAuthEnabled('true', async () => {
      const app = buildProtectedTestRouter({
        roles: [ROLES.HOSPITAL_ADMIN],
        hospitalId: '11111111-1111-4111-8111-111111111111',
      });
      const docsRes = await requestJson(app, '/api/doctors');
      const aptRes = await requestJson(app, '/api/appointments');
      assert.equal(docsRes.status, 200);
      assert.equal(aptRes.status, 200);
    });
  });

  it('denies hospital_admin without verified hospitalId (403 CROSS_TENANT_ACCESS)', async () => {
    await withAuthEnabled('true', async () => {
      const app = buildProtectedTestRouter({
        roles: [ROLES.HOSPITAL_ADMIN],
        hospitalId: null,
      });
      const docsRes = await requestJson(app, '/api/doctors');
      const aptRes = await requestJson(app, '/api/appointments');
      assert.equal(docsRes.status, 403);
      assert.equal(aptRes.status, 403);
      assert.equal(docsRes.body.error.code, 'CROSS_TENANT_ACCESS');
    });
  });

  it('denies platform_admin and non-clinical roles (billing_clerk, pharmacist, auditor) with 403', async () => {
    await withAuthEnabled('true', async () => {
      for (const role of [
        ROLES.PLATFORM_ADMIN,
        ROLES.BILLING_CLERK,
        ROLES.PHARMACIST,
        ROLES.LAB_TECHNICIAN,
        ROLES.AUDITOR,
      ]) {
        const app = buildProtectedTestRouter({
          roles: [role],
          hospitalId: '11111111-1111-4111-8111-111111111111',
        });
        const docsRes = await requestJson(app, '/api/doctors');
        const aptRes = await requestJson(app, '/api/appointments');
        assert.equal(docsRes.status, 403, `Expected 403 on /api/doctors for ${role}`);
        assert.equal(aptRes.status, 403, `Expected 403 on /api/appointments for ${role}`);
      }
    });
  });

  it('allows clinical roles (doctor, nurse, receptionist, admin) and patient when AUTH_ENABLED=true', async () => {
    await withAuthEnabled('true', async () => {
      for (const role of [ROLES.DOCTOR, ROLES.NURSE, ROLES.RECEPTIONIST, ROLES.ADMIN]) {
        const app = buildProtectedTestRouter({
          roles: [role],
          hospitalId: '11111111-1111-4111-8111-111111111111',
        });
        const docsRes = await requestJson(app, '/api/doctors');
        const aptRes = await requestJson(app, '/api/appointments');
        assert.equal(docsRes.status, 200, `Expected 200 on /api/doctors for ${role}`);
        assert.equal(aptRes.status, 200, `Expected 200 on /api/appointments for ${role}`);
      }

      const patientApp = buildProtectedTestRouter({
        roles: [ROLES.PATIENT],
        patientId: '22222222-2222-4222-8222-222222222222',
      });
      const pDocs = await requestJson(patientApp, '/api/doctors');
      const pApt = await requestJson(patientApp, '/api/appointments');
      assert.equal(pDocs.status, 200);
      assert.equal(pApt.status, 200);
    });
  });

  it('preserves dev/test compatibility when AUTH_ENABLED=false on actual routers', async () => {
    await withAuthEnabled('false', async () => {
      const app = express();
      app.use(express.json());
      app.use('/api/doctors', doctorsRoutes);
      app.use('/api/appointments', appointmentsRoutes);
      app.use(errorHandler);

      const docsRes = await requestJson(app, '/api/doctors/specialties');
      assert.notEqual(docsRes.status, 401);
      assert.notEqual(docsRes.status, 403);
    });
  });
});
