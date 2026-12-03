// src/utils/recordExport.js
// Reusable, formula-injection-safe CSV and structured JSON offline backup
// utilities for MediCare Pro clinical and operational records.

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

export const OCR_BACKUP_DISCLAIMER =
  'Machine-extracted AI OCR output. All extracted prescription fields and text must be reviewed and verified by a licensed healthcare professional before clinical use.';

/**
 * Neutralizes spreadsheet formula injection (=, +, -, @, tab, CR) and applies
 * RFC 4180 double-quote escaping.
 */
export function sanitizeCsvCell(value) {
  if (value === null || value === undefined) return '""';
  let str;
  if (Array.isArray(value)) {
    str = value.map((item) => (typeof item === 'object' && item !== null ? JSON.stringify(item) : String(item ?? ''))).join('; ');
  } else if (typeof value === 'object') {
    str = JSON.stringify(value);
  } else {
    str = String(value);
  }
  const guarded = FORMULA_PREFIX_RE.test(str) ? `'${str}` : str;
  return `"${guarded.replace(/"/g, '""')}"`;
}

/**
 * Converts an array of records into an RFC 4180 CSV string with CRLF endings.
 */
export function toCsv(records, columns) {
  const headerRow = columns.map((col) => sanitizeCsvCell(col.header)).join(',');
  const dataRows = (records || []).map((row) =>
    columns
      .map((col) => {
        const val = typeof col.accessor === 'function' ? col.accessor(row) : row?.[col.key];
        return sanitizeCsvCell(val);
      })
      .join(',')
  );
  return [headerRow, ...dataRows].join('\r\n');
}

export function buildBackupFilename(prefix, format = 'csv') {
  const safeFormat = format === 'json' ? 'json' : 'csv';
  const dateStamp = new Date().toISOString().split('T')[0];
  return `${prefix}-${dateStamp}.${safeFormat}`;
}

export function downloadBackupFile(content, filename, format = 'csv') {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return false;
  const mime =
    format === 'json'
      ? 'application/json;charset=utf-8;'
      : 'text/csv;charset=utf-8;';
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  return true;
}

// ---------------------------------------------------------------------
// Patients offline backup builders
// ---------------------------------------------------------------------

const PATIENT_COLUMNS = [
  { key: 'id', header: 'ID' },
  { key: 'mrn', header: 'MRN' },
  { key: 'name', header: 'Full Name' },
  { key: 'gender', header: 'Gender' },
  { key: 'phone', header: 'Phone' },
  { key: 'email', header: 'Email' },
  { key: 'disease', header: 'Condition' },
  { key: 'bloodGroup', header: 'Blood Group' },
  { key: 'allergies', header: 'Known Allergies' },
  { key: 'status', header: 'Status' },
  { key: 'registeredDate', header: 'Registered Date' },
];

export function buildPatientsCsv(patients = []) {
  return toCsv(patients, PATIENT_COLUMNS);
}

export function buildPatientsJsonBackup(patients = [], meta = {}) {
  return JSON.stringify(
    {
      schemaVersion: '1.0',
      application: 'MediCare Pro',
      resource: 'patients',
      exportedAt: new Date().toISOString(),
      recordCount: patients.length,
      meta,
      records: patients.map((p) => ({
        id: p.id ?? null,
        mrn: p.mrn ?? null,
        name: p.name ?? p.fullName ?? null,
        gender: p.gender ?? null,
        dateOfBirth: p.dob ?? p.dateOfBirth ?? null,
        phone: p.phone ?? null,
        email: p.email ?? null,
        address: p.address ?? null,
        bloodGroup: p.bloodGroup ?? p.bloodType ?? null,
        allergies: p.allergies ?? p.knownAllergies ?? null,
        condition: p.disease ?? p.chronicConditions ?? null,
        priority: p.priority ?? null,
        status: p.status ?? null,
        registeredDate: p.registeredDate ?? p.createdAt ?? null,
      })),
    },
    null,
    2
  );
}

// ---------------------------------------------------------------------
// Pharmacy / Dispensing prescriptions offline backup builders
// ---------------------------------------------------------------------

function formatMedicinesCell(medicines) {
  if (!Array.isArray(medicines)) return String(medicines ?? '');
  return medicines
    .map((m) =>
      [m.medicine_name || m.name, m.dosage, m.frequency, m.duration]
        .filter(Boolean)
        .join(' ')
    )
    .join('; ');
}

const PRESCRIPTION_COLUMNS = [
  { key: 'prescription_id', header: 'Prescription ID' },
  { key: 'patient_id', header: 'Patient ID' },
  { key: 'patient_name', header: 'Patient Name' },
  { key: 'doctor_name', header: 'Doctor Name' },
  { key: 'department', header: 'Department' },
  { key: 'diagnosis', header: 'Diagnosis' },
  { key: 'status', header: 'Status' },
  { key: 'medicines', header: 'Medicines', accessor: (row) => formatMedicinesCell(row?.medicines) },
  { key: 'notes', header: 'Notes' },
  { key: 'created_at', header: 'Created At' },
];

export function buildPrescriptionsCsv(prescriptions = []) {
  return toCsv(prescriptions, PRESCRIPTION_COLUMNS);
}

export function buildPrescriptionsJsonBackup(prescriptions = [], meta = {}) {
  return JSON.stringify(
    {
      schemaVersion: '1.0',
      application: 'MediCare Pro',
      resource: 'prescriptions',
      exportedAt: new Date().toISOString(),
      recordCount: prescriptions.length,
      meta,
      records: prescriptions.map((rx) => ({
        prescription_id: rx.prescription_id ?? rx.id ?? null,
        patient_id: rx.patient_id ?? null,
        patient_name: rx.patient_name ?? null,
        doctor_name: rx.doctor_name ?? null,
        department: rx.department ?? null,
        diagnosis: rx.diagnosis ?? null,
        status: rx.status ?? null,
        medicines: Array.isArray(rx.medicines) ? rx.medicines : [],
        notes: rx.notes ?? null,
        created_at: rx.created_at ?? null,
      })),
    },
    null,
    2
  );
}

// ---------------------------------------------------------------------
// Prescription OCR uploads offline backup builders
// ---------------------------------------------------------------------

const UPLOAD_COLUMNS = [
  { key: 'id', header: 'ID' },
  { key: 'originalFilename', header: 'Original Filename' },
  { key: 'uploadSource', header: 'Upload Source' },
  { key: 'mimeType', header: 'MIME Type' },
  { key: 'fileSizeBytes', header: 'File Size (Bytes)' },
  { key: 'status', header: 'Status' },
  { key: 'ocrEngine', header: 'OCR Engine' },
  { key: 'ocrConfidence', header: 'OCR Confidence' },
  { key: 'rawOcrText', header: 'Machine-Extracted Text (Unverified)' },
  { key: 'createdAt', header: 'Created At' },
];

export function buildPrescriptionUploadsCsv(uploads = []) {
  return toCsv(uploads, UPLOAD_COLUMNS);
}

export function buildPrescriptionUploadsJsonBackup(uploads = [], meta = {}) {
  return JSON.stringify(
    {
      schemaVersion: '1.0',
      application: 'MediCare Pro',
      resource: 'prescription_uploads',
      exportedAt: new Date().toISOString(),
      recordCount: uploads.length,
      disclaimer: OCR_BACKUP_DISCLAIMER,
      meta,
      records: uploads.map((u) => ({
        id: u.id ?? null,
        originalFilename: u.originalFilename ?? null,
        uploadSource: u.uploadSource ?? null,
        mimeType: u.mimeType ?? null,
        fileSizeBytes: u.fileSizeBytes ?? null,
        status: u.status ?? null,
        ocrEngine: u.ocrEngine ?? null,
        ocrConfidence: u.ocrConfidence ?? null,
        rawOcrText: u.rawOcrText ?? null,
        createdAt: u.createdAt ?? null,
        updatedAt: u.updatedAt ?? null,
      })),
    },
    null,
    2
  );
}
