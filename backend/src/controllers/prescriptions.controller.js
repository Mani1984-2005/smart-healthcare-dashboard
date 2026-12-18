
import fs from 'fs';
import fsPromises from 'fs/promises';
import path from 'path';
import pool from '../config/db.js';
import { UPLOAD_ROOT_DIR } from '../middleware/upload.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { logger } from '../utils/logger.js';
import {
  computeChecksum,
  safeDelete,
} from '../services/storage.service.js';
import {
  preprocessImage,
  isImageMimeType,
} from '../services/imagePreprocess.service.js';
import {
  runImageOcr,
  runPdfExtraction,
} from '../services/ocr.service.js';
import {
  recordAudit,
  auditContextFromRequest,
} from '../services/audit.service.js';
import { sniffFileContent } from '../services/privateStorage.service.js';
import { assertTenantOwnership, resolveTenantListContext } from '../services/tenantGuard.service.js';
import {
  MAX_EXPORT_RECORDS,
  resolveExportFormat,
  toCsv,
  toJsonBackup,
  sendExportResponse,
} from '../utils/dataExport.js';

const PRESCRIPTION_EXPORT_COLUMNS = [
  { key: 'id', header: 'ID' },
  { key: 'originalFilename', header: 'Original Filename' },
  { key: 'uploadSource', header: 'Upload Source' },
  { key: 'mimeType', header: 'MIME Type' },
  { key: 'fileSizeBytes', header: 'File Size (Bytes)' },
  { key: 'status', header: 'Status' },
  { key: 'ocrConfidence', header: 'OCR Confidence' },
  { key: 'ocrEngine', header: 'OCR Engine' },
  { key: 'ocrLanguage', header: 'OCR Language' },
  { key: 'rawOcrText', header: 'Extracted Text' },
  { key: 'createdAt', header: 'Created At' },
  { key: 'updatedAt', header: 'Updated At' },
];

const SYSTEM_USER_ID = '00000000-0000-0000-0000-000000000001';
const STAFF_ROLES = new Set([
  'platform_admin',
  'hospital_admin',
  'admin',
  'doctor',
  'nurse',
  'pharmacist',
  'lab_technician',
  'radiologist',
  'billing_clerk',
  'billing_staff',
  'receptionist',
  'auditor',
  'system',
]);

function isPatientScopedCaller(req) {
  const roles = req?.roles;
  if (!Array.isArray(roles) || roles.length === 0) return true;
  return !roles.some((r) => STAFF_ROLES.has(String(r).toLowerCase()));
}

function requireVerifiedPatientId(req) {
  const pid = req?.user?.patientId ?? req?.user?.patient_id ?? null;
  if (pid === null || pid === undefined || String(pid).trim() === '') {
    throw new AppError('Forbidden: verified patient identity is required.', 403, 'FORBIDDEN');
  }
  return String(pid).trim();
}

/**
 * POST /api/prescriptions/upload
 * Accepts a single file (image/pdf/camera capture), stores it,
 * runs preprocessing + OCR synchronously, and persists the result.
 */
export const uploadPrescription = asyncHandler(async (req, res) => {
  const { file } = req;
  const { uploadSource } = req.body;
  const auditCtx = auditContextFromRequest(req);

  // Verify actual file magic bytes rather than trusting browser-supplied MIME types
  const detectedMime = await sniffFileContent(file.path);
  const isHeic = file.mimetype === 'image/heic' || file.mimetype === 'image/heif';
  if (!detectedMime && !isHeic) {
    await safeDelete(file.path);
    throw AppError.unsupportedMedia(
      'Uploaded file signature does not match a supported image or PDF document.'
    );
  }

  const checksum = await computeChecksum(file.path);

  const actorUserId = req.user?.id || SYSTEM_USER_ID;

  // 1. Persist the initial uploaded record.
  const { hospitalId, platformAdmin } = resolveTenantListContext(req);
  const effectiveHospitalId = hospitalId
    ? hospitalId
    : platformAdmin
    ? req.body?.hospitalId || req.body?.hospital_id || null
    : null;

  const insertResult = await pool.query(
    `INSERT INTO prescriptions
      (user_id, original_filename, stored_filename, file_path, file_size_bytes,
       mime_type, upload_source, checksum_sha256, status, hospital_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'uploaded', $9)
     RETURNING *`,
    [
      actorUserId,
      file.originalname,
      file.filename,
      file.path,
      file.size,
      file.mimetype,
      uploadSource,
      checksum,
      effectiveHospitalId,
    ]
  );

  let prescription = insertResult.rows[0];

  await recordAudit({
    userId: actorUserId,
    prescriptionId: prescription.id,
    action: 'FILE_UPLOADED',
    details: {
      filename: file.originalname,
      sizeBytes: file.size,
      mimeType: file.mimetype,
      uploadSource,
    },
    ...auditCtx,
  });

  // 2. Preprocessing + OCR pipeline.
  try {
    await pool.query(
      `UPDATE prescriptions SET status = 'preprocessing' WHERE id = $1`,
      [prescription.id]
    );

    let ocrResult;
    let preprocessedPath = null;
    let dimensions = {};

    if (isImageMimeType(file.mimetype)) {
      const pre = await preprocessImage(file.path);

      preprocessedPath = pre.preprocessedPath;
      dimensions = {
        width: pre.width,
        height: pre.height,
      };

      await pool.query(
        `UPDATE prescriptions SET
           status = 'ocr_running',
           preprocessed_path = $2,
           image_width = $3,
           image_height = $4
         WHERE id = $1`,
        [
          prescription.id,
          preprocessedPath,
          dimensions.width,
          dimensions.height,
        ]
      );

      await recordAudit({
        prescriptionId: prescription.id,
        action: 'OCR_STARTED',
        ...auditCtx,
      });

      ocrResult = await runImageOcr(preprocessedPath);
    } else if (file.mimetype === 'application/pdf') {
      await pool.query(
        `UPDATE prescriptions SET status = 'ocr_running' WHERE id = $1`,
        [prescription.id]
      );

      await recordAudit({
        prescriptionId: prescription.id,
        action: 'OCR_STARTED',
        ...auditCtx,
      });

      ocrResult = await runPdfExtraction(file.path);
    } else {
      throw AppError.unsupportedMedia(
        `Cannot run OCR on mime type: ${file.mimetype}`
      );
    }

    // 3. Persist OCR output and the actual engine used.
    const updateResult = await pool.query(
      `UPDATE prescriptions SET
         status = 'ocr_complete',
         raw_ocr_text = $2,
         ocr_confidence = $3,
         ocr_duration_ms = $4,
         ocr_language = $5,
         ocr_engine = $6
       WHERE id = $1
       RETURNING *`,
      [
        prescription.id,
        ocrResult.text,
        ocrResult.confidence,
        ocrResult.durationMs,
        process.env.OCR_LANG || 'eng',
        ocrResult.engine,
      ]
    );

    prescription = updateResult.rows[0];

    // 4. Record engine information in the audit trail.
    await recordAudit({
      prescriptionId: prescription.id,
      action: 'OCR_COMPLETED',
      details: {
        engine: ocrResult.engine,
        confidence: ocrResult.confidence,
        durationMs: ocrResult.durationMs,
        textLength: ocrResult.text.length,
      },
      ...auditCtx,
    });
  } catch (err) {
    logger.error('OCR pipeline failed', {
      prescriptionId: prescription.id,
      error: err.message,
    });

    const failResult = await pool.query(
      `UPDATE prescriptions SET
         status = 'ocr_failed',
         ocr_engine = NULL,
         error_message = $2
       WHERE id = $1
       RETURNING *`,
      [prescription.id, err.message]
    );

    prescription = failResult.rows[0];

    await recordAudit({
      prescriptionId: prescription.id,
      action: 'OCR_FAILED',
      details: {
        error: err.message,
      },
      ...auditCtx,
    });

    // Upload succeeded even though OCR failed.
    // The client can see ocr_failed and offer a retry.
  }

  res.status(201).json({
    success: true,
    data: serializePrescription(prescription),
  });
});

/**
 * GET /api/prescriptions
 * Paginated list, most recent first.
 */
export const listPrescriptions = asyncHandler(async (req, res) => {
  const { page, limit, offset } = req.pagination;
  const { hospitalId, platformAdmin, strictMode } = resolveTenantListContext(req);

  const conditions = [];
  const params = [];
  if (isPatientScopedCaller(req)) {
    const verifiedPatientId = requireVerifiedPatientId(req);
    params.push(verifiedPatientId);
    conditions.push(`patient_id = $${params.length}`);
  }
  if (!platformAdmin && hospitalId) {
    params.push(hospitalId);
    conditions.push(
      strictMode
        ? `hospital_id = $${params.length}`
        : `(hospital_id = $${params.length} OR hospital_id IS NULL)`
    );
  }
  const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const [rows, count] = await Promise.all([
    pool.query(
      `SELECT * FROM prescriptions
       ${whereSql}
       ORDER BY created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    ),
    pool.query(
      `SELECT COUNT(*)::int AS total FROM prescriptions ${whereSql}`,
      params
    ),
  ]);

  await recordAudit({
    action: 'PRESCRIPTION_LIST_VIEWED',
    ...auditContextFromRequest(req),
  });

  res.json({
    success: true,
    data: rows.rows.map(serializePrescription),
    pagination: {
      page,
      limit,
      total: count.rows[0].total,
      totalPages: Math.ceil(count.rows[0].total / limit),
    },
  });
});

/**
 * GET /api/prescriptions/export?format=csv|json
 * Exports prescription records as CSV or JSON for offline backup.
 */
export const exportPrescriptions = asyncHandler(async (req, res) => {
  const format = resolveExportFormat(req.query.format || 'csv');
  const { hospitalId, platformAdmin, strictMode } = resolveTenantListContext(req);

  const conditions = [];
  const params = [];
  if (isPatientScopedCaller(req)) {
    const verifiedPatientId = requireVerifiedPatientId(req);
    params.push(verifiedPatientId);
    conditions.push(`patient_id = $${params.length}`);
  }
  if (!platformAdmin && hospitalId) {
    params.push(hospitalId);
    conditions.push(
      strictMode
        ? `hospital_id = $${params.length}`
        : `(hospital_id = $${params.length} OR hospital_id IS NULL)`
    );
  }
  const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = await pool.query(
    `SELECT * FROM prescriptions
     ${whereSql}
     ORDER BY created_at DESC
     LIMIT $${params.length + 1}`,
    [...params, MAX_EXPORT_RECORDS]
  );

  const records = rows.rows.map(serializePrescription);

  await recordAudit({
    userId: req.user?.id,
    action: 'PRESCRIPTION_EXPORTED',
    details: { format, recordCount: records.length },
    ...auditContextFromRequest(req),
  });

  const payload =
    format === 'json'
      ? toJsonBackup({
          resource: 'prescriptions',
          records,
          filters: { limit: MAX_EXPORT_RECORDS },
        })
      : toCsv(records, PRESCRIPTION_EXPORT_COLUMNS);

  sendExportResponse(res, {
    prefix: 'medicare-prescriptions-backup',
    format,
    payload,
  });
});

/**
 * GET /api/prescriptions/:id
 */
export const getPrescription = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const patientScoped = isPatientScopedCaller(req);
  const verifiedPatientId = patientScoped ? requireVerifiedPatientId(req) : null;

  const result = await pool.query(
    `SELECT * FROM prescriptions WHERE id = $1`,
    [id]
  );

  if (patientScoped) {
    const row = result.rows[0];
    if (!row || row.patient_id === null || row.patient_id === undefined || String(row.patient_id) !== verifiedPatientId) {
      throw new AppError('Forbidden: you are not authorized to access this prescription.', 403, 'FORBIDDEN');
    }
  } else if (result.rows.length === 0) {
    throw AppError.notFound('Prescription not found');
  }
  assertTenantOwnership(req, result.rows[0], 'prescription record');

  await recordAudit({
    prescriptionId: id,
    action: 'PRESCRIPTION_VIEWED',
    ...auditContextFromRequest(req),
  });

  res.json({
    success: true,
    data: serializePrescription(result.rows[0]),
  });
});

/**
 * DELETE /api/prescriptions/:id
 * Removes the DB record and the underlying files.
 */
export const deletePrescription = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const result = await pool.query(
    `SELECT * FROM prescriptions WHERE id = $1`,
    [id]
  );

  if (result.rows.length === 0) {
    throw AppError.notFound('Prescription not found');
  }

  const record = result.rows[0];
  assertTenantOwnership(req, record, 'prescription record');

  await pool.query(
    `DELETE FROM prescriptions WHERE id = $1`,
    [id]
  );

  await safeDelete(record.file_path);

  if (record.preprocessed_path) {
    await safeDelete(record.preprocessed_path);
  }

  await recordAudit({
    prescriptionId: id,
    action: 'FILE_DELETED',
    details: {
      filename: record.original_filename,
    },
    ...auditContextFromRequest(req),
  });

  res.json({
    success: true,
    data: { id },
  });
});

/**
 * GET /api/prescriptions/:id/audit
 * Returns the audit trail for a single prescription.
 */
export const getPrescriptionAuditTrail = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const patientScoped = isPatientScopedCaller(req);
  const verifiedPatientId = patientScoped ? requireVerifiedPatientId(req) : null;

  const existing = await pool.query(`SELECT id, patient_id, hospital_id FROM prescriptions WHERE id = $1`, [id]);
  if (patientScoped) {
    const row = existing.rows[0];
    if (!row || row.patient_id === null || row.patient_id === undefined || String(row.patient_id) !== verifiedPatientId) {
      throw new AppError('Forbidden: you are not authorized to access this prescription audit trail.', 403, 'FORBIDDEN');
    }
  } else if (existing.rows.length === 0) {
    throw AppError.notFound('Prescription not found');
  }
  assertTenantOwnership(req, existing.rows[0], 'prescription audit trail');

  const result = await pool.query(
    `SELECT id, action, details, ip_address, user_agent, created_at
     FROM audit_logs
     WHERE prescription_id = $1
     ORDER BY created_at ASC`,
    [id]
  );

  res.json({
    success: true,
    data: result.rows,
  });
});

/**
 * GET /api/prescriptions/:id/document
 * Streams the original prescription file through authentication & RBAC,
 * enforcing strict path confinement inside UPLOAD_ROOT_DIR.
 */
export const getPrescriptionDocument = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const patientScoped = isPatientScopedCaller(req);
  const verifiedPatientId = patientScoped ? requireVerifiedPatientId(req) : null;

  const result = await pool.query(`SELECT * FROM prescriptions WHERE id = $1`, [id]);
  if (patientScoped) {
    const row = result.rows[0];
    if (!row || row.patient_id === null || row.patient_id === undefined || String(row.patient_id) !== verifiedPatientId) {
      throw new AppError('Forbidden: you are not authorized to access this prescription document.', 403, 'FORBIDDEN');
    }
  } else if (result.rows.length === 0) {
    throw AppError.notFound('Prescription not found');
  }

  const row = result.rows[0];
  assertTenantOwnership(req, row, 'prescription document');
  const baseName = path.basename(String(row.stored_filename || ''));
  if (!baseName || baseName !== row.stored_filename || baseName.includes('..')) {
    throw AppError.badRequest('Invalid stored document reference');
  }

  const resolvedRoot = path.resolve(UPLOAD_ROOT_DIR);
  const absolutePath = path.resolve(resolvedRoot, baseName);
  if (!absolutePath.startsWith(resolvedRoot + path.sep)) {
    throw AppError.badRequest('Invalid stored document path');
  }

  try {
    const stat = await fsPromises.stat(absolutePath);
    if (!stat.isFile()) {
      throw AppError.notFound('Stored prescription file is unavailable');
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw AppError.notFound('Stored prescription file is unavailable');
  }

  const safeName = /^[A-Za-z0-9._-]+$/.test(row.original_filename || '')
    ? row.original_filename
    : `prescription-${row.id}`;

  res.setHeader('Content-Type', row.mime_type || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(absolutePath);
    stream.on('error', () => reject(AppError.internal('Failed to stream document')));
    stream.on('end', resolve);
    stream.pipe(res);
  });
});

// ---------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------

function serializePrescription(row) {
  return {
    id: row.id,
    originalFilename: row.original_filename,
    fileUrl: `/api/prescriptions/${row.id}/document`,
    documentUrl: `/api/prescriptions/${row.id}/document`,
    preprocessedUrl: null,
    fileSizeBytes: Number(row.file_size_bytes),
    mimeType: row.mime_type,
    uploadSource: row.upload_source,
    status: row.status,
    rawOcrText: row.raw_ocr_text,
    ocrConfidence:
      row.ocr_confidence !== null
        ? Number(row.ocr_confidence)
        : null,
    ocrEngine: row.ocr_engine,
    ocrLanguage: row.ocr_language,
    ocrDurationMs: row.ocr_duration_ms,
    errorMessage: row.error_message,
    imageWidth: row.image_width,
    imageHeight: row.image_height,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
