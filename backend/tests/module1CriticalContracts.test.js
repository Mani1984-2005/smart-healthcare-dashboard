import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import pool, { checkDbConnection } from '../src/config/db.js';
import { mintDevToken } from '../src/services/keycloakAdapter.service.js';
import { ROLES } from '../src/config/roles.js';
import clinicalAssistantRoutes from '../src/routes/clinicalAssistant.routes.js';
import billingRoutes from '../src/routes/billing.routes.js';
import { errorHandler } from '../src/middleware/errorHandler.js';

describe('Module 1 Critical contracts (C1 clinical assistant, C2 billing)', () => {
  let server;
  let baseUrl;
  let hospitalA;
  let hospitalB;
  let patientA;
  let patientB;
  let doctorA;
  let billingA;
  let billingB;
  let patientTokenA;
  let createdInvoiceId;

  before(async () => {
    process.env.AUTH_ENABLED = 'true';
    process.env.NODE_ENV = 'test';
    delete process.env.KEYCLOAK_JWKS_URI;
    await checkDbConnection();

    hospitalA = (await pool.query(
      `INSERT INTO hospitals (code, name) VALUES ('M1-CRIT-A', 'Critical Contract Hospital A') RETURNING id`
    )).rows[0].id;
    hospitalB = (await pool.query(
      `INSERT INTO hospitals (code, name) VALUES ('M1-CRIT-B', 'Critical Contract Hospital B') RETURNING id`
    )).rows[0].id;
    patientA = (await pool.query(
      `INSERT INTO patients (mrn, full_name, gender, hospital_id) VALUES ('MRN-M1C-A', 'Critical Patient A', 'female', $1) RETURNING id`,
      [hospitalA]
    )).rows[0].id;
    patientB = (await pool.query(
      `INSERT INTO patients (mrn, full_name, gender, hospital_id) VALUES ('MRN-M1C-B', 'Critical Patient B', 'male', $1) RETURNING id`,
      [hospitalA]
    )).rows[0].id;

    await pool.query(
      `INSERT INTO users (full_name, email, role, keycloak_subject_id, hospital_id)
       VALUES
         ('Critical Doctor A', 'crit-doc-a@test.local', 'doctor', 'crit-sub-doc-a', $1),
         ('Critical Billing A', 'crit-bill-a@test.local', 'billing_clerk', 'crit-sub-bill-a', $1),
         ('Critical Billing B', 'crit-bill-b@test.local', 'billing_clerk', 'crit-sub-bill-b', $2),
         ('Critical Patient A', 'crit-pat-a@test.local', 'patient', 'crit-sub-pat-a', $1)`,
      [hospitalA, hospitalB]
    );

    doctorA = mintDevToken({ subject: 'crit-sub-doc-a', roles: [ROLES.DOCTOR], hospitalId: hospitalA });
    billingA = mintDevToken({ subject: 'crit-sub-bill-a', roles: [ROLES.BILLING_CLERK], hospitalId: hospitalA });
    billingB = mintDevToken({ subject: 'crit-sub-bill-b', roles: [ROLES.BILLING_CLERK], hospitalId: hospitalB });
    patientTokenA = mintDevToken({
      subject: 'crit-sub-pat-a',
      roles: [ROLES.PATIENT],
      hospitalId: hospitalA,
      patientId: patientA,
    });

    const app = express();
    app.use(express.json());
    app.use('/api/clinical-assistant', clinicalAssistantRoutes);
    app.use('/api/billing', billingRoutes);
    app.use('/api/invoices', billingRoutes);
    app.use(errorHandler);

    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  it('C1: accepts the canonical frontend question payload and rejects the legacy query-only payload', async () => {
    const headers = { Authorization: `Bearer ${doctorA}`, 'Content-Type': 'application/json' };
    const ok = await fetch(`${baseUrl}/api/clinical-assistant/query`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        question: 'Check Warfarin and Aspirin interaction',
        currentMedicines: ['Warfarin 5mg', 'Aspirin 75mg'],
        knownAllergies: ['Penicillin'],
        diagnosisText: 'Atrial fibrillation',
      }),
    });
    assert.equal(ok.status, 201);
    const okJson = await ok.json();
    assert.equal(okJson.success, true);
    assert.ok(okJson.data.sessionId);
    assert.equal(okJson.data.message.verification_status ?? okJson.data.message.verificationStatus ?? 'unverified_suggestion', 'unverified_suggestion');

    const bad = await fetch(`${baseUrl}/api/clinical-assistant/query`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ query: 'Check Warfarin and Aspirin interaction' }),
    });
    assert.equal(bad.status, 400);
    const badJson = await bad.json();
    assert.equal(badJson.success, false);
    assert.match(badJson.error.message, /question/);
  });

  it('C2: creates, lists, summarizes and scopes invoices with validation and patient self-scope', async () => {
    const authA = { Authorization: `Bearer ${billingA}`, 'Content-Type': 'application/json' };
    const payload = {
      patientId: patientA,
      lineItems: [
        { description: 'Consultation', itemType: 'consultation', quantity: 1, unitPrice: 100 },
        { description: 'Lab panel', itemType: 'lab_test', quantity: 2, unitPrice: 25 },
      ],
      taxRate: 0.1,
      discountAmount: 10,
      dueDate: '2027-01-15',
      notes: 'Critical contract test',
    };
    const createRes = await fetch(`${baseUrl}/api/billing/invoices`, {
      method: 'POST',
      headers: authA,
      body: JSON.stringify(payload),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.success, true);
    assert.equal(created.data.subtotalAmount, 150);
    assert.equal(created.data.discountAmount, 10);
    assert.equal(created.data.taxAmount, 14);
    assert.equal(created.data.totalAmount, 154);
    assert.equal(created.data.lineItems.length, 2);
    assert.equal(created.data.patientId, patientA);
    createdInvoiceId = created.data.id;

    const listRes = await fetch(`${baseUrl}/api/billing/invoices?status=pending&search=Critical`, {
      headers: { Authorization: `Bearer ${billingA}` },
    });
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.data.length, 1);
    assert.equal(listJson.data[0].id, createdInvoiceId);
    assert.equal(listJson.pagination.total, 1);

    const summaryRes = await fetch(`${baseUrl}/api/billing/summary`, {
      headers: { Authorization: `Bearer ${billingA}` },
    });
    assert.equal(summaryRes.status, 200);
    const summary = (await summaryRes.json()).data;
    assert.equal(summary.outstanding, 154);
    assert.equal(summary.invoiceCount, 1);

    // Validation failures
    const invalid = await fetch(`${baseUrl}/api/billing/invoices`, {
      method: 'POST',
      headers: authA,
      body: JSON.stringify({ patientId: 'not-a-uuid', lineItems: [] }),
    });
    assert.equal(invalid.status, 400);
    assert.equal((await fetch(`${baseUrl}/api/billing/invoices?status=bogus`, {
      headers: { Authorization: `Bearer ${billingA}` },
    })).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/billing/invoices?patientId=not-a-uuid`, {
      headers: { Authorization: `Bearer ${billingA}` },
    })).status, 400);

    // Patient sees only own invoice and cannot create or read another patient's list.
    const patList = await fetch(`${baseUrl}/api/invoices/invoices`, {
      headers: { Authorization: `Bearer ${patientTokenA}` },
    });
    assert.equal(patList.status, 200);
    assert.deepEqual((await patList.json()).data.map((i) => i.id), [createdInvoiceId]);

    const patSummary = await fetch(`${baseUrl}/api/billing/summary`, {
      headers: { Authorization: `Bearer ${patientTokenA}` },
    });
    assert.equal(patSummary.status, 200);
    assert.equal((await patSummary.json()).data.outstanding, 154);

    assert.equal((await fetch(`${baseUrl}/api/billing/invoices?patientId=${patientB}`, {
      headers: { Authorization: `Bearer ${patientTokenA}` },
    })).status, 403);

    assert.equal((await fetch(`${baseUrl}/api/billing/invoices`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${patientTokenA}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })).status, 403);

    // Cross-tenant list/detail isolation
    const crossList = await fetch(`${baseUrl}/api/billing/invoices`, {
      headers: { Authorization: `Bearer ${billingB}` },
    });
    assert.equal(crossList.status, 200);
    assert.deepEqual((await crossList.json()).data, []);

    assert.equal((await fetch(`${baseUrl}/api/billing/${createdInvoiceId}`, {
      headers: { Authorization: `Bearer ${billingB}` },
    })).status, 403);
  });
});
