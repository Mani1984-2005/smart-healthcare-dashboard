
import fs from 'fs';
import fsPromises from 'fs/promises';
import path from 'path';
import { UPLOAD_ROOT_DIR } from '../middleware/upload.js';
import * as prescriptionsRepo from '../repositories/prescriptions.repository.js';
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
import { sniffFileContent, sniffHeicContent, resolvePrivatePath, privateFileExists } from '../services/privateStorage.service.js';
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
  const declared = String(file.mimetype || '').toLowerCase().trim()
    .replace(/^image\/(jpg|pjpeg)$/, 'image/jpeg');
  const detectedMime = (await sniffFileContent(file.path)) || (await sniffHeicContent(file.path));
  const heicFamily = new Set(['image/heic', 'image/heif']);
  const mimeMatches =
    Boolean(detectedMime) &&
    (!declared ||
      detectedMime === declared ||
      (heicFamily.has(detectedMime) && heicFamily.has(declared)));

  if (!detectedMime || !mimeMatches) {
    await safeDelete(file.path);
    throw AppError.unsupportedMedia(
      !detectedMime
        ? 'Uploaded file signature does not match a supported image or PDF document.'
        : 'Uploaded file content does not match its declared MIME type.'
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

  let prescription = await prescriptionsRepo.insertPrescription({
    userId: actorUserId,
    originalFilename: file.originalname,
    storedFilename: file.filename,
    filePath: file.path,
    fileSizeBytes: file.size,
    mimeType: file.mimetype,
    uploadSource,
    checksum,
    hospitalId: effectiveHospitalId,
  });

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
    await prescriptionsRepo.updatePrescriptionStatus(prescription.id, 'preprocessing');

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

      await prescriptionsRepo.markOcrRunningForImage(prescription.id, {
        preprocessedPath,
        width: dimensions.width,
        height: dimensions.height,
      });

      await recordAudit({
        prescriptionId: prescription.id,
        action: 'OCR_STARTED',
        ...auditCtx,
      });

      ocrResult = await runImageOcr(preprocessedPath, { signal: req.requestSignal });
    } else if (file.mimetype === 'application/pdf') {
      await prescriptionsRepo.updatePrescriptionStatus(prescription.id, 'ocr_running');

      await recordAudit({
        prescriptionId: prescription.id,
        action: 'OCR_STARTED',
        ...auditCtx,
      });

      ocrResult = await runPdfExtraction(file.path, { signal: req.requestSignal });
    } else {
      throw AppError.unsupportedMedia(
        `Cannot run OCR on mime type: ${file.mimetype}`
      );
    }

    // Post-abort persistence protection: never persist ocr_complete after
    // request timeout or client disconnect.
    if (req.requestSignal?.aborted || req.timedOut) {
      logger.warn('Prescription OCR completed after request abort — skipping persistence', {
        prescriptionId: prescription.id,
        requestId: req.requestId,
      });
      return;
    }

    // 3. Persist OCR output and the actual engine used.
    prescription = await prescriptionsRepo.markOcrComplete(prescription.id, {
      text: ocrResult.text,
      confidence: ocrResult.confidence,
      durationMs: ocrResult.durationMs,
      language: process.env.OCR_LANG || 'eng',
      engine: ocrResult.engine,
    });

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
    // Only skip persistence when the caller/route actually aborted.
    // Upstream OCR_TIMEOUT (before route timeout) should persist ocr_failed
    // and return a clean response to the still-connected client.
    if (req.requestSignal?.aborted || req.timedOut) {
      logger.warn('Prescription OCR aborted — skipping failure persistence', {
        prescriptionId: prescription.id,
        requestId: req.requestId,
        error: err.message,
      });
      return;
    }

    logger.error('OCR pipeline failed', {
      prescriptionId: prescription.id,
      error: err.message,
    });

    prescription = await prescriptionsRepo.markOcrFailed(prescription.id, err.message);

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

  let patientId = null;
  if (isPatientScopedCaller(req)) {
    const verifiedPatientId = requireVerifiedPatientId(req);
    const requestedPatientId = req.query.patientId ? String(req.query.patientId).trim() : null;
    if (requestedPatientId && requestedPatientId !== verifiedPatientId) {
      throw new AppError('Forbidden: patients cannot access another patient\'s prescriptions.', 403, 'FORBIDDEN');
    }
    patientId = verifiedPatientId;
  } else if (req.query.patientId) {
    patientId = String(req.query.patientId).trim();
  }

  const { rows, total } = await prescriptionsRepo.listPrescriptions({
    patientId,
    hospitalId,
    platformAdmin,
    strictMode,
    limit,
    offset,
  });

  await recordAudit({
    action: 'PRESCRIPTION_LIST_VIEWED',
    ...auditContextFromRequest(req),
  });

  res.json({
    success: true,
    data: rows.map(serializePrescription),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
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

  const patientId = isPatientScopedCaller(req) ? requireVerifiedPatientId(req) : null;

  const rows = await prescriptionsRepo.exportPrescriptions({
    patientId,
    hospitalId,
    platformAdmin,
    strictMode,
    maxRecords: MAX_EXPORT_RECORDS,
  });

  const records = rows.map(serializePrescription);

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

  const row = await prescriptionsRepo.findPrescriptionById(id);

  if (patientScoped) {
    if (!row || row.patient_id === null || row.patient_id === undefined || String(row.patient_id) !== verifiedPatientId) {
      throw new AppError('Forbidden: you are not authorized to access this prescription.', 403, 'FORBIDDEN');
    }
  } else if (!row) {
    throw AppError.notFound('Prescription not found');
  }
  assertTenantOwnership(req, row, 'prescription record');

  await recordAudit({
    prescriptionId: id,
    action: 'PRESCRIPTION_VIEWED',
    ...auditContextFromRequest(req),
  });

  res.json({
    success: true,
    data: serializePrescription(row),
  });
});

/**
 * DELETE /api/prescriptions/:id
 * Removes the DB record and the underlying files.
 */
export const deletePrescription = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const record = await prescriptionsRepo.findPrescriptionById(id);

  if (!record) {
    throw AppError.notFound('Prescription not found');
  }

  assertTenantOwnership(req, record, 'prescription record');

  await prescriptionsRepo.deletePrescriptionById(id);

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

  const existing = await prescriptionsRepo.findPrescriptionAuthorizationMeta(id);
  if (patientScoped) {
    if (!existing || existing.patient_id === null || existing.patient_id === undefined || String(existing.patient_id) !== verifiedPatientId) {
      throw new AppError('Forbidden: you are not authorized to access this prescription audit trail.', 403, 'FORBIDDEN');
    }
  } else if (!existing) {
    throw AppError.notFound('Prescription not found');
  }
  assertTenantOwnership(req, existing, 'prescription audit trail');

  const rows = await prescriptionsRepo.listAuditTrail(id);

  res.json({
    success: true,
    data: rows,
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

  const row = await prescriptionsRepo.findPrescriptionById(id);
  if (patientScoped) {
    if (!row || row.patient_id === null || row.patient_id === undefined || String(row.patient_id) !== verifiedPatientId) {
      throw new AppError('Forbidden: you are not authorized to access this prescription document.', 403, 'FORBIDDEN');
    }
  } else if (!row) {
    throw AppError.notFound('Prescription not found');
  }

  assertTenantOwnership(req, row, 'prescription document');
  const baseName = path.basename(String(row.stored_filename || ''));
  if (!baseName || baseName !== row.stored_filename || baseName.includes('..')) {
    throw AppError.badRequest('Invalid stored document reference');
  }

  const privateCandidate = resolvePrivatePath(baseName);
  const resolvedRoot = path.resolve(UPLOAD_ROOT_DIR);
  const legacyCandidate = path.resolve(resolvedRoot, baseName);
  if (!legacyCandidate.startsWith(resolvedRoot + path.sep)) {
    throw AppError.badRequest('Invalid stored document path');
  }

  let absolutePath = null;
  if (await privateFileExists(privateCandidate)) {
    absolutePath = privateCandidate;
  } else {
    try {
      const stat = await fsPromises.stat(legacyCandidate);
      if (stat.isFile()) {
        absolutePath = legacyCandidate;
      }
    } catch {
      absolutePath = null;
    }
  }

  if (!absolutePath) {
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
