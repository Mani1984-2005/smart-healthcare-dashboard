import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import pool from '../src/config/db.js';
import { mintDevToken } from '../src/services/keycloakAdapter.service.js';
import { ROLES } from '../src/config/roles.js';
import searchRoutes from '../src/routes/search.routes.js';
import { errorHandler } from '../src/middleware/errorHandler.js';

const ORIGINAL_ENV = {
  AUTH_ENABLED: process.env.AUTH_ENABLED,
  NODE_ENV: process.env.NODE_ENV,
  KEYCLOAK_JWKS_URI: process.env.KEYCLOAK_JWKS_URI,
  STRICT_TENANT_ISOLATION: process.env.STRICT_TENANT_ISOLATION,
  SEARCH_STRATEGY: process.env.SEARCH_STRATEGY,
  SEARCH_USE_UNION: process.env.SEARCH_USE_UNION,
  SEARCH_COUNT_STRATEGY: process.env.SEARCH_COUNT_STRATEGY,
  SEARCH_USE_UNION_COUNT: process.env.SEARCH_USE_UNION_COUNT,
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
  app.use('/api/search', searchRoutes);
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

describe('Phase 1.3E Stage 7.2 — Search Tenant-Isolation Security', () => {
  afterEach(() => {
    restoreEnv();
  });

  it('enforces strict tenant and patient isolation across all /api/search branches, pagination, and count queries', async () => {
    process.env.AUTH_ENABLED = 'true';
    process.env.NODE_ENV = 'test';
    delete process.env.KEYCLOAK_JWKS_URI;
    process.env.STRICT_TENANT_ISOLATION = 'true';

    const hA = 'aaaa7200-1111-4111-8111-111111111111';
    const hB = 'bbbb7200-2222-4222-8222-222222222222';
    const patA = '10007200-0000-4000-8000-00000000000a';
    const patA2 = '10007200-0000-4000-8000-0000000000aa';
    const patB = '20007200-0000-4000-8000-00000000000b';
    const uA = '30007200-0000-4000-8000-00000000000a';
    const uB = '30007200-0000-4000-8000-00000000000b';

    await pool.query(
      `INSERT INTO hospitals (id, name, code) VALUES ($1, 'Search Hosp A', 'SHA72'), ($2, 'Search Hosp B', 'SHB72')
       ON CONFLICT (id) DO NOTHING`,
      [hA, hB]
    );
    await pool.query(
      `INSERT INTO users (id, email, full_name, role, hospital_id)
       VALUES ($1, 'doca72@ha.local', 'Doc A72', 'doctor', $3),
              ($2, 'docb72@hb.local', 'Doc B72', 'doctor', $4)
       ON CONFLICT (id) DO NOTHING`,
      [uA, uB, hA, hB]
    );
    await pool.query(
      `INSERT INTO patients (id, mrn, full_name, gender, phone, hospital_id)
       VALUES ($1, 'MRN-72-A1', 'Alice-72-HospA', 'female', '9700000001', $4),
              ($2, 'MRN-72-A2', 'Aaron-72-HospA', 'male', '9700000002', $4),
              ($3, 'MRN-72-B1', 'Bob-72-HospB', 'male', '9700000003', $5)
       ON CONFLICT (id) DO NOTHING`,
      [patA, patA2, patB, hA, hB]
    );

    const pA1 = (
      await pool.query(
        `INSERT INTO prescriptions (user_id, patient_id, original_filename, stored_filename, file_path, file_size_bytes, mime_type, status, hospital_id)
         VALUES ($1, $2, 'rx_72_hospA_1.png', 's72a1.png', 'p/s72a1.png', 100, 'image/png', 'ocr_complete', $3) RETURNING id`,
        [uA, patA, hA]
      )
    ).rows[0].id;
    const pA2 = (
      await pool.query(
        `INSERT INTO prescriptions (user_id, patient_id, original_filename, stored_filename, file_path, file_size_bytes, mime_type, status, hospital_id)
         VALUES ($1, $2, 'rx_72_hospA_2.png', 's72a2.png', 'p/s72a2.png', 100, 'image/png', 'ocr_complete', $3) RETURNING id`,
        [uA, patA2, hA]
      )
    ).rows[0].id;
    const pB1 = (
      await pool.query(
        `INSERT INTO prescriptions (user_id, patient_id, original_filename, stored_filename, file_path, file_size_bytes, mime_type, status, hospital_id)
         VALUES ($1, $2, 'rx_72_hospB_1.png', 's72b1.png', 'p/s72b1.png', 100, 'image/png', 'ocr_complete', $3) RETURNING id`,
        [uB, patB, hB]
      )
    ).rows[0].id;
    const pNull = (
      await pool.query(
        `INSERT INTO prescriptions (user_id, patient_id, original_filename, stored_filename, file_path, file_size_bytes, mime_type, status, hospital_id)
         VALUES ($1, NULL, 'rx_72_legacy_null.png', 's72n.png', 'p/s72n.png', 100, 'image/png', 'ocr_complete', NULL) RETURNING id`,
        [uA]
      )
    ).rows[0].id;

    const aA1 = (
      await pool.query(
        `INSERT INTO ai_analyses (prescription_id, patient_name, doctor_name, diagnosis, risk_level, overall_confidence, medicines_count, created_at)
         VALUES ($1, 'Alice-72-HospA', 'Dr-72-HospA', 'Asthma-72-HospA', 'low', 95, 1, now() - interval '3 seconds') RETURNING id`,
        [pA1]
      )
    ).rows[0].id;
    const aA2 = (
      await pool.query(
        `INSERT INTO ai_analyses (prescription_id, patient_name, doctor_name, diagnosis, risk_level, overall_confidence, medicines_count, created_at)
         VALUES ($1, 'Aaron-72-HospA', 'Dr-72-HospA', 'Migraine-72-HospA', 'medium', 92, 1, now() - interval '2 seconds') RETURNING id`,
        [pA2]
      )
    ).rows[0].id;
    const aB1 = (
      await pool.query(
        `INSERT INTO ai_analyses (prescription_id, patient_name, doctor_name, diagnosis, risk_level, overall_confidence, medicines_count, created_at)
         VALUES ($1, 'Bob-72-HospB', 'Dr-72-HospB', 'Pericarditis-72-HospB', 'high', 96, 1, now() - interval '1 second') RETURNING id`,
        [pB1]
      )
    ).rows[0].id;
    await pool.query(
      `INSERT INTO ai_analyses (prescription_id, patient_name, doctor_name, diagnosis, risk_level, overall_confidence, medicines_count, created_at)
       VALUES ($1, 'LegacyNull-72', 'Dr-Legacy', 'LegacyDiag-72', 'low', 90, 0, now())`,
      [pNull]
    );

    await pool.query(
      `INSERT INTO extracted_medicines (analysis_id, raw_text, medicine_key, generic_name, matched_as)
       VALUES ($1, 'Metformin', 'metformin', 'Metformin-72-HospA', 'Glucophage-72-HospA'),
              ($2, 'Sumatriptan', 'sumatriptan', 'Sumatriptan-72-HospA', 'Imitrex-72-HospA'),
              ($3, 'Zolpidem', 'zolpidem', 'Zolpidem-72-HospB', 'Ambien-72-HospB')`,
      [aA1, aA2, aB1]
    );

    const tokA = mintDevToken({ subject: 'doca-72', email: 'doca72@ha.local', roles: [ROLES.DOCTOR], hospitalId: hA });
    const tokB = mintDevToken({ subject: 'docb-72', email: 'docb72@hb.local', roles: [ROLES.DOCTOR], hospitalId: hB });
    const tokNullTenant = mintDevToken({ subject: 'docnt-72', email: 'docnt72@local', roles: [ROLES.DOCTOR] });
    const tokInvalidTenant = mintDevToken({ subject: 'docbad-72', email: 'docbad72@local', roles: [ROLES.DOCTOR], hospitalId: 'not-a-uuid' });
    const tokBilling = mintDevToken({ subject: 'bill-72', email: 'bill72@ha.local', roles: [ROLES.BILLING_CLERK], hospitalId: hA });
    const tokAdmin = mintDevToken({ subject: 'admin-72', email: 'admin72@plat.local', roles: [ROLES.PLATFORM_ADMIN] });

    await withServer(async (baseUrl) => {
      const call = async (qs, token, extraHeaders = {}) => {
        const headers = { ...extraHeaders };
        if (token) headers.Authorization = `Bearer ${token}`;
        const res = await fetch(`${baseUrl}/api/search${qs}`, { headers });
        const body = await res.json();
        return { status: res.status, body };
      };

      // Positive same-tenant checks
      const ownA = await call('?patientName=Alice-72-HospA', tokA);
      assert.equal(ownA.status, 200);
      assert.equal(ownA.body.pagination.total, 1);
      assert.deepEqual(ownA.body.data.map((d) => d.patientName), ['Alice-72-HospA']);

      const ownB = await call('?patientName=Bob-72-HospB', tokB);
      assert.equal(ownB.status, 200);
      assert.equal(ownB.body.pagination.total, 1);
      assert.deepEqual(ownB.body.data.map((d) => d.patientName), ['Bob-72-HospB']);

      // Cross-tenant negative checks (all must return 0 results & total = 0)
      for (const qs of [
        '?patientName=Bob-72-HospB',
        '?doctorName=Dr-72-HospB',
        '?diagnosis=Pericarditis-72-HospB',
        '?medicineName=Zolpidem-72-HospB',
        '?medicineName=Ambien-72-HospB',
        '?q=Bob-72-HospB',
        '?q=Zolpidem-72-HospB',
        '?q=Pericarditis-72-HospB&riskLevel=high',
        '?patientName=LegacyNull-72',
      ]) {
        const r = await call(qs, tokA);
        assert.equal(r.status, 200, `Expected 200 for ${qs}`);
        assert.equal(r.body.data.length, 0, `Cross-tenant leak on ${qs}`);
        assert.equal(r.body.pagination.total, 0, `Cross-tenant count leak on ${qs}`);
      }

      // Empty search returns only Hospital A's 2 records, paginated cleanly
      const emptyA = await call('?page=1&limit=1', tokA);
      assert.equal(emptyA.status, 200);
      assert.equal(emptyA.body.pagination.total, 2);
      assert.equal(emptyA.body.pagination.totalPages, 2);
      assert.equal(emptyA.body.data[0].patientName, 'Aaron-72-HospA');

      const emptyA2 = await call('?page=2&limit=1', tokA);
      assert.equal(emptyA2.status, 200);
      assert.equal(emptyA2.body.data[0].patientName, 'Alice-72-HospA');

      // Fail-closed authorization checks (401 / 403)
      assert.equal((await call('?q=Bob-72-HospB', null)).status, 401);
      assert.equal((await call('?q=Bob-72-HospB', tokNullTenant)).status, 403);
      assert.equal((await call('', tokNullTenant)).status, 403);
      assert.equal((await call('?q=Bob-72-HospB', tokInvalidTenant)).status, 403);
      assert.equal((await call(`?q=Bob-72-HospB&hospitalId=${hB}`, tokA)).status, 403);
      assert.equal((await call('?q=Bob-72-HospB', tokA, { 'X-Hospital-Id': hB })).status, 403);
      assert.equal((await call('?q=Alice-72-HospA', tokBilling)).status, 403);

      // Platform admin retains cross-tenant search capability
      const adminRes = await call('?q=Bob-72-HospB', tokAdmin);
      assert.equal(adminRes.status, 200);
      assert.equal(adminRes.body.pagination.total, 1);
      assert.equal(adminRes.body.data[0].patientName, 'Bob-72-HospB');

      // Stage 9.2 / 9.5: Strategy D + UNION count (default) vs Strategy A + legacy count rollback equivalence
      for (const qs of ['?q=72-HospA&page=1&limit=1', '?q=72-HospA&page=2&limit=1', '?q=Metformin-72-HospA', '?q=NoMatch92']) {
        delete process.env.SEARCH_STRATEGY;
        delete process.env.SEARCH_COUNT_STRATEGY;
        const stratD = await call(qs, tokA);
        process.env.SEARCH_STRATEGY = 'legacy';
        process.env.SEARCH_COUNT_STRATEGY = 'legacy';
        const stratA = await call(qs, tokA);
        delete process.env.SEARCH_STRATEGY;
        delete process.env.SEARCH_COUNT_STRATEGY;
        assert.equal(stratD.status, 200);
        assert.deepEqual(stratD.body.data, stratA.body.data, `Strategy D vs A data mismatch on ${qs}`);
        assert.deepEqual(stratD.body.pagination, stratA.body.pagination, `Strategy D vs A pagination mismatch on ${qs}`);
      }
    });
  });
});
