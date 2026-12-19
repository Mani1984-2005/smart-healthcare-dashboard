import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import pool from '../src/config/db.js';
import {
  sanitizeCsvCell,
  toCsv,
  toJsonBackup,
  resolveExportFormat,
} from '../src/utils/dataExport.js';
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
};

const originalPoolQuery = pool.query;

function restoreState() {
  pool.query = originalPoolQuery;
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
  const { port } = server.address();
  try {
    await runFn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

describe('Offline Backup Export Utility & Protected Export Endpoints', () => {
  afterEach(restoreState);

  it('neutralizes CSV spreadsheet formula injection and handles RFC 4180 quoting', () => {
    assert.equal(sanitizeCsvCell('=SUM(A1:A5)'), `"'=SUM(A1:A5)"`);
    assert.equal(sanitizeCsvCell('+cmd|"/C calc"!A0'), '"\'+cmd|""/C calc""!A0"');
    assert.equal(sanitizeCsvCell('-1+1'), `"'-1+1"`);
    assert.equal(sanitizeCsvCell('@HYPERLINK("http://evil")'), `"'@HYPERLINK(""http://evil"")"`);
    assert.equal(sanitizeCsvCell(['Penicillin', 'Sulfa']), '"Penicillin; Sulfa"');
    assert.equal(sanitizeCsvCell(null), '""');

    const csv = toCsv(
      [{ name: 'Doe, "Jane"', note: '=1+1\nLine2' }],
      [
        { key: 'name', header: 'Name' },
        { key: 'note', header: 'Note' },
      ]
    );
    const lines = csv.split('\r\n');
    assert.equal(lines[0], '"Name","Note"');
    assert.equal(lines[1], '"Doe, ""Jane""","\'=1+1\nLine2"');
  });

  it('builds structured JSON backup envelopes and rejects unsupported formats', () => {
    const raw = toJsonBackup({ resource: 'patients', records: [{ id: '1' }], filters: { search: 'doe' } });
    const parsed = JSON.parse(raw);
    assert.equal(parsed.schemaVersion, '1.0');
    assert.equal(parsed.resource, 'patients');
    assert.equal(parsed.recordCount, 1);
    assert.ok(parsed.exportedAt);

    assert.equal(resolveExportFormat('CSV'), 'csv');
    assert.equal(resolveExportFormat('json'), 'json');
    assert.throws(() => resolveExportFormat('xml'), (err) => err.statusCode === 400);
  });

  it('enforces authentication, fail-closed production, and RBAC on all export routes', async () => {
    process.env.AUTH_ENABLED = 'true';
    process.env.NODE_ENV = 'test';
    delete process.env.KEYCLOAK_JWKS_URI;

    const labToken = mintDevToken({ subject: 'lab-1', roles: [ROLES.LAB_TECHNICIAN] });

    await withServer(async (baseUrl) => {
      // Unauthenticated -> 401
      const unauth = await fetch(`${baseUrl}/api/patients/export?format=csv`);
      assert.equal(unauth.status, 401);

      // Lab technician lacks PRESCRIPTION_READ -> 403 on prescription exports
      const forbiddenRx = await fetch(`${baseUrl}/api/prescriptions/export?format=json`, {
        headers: { Authorization: `Bearer ${labToken}` },
      });
      assert.equal(forbiddenRx.status, 403);

      const forbiddenOcr = await fetch(`${baseUrl}/api/prescription-uploads/export?format=csv`, {
        headers: { Authorization: `Bearer ${labToken}` },
      });
      assert.equal(forbiddenOcr.status, 403);

      // Production with AUTH_ENABLED=false -> 503 AUTH_REQUIRED
      process.env.AUTH_ENABLED = 'false';
      process.env.NODE_ENV = 'production';
      const prodFailClosed = await fetch(`${baseUrl}/api/patients/export?format=csv`);
      assert.equal(prodFailClosed.status, 503);
      const prodJson = await prodFailClosed.json();
      assert.equal(prodJson.error.code, 'AUTH_REQUIRED');
    });
  });

  it('streams CSV and JSON backups with safe headers and zero internal disk paths', async () => {
    process.env.AUTH_ENABLED = 'true';
    process.env.NODE_ENV = 'test';
    delete process.env.KEYCLOAK_JWKS_URI;

    const hospRes = await pool.query(
      `INSERT INTO hospitals (code, name) VALUES ('EXP-HOSP-1', 'Export Hospital') RETURNING id`
    );
    const exportHospitalId = hospRes.rows[0].id;
    // Seed the real user row the mocked token subject maps to, so FK-checked
    // writes (audit logs, hospital binding) behave as they do in production.
    await pool.query(
      `INSERT INTO users (id, full_name, email, role)
       VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Dr. Export', 'doc@hospital.local', 'doctor')
       ON CONFLICT (id) DO NOTHING`
    );
    const doctorToken = mintDevToken({
      subject: 'doc-export',
      roles: [ROLES.DOCTOR],
      hospitalId: exportHospitalId,
    });

    const origQuery = pool.query.bind(pool);
    pool.query = async (sql, params) => {
      const text = String(sql);
      if (text.includes('FROM users') || text.includes('INTO users')) {
        return {
          rows: [
            {
              id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              external_subject: 'doc-export',
              email: 'doc@hospital.local',
              full_name: 'Dr. Export',
            },
          ],
        };
      }
      if (text.includes('FROM user_roles')) {
        return { rows: [{ name: ROLES.DOCTOR }] };
      }
      if (text.includes('FROM patients')) {
        if (text.includes('COUNT(*)')) return { rows: [{ total: 1 }] };
        return {
          rows: [
            {
              id: '11111111-1111-4111-8111-111111111111',
              mrn: 'MRN-000001',
              full_name: '=CMD|calc',
              date_of_birth: '1990-05-10',
              gender: 'female',
              phone: '+91-9000000001',
              email: 'patient@example.com',
              address: 'Hyderabad',
              blood_type: 'O+',
              known_allergies: ['Penicillin'],
              chronic_conditions: ['Hypertension'],
              primary_physician: 'Dr. Rao',
              emergency_contact_name: 'Kiran',
              emergency_contact_phone: '+91-9000000002',
              is_active: true,
              created_at: '2026-01-01T00:00:00.000Z',
              updated_at: '2026-01-01T00:00:00.000Z',
            },
          ],
        };
      }
      if (text.includes('FROM prescriptions')) {
        return {
          rows: [
            {
              id: '22222222-2222-4222-8222-222222222222',
              original_filename: 'rx-sample.pdf',
              stored_filename: 'secret-disk-name.pdf',
              file_path: '/var/private/secret-disk-name.pdf',
              preprocessed_path: '/tmp/secret-pre.png',
              file_size_bytes: 2048,
              mime_type: 'application/pdf',
              upload_source: 'upload',
              status: 'ocr_complete',
              raw_ocr_text: 'Metformin 500mg BD',
              ocr_confidence: 92.5,
              ocr_engine: 'paddleocr',
              ocr_language: 'eng',
              created_at: '2026-01-02T00:00:00.000Z',
              updated_at: '2026-01-02T00:00:00.000Z',
            },
          ],
        };
      }
      if (text.includes('FROM prescription_uploads')) {
        if (text.includes('COUNT(*)')) return { rows: [{ total: 1 }] };
        return {
          rows: [
            {
              id: '33333333-3333-4333-8333-333333333333',
              original_filename: 'scan.png',
              stored_filename: 'private-stored-file.png',
              file_size_bytes: 4096,
              mime_type: 'image/png',
              upload_source: 'camera',
              status: 'ocr_complete',
              raw_ocr_text: 'Amlodipine 5mg OD',
              ocr_confidence: 88.0,
              ocr_engine: 'paddleocr',
              created_at: '2026-01-03T00:00:00.000Z',
              updated_at: '2026-01-03T00:00:00.000Z',
            },
          ],
        };
      }
      // Unmatched SQL (RBAC permission reads, hospital binding, audit writes)
      // falls through to the real database so tenant/RBAC middleware behave
      // exactly as they do in production.
      return origQuery(sql, params);
    };

    await withServer(async (baseUrl) => {
      // 1. Patients CSV
      const pCsv = await fetch(`${baseUrl}/api/patients/export?format=csv`, {
        headers: { Authorization: `Bearer ${doctorToken}` },
      });
      assert.equal(pCsv.status, 200);
      assert.match(pCsv.headers.get('content-type'), /text\/csv/);
      assert.match(pCsv.headers.get('content-disposition'), /attachment; filename="medicare-patients-backup-.*\.csv"/);
      assert.equal(pCsv.headers.get('cache-control'), 'private, no-store');
      assert.equal(pCsv.headers.get('x-content-type-options'), 'nosniff');
      const pCsvText = await pCsv.text();
      assert.match(pCsvText, /'=CMD\|calc/);

      // 2. Prescriptions JSON (must NOT leak file_path or stored_filename)
      const rxJsonRes = await fetch(`${baseUrl}/api/prescriptions/export?format=json`, {
        headers: { Authorization: `Bearer ${doctorToken}` },
      });
      assert.equal(rxJsonRes.status, 200);
      assert.match(rxJsonRes.headers.get('content-type'), /application\/json/);
      const rxText = await rxJsonRes.text();
      assert.doesNotMatch(rxText, /secret-disk-name\.pdf/);
      assert.doesNotMatch(rxText, /\/var\/private\//);
      const rxParsed = JSON.parse(rxText);
      assert.equal(rxParsed.resource, 'prescriptions');
      assert.equal(rxParsed.recordCount, 1);

      // 3. OCR Prescription Uploads JSON (must include AI OCR disclaimer, zero stored_filename)
      const ocrRes = await fetch(`${baseUrl}/api/prescription-uploads/export?format=json`, {
        headers: { Authorization: `Bearer ${doctorToken}` },
      });
      assert.equal(ocrRes.status, 200);
      const ocrText = await ocrRes.text();
      assert.doesNotMatch(ocrText, /private-stored-file\.png/);
      const ocrParsed = JSON.parse(ocrText);
      assert.equal(ocrParsed.resource, 'prescription_uploads');
      assert.match(ocrParsed.filters.disclaimer, /Machine-extracted AI OCR output/i);

      // 4. Invalid format rejected with 400
      const badFmt = await fetch(`${baseUrl}/api/patients/export?format=xml`, {
        headers: { Authorization: `Bearer ${doctorToken}` },
      });
      assert.equal(badFmt.status, 400);
    });
  });
});
