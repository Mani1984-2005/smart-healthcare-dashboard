import pool from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { logger } from '../utils/logger.js';
import { recordAudit, auditContextFromRequest } from '../services/audit.service.js';
import { assertPrescriptionAccess, assertTenantOwnership, resolveTenantListContext } from '../services/tenantGuard.service.js';
import { runAiAnalysis } from '../services/aiAnalysis.service.js';
import * as aiAnalysisRepo from '../repositories/aiAnalysis.repository.js';
import {
  beginTransaction,
  commitTransaction,
  rollbackTransaction,
} from '../db/transaction.js';

/**
 * POST /api/prescriptions/:id/analyze
 * Runs the offline AI Clinical Engine against a prescription's OCR text
 * and persists the structured result. Re-running replaces the previous
 * analysis for that prescription (one analysis per prescription).
 */
export const analyzePrescription = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { knownAllergies = [] } = req.body || {};
  const auditCtx = auditContextFromRequest(req);

  const prescription = await aiAnalysisRepo.findPrescriptionForAnalysis(id);
  if (!prescription) {
    throw AppError.notFound('Prescription not found');
  }
  resolveTenantListContext(req);
  assertTenantOwnership(req, prescription, 'prescription record');

  if (prescription.status !== 'ocr_complete') {
    throw AppError.conflict(
      `Cannot analyze this prescription yet — OCR status is "${prescription.status}". Wait for OCR to complete first.`
    );
  }
  if (!prescription.raw_ocr_text || !prescription.raw_ocr_text.trim()) {
    throw AppError.conflict('OCR completed but no text was extracted, so there is nothing to analyze.');
  }

  await recordAudit({ prescriptionId: id, action: 'AI_ANALYSIS_STARTED', ...auditCtx });

  let analysis;
  let analysisId;
  const client = await pool.connect();
  try {
    analysis = runAiAnalysis({ rawOcrText: prescription.raw_ocr_text, patientAllergies: knownAllergies });

    await beginTransaction(client);

    // One analysis per prescription — replace any previous run.
    const analysisRow = await aiAnalysisRepo.upsertAnalysis(
      analysis,
      { prescriptionId: id, knownAllergies },
      client
    );
    analysisId = analysisRow.id;

    // Clear previous child rows for a clean re-analysis
    await aiAnalysisRepo.clearAnalysisChildren(analysisId, client);

    for (const med of analysis.medicines) {
      await aiAnalysisRepo.insertExtractedMedicine(analysisId, med, client);
    }
    for (const inter of analysis.interactions) {
      await aiAnalysisRepo.insertInteraction(analysisId, inter, client);
    }
    for (const dup of analysis.duplicates) {
      await aiAnalysisRepo.insertDuplicateFlag(analysisId, dup, client);
    }
    for (const warn of analysis.allergyWarnings) {
      await aiAnalysisRepo.insertAllergyWarning(analysisId, warn, client);
    }
    for (const flag of analysis.contraindications) {
      await aiAnalysisRepo.insertContraindicationFlag(analysisId, flag, client);
    }

    await commitTransaction(client);
  } catch (err) {
    await rollbackTransaction(client);
    logger.error('AI analysis failed', { prescriptionId: id, error: err.message });
    client.release();
    await recordAudit({ prescriptionId: id, action: 'AI_ANALYSIS_FAILED', details: { error: err.message }, ...auditCtx });
    throw err;
  }
  client.release();

  await recordAudit({
    prescriptionId: id,
    action: 'AI_ANALYSIS_COMPLETED',
    details: {
      medicinesFound: analysis.medicines.length,
      riskLevel: analysis.riskLevel,
      interactions: analysis.interactions.length,
      allergyWarnings: analysis.allergyWarnings.length,
    },
    ...auditCtx,
  });

  res.status(201).json({ success: true, data: await serializeFullAnalysis(analysisId) });
});

/**
 * GET /api/prescriptions/:id/analysis
 * Fetches the most recent stored AI analysis for a prescription.
 */
export const getPrescriptionAnalysis = asyncHandler(async (req, res) => {
  const { id } = req.params;
  await assertPrescriptionAccess(req, id, 'prescription analysis');

  const analysisId = await aiAnalysisRepo.findAnalysisIdByPrescription(id);
  if (!analysisId) {
    throw AppError.notFound('No AI analysis found for this prescription yet. Run analysis first.');
  }

  await recordAudit({ prescriptionId: id, action: 'ANALYSIS_VIEWED', ...auditContextFromRequest(req) });

  res.json({ success: true, data: await serializeFullAnalysis(analysisId) });
});

// ---------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------

async function serializeFullAnalysis(analysisId) {
  const {
    analysis: a,
    medicines,
    interactions,
    duplicates,
    allergyWarnings,
    contraindications,
  } = await aiAnalysisRepo.findFullAnalysisById(analysisId);

  return {
    id: a.id,
    prescriptionId: a.prescription_id,
    patientName: a.patient_name,
    patientNameConfidence: numOrNull(a.patient_name_confidence),
    doctorName: a.doctor_name,
    doctorNameConfidence: numOrNull(a.doctor_name_confidence),
    diagnosis: a.diagnosis,
    diagnosisConfidence: numOrNull(a.diagnosis_confidence),
    summary: a.summary,
    overallConfidence: numOrNull(a.overall_confidence),
    riskLevel: a.risk_level,
    analysisVersion: a.analysis_version,
    knownAllergiesInput: a.known_allergies_input || [],
    createdAt: a.created_at,
    updatedAt: a.updated_at,
    medicines: medicines.map(serializeMedicine),
    interactions: interactions.map(serializeInteraction),
    duplicates: duplicates.map((r) => ({
      medicineName: r.medicine_name,
      occurrenceCount: r.occurrence_count,
    })),
    allergyWarnings: allergyWarnings.map((r) => ({
      medicineName: r.medicine_name,
      allergyClass: r.allergy_class,
      matchedAllergy: r.matched_allergy,
      severity: r.severity,
      description: r.description,
    })),
    contraindications: contraindications.map((r) => ({
      medicineName: r.medicine_name,
      condition: r.condition,
      severity: r.severity,
      description: r.description,
    })),
  };
}

function serializeMedicine(r) {
  return {
    id: r.id,
    rawText: r.raw_text,
    medicineKey: r.medicine_key,
    genericName: r.generic_name,
    matchedAs: r.matched_as,
    matchKind: r.match_kind,
    category: r.category,
    dosage: r.dosage,
    dosageAmount: numOrNull(r.dosage_amount),
    dosageUnit: r.dosage_unit,
    frequency: r.frequency,
    frequencyCode: r.frequency_code,
    duration: r.duration,
    durationDays: r.duration_days,
    route: r.route,
    isHighRisk: r.is_high_risk,
    isControlled: r.is_controlled,
    allergyClass: r.allergy_class,
    confidence: numOrNull(r.confidence),
  };
}

function serializeInteraction(r) {
  return {
    medicineA: r.medicine_a,
    medicineB: r.medicine_b,
    severity: r.severity,
    description: r.description,
  };
}

function numOrNull(v) {
  return v === null || v === undefined ? null : Number(v);
}

export { serializeFullAnalysis, serializeMedicine };
