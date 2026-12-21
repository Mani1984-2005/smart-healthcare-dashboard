// backend/src/controllers/prescriptionUploads.controller.js
//
// Dedicated OCR upload pipeline for the isolated `prescription_uploads`
// schema. The legacy `/api/prescriptions` controllers and their
// INTEGER-id `prescriptions` table are intentionally untouched.
//
// Pipeline: validate real file contents -> private storage + checksum ->
// DB record + audit -> status transitions -> PaddleOCR (images) or
// pdf-parse (PDFs) -> persist OCR result -> audit -> safe temp cleanup.

import fs from 'fs';
import sharp from 'sharp';

import { env } from '../config/env.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { logger } from '../utils/logger.js';
import { computeChecksum } from '../services/storage.service.js';
import { preprocessImage } from '../services/imagePreprocess.service.js';
import { runImageOcr, runPdfExtraction } from '../services/ocr.service.js';
import { extractPrescriptionFields } from '../services/prescriptionExtraction.service.js';
import { findMedicinesInText } from '../services/medicineLookup.service.js';
import {
  matchPrescriptionMedicines,
  searchMedicineCatalogue,
} from '../services/medicineMatching.service.js';
import { evaluatePrescriptionConfidence } from '../services/confidenceEngine.service.js';
import {
  detectInteractions,
  detectDuplicates,
  detectContraindications,
  detectHighRiskMedicines,
  computeRiskLevel,
} from '../services/drugSafety.service.js';
import {
  sniffFileContent,
  hasPdfTrailer,
  resolvePrivatePath,
  safePrivateDelete,
  privateFileExists,
  SUPPORTED_CONTENT_TYPES,
} from '../services/privateStorage.service.js';
import {
  withUploadDedupeLock,
  withTransaction,
  acquireChecksumAdvisoryLock,
  findActiveUploadByChecksum,
  insertUpload,
  updateUpload,
  getUploadById,
  getUploadAuditEntries,
  extractPersistedExtractionFromAudit,
  extractPersistedIntelligenceFromAudit,
  buildReviewSummaryFromAudit,
  deriveWorkflowState,
  listUploads,
  softDeleteUpload,
  insertAuditEntry,
  recordAuditSafe,
  auditContextFromRequest,
  sanitizeErrorMessage,
  serializeUpload,
  serializeAuditEntry,
  UPLOAD_SOURCES,
  UPLOAD_STATUSES,
} from '../services/prescriptionUploads.service.js';
import { assertTenantOwnership, resolveTenantListContext } from '../services/tenantGuard.service.js';
import {
  MAX_EXPORT_RECORDS,
  resolveExportFormat,
  toCsv,
  toJsonBackup,
  sendExportResponse,
} from '../utils/dataExport.js';

const UPLOAD_EXPORT_COLUMNS = [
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
  { key: 'updatedAt', header: 'Updated At' },
];

const OCR_EXPORT_DISCLAIMER =
  'Machine-extracted AI OCR output. All extracted prescription fields and text must be reviewed and confirmed by a licensed healthcare professional before clinical use.';

const ALLOWED_REVIEW_STATUSES = ['in_review', 'corrected', 'accepted', 'rejected'];

function normalizeDeclaredMime(mime) {
  const value = String(mime || '').toLowerCase().trim();
  if (value === 'image/jpg' || value === 'image/pjpeg') return 'image/jpeg';
  return value;
}

function resolveUploadSource(bodyValue, detectedMime) {
  const inferred = detectedMime === 'application/pdf' ? 'pdf' : 'image';

  if (bodyValue === undefined || bodyValue === null || bodyValue === '') {
    return inferred;
  }

  const source = String(bodyValue).trim();
  if (!UPLOAD_SOURCES.includes(source)) {
    throw AppError.badRequest(
      `Invalid uploadSource "${source}". Must be one of: ${UPLOAD_SOURCES.join(', ')}.`
    );
  }

  if (detectedMime === 'application/pdf' && source !== 'pdf') {
    throw AppError.badRequest(
      'This document is a PDF — set uploadSource to "pdf".'
    );
  }

  if (detectedMime !== 'application/pdf' && source === 'pdf') {
    throw AppError.badRequest(
      'uploadSource "pdf" was supplied but the file content is not a PDF.'
    );
  }

  return source;
}

/**
 * Validates the ACTUAL bytes on disk (never trusts the browser MIME) and
 * returns { detectedMime, imageWidth, imageHeight }.
 * Throws AppError (415/400) for anything unsupported or malformed.
 */
async function validateStoredFile(file) {
  const declared = normalizeDeclaredMime(file.mimetype);
  const detected = await sniffFileContent(file.path);

  if (!detected || !SUPPORTED_CONTENT_TYPES.includes(detected)) {
    throw AppError.unsupportedMedia(
      'File content is not a supported JPEG, PNG, WebP or PDF document.'
    );
  }

  if (declared && detected !== declared) {
    throw AppError.unsupportedMedia(
      'File content does not match its declared type.'
    );
  }

  if (detected === 'application/pdf') {
    const ok = await hasPdfTrailer(file.path);
    if (!ok) {
      throw AppError.unsupportedMedia(
        'The PDF file is malformed (missing structural trailer).'
      );
    }
    return { detectedMime: detected, imageWidth: null, imageHeight: null };
  }

  // For images, require that the bytes actually decode (catches truncated
  // or deliberately corrupted uploads).
  let metadata;
  try {
    metadata = await sharp(file.path).metadata();
  } catch {
    throw AppError.unsupportedMedia(
      'The image file is corrupted or could not be decoded.'
    );
  }

  if (!metadata.width || !metadata.height) {
    throw AppError.unsupportedMedia('The image has invalid dimensions.');
  }

  const expectedFormat = detected.split('/')[1];
  if (metadata.format !== expectedFormat) {
    throw AppError.unsupportedMedia(
      'Image decoding format does not match the detected file signature.'
    );
  }

  return {
    detectedMime: detected,
    imageWidth: metadata.width,
    imageHeight: metadata.height,
  };
}

function validateCorrectedFields(correctedFields) {
  if (correctedFields === undefined || correctedFields === null) return null;
  if (typeof correctedFields !== 'object' || Array.isArray(correctedFields)) {
    throw AppError.badRequest('"correctedFields" must be a JSON object.');
  }
  const serialized = JSON.stringify(correctedFields);
  if (serialized.length > 50_000) {
    throw AppError.badRequest('"correctedFields" exceeds the 50000 character size limit.');
  }
  if (correctedFields.medicines !== undefined && !Array.isArray(correctedFields.medicines)) {
    throw AppError.badRequest('"correctedFields.medicines" must be an array.');
  }
  return correctedFields;
}

function countFieldCorrections(extraction, correctedFields) {
  if (!correctedFields || typeof correctedFields !== 'object') return 0;
  let changed = 0;
  const scalarKeys = ['diagnosis', 'prescriptionDate', 'patientName', 'doctorName'];
  const extractedMap = {
    diagnosis: extraction?.diagnosis?.value ?? null,
    prescriptionDate: extraction?.prescriptionDate?.value ?? null,
    patientName: extraction?.patientIdentification?.name?.value ?? null,
    doctorName: extraction?.doctorIdentification?.name?.value ?? null,
  };
  for (const key of scalarKeys) {
    if (key in correctedFields && correctedFields[key] !== extractedMap[key]) {
      changed += 1;
    }
  }
  if (Array.isArray(correctedFields.medicines)) {
    const origMeds = extraction?.medicines || [];
    if (JSON.stringify(correctedFields.medicines) !== JSON.stringify(origMeds)) {
      changed += Math.max(1, correctedFields.medicines.length);
    }
  }
  return changed;
}

/**
 * Deterministic medicine intelligence cross-check over extracted OCR medicines.
 * Strictly advisory — never modifies clinical records or replaces pharmacist/doctor review.
 */
function buildMedicineIntelligenceSummary(extraction, rawOcrText = '') {
  const medicineLines = (extraction?.medicines || [])
    .map((m) => m?.medicineName)
    .filter(Boolean);
  const scanText = medicineLines.length > 0 ? medicineLines.join('\n') : String(rawOcrText || '');
  if (!scanText.trim()) {
    return null;
  }

  const recognized = findMedicinesInText(scanText).map((m) => ({
    medicineId: m.medicine.id,
    genericName: m.medicine.genericName,
    brandNames: m.medicine.brandNames || [],
    category: m.medicine.category,
    allergyClass: m.medicine.allergyClass,
    isHighRisk: Boolean(m.medicine.isHighRisk),
    isControlled: Boolean(m.medicine.isControlled),
    confidence: m.confidence,
    rawText: m.matchedName,
  }));

  const interactions = detectInteractions(recognized);
  const duplicates = detectDuplicates(recognized);
  const diagnosisText = extraction?.diagnosis?.value || '';
  const contraindications = detectContraindications(recognized, diagnosisText);
  const highRiskMedicines = detectHighRiskMedicines(recognized);
  const riskLevel = computeRiskLevel({
    interactions,
    allergyWarnings: [],
    contraindications,
    highRiskMedicines,
  });

  return {
    recognizedCount: recognized.length,
    recognizedMedicines: recognized.map((m) => ({
      genericName: m.genericName,
      category: m.category,
      isHighRisk: m.isHighRisk,
      isControlled: m.isControlled,
      matchConfidence: m.confidence,
    })),
    interactions,
    duplicates,
    contraindications,
    highRiskMedicines,
    riskLevel,
    requiresHumanReview: true,
    advisoryNote:
      'Automated medicine safety screen based on OCR-extracted text. Verify all medications, doses, and patient allergies before prescribing or dispensing.',
  };
}

// ---------------------------------------------------------------------
// POST /api/prescription-uploads
// ---------------------------------------------------------------------

export const createUpload = asyncHandler(async (req, res) => {
  const file = req.file;
  const auditCtx = auditContextFromRequest(req);

  if (!file) {
    throw AppError.badRequest(
      'No file was uploaded. Attach a field named "prescription".'
    );
  }

  // 1. Validate real content + source coherence. On failure the stored
  //    temp file is removed because nothing has been recorded yet.
  let validated;
  let uploadSource;
  try {
    validated = await validateStoredFile(file);
    uploadSource = resolveUploadSource(
      req.body?.uploadSource,
      validated.detectedMime
    );
  } catch (err) {
    await safePrivateDelete(file.path);
    throw err;
  }

  let checksum;
  try {
    checksum = await computeChecksum(file.path);
  } catch (err) {
    await safePrivateDelete(file.path);
    throw AppError.internal(`Could not read uploaded file: ${err.message}`);
  }

  // 2. Duplicate detection + atomic persistence + first audit entry.
  //    Uses both process-local checksum serialization and PostgreSQL
  //    transaction-scoped advisory locks (`pg_advisory_xact_lock`) so
  //    concurrent duplicate uploads are deterministically detected without
  //    creating duplicate records or executing unapproved DDL.
  let upload;
  try {
    const txResult = await withUploadDedupeLock(checksum, () =>
      withTransaction(async (client) => {
        await acquireChecksumAdvisoryLock(client, checksum);

        const existing = await findActiveUploadByChecksum(checksum, { client });
        if (existing) {
          await insertAuditEntry(client, {
            uploadId: existing.id,
            action: 'DUPLICATE_DETECTED',
            details: {
              attemptedFilename: file.originalname,
              existingFilename: existing.original_filename,
              checksumSha256: checksum,
              uploadSource,
            },
            ...auditCtx,
          });
          return { duplicate: true, existing };
        }

        const { hospitalId: authHospitalId, platformAdmin } = resolveTenantListContext(req);
        const effectiveHospitalId = authHospitalId
          ? authHospitalId
          : platformAdmin
          ? req.body?.hospitalId || req.body?.hospital_id || null
          : null;

        const row = await insertUpload(client, {
          originalFilename: file.originalname,
          storedFilename: file.filename,
          filePath: file.path,
          fileSizeBytes: file.size,
          mimeType: validated.detectedMime,
          uploadSource,
          checksumSha256: checksum,
          imageWidth: validated.imageWidth,
          imageHeight: validated.imageHeight,
          patientId: null, // never guessed — no verified identity mapping
          doctorId: null,
          hospitalId: effectiveHospitalId,
        });

        await insertAuditEntry(client, {
          uploadId: row.id,
          action: 'UPLOAD_RECEIVED',
          details: {
            originalFilename: file.originalname,
            sizeBytes: file.size,
            mimeType: validated.detectedMime,
            uploadSource,
            checksumSha256: checksum,
            accessMode: req.ocrAccessMode || 'unknown',
          },
          ...auditCtx,
        });

        return { duplicate: false, row };
      })
    );

    if (txResult.duplicate) {
      await safePrivateDelete(file.path);
      throw new AppError(
        'Duplicate prescription document detected. This exact file has already been uploaded.',
        409,
        'DUPLICATE_UPLOAD',
        {
          existingUploadId: txResult.existing.id,
          existingFilename: txResult.existing.original_filename,
          checksumSha256: checksum,
        }
      );
    }

    upload = txResult.row;
  } catch (err) {
    await safePrivateDelete(file.path);
    // Forward-compatibility if a partial unique index enforces 23505 at DB level
    if (err?.code === '23505') {
      const existing = await findActiveUploadByChecksum(checksum).catch(() => null);
      throw new AppError(
        'Duplicate prescription document detected. This exact file has already been uploaded.',
        409,
        'DUPLICATE_UPLOAD',
        {
          existingUploadId: existing?.id ?? null,
          checksumSha256: checksum,
        }
      );
    }
    if (err instanceof AppError) {
      throw err;
    }
    logger.error('Failed to persist prescription upload record', {
      error: err.message,
    });
    throw err;
  }

  // 3. OCR / extraction pipeline. Errors never destroy the record — the
  //    status flips to `ocr_failed` with a sanitised message.
  let preprocessedPath = null;
  const auditWarnings = [];

  const cleanupPreprocessed = async () => {
    if (preprocessedPath) {
      await safePrivateDelete(preprocessedPath);
      preprocessedPath = null;
    }
  };

  try {
    await updateUpload(upload.id, { status: 'preprocessing' });

    let ocrResult;
    let preprocessingSummary = null;

    if (validated.detectedMime === 'application/pdf') {
      preprocessingSummary = {
        mode: 'pdf',
        stepsApplied: ['pdf_structural_validation', 'pdf_text_or_page_render'],
        deskewAngleDeg: 0,
        quality: {
          isBlank: false,
          isBlurry: false,
          isLowResolution: false,
          warnings: [],
        },
      };

      await updateUpload(upload.id, { status: 'ocr_running' });
      const startAudit = await recordAuditSafe({
        uploadId: upload.id,
        action: 'OCR_STARTED',
        details: { engine: 'pdf-parse', mode: 'pdf-extraction-with-scanned-ocr-fallback' },
        ...auditCtx,
      });
      if (!startAudit.ok) auditWarnings.push('OCR_STARTED');

      ocrResult = await runPdfExtraction(file.path, { signal: req.requestSignal });
    } else {
      const pre = await preprocessImage(file.path);
      preprocessedPath = pre.preprocessedPath;
      preprocessingSummary = {
        mode: 'image',
        originalWidth: pre.originalWidth ?? validated.imageWidth,
        originalHeight: pre.originalHeight ?? validated.imageHeight,
        processedWidth: pre.width,
        processedHeight: pre.height,
        deskewAngleDeg: pre.deskewAngleDeg ?? 0,
        stepsApplied: pre.stepsApplied || [],
        quality: pre.quality || {
          isBlank: false,
          isBlurry: false,
          isLowResolution: false,
          warnings: [],
        },
      };

      await updateUpload(upload.id, {
        status: 'ocr_running',
        preprocessed_path: preprocessedPath,
      });

      const startAudit = await recordAuditSafe({
        uploadId: upload.id,
        action: 'OCR_STARTED',
        details: { engine: env.ocrEngine, mode: 'image-ocr' },
        ...auditCtx,
      });
      if (!startAudit.ok) auditWarnings.push('OCR_STARTED');

      ocrResult = await runImageOcr(preprocessedPath, { signal: req.requestSignal });
    }

    // Derived (preprocessed) file is safe to remove — the original stays
    // preserved for audit / reprocessing.
    const hadPreprocessed = Boolean(preprocessedPath);
    await cleanupPreprocessed();

    // Post-abort persistence protection: never commit ocr_complete or send a
    // late response after request timeout or client disconnect.
    if (req.requestSignal?.aborted || req.timedOut) {
      logger.warn('Prescription OCR completed after request abort — skipping persistence', {
        uploadId: upload.id,
        requestId: req.requestId,
      });
      return;
    }

    await updateUpload(upload.id, {
      status: 'ocr_complete',
      raw_ocr_text: ocrResult.text,
      ocr_confidence: ocrResult.confidence ?? null,
      ocr_duration_ms: Math.round(ocrResult.durationMs ?? 0),
      ocr_language: env.ocrLang,
      ocr_engine: ocrResult.engine ?? null,
      error_message: null,
      preprocessed_path: null,
    });

    const completedAudit = await recordAuditSafe({
      uploadId: upload.id,
      action: 'OCR_COMPLETED',
      details: {
        engine: ocrResult.engine,
        confidence: ocrResult.confidence,
        durationMs: ocrResult.durationMs,
        textLength: (ocrResult.text || '').length,
        pageCount: ocrResult.pageCount ?? 1,
        pagesProcessed: ocrResult.pagesProcessed ?? (ocrResult.pageCount ?? 1),
        truncated: Boolean(ocrResult.truncated),
        warnings: Array.isArray(ocrResult.warnings) ? ocrResult.warnings : [],
        isScannedPdf: Boolean(ocrResult.isScannedPdf),
        preprocessedFileRemoved: hadPreprocessed,
        diagnostics: ocrResult.diagnostics || null,
      },
      ...auditCtx,
    });
    if (!completedAudit.ok) auditWarnings.push('OCR_COMPLETED');

    // Structured clinical field extraction + multi-attribute Medicine Matching +
    // transparent Confidence & Uncertainty Engine
    const extraction = extractPrescriptionFields(ocrResult.text, {
      ocrConfidence: ocrResult.confidence ?? null,
      pages: ocrResult.pages || null,
    });

    const medicineMatching = matchPrescriptionMedicines(extraction.medicines);
    // Attach catalogueMatch onto each medicine's explicit 4-layer structure
    extraction.medicines.forEach((med, idx) => {
      if (med.dataLayers) {
        med.dataLayers.catalogueMatch = medicineMatching.items[idx] || null;
      }
    });

    const confidenceSummary = evaluatePrescriptionConfidence({
      ocrConfidence: ocrResult.confidence ?? null,
      ocrEngine: ocrResult.engine ?? null,
      ocrDiagnostics: ocrResult.diagnostics || null,
      preprocessingQuality: preprocessingSummary?.quality || null,
      extraction,
      medicineMatching,
    });

    const extractionAudit = await recordAuditSafe({
      uploadId: upload.id,
      action: 'EXTRACTION_COMPLETED',
      details: {
        medicineCount: extraction.medicines.length,
        overallConfidence: extraction.overallConfidence,
        hasUncertainFields: extraction.hasUncertainFields,
        uncertainFieldCount: extraction.uncertainFields.length,
        extraction,
        preprocessing: preprocessingSummary,
        medicineMatching,
        confidenceSummary,
      },
      ...auditCtx,
    });
    if (!extractionAudit.ok) auditWarnings.push('EXTRACTION_COMPLETED');

    const finalRow = await getUploadById(upload.id);
    const medicineSafety = buildMedicineIntelligenceSummary(extraction, ocrResult.text);
    const review = buildReviewSummaryFromAudit([]);
    const workflow = deriveWorkflowState(finalRow, review, confidenceSummary);

    const payload = {
      ...serializeUpload(finalRow),
      ...workflow,
      pageCount: ocrResult.pageCount ?? 1,
      pagesProcessed: ocrResult.pagesProcessed ?? (ocrResult.pageCount ?? 1),
      truncated: Boolean(ocrResult.truncated),
      ocrWarnings: Array.isArray(ocrResult.warnings) ? ocrResult.warnings : [],
      isScannedPdf: Boolean(ocrResult.isScannedPdf),
      preprocessing: preprocessingSummary,
      extraction,
      medicineMatching,
      confidenceSummary,
      medicineSafety,
      review,
      ...(auditWarnings.length > 0
        ? { auditWarning: `Some audit events failed to persist: ${auditWarnings.join(', ')}` }
        : {}),
    };

    return res.status(201).json({ success: true, data: payload });
  } catch (err) {
    await cleanupPreprocessed();

    // Only skip persistence when the caller/route actually aborted.
    // Upstream OCR_TIMEOUT (before route timeout) should persist ocr_failed
    // and return a clean response to the still-connected client.
    if (req.requestSignal?.aborted || req.timedOut) {
      logger.warn('Prescription OCR aborted — skipping failure persistence', {
        uploadId: upload.id,
        requestId: req.requestId,
        error: err.message,
      });
      return;
    }

    logger.error('Prescription OCR pipeline failed', {
      uploadId: upload.id,
      error: err.message,
    });

    const safeMessage = sanitizeErrorMessage(err.message);

    try {
      await updateUpload(upload.id, {
        status: 'ocr_failed',
        error_message: safeMessage,
        preprocessed_path: null,
      });
    } catch (dbErr) {
      // Never leave the client without an answer; the state is logged for
      // manual reconciliation.
      logger.error('Could not persist OCR failure state', {
        uploadId: upload.id,
        error: dbErr.message,
      });
    }

    await recordAuditSafe({
      uploadId: upload.id,
      action: 'OCR_FAILED',
      details: { error: safeMessage },
      ...auditCtx,
    });

    // The upload itself succeeded — the client receives `ocr_failed` and
    // can inspect the error and reprocess later.
    const finalRow = await getUploadById(upload.id).catch(() => null);
    const serialized = serializeUpload(finalRow);
    const workflow = deriveWorkflowState(finalRow, null, null);
    return res
      .status(201)
      .json({ success: true, data: serialized ? { ...serialized, ...workflow } : null });
  }
});

// ---------------------------------------------------------------------
// GET /api/prescription-uploads
// ---------------------------------------------------------------------

export const listUploadsHandler = asyncHandler(async (req, res) => {
  const { page, limit, offset } = req.pagination;
  const query = req.query || {};

  const status = query.status || null;
  if (status && !UPLOAD_STATUSES.includes(status)) {
    throw AppError.badRequest(
      `Invalid status filter. Must be one of: ${UPLOAD_STATUSES.join(', ')}.`
    );
  }

  const uploadSource = query.uploadSource || null;
  if (uploadSource && !UPLOAD_SOURCES.includes(uploadSource)) {
    throw AppError.badRequest(
      `Invalid uploadSource filter. Must be one of: ${UPLOAD_SOURCES.join(', ')}.`
    );
  }

  const filenameQuery =
    typeof query.q === 'string' && query.q.trim() ? query.q.trim().slice(0, 200) : null;

  const includeDeleted = query.includeDeleted === 'true';

  const { hospitalId, platformAdmin, strictMode } = resolveTenantListContext(req);

  const { rows, total } = await listUploads({
    limit,
    offset,
    status,
    uploadSource,
    filenameQuery,
    includeDeleted,
    hospitalId,
    isPlatformAdmin: platformAdmin,
    strictTenantIsolation: strictMode,
  });

  res.json({
    success: true,
    data: rows.map(serializeUpload),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  });
});

// ---------------------------------------------------------------------
// GET /api/prescription-uploads/:id
// ---------------------------------------------------------------------

export const getUpload = asyncHandler(async (req, res) => {
  const row = await getUploadById(req.params.id);

  if (!row) {
    throw AppError.notFound('Prescription upload not found');
  }
  assertTenantOwnership(req, row, 'prescription upload');

  const auditRows = await getUploadAuditEntries(row.id).catch((err) => {
    logger.warn('Could not load audit trail while enriching upload detail', {
      uploadId: row.id,
      error: err.message,
    });
    return [];
  });

  const persistedExtraction = extractPersistedExtractionFromAudit(auditRows);
  const persistedIntel = extractPersistedIntelligenceFromAudit(auditRows);
  const extraction =
    persistedExtraction ||
    (row.raw_ocr_text
      ? extractPrescriptionFields(row.raw_ocr_text, {
          ocrConfidence: row.ocr_confidence ?? null,
        })
      : null);

  const medicineMatching =
    persistedIntel.medicineMatching ||
    (extraction ? matchPrescriptionMedicines(extraction.medicines) : null);

  const confidenceSummary =
    persistedIntel.confidenceSummary ||
    (extraction
      ? evaluatePrescriptionConfidence({
          ocrConfidence: row.ocr_confidence ?? null,
          ocrEngine: row.ocr_engine ?? null,
          preprocessingQuality: persistedIntel.preprocessing?.quality || null,
          extraction,
          medicineMatching,
        })
      : null);

  const medicineSafety = buildMedicineIntelligenceSummary(extraction, row.raw_ocr_text);
  const review = buildReviewSummaryFromAudit(auditRows);
  const workflow = deriveWorkflowState(row, review, confidenceSummary);
  const ocrCompletedEntry = [...auditRows]
    .reverse()
    .find((entry) => entry.action === 'OCR_COMPLETED');
  const ocrCompletedDetails = ocrCompletedEntry?.details || {};

  res.json({
    success: true,
    data: {
      ...serializeUpload(row),
      ...workflow,
      pagesProcessed: ocrCompletedDetails.pagesProcessed ?? 1,
      truncated: Boolean(ocrCompletedDetails.truncated),
      ocrWarnings: Array.isArray(ocrCompletedDetails.warnings)
        ? ocrCompletedDetails.warnings
        : [],
      preprocessing: persistedIntel.preprocessing || null,
      extraction,
      medicineMatching,
      confidenceSummary,
      medicineSafety,
      review,
    },
  });
});

// ---------------------------------------------------------------------
// GET /api/prescription-uploads/:id/audit
// ---------------------------------------------------------------------

export const getUploadAudit = asyncHandler(async (req, res) => {
  const upload = await getUploadById(req.params.id, { includeDeleted: true });

  if (!upload) {
    throw AppError.notFound('Prescription upload not found');
  }
  assertTenantOwnership(req, upload, 'prescription upload');

  const rows = await getUploadAuditEntries(req.params.id);

  res.json({ success: true, data: rows.map(serializeAuditEntry) });
});

// ---------------------------------------------------------------------
// DELETE /api/prescription-uploads/:id  (soft delete only)
// ---------------------------------------------------------------------

export const deleteUpload = asyncHandler(async (req, res) => {
  const existing = await getUploadById(req.params.id, { includeDeleted: true });
  if (!existing) {
    throw AppError.notFound('Prescription upload not found');
  }
  assertTenantOwnership(req, existing, 'prescription upload');

  const result = await softDeleteUpload(req.params.id, auditContextFromRequest(req));

  if (!result.found) {
    throw AppError.notFound('Prescription upload not found');
  }

  if (result.alreadyDeleted) {
    throw AppError.conflict('Prescription upload was already deleted');
  }

  // Files are intentionally retained: audit/retention rules govern
  // physical deletion, and authorization for that cannot yet be verified.
  res.json({
    success: true,
    data: { id: result.row.id, deletedAt: result.row.deleted_at },
  });
});

// ---------------------------------------------------------------------
// POST /api/prescription-uploads/:id/review  (human correction workflow)
// ---------------------------------------------------------------------

export const submitReview = asyncHandler(async (req, res) => {
  const body = req.body || {};
  const auditCtx = auditContextFromRequest(req);
  const action = body.action === 'start' ? 'start' : 'submit';

  const upload = await getUploadById(req.params.id);
  if (!upload) {
    throw AppError.notFound('Prescription upload not found');
  }
  assertTenantOwnership(req, upload, 'prescription upload');

  if (action === 'start') {
    await withTransaction(async (client) => {
      await insertAuditEntry(client, {
        uploadId: upload.id,
        action: 'REVIEW_STARTED',
        details: {
          reviewStatus: 'in_review',
          note: typeof body.note === 'string' ? body.note.slice(0, 1000) : null,
        },
        ...auditCtx,
      });
    });

    return res.json({
      success: true,
      data: {
        uploadId: upload.id,
        reviewed: false,
        reviewStatus: 'in_review',
      },
    });
  }

  const reviewedText = body.reviewedText;
  const note = body.note;
  const rejectionReason =
    typeof body.rejectionReason === 'string' ? body.rejectionReason.trim() : '';
  const correctedFields = validateCorrectedFields(body.correctedFields);
  const hasStructuredReviewInput =
    correctedFields !== null ||
    body.reviewStatus !== undefined ||
    body.confirmedUncertainFields !== undefined;

  const reviewStatus = body.reviewStatus ?? 'accepted';
  if (!ALLOWED_REVIEW_STATUSES.includes(reviewStatus)) {
    throw AppError.badRequest(
      `Invalid reviewStatus "${reviewStatus}". Must be one of: ${ALLOWED_REVIEW_STATUSES.join(', ')}.`
    );
  }

  // Handle explicit Pharmacist Rejection (does NOT require reviewedText, DOES require reason)
  if (reviewStatus === 'rejected') {
    const reason = rejectionReason || (typeof note === 'string' ? note.trim() : '');
    if (!reason) {
      throw AppError.badRequest(
        'A rejection reason ("rejectionReason" or "note") is required when rejecting a prescription.'
      );
    }
    if (reason.length > 1000) {
      throw AppError.badRequest('Rejection reason must be at most 1000 characters.');
    }

    await withTransaction(async (client) => {
      await insertAuditEntry(client, {
        uploadId: upload.id,
        action: 'REVIEW_REJECTED',
        details: {
          reviewStatus: 'rejected',
          rejectionReason: reason,
          note: reason,
          correctedFields,
        },
        ...auditCtx,
      });
    });

    return res.json({
      success: true,
      data: {
        uploadId: upload.id,
        reviewed: false,
        rejected: true,
        reviewStatus: 'rejected',
        rejectionReason: reason,
        workflowState: 'rejected',
        workflowLabel: 'Rejected',
        readyForDispensingHandoff: false,
        dispensingAuthorized: false,
      },
    });
  }

  if (typeof reviewedText !== 'string' || !reviewedText.trim()) {
    throw AppError.badRequest('"reviewedText" is required.');
  }
  if (reviewedText.length > 100_000) {
    throw AppError.badRequest('"reviewedText" exceeds the 100000 character limit.');
  }
  if (note !== undefined && note !== null && (typeof note !== 'string' || note.length > 1000)) {
    throw AppError.badRequest('"note" must be a string of at most 1000 characters.');
  }

  const confirmedUncertainFields = body.confirmedUncertainFields === true;

  // Enforce explicit human confirmation when accepting an extraction that has
  // uncertain fields, low confidence, or catalogue mismatches.
  const auditRows = await getUploadAuditEntries(upload.id);
  const extraction =
    extractPersistedExtractionFromAudit(auditRows) ||
    (upload.raw_ocr_text
      ? extractPrescriptionFields(upload.raw_ocr_text, {
          ocrConfidence: upload.ocr_confidence ?? null,
        })
      : null);
  const persistedIntel = extractPersistedIntelligenceFromAudit(auditRows);
  const needsConfirmation =
    Boolean(extraction?.hasUncertainFields) ||
    Boolean(persistedIntel.confidenceSummary?.hasLowConfidenceField) ||
    Boolean(persistedIntel.medicineMatching?.unmatchedCount > 0) ||
    Boolean(persistedIntel.medicineMatching?.reviewRequiredCount > 0);

  if (
    hasStructuredReviewInput &&
    reviewStatus === 'accepted' &&
    needsConfirmation &&
    !confirmedUncertainFields
  ) {
    throw AppError.badRequest(
      'This extraction contains uncertain fields, low-confidence readings, or unverified catalogue matches. Explicit confirmation ("confirmedUncertainFields": true) is required before verifying.'
    );
  }

  const changedFieldCount = countFieldCorrections(extraction, correctedFields);

  // Persist review audit events strictly inside a transaction — an audit
  // persistence failure MUST propagate rather than silently succeeding.
  await withTransaction(async (client) => {
    if (correctedFields && changedFieldCount > 0) {
      await insertAuditEntry(client, {
        uploadId: upload.id,
        action: 'FIELDS_CORRECTED',
        details: {
          changedFieldCount,
          machineExtracted: extraction
            ? {
                diagnosis: extraction.diagnosis?.value ?? null,
                prescriptionDate: extraction.prescriptionDate?.value ?? null,
                patientName: extraction.patientIdentification?.name?.value ?? null,
                doctorName: extraction.doctorIdentification?.name?.value ?? null,
                hospitalClinic: extraction.hospitalClinic?.value ?? null,
                medicines: extraction.medicines,
              }
            : null,
          correctedFields,
          note: note || null,
        },
        ...auditCtx,
      });
    }

    await insertAuditEntry(client, {
      uploadId: upload.id,
      action: reviewStatus === 'accepted' ? 'REVIEW_ACCEPTED' : 'OCR_REVIEWED',
      details: {
        reviewStatus,
        reviewedText,
        correctedFields,
        confirmedUncertainFields,
        note: note || null,
        machineTextLength: (upload.raw_ocr_text || '').length,
        reviewedTextLength: reviewedText.length,
        machineTextUnchanged: reviewedText === (upload.raw_ocr_text || ''),
      },
      ...auditCtx,
    });
  });

  res.json({
    success: true,
    data: {
      uploadId: upload.id,
      reviewed: reviewStatus === 'accepted',
      rejected: false,
      reviewStatus,
      workflowState: reviewStatus === 'accepted' ? 'pharmacist_verified' : 'review_required',
      workflowLabel: reviewStatus === 'accepted' ? 'Pharmacist Verified' : 'Review Required',
      confirmedUncertainFields,
      changedFieldCount,
      readyForDispensingHandoff: reviewStatus === 'accepted',
      // Clinical safety invariant: OCR verification NEVER autonomously authorizes dispensing.
      dispensingAuthorized: false,
    },
  });
});

// ---------------------------------------------------------------------
// GET /api/prescription-uploads/catalogue
// Read-only formulary catalogue search for pharmacist manual selection.
// ---------------------------------------------------------------------

export const searchCatalogueHandler = asyncHandler(async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120) : '';
  const category =
    typeof req.query.category === 'string' && req.query.category.trim()
      ? req.query.category.trim().slice(0, 80)
      : null;
  const dosageForm =
    typeof req.query.dosageForm === 'string' && req.query.dosageForm.trim()
      ? req.query.dosageForm.trim().slice(0, 40)
      : null;
  const limit = Number(req.query.limit) || 30;

  const items = searchMedicineCatalogue(q, { category, dosageForm, limit });
  res.json({
    success: true,
    data: items,
    total: items.length,
  });
});

// ---------------------------------------------------------------------
// POST /api/prescription-uploads/:id/match
// Re-runs deterministic Medicine Intelligence matching after pharmacist edits.
// Strictly advisory — never creates prescriptions or triggers dispensing.
// ---------------------------------------------------------------------

export const rematchMedicinesHandler = asyncHandler(async (req, res) => {
  const upload = await getUploadById(req.params.id);
  if (!upload) {
    throw AppError.notFound('Prescription upload not found');
  }
  assertTenantOwnership(req, upload, 'prescription upload');

  const body = req.body || {};
  if (!Array.isArray(body.medicines)) {
    throw AppError.badRequest('"medicines" must be an array.');
  }
  if (body.medicines.length > 50) {
    throw AppError.badRequest('At most 50 medicines can be matched per request.');
  }

  const extraCatalogue = Array.isArray(body.extraCatalogue)
    ? body.extraCatalogue.slice(0, 500)
    : [];

  const medicineMatching = matchPrescriptionMedicines(body.medicines, { extraCatalogue });
  const confidenceSummary = evaluatePrescriptionConfidence({
    ocrConfidence: upload.ocr_confidence ?? null,
    ocrEngine: upload.ocr_engine ?? null,
    extraction: {
      medicines: body.medicines,
      unreadableSegments: [],
    },
    medicineMatching,
  });

  res.json({
    success: true,
    data: {
      uploadId: upload.id,
      medicineMatching,
      confidenceSummary,
    },
  });
});

// ---------------------------------------------------------------------
// GET /api/prescription-uploads/export?format=csv|json
// Exports OCR prescription upload records for offline backup (no internal
// disk paths; includes mandatory AI OCR verification disclaimer).
// ---------------------------------------------------------------------

export const exportUploads = asyncHandler(async (req, res) => {
  const format = resolveExportFormat(req.query.format || 'csv');
  const status = req.query.status ? String(req.query.status).trim() : undefined;
  const uploadSource = req.query.uploadSource ? String(req.query.uploadSource).trim() : undefined;
  const filenameQuery = req.query.q ? String(req.query.q).trim() : undefined;

  if (status && !UPLOAD_STATUSES.includes(status)) {
    throw AppError.badRequest(
      `Invalid status filter. Allowed: ${UPLOAD_STATUSES.join(', ')}.`
    );
  }
  if (uploadSource && !UPLOAD_SOURCES.includes(uploadSource)) {
    throw AppError.badRequest(
      `Invalid uploadSource filter. Allowed: ${UPLOAD_SOURCES.join(', ')}.`
    );
  }

  const { hospitalId, platformAdmin, strictMode } = resolveTenantListContext(req);

  const { rows } = await listUploads({
    limit: MAX_EXPORT_RECORDS,
    offset: 0,
    status,
    uploadSource,
    filenameQuery,
    hospitalId,
    isPlatformAdmin: platformAdmin,
    strictTenantIsolation: strictMode,
  });

  const records = rows.map(serializeUpload);

  const payload =
    format === 'json'
      ? toJsonBackup({
          resource: 'prescription_uploads',
          records,
          filters: {
            status: status || null,
            uploadSource: uploadSource || null,
            q: filenameQuery || null,
            disclaimer: OCR_EXPORT_DISCLAIMER,
          },
        })
      : toCsv(records, UPLOAD_EXPORT_COLUMNS);

  sendExportResponse(res, {
    prefix: 'medicare-prescription-ocr-backup',
    format,
    payload,
  });
});

// ---------------------------------------------------------------------
// GET /api/prescription-uploads/:id/document
// Streams the original file through the same access gate as the API.
// There is no public /uploads URL for these documents.
// ---------------------------------------------------------------------

export const getUploadDocument = asyncHandler(async (req, res) => {
  const row = await getUploadById(req.params.id);
  if (!row) {
    throw AppError.notFound('Prescription upload not found');
  }
  assertTenantOwnership(req, row, 'prescription upload document');

  if (!SUPPORTED_CONTENT_TYPES.includes(row.mime_type)) {
    throw AppError.unsupportedMedia('Stored document has an unsupported media type.');
  }

  const absolutePath = resolvePrivatePath(row.stored_filename);

  if (!(await privateFileExists(absolutePath))) {
    throw AppError.notFound('Stored document file is no longer available');
  }

  const safeName =
    /^[A-Za-z0-9._-]+$/.test(row.original_filename || '')
      ? row.original_filename
      : `document${extensionFor(row.mime_type)}`;

  res.setHeader('Content-Type', row.mime_type);
  res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(absolutePath);
    stream.on('error', (err) => reject(AppError.internal('Failed to stream document')));
    stream.on('end', resolve);
    stream.pipe(res);
  });
});

function extensionFor(mime) {
  const map = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'application/pdf': '.pdf',
  };
  return map[mime] || '';
}
