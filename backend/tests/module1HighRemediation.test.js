import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import pool, { checkDbConnection } from '../src/config/db.js';
import { mintDevToken } from '../src/services/keycloakAdapter.service.js';
import { ROLES } from '../src/config/roles.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import analyticsRoutes from '../src/routes/analytics.routes.js';
import prescriptionsRoutes from '../src/routes/prescriptions.routes.js';
import prescriptionIntegrationRoutes from '../src/routes/prescriptionIntegration.routes.js';
import patientRoutes from '../src/routes/patients.routes.js';
import labReportRoutes from '../src/routes/labReports.routes.js';
import pharmacyRoutes from '../src/routes/pharmacy.routes.js';
import approvalRoutes from '../src/routes/approval.routes.js';
import versioningRoutes from '../src/routes/versioning.routes.js';
import clinicalAssistantRoutes from '../src/routes/clinicalAssistant.routes.js';
import scannerRoutes from '../src/routes/scanner.routes.js';
import medgemmaRoutes from '../src/routes/medgemma.routes.js';
import * as analyticsRepo from '../src/repositories/analytics.repository.js';

describe('Module 1 High findings remediation (H1-H4)', () => {
  let server;
  let baseUrl;
  let hospitalA;
  let hospitalB;
  let patientA1;
  let patientA2;
  let patientB1;
  let rx1;
  let rx2;
  let rx3;
  let docA;
  let docB;
  let pharmA;
  let pharmB;
  let adminA;
  let adminB;
  let patientTokenA1;
  let invalidTenantToken;

  const auth = (token) => ({ Authorization: `Bearer ${token}` });
  const jsonAuth = (token) => ({
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  });

  before(async () => {
    process.env.AUTH_ENABLED = 'true';
    process.env.NODE_ENV = 'test';
    delete process.env.KEYCLOAK_JWKS_URI;
    await checkDbConnection();

    hospitalA = (await pool.query(
      `INSERT INTO hospitals (code, name) VALUES ('M1-HIGH-A', 'High Remediation Hospital A') RETURNING id`
    )).rows[0].id;
    hospitalB = (await pool.query(
      `INSERT INTO hospitals (code, name) VALUES ('M1-HIGH-B', 'High Remediation Hospital B') RETURNING id`
    )).rows[0].id;

    patientA1 = (await pool.query(
      `INSERT INTO patients (mrn, full_name, gender, hospital_id)
       VALUES ('MRN-M1H-A1', 'High Patient A1', 'female', $1) RETURNING id`,
      [hospitalA]
    )).rows[0].id;
    patientA2 = (await pool.query(
      `INSERT INTO patients (mrn, full_name, gender, hospital_id)
       VALUES ('MRN-M1H-A2', 'High Patient A2', 'male', $1) RETURNING id`,
      [hospitalA]
    )).rows[0].id;
    patientB1 = (await pool.query(
      `INSERT INTO patients (mrn, full_name, gender, hospital_id)
       VALUES ('MRN-M1H-B1', 'High Patient B1', 'female', $1) RETURNING id`,
      [hospitalB]
    )).rows[0].id;

    const insertRx = async (patientId, hospitalId, filename) => (await pool.query(
      `INSERT INTO prescriptions
         (original_filename, stored_filename, file_path, file_size_bytes, mime_type, patient_id, hospital_id)
       VALUES ($1, $2, $3, 1024, 'image/png', $4, $5) RETURNING id`,
      [filename, filename, `/private/${filename}`, patientId, hospitalId]
    )).rows[0].id;

    rx1 = await insertRx(patientA1, hospitalA, 'm1-high-rx1.png');
    rx2 = await insertRx(patientA2, hospitalA, 'm1-high-rx2.png');
    rx3 = await insertRx(patientB1, hospitalB, 'm1-high-rx3.png');

    const insertAnalysis = async (prescriptionId, patientName, riskLevel, medicineName, confidence) => {
      const analysisId = (await pool.query(
        `INSERT INTO ai_analyses (prescription_id, patient_name, overall_confidence, risk_level)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [prescriptionId, patientName, confidence, riskLevel]
      )).rows[0].id;
      await pool.query(
        `INSERT INTO extracted_medicines
           (analysis_id, raw_text, medicine_key, generic_name, dosage_amount, dosage_unit, dosage, frequency, confidence, is_high_risk)
         VALUES ($1, $2, $3, $4, 1, 'tablet', '500mg', 'daily', 0.9, $5)`,
        [analysisId, `${medicineName} 500mg`, medicineName.toLowerCase(), medicineName, riskLevel === 'high' || riskLevel === 'critical']
      );
      return analysisId;
    };

    await insertAnalysis(rx1, 'Alpha Patient', 'high', 'AlphaMed', 0.95);
    await insertAnalysis(rx2, 'Beta Patient', 'low', 'BetaMed', 0.9);
    await insertAnalysis(rx3, 'Gamma Patient', 'critical', 'GammaMed', 0.8);

    await pool.query(
      `INSERT INTO users (full_name, email, role, keycloak_subject_id, hospital_id)
       VALUES
         ('M1H Doctor A', 'm1h-doc-a@test.local', 'doctor', 'm1h-doc-a', $1),
         ('M1H Doctor B', 'm1h-doc-b@test.local', 'doctor', 'm1h-doc-b', $2),
         ('M1H Pharmacist A', 'm1h-pharm-a@test.local', 'pharmacist', 'm1h-pharm-a', $1),
         ('M1H Pharmacist B', 'm1h-pharm-b@test.local', 'pharmacist', 'm1h-pharm-b', $2),
         ('M1H Admin A', 'm1h-admin-a@test.local', 'hospital_admin', 'm1h-admin-a', $1),
         ('M1H Admin B', 'm1h-admin-b@test.local', 'hospital_admin', 'm1h-admin-b', $2),
         ('M1H Patient A1', 'm1h-pat-a1@test.local', 'patient', 'm1h-pat-a1', $1)`,
      [hospitalA, hospitalB]
    );
    await pool.query(
      `INSERT INTO users (full_name, email, role, keycloak_subject_id)
       VALUES ('M1H Bad Tenant', 'm1h-bad-tenant@test.local', 'doctor', 'm1h-doc-bad-tenant')`
    );

    docA = mintDevToken({ subject: 'm1h-doc-a', roles: [ROLES.DOCTOR], hospitalId: hospitalA });
    docB = mintDevToken({ subject: 'm1h-doc-b', roles: [ROLES.DOCTOR], hospitalId: hospitalB });
    pharmA = mintDevToken({ subject: 'm1h-pharm-a', roles: [ROLES.PHARMACIST], hospitalId: hospitalA });
    pharmB = mintDevToken({ subject: 'm1h-pharm-b', roles: [ROLES.PHARMACIST], hospitalId: hospitalB });
    adminA = mintDevToken({ subject: 'm1h-admin-a', roles: [ROLES.HOSPITAL_ADMIN], hospitalId: hospitalA });
    adminB = mintDevToken({ subject: 'm1h-admin-b', roles: [ROLES.HOSPITAL_ADMIN], hospitalId: hospitalB });
    patientTokenA1 = mintDevToken({
      subject: 'm1h-pat-a1',
      roles: [ROLES.PATIENT],
      hospitalId: hospitalA,
      patientId: patientA1,
    });
    invalidTenantToken = mintDevToken({
      subject: 'm1h-doc-bad-tenant',
      roles: [ROLES.DOCTOR],
      hospitalId: 'not-a-uuid',
    });

    const app = express();
    app.use(express.json());
    app.use('/api/analytics', analyticsRoutes);
    app.use('/api/prescriptions', prescriptionsRoutes);
    app.use('/api/prescriptions', prescriptionIntegrationRoutes);
    app.use('/api/patients', patientRoutes);
    app.use('/api/lab-reports', labReportRoutes);
    app.use('/api/pharmacy', pharmacyRoutes);
    app.use('/api/approvals', approvalRoutes);
    app.use('/api/versions', versioningRoutes);
    app.use('/api/clinical-assistant', clinicalAssistantRoutes);
    app.use('/api/scanner', scannerRoutes);
    app.use('/api/medgemma', medgemmaRoutes);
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

  it('H1: scopes analytics dashboard by hospital tenant and verified patient', async () => {
    const resA = await fetch(`${baseUrl}/api/analytics/dashboard`, { headers: auth(docA) });
    assert.equal(resA.status, 200);
    const dataA = (await resA.json()).data;
    assert.equal(dataA.totals.totalPrescriptions, 2);
    assert.equal(dataA.totals.totalAnalyses, 2);
    assert.deepEqual(dataA.riskDistribution, { low: 1, medium: 0, high: 1, critical: 0 });
    assert.deepEqual(dataA.topMedicines.map((m) => m.name).sort(), ['AlphaMed', 'BetaMed']);
    assert.deepEqual(dataA.recentHighRiskAnalyses.map((r) => r.patientName), ['Alpha Patient']);

    const resB = await fetch(`${baseUrl}/api/analytics/dashboard`, { headers: auth(docB) });
    assert.equal(resB.status, 200);
    const dataB = (await resB.json()).data;
    assert.equal(dataB.totals.totalPrescriptions, 1);
    assert.equal(dataB.totals.totalAnalyses, 1);
    assert.deepEqual(dataB.riskDistribution, { low: 0, medium: 0, high: 0, critical: 1 });
    assert.deepEqual(dataB.topMedicines.map((m) => m.name), ['GammaMed']);

    // Patient-level filter restricts aggregates to the verified patient's prescriptions.
    const patientScoped = await analyticsRepo.getDashboardAggregates({
      hospitalId: hospitalA,
      platformAdmin: false,
      strictMode: false,
      patientId: patientA1,
    });
    assert.equal(patientScoped.totals.total_analyses, 1);
    assert.equal(patientScoped.totals.total_prescriptions, 1);
    assert.deepEqual(patientScoped.topMedicines.map((m) => m.generic_name), ['AlphaMed']);

    const invalidTenant = await fetch(`${baseUrl}/api/analytics/dashboard`, {
      headers: auth(invalidTenantToken),
    });
    assert.equal(invalidTenant.status, 403);
    assert.equal((await invalidTenant.json()).error.code, 'CROSS_TENANT_ACCESS');
  });

  it('H2/H3: enforces tenant and patient scope on prescription integration, pharmacy, and lab reports', async () => {
    // Prescription integration: cross-tenant link/dispense/invoice are denied.
    const crossLink = await fetch(`${baseUrl}/api/prescriptions/${rx1}/link-patient`, {
      method: 'POST',
      headers: jsonAuth(docB),
      body: JSON.stringify({ patientId: patientB1 }),
    });
    assert.equal(crossLink.status, 403);

    const crossPatientLink = await fetch(`${baseUrl}/api/prescriptions/${rx1}/link-patient`, {
      method: 'POST',
      headers: jsonAuth(docA),
      body: JSON.stringify({ patientId: patientB1 }),
    });
    assert.equal(crossPatientLink.status, 403);

    const okLink = await fetch(`${baseUrl}/api/prescriptions/${rx1}/link-patient`, {
      method: 'POST',
      headers: jsonAuth(docA),
      body: JSON.stringify({ patientId: patientA1 }),
    });
    assert.equal(okLink.status, 200);

    const crossDispense = await fetch(`${baseUrl}/api/prescriptions/${rx1}/dispense`, {
      method: 'POST',
      headers: jsonAuth(pharmB),
      body: JSON.stringify({ medicineName: 'AlphaMed', quantityDispensed: 1 }),
    });
    assert.equal(crossDispense.status, 403);

    const dispenseRes = await fetch(`${baseUrl}/api/prescriptions/${rx2}/dispense`, {
      method: 'POST',
      headers: jsonAuth(pharmA),
      body: JSON.stringify({ medicineName: 'BetaMed', quantityDispensed: 1 }),
    });
    assert.equal(dispenseRes.status, 201);
    const dispensationId = (await dispenseRes.json()).data.id;

    const badDispUpdate = await fetch(`${baseUrl}/api/pharmacy/dispensations/${dispensationId}`, {
      method: 'PATCH',
      headers: jsonAuth(pharmA),
      body: JSON.stringify({ status: 'not-a-status' }),
    });
    assert.equal(badDispUpdate.status, 400);

    const crossDispUpdate = await fetch(`${baseUrl}/api/pharmacy/dispensations/${dispensationId}`, {
      method: 'PATCH',
      headers: jsonAuth(pharmB),
      body: JSON.stringify({ status: 'dispensed' }),
    });
    assert.equal(crossDispUpdate.status, 403);

    const crossInvoice = await fetch(`${baseUrl}/api/prescriptions/${rx1}/invoice`, {
      method: 'POST',
      headers: jsonAuth(adminB),
      body: JSON.stringify({}),
    });
    assert.equal(crossInvoice.status, 403);

    // Lab reports: validate target patient and prescription ownership before insert.
    const crossLab = await fetch(`${baseUrl}/api/lab-reports`, {
      method: 'POST',
      headers: jsonAuth(docA),
      body: JSON.stringify({ patientId: patientB1, testName: 'CBC', resultValue: '5.2' }),
    });
    assert.equal(crossLab.status, 403);

    const crossRxLab = await fetch(`${baseUrl}/api/lab-reports`, {
      method: 'POST',
      headers: jsonAuth(docA),
      body: JSON.stringify({ patientId: patientA1, prescriptionId: rx3, testName: 'CBC', resultValue: '5.2' }),
    });
    assert.equal(crossRxLab.status, 403);

    const mismatchLab = await fetch(`${baseUrl}/api/lab-reports`, {
      method: 'POST',
      headers: jsonAuth(docA),
      body: JSON.stringify({ patientId: patientA1, prescriptionId: rx2, testName: 'CBC', resultValue: '5.2' }),
    });
    assert.equal(mismatchLab.status, 400);

    const okLab = await fetch(`${baseUrl}/api/lab-reports`, {
      method: 'POST',
      headers: jsonAuth(docA),
      body: JSON.stringify({ patientId: patientA1, prescriptionId: rx1, testName: 'CBC', resultValue: '5.2' }),
    });
    assert.equal(okLab.status, 201);
    const labData = (await okLab.json()).data;
    assert.equal(labData.patientId, patientA1);

    const labRow = (await pool.query(`SELECT hospital_id FROM lab_reports WHERE id = $1`, [labData.id])).rows[0];
    assert.equal(labRow.hospital_id, hospitalA);

    const crossLabGet = await fetch(`${baseUrl}/api/lab-reports/${labData.id}`, { headers: auth(docB) });
    assert.equal(crossLabGet.status, 403);

    // Patient self-scope on patient record + lab report list is enforced at service level.
    const ownPatientList = await fetch(`${baseUrl}/api/patients`, {
      headers: auth(patientTokenA1),
    });
    // Patient role lacks patient:read by default; RBAC still denies before controller.
    assert.equal(ownPatientList.status, 403);
  });

  it('H2: enforces tenant, ownership, and validation on approvals and version history', async () => {
    const crossApprovalCreate = await fetch(`${baseUrl}/api/approvals`, {
      method: 'POST',
      headers: jsonAuth(adminB),
      body: JSON.stringify({ entityType: 'patient', entityId: patientA1, action: 'update', reason: 'cross' }),
    });
    assert.equal(crossApprovalCreate.status, 403);

    const createA = await fetch(`${baseUrl}/api/approvals`, {
      method: 'POST',
      headers: jsonAuth(docA),
      body: JSON.stringify({ entityType: 'patient', entityId: patientA1, action: 'update', reason: 'own request' }),
    });
    assert.equal(createA.status, 201);
    const approvalA = (await createA.json()).data;
    assert.equal(approvalA.hospital_id, hospitalA);

    const createB = await fetch(`${baseUrl}/api/approvals`, {
      method: 'POST',
      headers: jsonAuth(adminB),
      body: JSON.stringify({ entityType: 'patient', entityId: patientB1, action: 'update', reason: 'tenant B' }),
    });
    assert.equal(createB.status, 201);

    // Cross-tenant read/decision/escalation denied; queue is tenant-filtered.
    assert.equal((await fetch(`${baseUrl}/api/approvals/${approvalA.id}`, { headers: auth(adminB) })).status, 403);

    const queueA = await fetch(`${baseUrl}/api/approvals`, { headers: auth(adminA) });
    assert.equal(queueA.status, 200);
    const queueIds = (await queueA.json()).data.map((r) => r.id);
    assert.ok(queueIds.includes(approvalA.id));
    assert.ok(!queueIds.includes((await pool.query(
      `SELECT id FROM approval_requests WHERE entity_id = $1`, [patientB1]
    )).rows[0].id));

    // Separation of duties applies in dev auth mode too.
    const selfDecide = await fetch(`${baseUrl}/api/approvals/${approvalA.id}/decide`, {
      method: 'POST',
      headers: jsonAuth(docA),
      body: JSON.stringify({ decision: 'approve' }),
    });
    assert.equal(selfDecide.status, 403);

    const validDecide = await fetch(`${baseUrl}/api/approvals/${approvalA.id}/decide`, {
      method: 'POST',
      headers: jsonAuth(adminA),
      body: JSON.stringify({ decision: 'approve' }),
    });
    assert.equal(validDecide.status, 200);

    const badEscalation = await fetch(`${baseUrl}/api/approvals/${approvalA.id}/escalate`, {
      method: 'POST',
      headers: jsonAuth(adminA),
      body: JSON.stringify({ newRequiredRole: 123 }),
    });
    assert.equal(badEscalation.status, 400);

    // Version history is scoped to the owning tenant via the target entity.
    const historyA = await fetch(`${baseUrl}/api/versions/patient/${patientA1}`, { headers: auth(adminA) });
    assert.equal(historyA.status, 200);
    const versions = (await historyA.json()).data;
    assert.ok(versions.length >= 1);
    assert.equal(versions[0].hospital_id ?? versions[0].hospitalId ?? null, null);

    const crossHistory = await fetch(`${baseUrl}/api/versions/patient/${patientA1}`, { headers: auth(adminB) });
    assert.equal(crossHistory.status, 403);

    const badEntityType = await fetch(`${baseUrl}/api/versions/bogus/${patientA1}`, { headers: auth(adminA) });
    assert.equal(badEntityType.status, 400);

    const crossRestore = await fetch(`${baseUrl}/api/versions/patient/${patientA1}/1/restore`, {
      method: 'POST',
      headers: auth(adminB),
    });
    assert.equal(crossRestore.status, 403);

    const okRestore = await fetch(`${baseUrl}/api/versions/patient/${patientA1}/1/restore`, {
      method: 'POST',
      headers: auth(adminA),
    });
    assert.equal(okRestore.status, 200);
  });

  it('H2: enforces tenant/ownership on clinical assistant history, scanner, and MedGemma context IDs', async () => {
    const crossAssistant = await fetch(`${baseUrl}/api/clinical-assistant/query`, {
      method: 'POST',
      headers: jsonAuth(docA),
      body: JSON.stringify({ question: 'Any interaction?', prescriptionId: rx3 }),
    });
    assert.equal(crossAssistant.status, 403);

    const mismatchAssistant = await fetch(`${baseUrl}/api/clinical-assistant/query`, {
      method: 'POST',
      headers: jsonAuth(docA),
      body: JSON.stringify({ question: 'Any interaction?', prescriptionId: rx2, patientId: patientA1 }),
    });
    assert.equal(mismatchAssistant.status, 400);

    const okAssistant = await fetch(`${baseUrl}/api/clinical-assistant/query`, {
      method: 'POST',
      headers: jsonAuth(docA),
      body: JSON.stringify({ question: 'Check AlphaMed', prescriptionId: rx1, patientId: patientA1 }),
    });
    assert.equal(okAssistant.status, 201);
    const sessionId = (await okAssistant.json()).data.sessionId;

    assert.equal(
      (await fetch(`${baseUrl}/api/clinical-assistant/sessions/${sessionId}`, { headers: auth(docB) })).status,
      403
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/clinical-assistant/prescriptions/${rx1}`, { headers: auth(docB) })).status,
      403
    );

    const crossQrGen = await fetch(`${baseUrl}/api/scanner/qr/patients/${patientB1}`, {
      method: 'POST',
      headers: auth(docA),
    });
    assert.equal(crossQrGen.status, 403);

    const qrGen = await fetch(`${baseUrl}/api/scanner/qr/patients/${patientA1}`, {
      method: 'POST',
      headers: auth(docA),
    });
    assert.equal(qrGen.status, 201);
    const qrToken = (await qrGen.json()).data.token;

    const crossQrLookup = await fetch(`${baseUrl}/api/scanner/qr/lookup`, {
      method: 'POST',
      headers: jsonAuth(docB),
      body: JSON.stringify({ token: qrToken }),
    });
    assert.equal(crossQrLookup.status, 403);

    const okQrLookup = await fetch(`${baseUrl}/api/scanner/qr/lookup`, {
      method: 'POST',
      headers: jsonAuth(docA),
      body: JSON.stringify({ token: qrToken }),
    });
    assert.equal(okQrLookup.status, 200);

    const crossRxQr = await fetch(`${baseUrl}/api/scanner/qr/prescriptions/${rx1}`, {
      method: 'POST',
      headers: auth(docB),
    });
    assert.equal(crossRxQr.status, 403);

    const crossMedGemma = await fetch(`${baseUrl}/api/medgemma/query`, {
      method: 'POST',
      headers: jsonAuth(docA),
      body: JSON.stringify({ question: 'Review AlphaMed', context: { patientId: patientB1 } }),
    });
    assert.equal(crossMedGemma.status, 403);

    const okMedGemma = await fetch(`${baseUrl}/api/medgemma/query`, {
      method: 'POST',
      headers: jsonAuth(docA),
      body: JSON.stringify({ question: 'Review AlphaMed', context: { patientId: patientA1 } }),
    });
    assert.equal(okMedGemma.status, 200);

    const missingUpload = await fetch(
      `${baseUrl}/api/medgemma/analyze-ocr/11111111-1111-4111-8111-111111111111`,
      { method: 'POST', headers: jsonAuth(docA), body: JSON.stringify({}) }
    );
    assert.equal(missingUpload.status, 404);
  });

  it('H4: supports patientId filtering on prescriptions with tenant and patient isolation', async () => {
    const filteredA2 = await fetch(`${baseUrl}/api/prescriptions?patientId=${patientA2}`, {
      headers: auth(docA),
    });
    assert.equal(filteredA2.status, 200);
    assert.deepEqual((await filteredA2.json()).data.map((r) => r.id), [rx2]);

    const filteredB1 = await fetch(`${baseUrl}/api/prescriptions?patientId=${patientB1}`, {
      headers: auth(docB),
    });
    assert.equal(filteredB1.status, 200);
    assert.deepEqual((await filteredB1.json()).data.map((r) => r.id), [rx3]);

    const crossTenantFilter = await fetch(`${baseUrl}/api/prescriptions?patientId=${patientB1}`, {
      headers: auth(docA),
    });
    assert.equal(crossTenantFilter.status, 200);
    assert.deepEqual((await crossTenantFilter.json()).data, []);

    const invalidFilter = await fetch(`${baseUrl}/api/prescriptions?patientId=not-a-uuid`, {
      headers: auth(docA),
    });
    assert.equal(invalidFilter.status, 400);

    const ownList = await fetch(`${baseUrl}/api/prescriptions`, { headers: auth(patientTokenA1) });
    assert.equal(ownList.status, 200);
    assert.deepEqual((await ownList.json()).data.map((r) => r.id), [rx1]);

    const ownFilter = await fetch(`${baseUrl}/api/prescriptions?patientId=${patientA1}`, {
      headers: auth(patientTokenA1),
    });
    assert.equal(ownFilter.status, 200);
    assert.deepEqual((await ownFilter.json()).data.map((r) => r.id), [rx1]);

    const otherPatientFilter = await fetch(`${baseUrl}/api/prescriptions?patientId=${patientA2}`, {
      headers: auth(patientTokenA1),
    });
    assert.equal(otherPatientFilter.status, 403);
  });

  it('M9: approval queue paginates and filters by all caller roles (not just the first)', async () => {
    const insertApproval = async (requiredRole) => (await pool.query(
      `INSERT INTO approval_requests
         (entity_type, entity_id, action, required_role, status, hospital_id)
       VALUES ('patient', $1, 'update', $2, 'pending', $3)
       RETURNING id`,
      [patientA1, requiredRole, hospitalA]
    )).rows[0].id;

    const doctorRoleId = await insertApproval(ROLES.DOCTOR);
    const adminRoleId = await insertApproval(ROLES.HOSPITAL_ADMIN);
    const pharmacistRoleId = await insertApproval(ROLES.PHARMACIST);

    await pool.query(
      `INSERT INTO users (full_name, email, role, keycloak_subject_id, hospital_id)
       VALUES ('M1H Multi Role', 'm1h-multi-role@test.local', 'doctor', 'm1h-multi-role', $1)`,
      [hospitalA]
    );
    const multiRoleToken = mintDevToken({
      subject: 'm1h-multi-role',
      roles: [ROLES.DOCTOR, ROLES.HOSPITAL_ADMIN],
      hospitalId: hospitalA,
    });

    const fullRes = await fetch(`${baseUrl}/api/approvals?limit=100`, {
      headers: auth(multiRoleToken),
    });
    assert.equal(fullRes.status, 200);
    const fullBody = await fullRes.json();
    const fullIds = fullBody.data.map((r) => r.id);
    assert.ok(fullIds.includes(doctorRoleId), 'queue should include requests matching caller doctor role');
    assert.ok(fullIds.includes(adminRoleId), 'queue should include requests matching caller hospital_admin role');
    assert.ok(!fullIds.includes(pharmacistRoleId), 'queue should exclude roles the caller does not hold');
    assert.ok(fullBody.pagination);
    assert.equal(fullBody.pagination.page, 1);
    assert.equal(fullBody.pagination.limit, 100);
    assert.ok(fullBody.pagination.total >= 2);
    assert.equal(fullBody.pagination.totalPages, Math.ceil(fullBody.pagination.total / 100));

    const pagedRes = await fetch(`${baseUrl}/api/approvals?page=1&limit=1`, {
      headers: auth(multiRoleToken),
    });
    assert.equal(pagedRes.status, 200);
    const pagedBody = await pagedRes.json();
    assert.equal(pagedBody.data.length, 1);
    assert.equal(pagedBody.pagination.page, 1);
    assert.equal(pagedBody.pagination.limit, 1);
    assert.equal(pagedBody.pagination.total, fullBody.pagination.total);
    assert.equal(pagedBody.pagination.totalPages, fullBody.pagination.total);

    const invalidStatus = await fetch(`${baseUrl}/api/approvals?status=bogus`, {
      headers: auth(multiRoleToken),
    });
    assert.equal(invalidStatus.status, 400);
  });
});
