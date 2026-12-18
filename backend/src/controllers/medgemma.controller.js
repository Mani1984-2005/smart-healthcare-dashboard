// backend/src/controllers/medgemma.controller.js
//
// Express route controllers for Phase 3 MedGemma Clinical Intelligence APIs.
// Records strictly PHI-free operational audit entries (zero raw prompts,
// zero patient names, zero raw clinical documents in logs).

import { asyncHandler } from '../utils/asyncHandler.js';
import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';
import {
  getMedGemmaStatus,
  runMedGemmaClinicalQuery,
  analyzeExistingOcrUpload,
} from '../services/medgemma.service.js';
import { retrieveClinicalEvidence } from '../services/medgemmaEvidence.service.js';
import { buildSafeMedGemmaAuditMeta } from '../services/medgemmaSafety.service.js';
import * as prescriptionUploadsService from '../services/prescriptionUploads.service.js';
import {
  assertPatientSelfScope,
  assertPrescriptionAccess,
  assertTenantOwnership,
} from '../services/tenantGuard.service.js';
import { assertPatientTenantAccess } from '../services/patients.service.js';

async function assertContextAccess(req, body) {
  const ctx = body?.context && typeof body.context === 'object' ? body.context : {};
  const patientId = ctx.patientId ?? body?.patientId ?? null;
  const prescriptionId = ctx.prescriptionId ?? body?.prescriptionId ?? null;
  if (patientId) {
    await assertPatientTenantAccess(req, patientId);
  }
  if (prescriptionId) {
    await assertPrescriptionAccess(req, prescriptionId, 'prescription record');
  }
}

function attachAbortController(req) {
  const controller = new AbortController();
  req.on('close', () => {
    if (!req.complete) {
      controller.abort();
    }
  });
  return controller;
}

export const getStatus = asyncHandler(async (req, res) => {
  const status = getMedGemmaStatus({ roles: req.roles || [] });
  res.json({
    success: true,
    data: status,
  });
});

export const queryMedGemma = asyncHandler(async (req, res) => {
  const abortController = attachAbortController(req);
  await assertContextAccess(req, req.body);
  const result = await runMedGemmaClinicalQuery({
    payload: req.body || {},
    roles: req.roles || [],
    signal: abortController.signal,
  });

  logger.info(
    'MedGemma clinical intelligence request processed',
    buildSafeMedGemmaAuditMeta({
      requestId: req.requestId,
      taskType: result.meta.taskType,
      actorRoles: req.roles || [],
      providerType: result.meta.providerType,
      model: result.meta.model,
      modelStatus: result.modelStatus,
      redactionCount: result.safety.deidentification.redactionCount,
      redactedCategories: result.safety.deidentification.redactedCategories,
      promptInjectionDetected: result.safety.promptInjectionDetected,
      urgentRedFlagCount: result.safety.urgentRedFlags.length,
      latencyMs: result.meta.latencyMs,
    })
  );

  res.status(200).json({
    success: true,
    data: result,
  });
});

export const analyzeDocument = asyncHandler(async (req, res) => {
  const abortController = attachAbortController(req);
  const body = req.body || {};
  const taskType = body.taskType || 'document_summary';
  await assertContextAccess(req, body);

  const result = await runMedGemmaClinicalQuery({
    payload: {
      ...body,
      taskType,
    },
    roles: req.roles || [],
    signal: abortController.signal,
  });

  logger.info(
    'MedGemma document analysis request processed',
    buildSafeMedGemmaAuditMeta({
      requestId: req.requestId,
      taskType: result.meta.taskType,
      actorRoles: req.roles || [],
      providerType: result.meta.providerType,
      model: result.meta.model,
      modelStatus: result.modelStatus,
      redactionCount: result.safety.deidentification.redactionCount,
      redactedCategories: result.safety.deidentification.redactedCategories,
      promptInjectionDetected: result.safety.promptInjectionDetected,
      urgentRedFlagCount: result.safety.urgentRedFlags.length,
      latencyMs: result.meta.latencyMs,
    })
  );

  res.status(200).json({
    success: true,
    data: result,
  });
});

export const analyzeOcrUpload = asyncHandler(async (req, res) => {
  const abortController = attachAbortController(req);
  const { uploadId } = req.params;
  const { question, knownAllergies, diagnosisText } = req.body || {};

  const upload = await prescriptionUploadsService.getUploadById(uploadId);
  if (!upload) {
    throw AppError.notFound('Prescription OCR upload not found.');
  }
  assertTenantOwnership(req, upload, 'prescription OCR upload');
  assertPatientSelfScope(req, upload.patient_id, 'prescription OCR upload');

  const result = await analyzeExistingOcrUpload({
    uploadId,
    question,
    knownAllergies: Array.isArray(knownAllergies) ? knownAllergies : [],
    diagnosisText: typeof diagnosisText === 'string' ? diagnosisText : '',
    roles: req.roles || [],
    signal: abortController.signal,
  });

  logger.info(
    'MedGemma OCR prescription interpretation processed',
    buildSafeMedGemmaAuditMeta({
      requestId: req.requestId,
      taskType: 'ocr_analysis',
      actorRoles: req.roles || [],
      providerType: result.meta.providerType,
      model: result.meta.model,
      modelStatus: result.modelStatus,
      redactionCount: result.safety.deidentification.redactionCount,
      redactedCategories: result.safety.deidentification.redactedCategories,
      promptInjectionDetected: result.safety.promptInjectionDetected,
      urgentRedFlagCount: result.safety.urgentRedFlags.length,
      latencyMs: result.meta.latencyMs,
      sourceUploadId: uploadId,
    })
  );

  res.status(200).json({
    success: true,
    data: result,
  });
});

export const lookupEvidence = asyncHandler(async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 500) : '';
  const medicines =
    typeof req.query.medicines === 'string'
      ? req.query.medicines
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 20)
      : [];
  const allergies =
    typeof req.query.allergies === 'string'
      ? req.query.allergies
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 15)
      : [];
  const diagnosisText =
    typeof req.query.diagnosis === 'string' ? req.query.diagnosis.slice(0, 400) : '';
  const taskType =
    typeof req.query.taskType === 'string' ? req.query.taskType.slice(0, 60) : 'clinical_qa';

  const evidence = retrieveClinicalEvidence({
    query: q,
    medicines,
    allergies,
    diagnosisText,
    taskType,
  });

  res.json({
    success: true,
    data: evidence,
  });
});
