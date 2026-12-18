// backend/src/services/prescriptionUploads.service.js
//
// Data access + audit helpers for the isolated prescription OCR tables
// (`public.prescription_uploads`, `public.prescription_upload_audit`).
//
// Hard rules enforced here:
//  - Transactions are used for multi-statement writes; clients are always
//    released back to the pool.
//  - No connection to the legacy INTEGER-id `prescriptions` table or the
//    Prisma TEXT-id "Prescription" table.
//  - patient_id / doctor_id stay NULL unless a verified INTEGER id is
//    explicitly supplied by an authorized caller.
//  - Serialized output never contains filesystem paths.

import pool from '../config/db.js';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import * as uploadsRepo from '../repositories/prescriptionUploads.repository.js';
import {
  beginTransaction,
  commitTransaction,
  rollbackTransaction,
} from '../db/transaction.js';

export const UPLOAD_SOURCES = ['image', 'pdf', 'camera'];
export const UPLOAD_STATUSES = [
  'uploaded',
  'preprocessing',
  'ocr_running',
  'ocr_complete',
  'ocr_failed',
];

let dbRunner = pool;

/**
 * Test seam for substituting the PostgreSQL pool in deterministic unit /
 * concurrency tests without opening live DB connections. Production default
 * is always the real `pool`.
 */
export function __setDbRunnerForTests(runner) {
  dbRunner = runner || pool;
}

// Process-local serialization queue per SHA-256 checksum. Complements PostgreSQL
// transaction-scoped advisory locks (`pg_advisory_xact_lock`) so concurrent
// duplicate submissions serialize deterministically both inside a single Node
// process and across multiple backend instances sharing PostgreSQL.
const checksumQueues = new Map();

export async function withUploadDedupeLock(checksumSha256, fn) {
  if (!checksumSha256) return fn();
  const prev = checksumQueues.get(checksumSha256) || Promise.resolve();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => gate);
  checksumQueues.set(checksumSha256, chained);

  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (checksumQueues.get(checksumSha256) === chained) {
      checksumQueues.delete(checksumSha256);
    }
  }
}

/**
 * Runs `fn(client)` inside a transaction. Always rolls back on failure and
 * ALWAYS releases the client.
 */
export async function withTransaction(fn) {
  const client = await dbRunner.connect();
  try {
    await beginTransaction(client);
    const result = await fn(client);
    await commitTransaction(client);
    return result;
  } catch (err) {
    try {
      await rollbackTransaction(client);
    } catch (rollbackErr) {
      logger.error('Transaction rollback failed', { error: rollbackErr.message });
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Acquires a PostgreSQL transaction-scoped advisory lock derived from the
 * document's SHA-256 checksum. Serializes concurrent duplicate uploads safely
 * without requiring DDL/schema changes until the proposed partial unique index
 * migration is approved and applied.
 */
export async function acquireChecksumAdvisoryLock(client, checksumSha256) {
  await uploadsRepo.acquireChecksumAdvisoryLock(client, checksumSha256);
}

export async function findActiveUploadByChecksum(checksumSha256, { client = null } = {}) {
  if (!checksumSha256) return null;
  const runner = client || dbRunner;
  return uploadsRepo.findActiveUploadByChecksum(runner, checksumSha256);
}

export async function insertUpload(client, fields) {
  return uploadsRepo.insertUploadRow(client, fields);
}

/**
 * Patch-update with a strict column whitelist. Uses the shared pool when no
 * transaction client is supplied.
 */
export async function updateUpload(id, fields, client = null) {
  const runner = client || dbRunner;
  return uploadsRepo.updateUploadRow(runner, id, fields);
}

export async function getUploadById(id, { includeDeleted = false, client = null } = {}) {
  const runner = client || dbRunner;
  return uploadsRepo.findUploadById(runner, id, { includeDeleted });
}

export async function getUploadAuditEntries(uploadId, { client = null } = {}) {
  const runner = client || dbRunner;
  return uploadsRepo.listAuditEntriesForUpload(runner, uploadId);
}

export const WORKFLOW_STATES = Object.freeze({
  UPLOADED: 'uploaded',
  PROCESSING: 'processing',
  OCR_COMPLETED: 'ocr_completed',
  REVIEW_REQUIRED: 'review_required',
  PHARMACIST_VERIFIED: 'pharmacist_verified',
  REJECTED: 'rejected',
  PROCESSING_FAILED: 'processing_failed',
});

export const WORKFLOW_STATE_LABELS = Object.freeze({
  [WORKFLOW_STATES.UPLOADED]: 'Uploaded',
  [WORKFLOW_STATES.PROCESSING]: 'Processing',
  [WORKFLOW_STATES.OCR_COMPLETED]: 'OCR Completed',
  [WORKFLOW_STATES.REVIEW_REQUIRED]: 'Review Required',
  [WORKFLOW_STATES.PHARMACIST_VERIFIED]: 'Pharmacist Verified',
  [WORKFLOW_STATES.REJECTED]: 'Rejected',
  [WORKFLOW_STATES.PROCESSING_FAILED]: 'Processing Failed',
});

/**
 * Extracts the latest persisted structured extraction payload from the upload's
 * audit trail (stored without mutating ocr_schema.sql).
 */
export function extractPersistedExtractionFromAudit(auditRows = []) {
  for (let i = auditRows.length - 1; i >= 0; i -= 1) {
    const row = auditRows[i];
    if (row.action === 'EXTRACTION_COMPLETED' && row.details?.extraction) {
      return row.details.extraction;
    }
  }
  return null;
}

/**
 * Extracts persisted preprocessing, medicine matching, and confidence payloads
 * stored inside the EXTRACTION_COMPLETED audit entry (no schema migration required).
 */
export function extractPersistedIntelligenceFromAudit(auditRows = []) {
  for (let i = auditRows.length - 1; i >= 0; i -= 1) {
    const row = auditRows[i];
    if (row.action === 'EXTRACTION_COMPLETED' && row.details) {
      return {
        preprocessing: row.details.preprocessing || null,
        medicineMatching: row.details.medicineMatching || null,
        confidenceSummary: row.details.confidenceSummary || null,
      };
    }
  }
  return { preprocessing: null, medicineMatching: null, confidenceSummary: null };
}

/**
 * Derives the explicit Pharmacist Verification workflow state from existing DB
 * status, audit-backed review summary, and confidence escalation state without
 * altering ocr_schema.sql CHECK constraints.
 */
export function deriveWorkflowState(uploadRow, reviewSummary = null, confidenceSummary = null) {
  const dbStatus = uploadRow?.status || 'uploaded';
  if (dbStatus === 'ocr_failed') {
    return {
      workflowState: WORKFLOW_STATES.PROCESSING_FAILED,
      workflowLabel: WORKFLOW_STATE_LABELS[WORKFLOW_STATES.PROCESSING_FAILED],
    };
  }
  if (dbStatus === 'preprocessing' || dbStatus === 'ocr_running') {
    return {
      workflowState: WORKFLOW_STATES.PROCESSING,
      workflowLabel: WORKFLOW_STATE_LABELS[WORKFLOW_STATES.PROCESSING],
    };
  }
  if (dbStatus === 'uploaded') {
    return {
      workflowState: WORKFLOW_STATES.UPLOADED,
      workflowLabel: WORKFLOW_STATE_LABELS[WORKFLOW_STATES.UPLOADED],
    };
  }

  // OCR completed — check pharmacist review outcome
  if (reviewSummary?.status === 'rejected') {
    return {
      workflowState: WORKFLOW_STATES.REJECTED,
      workflowLabel: WORKFLOW_STATE_LABELS[WORKFLOW_STATES.REJECTED],
    };
  }
  if (reviewSummary?.status === 'accepted' || reviewSummary?.reviewed === true) {
    return {
      workflowState: WORKFLOW_STATES.PHARMACIST_VERIFIED,
      workflowLabel: WORKFLOW_STATE_LABELS[WORKFLOW_STATES.PHARMACIST_VERIFIED],
    };
  }
  if (
    confidenceSummary?.hasEscalations ||
    confidenceSummary?.requiresPharmacistReview ||
    reviewSummary?.status === 'in_review' ||
    reviewSummary?.status === 'corrected'
  ) {
    return {
      workflowState: WORKFLOW_STATES.REVIEW_REQUIRED,
      workflowLabel: WORKFLOW_STATE_LABELS[WORKFLOW_STATES.REVIEW_REQUIRED],
    };
  }

  return {
    workflowState: WORKFLOW_STATES.OCR_COMPLETED,
    workflowLabel: WORKFLOW_STATE_LABELS[WORKFLOW_STATES.OCR_COMPLETED],
  };
}

/**
 * Reconstructs human review status, reviewer metadata, rejection reason, and
 * corrected values strictly from the immutable audit trail. Machine-extracted
 * raw_ocr_text is never overwritten.
 */
export function buildReviewSummaryFromAudit(auditRows = []) {
  const summary = {
    status: 'pending_review',
    reviewed: false,
    rejected: false,
    rejectionReason: null,
    reviewer: null,
    reviewedAt: null,
    reviewedText: null,
    correctedFields: null,
    confirmedUncertainFields: false,
    note: null,
    correctionCount: 0,
    readyForDispensingHandoff: false,
  };

  for (const row of auditRows) {
    const details = row.details || {};
    if (row.action === 'REVIEW_STARTED') {
      if (summary.status === 'pending_review') {
        summary.status = 'in_review';
      }
      summary.reviewer = row.actor_label || summary.reviewer;
      summary.reviewedAt = row.created_at || summary.reviewedAt;
    } else if (row.action === 'FIELDS_CORRECTED') {
      if (summary.status !== 'accepted' && summary.status !== 'rejected') {
        summary.status = 'corrected';
      }
      summary.correctedFields = details.correctedFields || summary.correctedFields;
      summary.correctionCount += Number(details.changedFieldCount || 1);
      summary.reviewer = row.actor_label || summary.reviewer;
      summary.reviewedAt = row.created_at || summary.reviewedAt;
    } else if (row.action === 'REVIEW_REJECTED') {
      summary.status = 'rejected';
      summary.reviewed = false;
      summary.rejected = true;
      summary.readyForDispensingHandoff = false;
      summary.rejectionReason = details.rejectionReason || details.note || 'Rejected during pharmacist review';
      summary.note = details.note ?? summary.rejectionReason;
      summary.reviewer = row.actor_label || summary.reviewer;
      summary.reviewedAt = row.created_at || summary.reviewedAt;
    } else if (row.action === 'REVIEW_ACCEPTED' || row.action === 'OCR_REVIEWED') {
      const explicitStatus = details.reviewStatus;
      summary.status = explicitStatus || 'accepted';
      summary.reviewed = summary.status === 'accepted' || row.action === 'OCR_REVIEWED';
      summary.rejected = summary.status === 'rejected';
      summary.readyForDispensingHandoff = summary.status === 'accepted';
      summary.reviewer = row.actor_label || summary.reviewer;
      summary.reviewedAt = row.created_at || summary.reviewedAt;
      if (typeof details.reviewedText === 'string') {
        summary.reviewedText = details.reviewedText;
      }
      if (details.correctedFields) {
        summary.correctedFields = details.correctedFields;
      }
      if (typeof details.confirmedUncertainFields === 'boolean') {
        summary.confirmedUncertainFields = details.confirmedUncertainFields;
      }
      if (details.note !== undefined) {
        summary.note = details.note;
      }
    }
  }

  return summary;
}

/**
 * Paginated list with parameterised, allow-listed filters only.
 */
export async function listUploads(filters) {
  return uploadsRepo.listUploadRecords(dbRunner, filters);
}

export async function softDeleteUpload(id, auditCtx = {}) {
  return withTransaction(async (client) => {
    const existing = await uploadsRepo.findUploadForUpdate(client, id);
    if (!existing) {
      return { found: false };
    }
    if (existing.deleted_at) {
      return { found: true, alreadyDeleted: true };
    }

    const updatedRow = await uploadsRepo.markUploadDeleted(client, id);

    await insertAuditEntry(client, {
      uploadId: id,
      action: 'UPLOAD_SOFT_DELETED',
      details: { originalFilename: existing.original_filename },
      actorLabel: auditCtx.actorLabel ?? null,
      ipAddress: auditCtx.ipAddress ?? null,
      userAgent: auditCtx.userAgent ?? null,
    });

    return { found: true, row: updatedRow };
  });
}

// ---------------------------------------------------------------------
// Audit trail — dedicated table, no dependency on the missing
// `audit_logs` table used by legacy modules.
// ---------------------------------------------------------------------

export async function insertAuditEntry(client, entry) {
  await uploadsRepo.insertAuditEntryRow(client, entry);
}

/**
 * Strict audit write outside a transaction — throws if the audit record
 * cannot be persisted so critical compliance/review events never fail silently.
 */
export async function recordAuditStrict(entry) {
  await insertAuditEntry(dbRunner, entry);
}

/**
 * Non-fatal audit write for secondary pipeline telemetry — logs clearly AND
 * returns `{ ok, error }` so callers can surface audit warnings instead of
 * silently hiding audit failures.
 */
export async function recordAuditSafe(entry) {
  try {
    await insertAuditEntry(dbRunner, entry);
    return { ok: true };
  } catch (err) {
    logger.error('Failed to record prescription upload audit entry', {
      uploadId: entry.uploadId,
      action: entry.action,
      error: err.message,
    });
    return { ok: false, error: err.message };
  }
}

export function auditContextFromRequest(req) {
  return {
    actorLabel: req.ocrActorLabel || null,
    ipAddress: req.ip || null,
    userAgent: req.headers['user-agent'] || null,
  };
}

// ---------------------------------------------------------------------
// Serialization + error hygiene
// ---------------------------------------------------------------------

/**
 * Strips secrets (OCR API token, DB password) and stack-trace noise from
 * an error message before it is stored in a user-visible field.
 */
export function sanitizeErrorMessage(message) {
  let msg = String(message ?? 'Unknown error');

  for (const secret of [env.paddleOcrToken, env.db?.password]) {
    if (secret && secret.length >= 6) {
      msg = msg.split(secret).join('[redacted]');
    }
  }

  // Collapse newlines (stack traces are never stored here).
  msg = msg.replace(/\s+/g, ' ').trim();

  if (msg.length > 480) {
    msg = `${msg.slice(0, 480)}...`;
  }

  return msg || 'Unknown error';
}

/**
 * Public JSON shape. Deliberately excludes file_path, stored_filename and
 * preprocessed_path — filesystem locations must never reach the client,
 * and no public /uploads URL is ever produced for these documents.
 */
export function serializeUpload(row) {
  if (!row) return null;

  return {
    id: row.id,
    patientId: row.patient_id ?? null,
    doctorId: row.doctor_id ?? null,
    originalFilename: row.original_filename,
    fileSizeBytes: Number(row.file_size_bytes),
    mimeType: row.mime_type,
    uploadSource: row.upload_source,
    checksumSha256: row.checksum_sha256 || null,
    imageWidth: row.image_width ?? null,
    imageHeight: row.image_height ?? null,
    status: row.status,
    rawOcrText: row.raw_ocr_text,
    ocrConfidence:
      row.ocr_confidence !== null && row.ocr_confidence !== undefined
        ? Number(row.ocr_confidence)
        : null,
    ocrDurationMs: row.ocr_duration_ms ?? null,
    ocrLanguage: row.ocr_language ?? null,
    ocrEngine: row.ocr_engine ?? null,
    errorMessage: row.error_message ?? null,
    deletedAt: row.deleted_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    // Access to the original document goes through an authenticated API
    // route (never a static/public URL).
    documentUrl: `/api/prescription-uploads/${row.id}/document`,
  };
}

export function serializeAuditEntry(row) {
  return {
    id: row.id,
    uploadId: row.upload_id,
    action: row.action,
    details: row.details ?? {},
    actorLabel: row.actor_label ?? null,
    ipAddress: row.ip_address ? String(row.ip_address) : null,
    userAgent: row.user_agent ?? null,
    createdAt: row.created_at,
  };
}
