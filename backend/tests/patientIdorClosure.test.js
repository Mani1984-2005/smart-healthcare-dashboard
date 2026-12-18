import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import pool, { checkDbConnection } from '../src/config/db.js';
import { mintDevToken } from '../src/services/keycloakAdapter.service.js';
import prescriptionsRoutes from '../src/routes/prescriptions.routes.js';
import aiAnalysisRoutes from '../src/routes/aiAnalysis.routes.js';
import prescriptionIntegrationRoutes from '../src/routes/prescriptionIntegration.routes.js';
import billingRoutes from '../src/routes/billing.routes.js';
import patientsRoutes from '../src/routes/patients.routes.js';
import { errorHandler } from '../src/middleware/errorHandler.js';

describe('Phase 5.2 Patient IDOR/BOLA Closure (Prescriptions & Billing)', () => {
  let server;
  let baseUrl;
  let hospitalA;
  let hospitalB;
  let patientAId;
  let patientBId;
  let rxAId;
  let rxBId;
  let invoiceAId;
  let invoiceBId;

  let tokenPatientA;
  let tokenPatientB;
  let tokenUnmappedPatient;
  let tokenDoctorA;
  let tokenBillingA;

  before(async () => {
    process.env.AUTH_ENABLED = 'true';
    delete process.env.KEYCLOAK_JWKS_URI;

    await checkDbConnection();

    hospitalA = (await pool.query(
      `INSERT INTO hospitals (code, name) VALUES ('HOSP-IDOR-A', 'IDOR Test Hospital A') RETURNING id`
    )).rows[0].id;
    hospitalB = (await pool.query(
      `INSERT INTO hospitals (code, name) VALUES ('HOSP-IDOR-B', 'IDOR Test Hospital B') RETURNING id`
    )).rows[0].id;

    patientAId = (await pool.query(
      `INSERT INTO patients (mrn, full_name, gender, hospital_id) VALUES ('MRN-IDOR-A', 'Patient Alpha', 'female', $1) RETURNING id`,
      [hospitalA]
    )).rows[0].id;
    patientBId = (await pool.query(
      `INSERT INTO patients (mrn, full_name, gender, hospital_id) VALUES ('MRN-IDOR-B', 'Patient Beta', 'male', $1) RETURNING id`,
      [hospitalA]
    )).rows[0].id;

    await pool.query(
      `INSERT INTO users (full_name, email, role, keycloak_subject_id, hospital_id)
       VALUES
         ('Patient Alpha', 'pat-a@test.local', 'patient', 'sub-pat-a', $1),
         ('Patient Beta', 'pat-b@test.local', 'patient', 'sub-pat-b', $1),
         ('Unmapped Patient', 'pat-u@test.local', 'patient', 'sub-pat-unmapped', $1),
         ('Doctor Alpha', 'doc-a@test.local', 'doctor', 'sub-doc-a', $1),
         ('Billing Alpha', 'bill-a@test.local', 'billing_clerk', 'sub-bill-a', $1)`,
      [hospitalA]
    );

    rxAId = (await pool.query(
      `INSERT INTO prescriptions (patient_id, original_filename, stored_filename, file_path, file_size_bytes, mime_type, status, raw_ocr_text, hospital_id)
       VALUES ($1, 'rx-a.png', 'rx-a.png', 'rx-a.png', 128, 'image/png', 'ocr_complete', 'Amoxicillin 500mg', $2) RETURNING id`,
      [patientAId, hospitalA]
    )).rows[0].id;
    rxBId = (await pool.query(
      `INSERT INTO prescriptions (patient_id, original_filename, stored_filename, file_path, file_size_bytes, mime_type, status, raw_ocr_text, hospital_id)
       VALUES ($1, 'rx-b.png', 'rx-b.png', 'rx-b.png', 128, 'image/png', 'ocr_complete', 'Metformin 500mg', $2) RETURNING id`,
      [patientBId, hospitalA]
    )).rows[0].id;

    invoiceAId = (await pool.query(
      `INSERT INTO invoices (invoice_number, patient_id, prescription_id, hospital_id, status, total_amount)
       VALUES ('INV-IDOR-A', $1, $2, $3, 'pending', 50.00) RETURNING id`,
      [patientAId, rxAId, hospitalA]
    )).rows[0].id;
    invoiceBId = (await pool.query(
      `INSERT INTO invoices (invoice_number, patient_id, prescription_id, hospital_id, status, total_amount)
       VALUES ('INV-IDOR-B', $1, $2, $3, 'pending', 75.00) RETURNING id`,
      [patientBId, rxBId, hospitalA]
    )).rows[0].id;

    // Seed AI analysis, dispensation, and lab report linked to rxAId and rxBId
    await pool.query(
      `INSERT INTO ai_analyses (prescription_id, summary, overall_confidence, risk_level)
       VALUES
         ($1, 'Analysis A', 0.95, 'low'),
         ($2, 'Analysis B', 0.92, 'low')`,
      [rxAId, rxBId]
    );
    await pool.query(
      `INSERT INTO dispensations (prescription_id, pharmacy_id, medicine_name, quantity_prescribed, quantity_dispensed, status)
       VALUES
         ($1, '00000000-0000-0000-0000-0000000000f1', 'Amoxicillin', 10, 10, 'dispensed'),
         ($2, '00000000-0000-0000-0000-0000000000f1', 'Metformin', 30, 30, 'dispensed')`,
      [rxAId, rxBId]
    );
    await pool.query(
      `INSERT INTO lab_reports (patient_id, prescription_id, test_name, result_value, abnormal_flag)
       VALUES
         ($1, $2, 'CBC', 'Normal', 'normal'),
         ($3, $4, 'HbA1c', '7.2', 'high')`,
      [patientAId, rxAId, patientBId, rxBId]
    );

    tokenPatientA = mintDevToken({ subject: 'sub-pat-a', roles: ['patient'], hospitalId: hospitalA, patientId: patientAId });
    tokenPatientB = mintDevToken({ subject: 'sub-pat-b', roles: ['patient'], hospitalId: hospitalA, patientId: patientBId });
    tokenUnmappedPatient = mintDevToken({ subject: 'sub-pat-unmapped', roles: ['patient'], hospitalId: hospitalA });
    tokenDoctorA = mintDevToken({ subject: 'sub-doc-a', roles: ['doctor'], hospitalId: hospitalA });
    tokenBillingA = mintDevToken({ subject: 'sub-bill-a', roles: ['billing_clerk'], hospitalId: hospitalA });

    const app = express();
    app.use(express.json());
    app.use('/api/prescriptions', prescriptionsRoutes);
    app.use('/api/prescriptions', aiAnalysisRoutes);
    app.use('/api/prescriptions', prescriptionIntegrationRoutes);
    app.use('/api/invoices', billingRoutes);
    app.use('/api/patients', patientsRoutes);
    app.use(errorHandler);

    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('prevents Patient A from accessing, downloading, auditing, or exporting Patient B prescriptions', async () => {
    const authA = { Authorization: `Bearer ${tokenPatientA}` };

    // List: Patient A sees only rxAId
    const listRes = await fetch(`${baseUrl}/api/prescriptions`, { headers: authA });
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.deepEqual(listJson.data.map((r) => r.id), [rxAId]);

    // Own prescription succeeds
    const ownRes = await fetch(`${baseUrl}/api/prescriptions/${rxAId}`, { headers: authA });
    assert.equal(ownRes.status, 200);

    // Patient B prescription, document, audit trail -> 403
    assert.equal((await fetch(`${baseUrl}/api/prescriptions/${rxBId}`, { headers: authA })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/prescriptions/${rxBId}/document`, { headers: authA })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/prescriptions/${rxBId}/audit`, { headers: authA })).status, 403);

    // Non-existent prescription ID also returns 403 (no existence disclosure)
    assert.equal((await fetch(`${baseUrl}/api/prescriptions/00000000-0000-4000-8000-000000000999`, { headers: authA })).status, 403);

    // Export: Patient A gets only rxAId
    const expRes = await fetch(`${baseUrl}/api/prescriptions/export?format=json`, { headers: authA });
    assert.equal(expRes.status, 200);
    const expJson = await expRes.json();
    assert.deepEqual(expJson.records.map((r) => r.id), [rxAId]);
  });

  it('prevents Patient A from retrieving or listing Patient B invoices without existence disclosure', async () => {
    const authA = { Authorization: `Bearer ${tokenPatientA}` };

    // Own invoice & own patient invoice list succeed
    assert.equal((await fetch(`${baseUrl}/api/invoices/${invoiceAId}`, { headers: authA })).status, 200);
    const ownList = await fetch(`${baseUrl}/api/patients/${patientAId}/invoices`, { headers: authA });
    assert.equal(ownList.status, 200);
    const ownListJson = await ownList.json();
    assert.deepEqual(ownListJson.data.map((i) => i.id), [invoiceAId]);

    // Patient B invoice & list -> 403
    assert.equal((await fetch(`${baseUrl}/api/invoices/${invoiceBId}`, { headers: authA })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/patients/${patientBId}/invoices`, { headers: authA })).status, 403);

    // Non-existent invoice & patient ID -> 403 (consistent, no existence disclosure)
    assert.equal((await fetch(`${baseUrl}/api/invoices/00000000-0000-4000-8000-000000000999`, { headers: authA })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/patients/00000000-0000-4000-8000-000000000999/invoices`, { headers: authA })).status, 403);
  });

  it('rejects unmapped patient identities and preserves staff & cross-tenant protections', async () => {
    const authUnmapped = { Authorization: `Bearer ${tokenUnmappedPatient}` };
    assert.equal((await fetch(`${baseUrl}/api/prescriptions`, { headers: authUnmapped })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/prescriptions/export?format=json`, { headers: authUnmapped })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/prescriptions/${rxAId}`, { headers: authUnmapped })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/invoices/${invoiceAId}`, { headers: authUnmapped })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/patients/${patientAId}/invoices`, { headers: authUnmapped })).status, 403);

    // Staff workflows remain functional
    const docList = await fetch(`${baseUrl}/api/prescriptions`, { headers: { Authorization: `Bearer ${tokenDoctorA}` } });
    assert.equal(docList.status, 200);
    assert.equal((await docList.json()).data.length, 2);
    assert.equal((await fetch(`${baseUrl}/api/invoices/${invoiceBId}`, { headers: { Authorization: `Bearer ${tokenBillingA}` } })).status, 200);

    // Cross-tenant access remains blocked
    const crossTenantDoc = mintDevToken({ subject: 'sub-doc-b', roles: ['doctor'], hospitalId: hospitalB });
    assert.equal((await fetch(`${baseUrl}/api/prescriptions/${rxAId}`, { headers: { Authorization: `Bearer ${crossTenantDoc}` } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/invoices/${invoiceAId}`, { headers: { Authorization: `Bearer ${crossTenantDoc}` } })).status, 403);

    // Sanity check Patient B can access own invoice
    assert.equal((await fetch(`${baseUrl}/api/invoices/${invoiceBId}`, { headers: { Authorization: `Bearer ${tokenPatientB}` } })).status, 200);
  });

  it('enforces patient ownership and tenant isolation on alternate /api/prescriptions/:id/* sub-routes', async () => {
    const authA = { Authorization: `Bearer ${tokenPatientA}` };
    const authUnmapped = { Authorization: `Bearer ${tokenUnmappedPatient}` };
    const authDocA = { Authorization: `Bearer ${tokenDoctorA}` };
    const crossTenantDoc = mintDevToken({ subject: 'sub-doc-b', roles: ['doctor'], hospitalId: hospitalB });
    const missingId = '00000000-0000-4000-8000-000000000999';

    // 1. Patient A can access own analysis, dispensations, and lab reports
    assert.equal((await fetch(`${baseUrl}/api/prescriptions/${rxAId}/analysis`, { headers: authA })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/prescriptions/${rxAId}/dispensations`, { headers: authA })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/prescriptions/${rxAId}/lab-reports`, { headers: authA })).status, 200);

    // 2-4. Patient A cannot access Patient B's analysis, dispensations, or lab reports (nor non-existent IDs)
    for (const targetId of [rxBId, missingId]) {
      assert.equal((await fetch(`${baseUrl}/api/prescriptions/${targetId}/analysis`, { headers: authA })).status, 403);
      assert.equal((await fetch(`${baseUrl}/api/prescriptions/${targetId}/dispensations`, { headers: authA })).status, 403);
      assert.equal((await fetch(`${baseUrl}/api/prescriptions/${targetId}/lab-reports`, { headers: authA })).status, 403);
    }

    // 5. Missing patientId is rejected (403)
    assert.equal((await fetch(`${baseUrl}/api/prescriptions/${rxAId}/analysis`, { headers: authUnmapped })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/prescriptions/${rxAId}/dispensations`, { headers: authUnmapped })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/prescriptions/${rxAId}/lab-reports`, { headers: authUnmapped })).status, 403);

    // 6. Cross-hospital access is rejected (403)
    assert.equal((await fetch(`${baseUrl}/api/prescriptions/${rxAId}/analysis`, { headers: { Authorization: `Bearer ${crossTenantDoc}` } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/prescriptions/${rxAId}/dispensations`, { headers: { Authorization: `Bearer ${crossTenantDoc}` } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/prescriptions/${rxAId}/lab-reports`, { headers: { Authorization: `Bearer ${crossTenantDoc}` } })).status, 403);

    // 7. Authorized staff access remains functional (200)
    assert.equal((await fetch(`${baseUrl}/api/prescriptions/${rxBId}/analysis`, { headers: authDocA })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/prescriptions/${rxBId}/dispensations`, { headers: authDocA })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/prescriptions/${rxBId}/lab-reports`, { headers: authDocA })).status, 200);
  });

  it('enforces hospital tenant isolation and staff-only RBAC on POST /api/prescriptions/:id/analyze', async () => {
    const authDocA = { Authorization: `Bearer ${tokenDoctorA}`, 'Content-Type': 'application/json' };
    const authPatA = { Authorization: `Bearer ${tokenPatientA}`, 'Content-Type': 'application/json' };
    const crossTenantDoc = mintDevToken({ subject: 'sub-doc-b', roles: ['doctor'], hospitalId: hospitalB });
    const noTenantDoc = mintDevToken({ subject: 'sub-doc-notenant', roles: ['doctor'] });

    // 1. Authorized staff within same hospital can analyze prescription
    const okRes = await fetch(`${baseUrl}/api/prescriptions/${rxAId}/analyze`, {
      method: 'POST',
      headers: authDocA,
      body: JSON.stringify({ knownAllergies: [] }),
    });
    assert.equal(okRes.status, 201);

    // 2. Staff from Hospital B cannot analyze Hospital A prescription (403)
    const crossRes = await fetch(`${baseUrl}/api/prescriptions/${rxAId}/analyze`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${crossTenantDoc}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ knownAllergies: [] }),
    });
    assert.equal(crossRes.status, 403);

    // 3. Patient role cannot invoke write endpoint (403)
    const patRes = await fetch(`${baseUrl}/api/prescriptions/${rxAId}/analyze`, {
      method: 'POST',
      headers: authPatA,
      body: JSON.stringify({ knownAllergies: [] }),
    });
    assert.equal(patRes.status, 403);

    // 4. Missing tenant identity fails closed when STRICT_TENANT_ISOLATION=true
    const prevStrict = process.env.STRICT_TENANT_ISOLATION;
    process.env.STRICT_TENANT_ISOLATION = 'true';
    try {
      const noTenantRes = await fetch(`${baseUrl}/api/prescriptions/${rxAId}/analyze`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${noTenantDoc}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ knownAllergies: [] }),
      });
      assert.equal(noTenantRes.status, 403);
    } finally {
      if (prevStrict === undefined) delete process.env.STRICT_TENANT_ISOLATION;
      else process.env.STRICT_TENANT_ISOLATION = prevStrict;
    }
  });
});
