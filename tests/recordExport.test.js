import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  sanitizeCsvCell,
  toCsv,
  buildPatientsCsv,
  buildPatientsJsonBackup,
  buildPrescriptionsCsv,
  buildPrescriptionsJsonBackup,
  buildPrescriptionUploadsCsv,
  buildPrescriptionUploadsJsonBackup,
  buildBackupFilename,
  OCR_BACKUP_DISCLAIMER,
} from '../src/utils/recordExport.js';

describe('Frontend Offline Backup Export Utilities & UI Wiring', () => {
  it('sanitizes formula-injection prefixes and escapes RFC 4180 CSV cells', () => {
    assert.equal(sanitizeCsvCell('=SUM(A1:A3)'), `"'=SUM(A1:A3)"`);
    assert.equal(sanitizeCsvCell('+cmd'), `"'+cmd"`);
    assert.equal(sanitizeCsvCell('-100'), `"'-100"`);
    assert.equal(sanitizeCsvCell('@evil'), `"'@evil"`);
    assert.equal(sanitizeCsvCell('Jane "MD" Doe'), '"Jane ""MD"" Doe"');
    assert.equal(sanitizeCsvCell(null), '""');
    assert.equal(sanitizeCsvCell(['Penicillin', 'Latex']), '"Penicillin; Latex"');
  });

  it('generates CSV and structured JSON backups for patients', () => {
    const patients = [
      {
        id: 'PAT-101',
        mrn: 'MRN-000101',
        name: '=HYPERLINK("http://bad")',
        gender: 'Female',
        phone: '+91-9876543210',
        email: 'pat@example.com',
        disease: 'Hypertension',
        bloodGroup: 'A+',
        allergies: 'Penicillin',
        status: 'Active',
        registeredDate: '2026-04-01',
      },
    ];

    const csv = buildPatientsCsv(patients);
    assert.match(csv, /"MRN","Full Name"/);
    assert.match(csv, /'=HYPERLINK\(""http:\/\/bad""\)/);
    assert.match(csv, /'\+91-9876543210/);

    const json = JSON.parse(buildPatientsJsonBackup(patients, { statusFilter: 'Active' }));
    assert.equal(json.schemaVersion, '1.0');
    assert.equal(json.resource, 'patients');
    assert.equal(json.recordCount, 1);
    assert.equal(json.meta.statusFilter, 'Active');
    assert.equal(json.records[0].mrn, 'MRN-000101');
  });

  it('generates CSV and JSON backups for dispensing prescriptions', () => {
    const rxs = [
      {
        prescription_id: 'RX-2026-01',
        patient_id: 'PAT-101',
        patient_name: 'Aarav Rao',
        doctor_name: 'Dr. Meera',
        department: 'Cardiology',
        diagnosis: 'Hypertension',
        status: 'Active',
        medicines: [{ medicine_name: 'Amlodipine', dosage: '5mg', frequency: 'OD', duration: '30d' }],
        notes: 'Monitor BP weekly',
        created_at: '2026-04-02T09:00:00Z',
      },
    ];

    const csv = buildPrescriptionsCsv(rxs);
    assert.match(csv, /"Prescription ID","Patient ID"/);
    assert.match(csv, /Amlodipine 5mg OD 30d/);

    const json = JSON.parse(buildPrescriptionsJsonBackup(rxs));
    assert.equal(json.resource, 'prescriptions');
    assert.equal(json.recordCount, 1);
    assert.equal(json.records[0].medicines.length, 1);
  });

  it('generates OCR upload backups with mandatory AI OCR verification disclaimer and zero internal paths', () => {
    const uploads = [
      {
        id: 'upl-1',
        originalFilename: 'scan.png',
        storedFilename: 'secret-disk.png',
        filePath: '/private/secret-disk.png',
        uploadSource: 'camera',
        mimeType: 'image/png',
        fileSizeBytes: 1024,
        status: 'ocr_complete',
        ocrEngine: 'paddleocr',
        ocrConfidence: 91.2,
        rawOcrText: 'Metformin 500mg',
        createdAt: '2026-04-03T10:00:00Z',
      },
    ];

    const csv = buildPrescriptionUploadsCsv(uploads);
    assert.match(csv, /Machine-Extracted Text \(Unverified\)/);
    assert.doesNotMatch(csv, /secret-disk\.png/);

    const rawJson = buildPrescriptionUploadsJsonBackup(uploads);
    assert.doesNotMatch(rawJson, /secret-disk\.png/);
    const json = JSON.parse(rawJson);
    assert.equal(json.resource, 'prescription_uploads');
    assert.equal(json.disclaimer, OCR_BACKUP_DISCLAIMER);
  });

  it('builds safe dated filenames and verifies UI wiring across provider pages', () => {
    assert.match(buildBackupFilename('medicare-patients-backup', 'csv'), /^medicare-patients-backup-\d{4}-\d{2}-\d{2}\.csv$/);
    assert.match(buildBackupFilename('medicare-patients-backup', 'json'), /^medicare-patients-backup-\d{4}-\d{2}-\d{2}\.json$/);

    const patientsPage = fs.readFileSync(new URL('../src/pages/PatientsPage.jsx', import.meta.url), 'utf-8');
    const pharmacyRxPage = fs.readFileSync(new URL('../src/pages/pharmacy/PrescriptionPage.jsx', import.meta.url), 'utf-8');
    const ocrPage = fs.readFileSync(new URL('../src/pages/PrescriptionOcrPage.jsx', import.meta.url), 'utf-8');
    const billPdf = fs.readFileSync(new URL('../src/utils/billPdfGenerator.js', import.meta.url), 'utf-8');

    assert.match(patientsPage, /handleExportCsv/);
    assert.match(patientsPage, /handleExportJson/);
    assert.match(pharmacyRxPage, /handleExportCsv/);
    assert.match(pharmacyRxPage, /handleExportJson/);
    assert.match(ocrPage, /handleExportCsv/);
    assert.match(ocrPage, /handleExportJson/);

    // Verify DOM XSS remediation in billPdfGenerator.js
    assert.doesNotMatch(billPdf, /document\.write\s*\(/);
    assert.doesNotMatch(billPdf, /\.innerHTML\b/);
    assert.doesNotMatch(billPdf, /window\.open\s*\(/);
  });
});
