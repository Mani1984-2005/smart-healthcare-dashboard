import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import pool from '../src/config/db.js';
import { mintDevToken } from '../src/services/keycloakAdapter.service.js';
import { ROLES } from '../src/config/roles.js';
import patientsRoutes from '../src/routes/patients.routes.js';
import prescriptionsRoutes from '../src/routes/prescriptions.routes.js';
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

async function withServer(runFn) {
  const app = express();
  app.use(express.json());
  app.use('/api/patients', patientsRoutes);
  app.use('/api/prescriptions', prescriptionsRoutes);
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

describe('Phase 3.2.5 Multi-Tenant Isolation Closure', () => {
  afterEach(() => {
    restoreEnv();
  });

  it('enforces hospital isolation across prescription list/export, upload list/export, patient sub-routes, and legacy NULL records', async () => {
    process.env.AUTH_ENABLED = 'true';
    process.env.NODE_ENV = 'test';
    delete process.env.KEYCLOAK_JWKS_URI;
    process.env.STRICT_TENANT_ISOLATION = 'true';

    const hA = 'aaaaaaaa-1111-4111-8111-111111111111';
    const hB = 'bbbbbbbb-2222-4222-8222-222222222222';
    const patA = '10000000-0000-4000-8000-00000000000a';
    const patB = '20000000-0000-4000-8000-00000000000b';
    const patLegacy = '30000000-0000-4000-8000-00000000000c';
    const rxA = '40000000-0000-4000-8000-00000000000a';
    const rxB = '50000000-0000-4000-8000-00000000000b';
    const rxLegacy = '60000000-0000-4000-8000-00000000000c';
    const upA = '70000000-0000-4000-8000-00000000000a';
    const upB = '80000000-0000-4000-8000-00000000000b';
    const upLegacy = '90000000-0000-4000-8000-00000000000c';

    await pool.query(
      `INSERT INTO hospitals (id, code, name) VALUES ($1, 'ISO-A', 'Iso A'), ($2, 'ISO-B', 'Iso B') ON CONFLICT DO NOTHING`,
      [hA, hB]
    );

    await pool.query(
      `INSERT INTO patients (id, mrn, full_name, gender, hospital_id) VALUES
         ($1, 'MRN-ISO-A', 'Patient A', 'female', $4),
         ($2, 'MRN-ISO-B', 'Patient B', 'male', $5),
         ($3, 'MRN-ISO-L', 'Patient Legacy', 'other', NULL)
       ON CONFLICT DO NOTHING`,
      [patA, patB, patLegacy, hA, hB]
    );

    await pool.query(
      `INSERT INTO prescriptions (id, original_filename, stored_filename, file_path, file_size_bytes, mime_type, upload_source, status, hospital_id) VALUES
         ($1, 'rxA.png', 'rxA.png', '/tmp/rxA.png', 100, 'image/png', 'image', 'uploaded', $4),
         ($2, 'rxB.png', 'rxB.png', '/tmp/rxB.png', 100, 'image/png', 'image', 'uploaded', $5),
         ($3, 'rxL.png', 'rxL.png', '/tmp/rxL.png', 100, 'image/png', 'image', 'uploaded', NULL)
       ON CONFLICT DO NOTHING`,
      [rxA, rxB, rxLegacy, hA, hB]
    );

    await pool.query(
      `INSERT INTO prescription_uploads (id, original_filename, stored_filename, file_path, file_size_bytes, mime_type, upload_source, status, hospital_id) VALUES
         ($1, 'upA.png', 'upA.png', '/tmp/upA.png', 100, 'image/png', 'image', 'uploaded', $4),
         ($2, 'upB.png', 'upB.png', '/tmp/upB.png', 100, 'image/png', 'image', 'uploaded', $5),
         ($3, 'upL.png', 'upL.png', '/tmp/upL.png', 100, 'image/png', 'image', 'uploaded', NULL)
       ON CONFLICT DO NOTHING`,
      [upA, upB, upLegacy, hA, hB]
    );

    const docA = mintDevToken({ subject: 'iso-doc-a', roles: [ROLES.DOCTOR, ROLES.BILLING_CLERK], hospitalId: hA });
    const docNoTenant = mintDevToken({ subject: 'iso-doc-none', roles: [ROLES.DOCTOR, ROLES.BILLING_CLERK] });

    await withServer(async (baseUrl) => {
      // 1 & 3. Prescription list isolation (Hospital A sees only rxA; excludes rxB and legacy rxL)
      const rxList = await fetch(`${baseUrl}/api/prescriptions`, { headers: { Authorization: `Bearer ${docA}` } });
      assert.equal(rxList.status, 200);
      const rxIds = (await rxList.json()).data.map((r) => r.id);
      assert.ok(rxIds.includes(rxA));
      assert.ok(!rxIds.includes(rxB));
      assert.ok(!rxIds.includes(rxLegacy));

      // 4. Prescription export isolation
      const rxExp = await fetch(`${baseUrl}/api/prescriptions/export?format=json`, { headers: { Authorization: `Bearer ${docA}` } });
      assert.equal(rxExp.status, 200);
      const rxExpIds = (await rxExp.json()).records.map((r) => r.id);
      assert.ok(rxExpIds.includes(rxA));
      assert.ok(!rxExpIds.includes(rxB));
      assert.ok(!rxExpIds.includes(rxLegacy));

      // 5. Prescription upload list isolation
      const upList = await fetch(`${baseUrl}/api/prescription-uploads`, { headers: { Authorization: `Bearer ${docA}` } });
      assert.equal(upList.status, 200);
      const upIds = (await upList.json()).data.map((r) => r.id);
      assert.ok(upIds.includes(upA));
      assert.ok(!upIds.includes(upB));
      assert.ok(!upIds.includes(upLegacy));

      // 6. Prescription upload export isolation
      const upExp = await fetch(`${baseUrl}/api/prescription-uploads/export?format=json`, { headers: { Authorization: `Bearer ${docA}` } });
      assert.equal(upExp.status, 200);
      const upExpIds = (await upExp.json()).records.map((r) => r.id);
      assert.ok(upExpIds.includes(upA));
      assert.ok(!upExpIds.includes(upB));
      assert.ok(!upExpIds.includes(upLegacy));

      // 7, 8, 9, 12. Patient-scoped sub-routes: Hospital A allowed on patA, denied (403) on patB and legacy patLegacy
      for (const sub of ['lab-reports', 'invoices', 'timeline']) {
        const okRes = await fetch(`${baseUrl}/api/patients/${patA}/${sub}`, {
          headers: { Authorization: `Bearer ${docA}` },
        });
        assert.equal(okRes.status, 200, `Hospital A must access own patient ${sub}`);

        const crossRes = await fetch(`${baseUrl}/api/patients/${patB}/${sub}`, {
          headers: { Authorization: `Bearer ${docA}` },
        });
        assert.equal(crossRes.status, 403, `Hospital A must be denied Hospital B patient ${sub}`);

        const legacyStrictRes = await fetch(`${baseUrl}/api/patients/${patLegacy}/${sub}`, {
          headers: { Authorization: `Bearer ${docA}` },
        });
        assert.equal(legacyStrictRes.status, 403, `Strict mode must deny legacy NULL patient ${sub}`);
      }

      // 11. Missing tenant context rejected under STRICT_TENANT_ISOLATION=true
      assert.equal((await fetch(`${baseUrl}/api/prescriptions`, { headers: { Authorization: `Bearer ${docNoTenant}` } })).status, 403);
      assert.equal((await fetch(`${baseUrl}/api/prescriptions/export?format=json`, { headers: { Authorization: `Bearer ${docNoTenant}` } })).status, 403);
      assert.equal((await fetch(`${baseUrl}/api/prescription-uploads`, { headers: { Authorization: `Bearer ${docNoTenant}` } })).status, 403);
      assert.equal((await fetch(`${baseUrl}/api/prescription-uploads/export?format=json`, { headers: { Authorization: `Bearer ${docNoTenant}` } })).status, 403);

      // 10. Permissive legacy NULL behavior when STRICT_TENANT_ISOLATION=false
      process.env.STRICT_TENANT_ISOLATION = 'false';
      const legacyPermissive = await fetch(`${baseUrl}/api/patients/${patLegacy}/timeline`, {
        headers: { Authorization: `Bearer ${docA}` },
      });
      assert.equal(legacyPermissive.status, 200);
      const rxListPermissive = await fetch(`${baseUrl}/api/prescriptions`, { headers: { Authorization: `Bearer ${docA}` } });
      const rxIdsPermissive = (await rxListPermissive.json()).data.map((r) => r.id);
      assert.ok(rxIdsPermissive.includes(rxLegacy));
      assert.ok(!rxIdsPermissive.includes(rxB), 'Hospital B records must remain excluded even when strict mode is false');
    });
  });
});
