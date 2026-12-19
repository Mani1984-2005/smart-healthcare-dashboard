// Security Remediation Task 2 — Tenant Isolation & Authorization
//
// Evidence suite for the V-1 (missing-hospital fail-open), P-1 (privileged
// first-login role seeding) and V-9 (permission-resolution fail-open)
// remediations. Every isolation case below runs with
// STRICT_TENANT_ISOLATION=false on purpose: the pre-Task-2 code returned
// cross-hospital rows and no-op'd ownership checks in exactly this mode.
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import pool from '../src/config/db.js';
import { mintDevToken } from '../src/services/keycloakAdapter.service.js';
import { ROLES } from '../src/config/roles.js';
import patientsRoutes from '../src/routes/patients.routes.js';
import prescriptionsRoutes from '../src/routes/prescriptions.routes.js';
import appointmentsRoutes from '../src/routes/appointments.routes.js';
import doctorsRoutes from '../src/routes/doctors.routes.js';
import billingRoutes from '../src/routes/billing.routes.js';
import labReportsRoutes from '../src/routes/labReports.routes.js';
import searchRoutes from '../src/routes/search.routes.js';
import rbacRoutes from '../src/routes/rbac.routes.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import {
  resolvePermissions,
  invalidatePermissionsCache,
} from '../src/services/rbac.service.js';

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
  app.use('/api/auth', rbacRoutes);
  app.use('/api/patients', patientsRoutes);
  app.use('/api/prescriptions', prescriptionsRoutes);
  app.use('/api/appointments', appointmentsRoutes);
  app.use('/api/doctors', doctorsRoutes);
  app.use('/api/billing', billingRoutes);
  app.use('/api/lab-reports', labReportsRoutes);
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

function auth(token) {
  return { Authorization: `Bearer ${token}` };
}

async function countUserRoles(subject) {
  const res = await pool.query(
    `SELECT r.name FROM user_roles ur
       JOIN roles r ON r.id = ur.role_id
       JOIN users u ON u.id = ur.user_id
      WHERE u.keycloak_subject_id = $1`,
    [subject]
  );
  return res.rows.map((r) => r.name);
}

describe('Task 2 — Tenant isolation & authorization remediation', () => {
  afterEach(() => {
    restoreEnv();
    invalidatePermissionsCache();
  });

  // -----------------------------------------------------------------------
  // Shared fixture: two hospitals with full record sets in each.
  // -----------------------------------------------------------------------
  async function seedTwoHospitals() {
    const hA = 'a1111111-0000-4000-8000-00000000000a';
    const hB = 'b2222222-0000-4000-8000-00000000000b';
    await pool.query(
      `INSERT INTO hospitals (id, code, name) VALUES
         ($1, 'T2-HOSP-A', 'Task2 Hospital A'),
         ($2, 'T2-HOSP-B', 'Task2 Hospital B')
       ON CONFLICT (id) DO NOTHING`,
      [hA, hB]
    );

    const patA = (await pool.query(
      `INSERT INTO patients (mrn, full_name, gender, hospital_id)
       VALUES ('T2-MRN-A', 'Task2 Patient A', 'female', $1)
       ON CONFLICT (mrn) DO UPDATE SET full_name = EXCLUDED.full_name
       RETURNING id`,
      [hA]
    )).rows[0].id;
    const patB = (await pool.query(
      `INSERT INTO patients (mrn, full_name, gender, hospital_id)
       VALUES ('T2-MRN-B', 'Task2 Patient B', 'male', $1)
       ON CONFLICT (mrn) DO UPDATE SET full_name = EXCLUDED.full_name
       RETURNING id`,
      [hB]
    )).rows[0].id;

    const rxA = (await pool.query(
      `INSERT INTO prescriptions (id, original_filename, stored_filename, file_path, file_size_bytes,
                                  mime_type, upload_source, status, hospital_id, patient_id)
       VALUES ('a3333333-0000-4000-8000-00000000000a', 'rxa.png', 'rxa.png', '/tmp/rxa.png', 100,
               'image/png', 'image', 'uploaded', $1, $2)
       ON CONFLICT (id) DO UPDATE SET original_filename = EXCLUDED.original_filename
       RETURNING id`,
      [hA, patA]
    )).rows[0].id;
    const rxB = (await pool.query(
      `INSERT INTO prescriptions (id, original_filename, stored_filename, file_path, file_size_bytes,
                                  mime_type, upload_source, status, hospital_id, patient_id)
       VALUES ('b4444444-0000-4000-8000-00000000000b', 'rxb.png', 'rxb.png', '/tmp/rxb.png', 100,
               'image/png', 'image', 'uploaded', $1, $2)
       ON CONFLICT (id) DO UPDATE SET original_filename = EXCLUDED.original_filename
       RETURNING id`,
      [hB, patB]
    )).rows[0].id;

    const invA = (await pool.query(
      `INSERT INTO invoices (invoice_number, patient_id, hospital_id, total_amount)
       VALUES ('T2-INV-A', $1, $2, 100.00)
       ON CONFLICT (invoice_number) DO UPDATE SET total_amount = EXCLUDED.total_amount
       RETURNING id`,
      [patA, hA]
    )).rows[0].id;
    const invB = (await pool.query(
      `INSERT INTO invoices (invoice_number, patient_id, hospital_id, total_amount)
       VALUES ('T2-INV-B', $1, $2, 200.00)
       ON CONFLICT (invoice_number) DO UPDATE SET total_amount = EXCLUDED.total_amount
       RETURNING id`,
      [patB, hB]
    )).rows[0].id;

    const labA = (await pool.query(
      `INSERT INTO lab_reports (id, patient_id, test_name, result_value, hospital_id)
       VALUES ('a5555555-0000-4000-8000-00000000000a', $1, 'Task2 CBC', '12.5', $2)
       ON CONFLICT (id) DO UPDATE SET result_value = EXCLUDED.result_value
       RETURNING id`,
      [patA, hA]
    )).rows[0].id;
    const labB = (await pool.query(
      `INSERT INTO lab_reports (id, patient_id, test_name, result_value, hospital_id)
       VALUES ('b6666666-0000-4000-8000-00000000000b', $1, 'Task2 CBC', '13.1', $2)
       ON CONFLICT (id) DO UPDATE SET result_value = EXCLUDED.result_value
       RETURNING id`,
      [patB, hB]
    )).rows[0].id;

    const docRowA = (await pool.query(
      `INSERT INTO doctors (tenant_id, full_name, specialty)
       VALUES ($1, 'Task2 Doctor A', 'cardiology') RETURNING id`,
      [hA]
    )).rows[0].id;
    const docRowB = (await pool.query(
      `INSERT INTO doctors (tenant_id, full_name, specialty)
       VALUES ($1, 'Task2 Doctor B', 'neurology') RETURNING id`,
      [hB]
    )).rows[0].id;

    const apptA = (await pool.query(
      `INSERT INTO appointments (tenant_id, patient_id, doctor_id, appointment_date, appointment_time, status, reason)
       VALUES ($1, $2, $3, '2026-12-25', '10:00 AM', 'confirmed', 'Task2 A') RETURNING id`,
      [hA, patA, docRowA]
    )).rows[0].id;
    const apptB = (await pool.query(
      `INSERT INTO appointments (tenant_id, patient_id, doctor_id, appointment_date, appointment_time, status, reason)
       VALUES ($1, $2, $3, '2026-12-25', '11:00 AM', 'confirmed', 'Task2 B') RETURNING id`,
      [hB, patB, docRowB]
    )).rows[0].id;

    return { hA, hB, patA, patB, rxA, rxB, invA, invB, labA, labB, docRowA, apptA, apptB };
  }

  // -----------------------------------------------------------------------
  // 1. Cross-hospital read / modify / denial — NON-STRICT mode (V-1).
  //    Before Task 2 these requests returned 200/other-hospital rows.
  // -----------------------------------------------------------------------
  it('Hospital A cannot read, modify or delete Hospital B records when STRICT_TENANT_ISOLATION=false', async () => {
    process.env.AUTH_ENABLED = 'true';
    process.env.NODE_ENV = 'test';
    delete process.env.KEYCLOAK_JWKS_URI;
    process.env.STRICT_TENANT_ISOLATION = 'false';

    const fx = await seedTwoHospitals();

    const docA = mintDevToken({ subject: 't2-doc-a', roles: [ROLES.DOCTOR], hospitalId: fx.hA });
    const clerkA = mintDevToken({ subject: 't2-clerk-a', roles: [ROLES.BILLING_CLERK], hospitalId: fx.hA });

    await withServer(async (baseUrl) => {
      // Lists are tenant-scoped: Hospital B rows never appear for Hospital A.
      const listPatients = await fetch(`${baseUrl}/api/patients?limit=100`, { headers: auth(docA) });
      assert.equal(listPatients.status, 200);
      const patientIds = (await listPatients.json()).data.map((p) => p.id);
      assert.ok(patientIds.includes(fx.patA), 'Hospital A must see its own patient');
      assert.ok(!patientIds.includes(fx.patB), 'Hospital A must NOT see Hospital B patient');

      const listRx = await fetch(`${baseUrl}/api/prescriptions?limit=100`, { headers: auth(docA) });
      assert.equal(listRx.status, 200);
      const rxIds = (await listRx.json()).data.map((r) => r.id);
      assert.ok(rxIds.includes(fx.rxA));
      assert.ok(!rxIds.includes(fx.rxB), 'Hospital A must NOT see Hospital B prescriptions');

      const listInvoices = await fetch(`${baseUrl}/api/billing/invoices?limit=100`, { headers: auth(clerkA) });
      assert.equal(listInvoices.status, 200);
      const invIds = (await listInvoices.json()).data.map((i) => i.id);
      assert.ok(invIds.includes(fx.invA));
      assert.ok(!invIds.includes(fx.invB), 'Hospital A must NOT see Hospital B invoices');

      const listAppts = await fetch(`${baseUrl}/api/appointments`, { headers: auth(docA) });
      assert.equal(listAppts.status, 200);
      const apptIds = (await listAppts.json()).data.map((a) => a.id);
      assert.ok(apptIds.includes(fx.apptA));
      assert.ok(!apptIds.includes(fx.apptB), 'Hospital A must NOT see Hospital B appointments');

      // Direct reads of Hospital B records are denied.
      assert.equal((await fetch(`${baseUrl}/api/patients/${fx.patB}`, { headers: auth(docA) })).status, 403);
      assert.equal((await fetch(`${baseUrl}/api/prescriptions/${fx.rxB}`, { headers: auth(docA) })).status, 403);
      assert.equal((await fetch(`${baseUrl}/api/billing/${fx.invB}`, { headers: auth(clerkA) })).status, 403);
      assert.equal((await fetch(`${baseUrl}/api/lab-reports/${fx.labB}`, { headers: auth(docA) })).status, 403);
      // Appointments are filtered by tenant predicate -> invisible (404), never readable.
      const apptBCross = await fetch(`${baseUrl}/api/appointments/${fx.apptB}`, { headers: auth(docA) });
      assert.ok(
        [403, 404].includes(apptBCross.status),
        `cross-hospital appointment must be denied, got ${apptBCross.status}`
      );

      // Modifications of Hospital B records are denied.
      const patchCross = await fetch(`${baseUrl}/api/patients/${fx.patB}`, {
        method: 'PATCH',
        headers: { ...auth(docA), 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '0000000000' }),
      });
      assert.equal(patchCross.status, 403);

      const delPatientCross = await fetch(`${baseUrl}/api/patients/${fx.patB}`, {
        method: 'DELETE',
        headers: auth(docA),
      });
      assert.equal(delPatientCross.status, 403);

      const delRxCross = await fetch(`${baseUrl}/api/prescriptions/${fx.rxB}`, {
        method: 'DELETE',
        headers: auth(docA),
      });
      assert.equal(delRxCross.status, 403);

      const statusCross = await fetch(`${baseUrl}/api/billing/${fx.invB}/status`, {
        method: 'PATCH',
        headers: { ...auth(clerkA), 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'paid' }),
      });
      assert.equal(statusCross.status, 403);

      const cancelApptCross = await fetch(`${baseUrl}/api/appointments/${fx.apptB}`, {
        method: 'DELETE',
        headers: auth(docA),
      });
      assert.ok(
        [403, 404].includes(cancelApptCross.status),
        `cross-hospital appointment cancel must be denied, got ${cancelApptCross.status}`
      );

      // Same-hospital control: Hospital A's own record is still readable.
      assert.equal((await fetch(`${baseUrl}/api/patients/${fx.patA}`, { headers: auth(docA) })).status, 200);
      assert.equal((await fetch(`${baseUrl}/api/prescriptions/${fx.rxA}`, { headers: auth(docA) })).status, 200);
      assert.equal((await fetch(`${baseUrl}/api/billing/${fx.invA}`, { headers: auth(clerkA) })).status, 200);
      assert.equal((await fetch(`${baseUrl}/api/lab-reports/${fx.labA}`, { headers: auth(docA) })).status, 200);
      assert.equal((await fetch(`${baseUrl}/api/appointments/${fx.apptA}`, { headers: auth(docA) })).status, 200);
    });
  });

  // -----------------------------------------------------------------------
  // 2. Missing hospital context is rejected for authenticated staff callers
  //    in NON-STRICT mode — list paths AND by-ID paths (V-1).
  // -----------------------------------------------------------------------
  it('rejects authenticated staff callers without hospital context on list and by-ID paths (strict mode off)', async () => {
    process.env.AUTH_ENABLED = 'true';
    process.env.NODE_ENV = 'test';
    delete process.env.KEYCLOAK_JWKS_URI;
    process.env.STRICT_TENANT_ISOLATION = 'false';

    const fx = await seedTwoHospitals();
    const docNoTenant = mintDevToken({ subject: 't2-doc-no-tenant', roles: [ROLES.DOCTOR] });
    const clerkNoTenant = mintDevToken({ subject: 't2-clerk-no-tenant', roles: [ROLES.BILLING_CLERK] });

    await withServer(async (baseUrl) => {
      const guardedPaths = [
        { path: '/api/patients', token: docNoTenant },
        { path: `/api/patients/${fx.patA}`, token: docNoTenant },
        { path: '/api/patients/export?format=csv', token: docNoTenant },
        { path: '/api/prescriptions', token: docNoTenant },
        { path: '/api/prescriptions/export?format=json', token: docNoTenant },
        { path: '/api/appointments', token: docNoTenant },
        { path: `/api/appointments/${fx.apptA}`, token: docNoTenant },
        { path: '/api/doctors', token: docNoTenant },
        { path: '/api/billing/invoices', token: clerkNoTenant },
        { path: `/api/billing/${fx.invA}`, token: clerkNoTenant },
        { path: `/api/lab-reports/${fx.labA}`, token: docNoTenant },
        { path: '/api/search', token: docNoTenant },
      ];
      for (const { path, token } of guardedPaths) {
        // eslint-disable-next-line no-await-in-loop
        const res = await fetch(`${baseUrl}${path}`, { headers: auth(token) });
        assert.equal(res.status, 403, `missing hospital context must be rejected on ${path}`);
        const body = await res.json();
        assert.equal(body?.error?.code, 'CROSS_TENANT_ACCESS', `unexpected code for ${path}`);
      }

      // Self-asserted tenant parameters cannot substitute for a verified binding.
      const spoofed = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { ...auth(docNoTenant), 'X-Hospital-Id': fx.hA },
      });
      assert.equal(spoofed.status, 403);
      const spoofedQuery = await fetch(`${baseUrl}/api/patients?hospitalId=${fx.hB}`, {
        headers: auth(docNoTenant),
      });
      assert.equal(spoofedQuery.status, 403);

      // Platform-wide role keeps working without a hospital binding.
      const platformAdmin = mintDevToken({ subject: 't2-platform-admin', roles: [ROLES.PLATFORM_ADMIN] });
      const platformRes = await fetch(`${baseUrl}/api/patients?limit=100`, { headers: auth(platformAdmin) });
      assert.equal(platformRes.status, 200);
      const platformIds = (await platformRes.json()).data.map((p) => p.id);
      assert.ok(platformIds.includes(fx.patA) && platformIds.includes(fx.patB),
        'platform admin must see every hospital');
    });
  });

  // -----------------------------------------------------------------------
  // 3. users.hospital_id population + conflict rejection (V-1 root cause).
  // -----------------------------------------------------------------------
  it('persists users.hospital_id from the verified claim, rejects conflicting claims, ignores invalid UUIDs', async () => {
    process.env.AUTH_ENABLED = 'true';
    process.env.NODE_ENV = 'test';
    delete process.env.KEYCLOAK_JWKS_URI;

    const fx = await seedTwoHospitals();
    const bindA = mintDevToken({ subject: 't2-bind-a', roles: [ROLES.DOCTOR], hospitalId: fx.hA });
    const bindConflict = mintDevToken({ subject: 't2-bind-a', roles: [ROLES.DOCTOR], hospitalId: fx.hB });
    const bindInvalid = mintDevToken({ subject: 't2-bind-b', roles: [ROLES.DOCTOR], hospitalId: 'not-a-uuid' });

    await withServer(async (baseUrl) => {
      // First login: claim binds the account server-side.
      const first = await fetch(`${baseUrl}/api/auth/me`, { headers: auth(bindA) });
      assert.equal(first.status, 200);
      const bound = await pool.query(`SELECT hospital_id FROM users WHERE keycloak_subject_id = 't2-bind-a'`);
      assert.equal(bound.rows[0]?.hospital_id, fx.hA, 'users.hospital_id must be populated from the claim');

      // Same subject, different hospital claim -> rejected, binding unchanged.
      const conflict = await fetch(`${baseUrl}/api/auth/me`, { headers: auth(bindConflict) });
      assert.equal(conflict.status, 403);
      const afterConflict = await pool.query(`SELECT hospital_id FROM users WHERE keycloak_subject_id = 't2-bind-a'`);
      assert.equal(afterConflict.rows[0]?.hospital_id, fx.hA, 'conflicting claim must not rewrite the binding');

      // Invalid UUID claims are never persisted.
      const invalid = await fetch(`${baseUrl}/api/auth/me`, { headers: auth(bindInvalid) });
      assert.equal(invalid.status, 200);
      const invalidRow = await pool.query(`SELECT hospital_id FROM users WHERE keycloak_subject_id = 't2-bind-b'`);
      assert.equal(invalidRow.rows[0]?.hospital_id, null, 'non-UUID claim must not be persisted');
    });
  });

  // -----------------------------------------------------------------------
  // 4. P-1: first-login seeding must never persist privileged roles, and
  //    server-side roles always win over stale token claims.
  // -----------------------------------------------------------------------
  it('never seeds platform_admin/admin into user_roles and never lets stale token claims re-escalate', async () => {
    process.env.AUTH_ENABLED = 'true';
    process.env.NODE_ENV = 'test';
    delete process.env.KEYCLOAK_JWKS_URI;

    const fx = await seedTwoHospitals();

    const privToken = mintDevToken({ subject: 't2-priv-1', roles: [ROLES.PLATFORM_ADMIN], hospitalId: fx.hA });
    const mixedToken = mintDevToken({ subject: 't2-priv-2', roles: [ROLES.DOCTOR, ROLES.ADMIN], hospitalId: fx.hA });

    // Stale token: DB says patient, token claims doctor.
    await pool.query(
      `INSERT INTO users (full_name, email, role, keycloak_subject_id, hospital_id)
       VALUES ('T2 Stale', 't2-stale@test.local', 'patient', 't2-stale', $1)
       ON CONFLICT (keycloak_subject_id) DO UPDATE SET hospital_id = EXCLUDED.hospital_id`,
      [fx.hA]
    );
    const staleRoleId = (await pool.query(`SELECT id FROM roles WHERE name = $1`, [ROLES.PATIENT])).rows[0].id;
    const staleUserId = (await pool.query(`SELECT id FROM users WHERE keycloak_subject_id = 't2-stale'`)).rows[0].id;
    await pool.query(
      `INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [staleUserId, staleRoleId]
    );
    const staleToken = mintDevToken({ subject: 't2-stale', roles: [ROLES.DOCTOR], hospitalId: fx.hA });

    await withServer(async (baseUrl) => {
      // platform_admin token works for the session but is never persisted.
      const privRes = await fetch(`${baseUrl}/api/auth/me`, { headers: auth(privToken) });
      assert.equal(privRes.status, 200);
      const privRoles = (await privRes.json()).data.roles;
      assert.ok(privRoles.includes(ROLES.PLATFORM_ADMIN), 'session bootstrap keeps the signed token role');
      assert.deepEqual(await countUserRoles('t2-priv-1'), [], 'platform_admin must not be seeded into user_roles');

      // Mixed token: only doctor is seeded; admin is neither persisted nor
      // granted once a server-side role exists.
      const mixedRes = await fetch(`${baseUrl}/api/auth/me`, { headers: auth(mixedToken) });
      assert.equal(mixedRes.status, 200);
      const mixedRoles = (await mixedRes.json()).data.roles;
      assert.deepEqual(await countUserRoles('t2-priv-2'), [ROLES.DOCTOR], 'only non-privileged roles are seeded');
      assert.ok(!mixedRoles.includes(ROLES.ADMIN), 'admin from the token must not survive first provisioning');

      // Stale token claiming doctor on a patient-bound account stays patient.
      const staleRes = await fetch(`${baseUrl}/api/auth/me`, { headers: auth(staleToken) });
      assert.equal(staleRes.status, 200);
      const staleRoles = (await staleRes.json()).data.roles;
      assert.deepEqual(staleRoles, [ROLES.PATIENT], 'server-side roles win over stale token claims');
      const stalePatients = await fetch(`${baseUrl}/api/patients`, { headers: auth(staleToken) });
      assert.equal(stalePatients.status, 403, 'stale doctor claim must not grant patient:read');
    });
  });

  // -----------------------------------------------------------------------
  // 5. V-9: resolvePermissions fails closed on DB errors and honours a
  //    curated (non-empty) matrix instead of restoring defaults.
  // -----------------------------------------------------------------------
  it('resolvePermissions denies on DB error and on deliberate revocation, defaults only on a fresh empty matrix', async () => {
    invalidatePermissionsCache();

    // (a) Curated matrix exists but grants the role nothing -> deny, no defaults.
    const origQuery = pool.query.bind(pool);
    pool.query = async (sql, params) => {
      const text = String(sql);
      if (text.includes('FROM permissions p')) return { rows: [] };
      if (text.includes('FROM role_permissions')) return { rows: [{ cnt: 7 }] };
      return origQuery(sql, params);
    };
    try {
      const revoked = await resolvePermissions([ROLES.DOCTOR]);
      assert.deepEqual(revoked, [], 'a non-empty matrix with zero grants must deny, not restore defaults');
    } finally {
      pool.query = origQuery;
      invalidatePermissionsCache();
    }

    // (b) Fresh install (matrix table empty) -> least-privilege defaults apply.
    pool.query = async (sql, params) => {
      const text = String(sql);
      if (text.includes('FROM permissions p')) return { rows: [] };
      if (text.includes('FROM role_permissions')) return { rows: [{ cnt: 0 }] };
      return origQuery(sql, params);
    };
    try {
      const fresh = await resolvePermissions([ROLES.DOCTOR]);
      assert.ok(fresh.includes('patient:read'), 'fresh install must still fall back to defaults');
    } finally {
      pool.query = origQuery;
      invalidatePermissionsCache();
    }

    // (c) Real database: unknown role resolves to zero rows while the curated
    //     matrix is non-empty -> deny (no implicit default grant).
    const unknown = await resolvePermissions(['definitely_not_a_real_role_xyz']);
    assert.deepEqual(unknown, [], 'unknown roles must not receive default permissions');

    // (d) DB error -> deny (covered by rbacCache.test.js as well; assert here
    //     against a hard failure to keep the fail-closed contract local).
    pool.query = async (sql, params) => {
      const text = String(sql);
      if (text.includes('FROM permissions p')) throw new Error('simulated outage');
      return origQuery(sql, params);
    };
    try {
      const denied = await resolvePermissions([ROLES.NURSE]);
      assert.deepEqual(denied, [], 'permission lookups must deny on DB error');
    } finally {
      pool.query = origQuery;
      invalidatePermissionsCache();
    }
  });

  // -----------------------------------------------------------------------
  // 6. Valid hospital workflows keep working (positive controls).
  // -----------------------------------------------------------------------
  it('keeps valid same-hospital workflows working: create, list, book, invoice, lab read', async () => {
    process.env.AUTH_ENABLED = 'true';
    process.env.NODE_ENV = 'test';
    delete process.env.KEYCLOAK_JWKS_URI;
    process.env.STRICT_TENANT_ISOLATION = 'false';

    const fx = await seedTwoHospitals();
    const docA = mintDevToken({ subject: 't2-doc-a', roles: [ROLES.DOCTOR], hospitalId: fx.hA });
    const clerkA = mintDevToken({ subject: 't2-clerk-a', roles: [ROLES.BILLING_CLERK], hospitalId: fx.hA });

    await withServer(async (baseUrl) => {
      // Create a patient under Hospital A.
      const created = await fetch(`${baseUrl}/api/patients`, {
        method: 'POST',
        headers: { ...auth(docA), 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName: 'Task2 Created Patient', gender: 'female' }),
      });
      assert.equal(created.status, 201);
      const createdBody = (await created.json()).data;
      assert.equal(createdBody.hospitalId, fx.hA, 'created patient must inherit the caller tenant');

      // Book an appointment with Hospital A's doctor for Hospital A's patient.
      const booked = await fetch(`${baseUrl}/api/appointments`, {
        method: 'POST',
        headers: { ...auth(docA), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          patientId: fx.patA,
          doctorId: fx.docRowA,
          date: '2026-12-27',
          time: '10:00 AM',
          reason: 'Task2 checkup',
        }),
      });
      assert.equal(booked.status, 201, 'same-hospital booking must succeed');
      const bookedId = (await booked.json()).data.id;

      // The new appointment is visible to Hospital A and readable by id.
      const apptList = await fetch(`${baseUrl}/api/appointments`, { headers: auth(docA) });
      assert.equal(apptList.status, 200);
      assert.ok((await apptList.json()).data.some((a) => a.id === bookedId));
      assert.equal((await fetch(`${baseUrl}/api/appointments/${bookedId}`, { headers: auth(docA) })).status, 200);

      // Doctor list is tenant-scoped but still serves Hospital A doctors.
      const doctors = await fetch(`${baseUrl}/api/doctors`, { headers: auth(docA) });
      assert.equal(doctors.status, 200);
      assert.ok((await doctors.json()).data.some((d) => d.id === fx.docRowA || d.name === 'Task2 Doctor A'));

      // Billing and lab reads for own-tenant records.
      assert.equal((await fetch(`${baseUrl}/api/billing/invoices?limit=100`, { headers: auth(clerkA) })).status, 200);
      assert.equal((await fetch(`${baseUrl}/api/lab-reports/${fx.labA}`, { headers: auth(docA) })).status, 200);

      // Search works for a tenant-bound doctor.
      const search = await fetch(`${baseUrl}/api/search?q=Task2`, { headers: auth(docA) });
      assert.equal(search.status, 200);

      // Cancelling own appointment still works.
      const cancelled = await fetch(`${baseUrl}/api/appointments/${bookedId}`, {
        method: 'DELETE',
        headers: { ...auth(docA), 'Content-Type': 'application/json' },
      });
      assert.ok([200, 409].includes(cancelled.status), `own cancel must work, got ${cancelled.status}`);
    });
  });

  // -----------------------------------------------------------------------
  // 7. Entrypoint review: the only HTTP listener must run
  //    validateProductionConfig() before binding a port.
  // -----------------------------------------------------------------------
  it('has exactly one server entrypoint and it validates production config before listening', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');

    const srcDir = join(process.cwd(), 'src');
    const listenFiles = [];
    const walk = (dir) => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) walk(full);
        else if (entry.endsWith('.js')) {
          const text = readFileSync(full, 'utf8');
          if (/\.listen\s*\(/.test(text)) listenFiles.push(full);
        }
      }
    };
    walk(srcDir);

    assert.deepEqual(
      listenFiles.map((f) => f.slice(srcDir.length + 1).replaceAll('\\', '/')),
      ['server.js'],
      'server.js must remain the only HTTP listener (no config-bypassing entrypoints)'
    );

    const serverText = readFileSync(join(srcDir, 'server.js'), 'utf8');
    assert.match(serverText, /validateProductionConfig\(\)/, 'server.js must validate production config');
    assert.ok(
      serverText.indexOf('validateProductionConfig()') < serverText.indexOf('.listen('),
      'production config validation must run before app.listen'
    );

    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'));
    for (const script of ['start', 'dev']) {
      assert.match(pkg.scripts[script], /src\/server\.js/, `npm ${script} must go through src/server.js`);
    }
  });
});
