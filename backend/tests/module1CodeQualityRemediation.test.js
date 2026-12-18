import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

import pool, { checkDbConnection } from '../src/config/db.js';
import { ROLES } from '../src/config/roles.js';
import { mintDevToken } from '../src/services/keycloakAdapter.service.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { requestContextMiddleware } from '../src/middleware/requestContext.js';
import { createRateLimiter } from '../src/middleware/rateLimiters.js';
import appointmentsRoutes from '../src/routes/appointments.routes.js';
import {
  validatePagination,
  validateTimelineQuery,
  validatePrescriptionListQuery,
  validateLabReportCreate,
  validateSearchQuery,
  validateInvoiceStatusUpdate,
  validateInvoiceListQuery,
  validateInvoiceCreate,
  validateDispensationUpdate,
} from '../src/middleware/validate.js';
import {
  validateClinicalAssistantQuery,
  validateApprovalQueueQuery,
  validateApprovalEscalation,
  validateBiometricAuthVerify,
  validateRoleNameParam,
  validateRoleAssignBody,
  validateEntityTypeParam,
  validateVersionNumberParam,
  validateVersionDiffQuery,
} from '../src/middleware/validateWorkflow.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_DIR = path.resolve(__dirname, '../src');

function listJsFiles(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listJsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) files.push(full);
  }
  return files;
}

function runValidator(mw, req) {
  let err = null;
  let nextCalled = false;
  mw(req, {}, (e) => {
    if (e) err = e;
    else nextCalled = true;
  });
  return { err, nextCalled };
}

const UUID_A = '11111111-1111-4111-8111-111111111111';

describe('Module 1 code-quality remediation (M1, M2, M3, M6, M8)', () => {
  it('M1: controllers and services do not issue SQL directly outside documented infrastructure allowlist', () => {
    const allowed = new Set([
      path.join(SRC_DIR, 'services', 'audit.service.js'),
      path.join(SRC_DIR, 'services', 'tenantGuard.service.js'),
      path.join(SRC_DIR, 'services', 'tokenRevocation.service.js'),
    ]);
    const rawQueryRe = /\b(?:pool|dbPool|defaultPool|dbRunner|client)\s*\.\s*query\s*\(/;
    const dbQueryRe = /\bdbQuery\s*\(/;
    const violations = [];

    for (const dirName of ['controllers', 'services']) {
      for (const file of listJsFiles(path.join(SRC_DIR, dirName))) {
        if (allowed.has(file)) continue;
        const source = fs.readFileSync(file, 'utf8');
        const lines = source.split(/\r?\n/);
        lines.forEach((line, idx) => {
          if (rawQueryRe.test(line) || dbQueryRe.test(line)) {
            violations.push(`${path.relative(SRC_DIR, file)}:${idx + 1}: ${line.trim()}`);
          }
        });
      }
    }

    assert.deepEqual(violations, [], `Raw SQL found outside repositories:\n${violations.join('\n')}`);
  });

  it('M2: mounts authLimiter on both /api/auth and /api/rbac and returns requestId on 429', async () => {
    const appSource = fs.readFileSync(path.join(SRC_DIR, 'app.js'), 'utf8');
    assert.match(appSource, /app\.use\('\/api\/auth',\s*authLimiter\)/);
    assert.match(appSource, /app\.use\('\/api\/rbac',\s*authLimiter\)/);
    assert.match(appSource, /app\.use\('\/api\/invoices',\s*billingRoutes\)/);
    assert.match(appSource, /app\.use\('\/api\/billing',\s*billingRoutes\)/);

    const app = express();
    app.use(requestContextMiddleware);
    app.use('/api/rbac', createRateLimiter({ windowMs: 60000, max: 1, message: 'Test limit reached.' }));
    app.get('/api/rbac/ping', (req, res) => res.json({ success: true }));
    app.use(errorHandler);

    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address();
    const url = `http://127.0.0.1:${port}/api/rbac/ping`;
    try {
      const first = await fetch(url);
      assert.equal(first.status, 200);
      const second = await fetch(url);
      assert.equal(second.status, 429);
      assert.ok(second.headers.get('retry-after'));
      const body = await second.json();
      assert.equal(body.success, false);
      assert.equal(body.error.code, 'RATE_LIMIT_EXCEEDED');
      assert.equal(body.error.requestId, second.headers.get('x-request-id'));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('M3: rejects malformed pagination, filters, dates, IDs, enums, and payload limits across validators', () => {
    const cases = [
      // pagination
      { name: 'pagination defaults', mw: validatePagination, req: { query: {} }, valid: true },
      {
        name: 'pagination valid values',
        mw: validatePagination,
        req: { query: { page: '2', limit: '50' } },
        valid: true,
        check: (req) => assert.deepEqual(req.pagination, { page: 2, limit: 50, offset: 50 }),
      },
      { name: 'pagination zero page', mw: validatePagination, req: { query: { page: '0' } }, valid: false },
      { name: 'pagination limit > 100', mw: validatePagination, req: { query: { limit: '101' } }, valid: false },
      { name: 'pagination fractional limit', mw: validatePagination, req: { query: { limit: '1.5' } }, valid: false },
      // search
      { name: 'search valid filters', mw: validateSearchQuery, req: { query: { q: 'aspirin', riskLevel: 'high', dateFrom: '2026-01-01', dateTo: '2026-02-01' } }, valid: true },
      { name: 'search invalid riskLevel', mw: validateSearchQuery, req: { query: { riskLevel: 'extreme' } }, valid: false },
      { name: 'search impossible date', mw: validateSearchQuery, req: { query: { dateFrom: '2026-02-30' } }, valid: false },
      { name: 'search reversed date range', mw: validateSearchQuery, req: { query: { dateFrom: '2026-02-01', dateTo: '2026-01-01' } }, valid: false },
      { name: 'search overlong q', mw: validateSearchQuery, req: { query: { q: 'a'.repeat(201) } }, valid: false },
      // timeline
      { name: 'timeline valid types', mw: validateTimelineQuery, req: { query: { types: 'lab_report,billing_invoice' } }, valid: true },
      { name: 'timeline invalid types', mw: validateTimelineQuery, req: { query: { types: 'bogus' } }, valid: false },
      // prescriptions
      { name: 'prescription list patientId valid', mw: validatePrescriptionListQuery, req: { query: { patientId: UUID_A } }, valid: true },
      { name: 'prescription list patientId invalid', mw: validatePrescriptionListQuery, req: { query: { patientId: 'not-uuid' } }, valid: false },
      // lab reports
      {
        name: 'lab report valid',
        mw: validateLabReportCreate,
        req: { body: { patientId: UUID_A, testName: 'CBC', resultValue: '5.2', reportDate: '2026-03-01' } },
        valid: true,
      },
      {
        name: 'lab report invalid date',
        mw: validateLabReportCreate,
        req: { body: { patientId: UUID_A, testName: 'CBC', resultValue: '5.2', reportDate: '2026-02-30' } },
        valid: false,
      },
      {
        name: 'lab report invalid patientId',
        mw: validateLabReportCreate,
        req: { body: { patientId: 'bad', testName: 'CBC', resultValue: '5.2' } },
        valid: false,
      },
      // invoices
      {
        name: 'invoice create valid',
        mw: validateInvoiceCreate,
        req: {
          body: {
            patientId: UUID_A,
            currency: 'USD',
            taxRate: 0.1,
            dueDate: '2026-12-31',
            lineItems: [{ description: 'Consultation', quantity: 1, unitPrice: 25, itemType: 'consultation' }],
          },
        },
        valid: true,
      },
      {
        name: 'invoice create invalid dueDate',
        mw: validateInvoiceCreate,
        req: {
          body: {
            patientId: UUID_A,
            dueDate: '2026-13-01',
            lineItems: [{ description: 'Consultation', quantity: 1, unitPrice: 25 }],
          },
        },
        valid: false,
      },
      {
        name: 'invoice create empty lineItems',
        mw: validateInvoiceCreate,
        req: { body: { patientId: UUID_A, lineItems: [] } },
        valid: false,
      },
      {
        name: 'invoice create invalid line item type',
        mw: validateInvoiceCreate,
        req: { body: { patientId: UUID_A, lineItems: [{ description: 'X', quantity: 1, unitPrice: 1, itemType: 'bogus' }] } },
        valid: false,
      },
      { name: 'invoice status valid', mw: validateInvoiceStatusUpdate, req: { body: { status: 'paid' } }, valid: true },
      { name: 'invoice status empty body', mw: validateInvoiceStatusUpdate, req: { body: {} }, valid: false },
      { name: 'invoice status invalid', mw: validateInvoiceStatusUpdate, req: { body: { status: 'bogus' } }, valid: false },
      { name: 'invoice status negative amount', mw: validateInvoiceStatusUpdate, req: { body: { amountPaid: -1 } }, valid: false },
      { name: 'invoice list valid', mw: validateInvoiceListQuery, req: { query: { status: 'pending', patientId: UUID_A } }, valid: true },
      { name: 'invoice list invalid status', mw: validateInvoiceListQuery, req: { query: { status: 'bogus' } }, valid: false },
      { name: 'invoice list overlong search', mw: validateInvoiceListQuery, req: { query: { search: 'x'.repeat(121) } }, valid: false },
      // pharmacy
      { name: 'dispensation update valid', mw: validateDispensationUpdate, req: { body: { status: 'dispensed' } }, valid: true },
      { name: 'dispensation update empty', mw: validateDispensationUpdate, req: { body: {} }, valid: false },
      { name: 'dispensation update invalid status', mw: validateDispensationUpdate, req: { body: { status: 'bogus' } }, valid: false },
      { name: 'dispensation update invalid date', mw: validateDispensationUpdate, req: { body: { dispensedAt: 'not-a-date' } }, valid: false },
      // approvals
      { name: 'approval queue valid', mw: validateApprovalQueueQuery, req: { query: { status: 'pending', entityType: 'patient' } }, valid: true },
      { name: 'approval queue invalid status', mw: validateApprovalQueueQuery, req: { query: { status: 'bogus' } }, valid: false },
      { name: 'approval queue invalid entityType', mw: validateApprovalQueueQuery, req: { query: { entityType: 'bogus' } }, valid: false },
      { name: 'approval escalation valid role', mw: validateApprovalEscalation, req: { body: { newRequiredRole: 'admin' } }, valid: true },
      { name: 'approval escalation invalid role', mw: validateApprovalEscalation, req: { body: { newRequiredRole: 'wizard' } }, valid: false },
      { name: 'approval escalation overlong note', mw: validateApprovalEscalation, req: { body: { note: 'x'.repeat(2001) } }, valid: false },
      // biometrics
      {
        name: 'biometric verify valid',
        mw: validateBiometricAuthVerify,
        req: { body: { credentialId: 'cred_1', challengeId: UUID_A, signature: 'sig' } },
        valid: true,
      },
      {
        name: 'biometric verify invalid challenge',
        mw: validateBiometricAuthVerify,
        req: { body: { credentialId: 'cred_1', challengeId: 'bad', signature: 'sig' } },
        valid: false,
      },
      {
        name: 'biometric verify invalid credential',
        mw: validateBiometricAuthVerify,
        req: { body: { credentialId: 'bad credential', challengeId: UUID_A, signature: 'sig' } },
        valid: false,
      },
      // rbac
      { name: 'role param valid', mw: validateRoleNameParam, req: { params: { roleName: 'admin' } }, valid: true },
      { name: 'role param invalid', mw: validateRoleNameParam, req: { params: { roleName: 'bogus' } }, valid: false },
      { name: 'role body valid', mw: validateRoleAssignBody, req: { body: { roleName: 'doctor' } }, valid: true },
      { name: 'role body invalid', mw: validateRoleAssignBody, req: { body: { roleName: 'bogus' } }, valid: false },
      // versions
      { name: 'version entityType valid', mw: validateEntityTypeParam, req: { params: { entityType: 'patient' } }, valid: true },
      { name: 'version entityType invalid', mw: validateEntityTypeParam, req: { params: { entityType: 'bogus' } }, valid: false },
      { name: 'version number valid', mw: validateVersionNumberParam, req: { params: { versionNumber: '3' } }, valid: true },
      { name: 'version number zero', mw: validateVersionNumberParam, req: { params: { versionNumber: '0' } }, valid: false },
      { name: 'version diff valid', mw: validateVersionDiffQuery, req: { query: { from: '1', to: '2' } }, valid: true },
      { name: 'version diff missing to', mw: validateVersionDiffQuery, req: { query: { from: '1' } }, valid: false },
      // clinical assistant canonical field
      { name: 'clinical assistant canonical question', mw: validateClinicalAssistantQuery, req: { body: { question: 'Check interactions' } }, valid: true },
      { name: 'clinical assistant legacy query rejected', mw: validateClinicalAssistantQuery, req: { body: { query: 'Check interactions' } }, valid: false },
      { name: 'clinical assistant invalid prescriptionId', mw: validateClinicalAssistantQuery, req: { body: { question: 'Check', prescriptionId: 'bad' } }, valid: false },
    ];

    for (const testCase of cases) {
      const { err, nextCalled } = runValidator(testCase.mw, testCase.req);
      if (testCase.valid) {
        assert.equal(nextCalled, true, `${testCase.name} should be valid but got: ${err?.message}`);
        assert.equal(err, null, testCase.name);
        testCase.check?.(testCase.req);
      } else {
        assert.equal(nextCalled, false, `${testCase.name} should be rejected`);
        assert.equal(err?.statusCode, 400, `${testCase.name} should produce 400, got: ${err?.message}`);
      }
    }
  });

  it('M6: request timeout sends a single 504 response and ignores late writes', async () => {
    const previousTimeout = process.env.REQUEST_TIMEOUT_MS;
    process.env.REQUEST_TIMEOUT_MS = '2000';
    const app = express();
    app.use(requestContextMiddleware);
    app.get('/slow', async (req, res) => {
      await new Promise((resolve) => setTimeout(resolve, 2300));
      res.json({ late: true });
    });
    app.get('/fast', (req, res) => res.json({ ok: true }));

    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;
    try {
      const slow = await fetch(`${base}/slow`);
      assert.equal(slow.status, 504);
      const body = await slow.json();
      assert.equal(body.success, false);
      assert.equal(body.error.code, 'GATEWAY_TIMEOUT');
      // Wait for the timed-out handler to finish its late res.json call.
      await new Promise((resolve) => setTimeout(resolve, 500));
      const fast = await fetch(`${base}/fast`);
      assert.equal(fast.status, 200);
      assert.deepEqual(await fast.json(), { ok: true });
    } finally {
      await new Promise((resolve) => server.close(resolve));
      if (previousTimeout === undefined) delete process.env.REQUEST_TIMEOUT_MS;
      else process.env.REQUEST_TIMEOUT_MS = previousTimeout;
    }
  });

  describe('M8: GET /api/appointments/:id returns a single appointment object', () => {
    let server;
    let baseUrl;
    let token;
    let appointmentId;

    before(async () => {
      process.env.AUTH_ENABLED = 'true';
      process.env.NODE_ENV = 'test';
      delete process.env.KEYCLOAK_JWKS_URI;
      await checkDbConnection();

      const hospitalId = (await pool.query(
        `INSERT INTO hospitals (code, name) VALUES ('M1-M8-A', 'M8 Hospital A') RETURNING id`
      )).rows[0].id;
      const patientId = (await pool.query(
        `INSERT INTO patients (mrn, full_name, gender, hospital_id)
         VALUES ('MRN-M1-M8-1', 'M8 Patient', 'female', $1) RETURNING id`,
        [hospitalId]
      )).rows[0].id;
      const doctorId = (await pool.query(
        `INSERT INTO doctors (tenant_id, full_name, specialty)
         VALUES ($1, 'M8 Doctor', 'cardiology') RETURNING id`,
        [hospitalId]
      )).rows[0].id;
      appointmentId = (await pool.query(
        `INSERT INTO appointments

           (tenant_id, patient_id, doctor_id, appointment_date, appointment_time, status, reason)
         VALUES ($1, $2, $3, '2026-12-25', '10:00 AM', 'confirmed', 'M8 check')
         RETURNING id`,
        [hospitalId, patientId, doctorId]
      )).rows[0].id;

      await pool.query(
        `INSERT INTO users (full_name, email, role, keycloak_subject_id, hospital_id)
         VALUES ('M8 Admin', 'm1-m8-admin@test.local', 'admin', 'm1-m8-admin', $1)`,
        [hospitalId]
      );
      token = mintDevToken({ subject: 'm1-m8-admin', roles: [ROLES.ADMIN], hospitalId });

      const app = express();
      app.use(express.json());
      app.use('/api/appointments', appointmentsRoutes);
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

    it('returns an object (not an array) for GET /api/appointments/:id while list stays an array', async () => {
      const headers = { Authorization: `Bearer ${token}` };
      const single = await fetch(`${baseUrl}/api/appointments/${appointmentId}`, { headers });
      assert.equal(single.status, 200);
      const singleBody = await single.json();
      assert.equal(singleBody.success, true);
      assert.ok(singleBody.data && !Array.isArray(singleBody.data));
      assert.equal(singleBody.data.id, appointmentId);
      assert.equal(singleBody.data.doctorName, 'M8 Doctor');

      const list = await fetch(`${baseUrl}/api/appointments`, { headers });
      assert.equal(list.status, 200);
      const listBody = await list.json();
      assert.ok(Array.isArray(listBody.data));
      assert.ok(listBody.data.some((a) => a.id === appointmentId));
    });
  });
});
