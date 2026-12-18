import { asyncHandler } from '../utils/asyncHandler.js';
import { AppError } from '../utils/AppError.js';
import { recordAudit, auditContextFromRequest } from '../services/audit.service.js';
import * as assistant from '../services/clinicalAssistant.service.js';
import { getMedGemmaConfig } from '../services/medgemmaProvider.service.js';
import { MANDATORY_CLINICAL_AI_DISCLAIMER } from '../services/clinicalAiSafety.service.js';
import {
  assertPrescriptionAccess,
  assertTenantOwnership,
  resolveTenantListContext,
} from '../services/tenantGuard.service.js';
import { assertPatientTenantAccess } from '../services/patients.service.js';

const SESSION_INSPECT_ROLES = new Set([
  'admin', 'hospital_admin', 'platform_admin', 'auditor', 'system',
]);

async function assertSessionAccess(req, session) {
  const roles = req.roles || [];
  const canInspectAny = roles.some((r) => SESSION_INSPECT_ROLES.has(r));
  const isOwner = Boolean(req.user?.id && session?.started_by === req.user.id);
  if (!canInspectAny && !isOwner) {
    throw new AppError('You do not have permission to access this clinical assistant session.', 403, 'FORBIDDEN');
  }
  if (session?.prescription_id) {
    await assertPrescriptionAccess(req, session.prescription_id, 'clinical assistant session');
  } else if (session?.patient_id) {
    await assertPatientTenantAccess(req, session.patient_id);
  } else {
    assertTenantOwnership(req, session, 'clinical assistant session');
  }
}

export const getAssistantStatus = asyncHandler(async (req, res) => {
  const activeProvider = (process.env.CLINICAL_ASSISTANT_PROVIDER || 'rule-based').trim().toLowerCase();
  const medgemmaCfg = getMedGemmaConfig();
  res.json({
    success: true,
    data: {
      activeProvider,
      registeredProviders: assistant.listClinicalAssistantProviders(),
      medgemmaConfigured: Boolean(medgemmaCfg.apiUrl),
      medgemmaModel: medgemmaCfg.apiUrl ? medgemmaCfg.model : null,
      fallbackProvider: 'rule-based',
      requiresHumanReview: true,
      safetyDisclaimer: MANDATORY_CLINICAL_AI_DISCLAIMER,
    },
  });
});

export const askAssistant = asyncHandler(async (req, res) => {
  const {
    question,
    sessionId,
    prescriptionId,
    patientId,
    patientName,
    currentMedicines,
    knownAllergies,
    diagnosisText,
  } = req.body || {};

  let patient = null;
  if (patientId) {
    patient = await assertPatientTenantAccess(req, patientId);
  }
  let prescription = null;
  if (prescriptionId) {
    prescription = await assertPrescriptionAccess(req, prescriptionId, 'prescription record');
    if (patientId && prescription.patient_id && String(prescription.patient_id) !== String(patientId)) {
      throw AppError.badRequest('"prescriptionId" does not belong to the specified patient.');
    }
  }
  if (sessionId) {
    try {
      const existing = await assistant.getHistory(sessionId);
      await assertSessionAccess(req, existing.session);
    } catch (err) {
      if (err?.statusCode !== 404) throw err;
    }
  }
  const tenant = resolveTenantListContext(req);
  const hospitalId = tenant.hospitalId
    || (tenant.platformAdmin ? req.body?.hospitalId || req.body?.hospital_id || null : null)
    || prescription?.hospital_id
    || patient?.hospital_id
    || null;

  const { session, message, metadata } = await assistant.ask({
    sessionId,
    question,
    askedBy: req.user?.id,
    hospitalId,
    context: {
      prescriptionId,
      patientId,
      patientName,
      currentMedicines,
      knownAllergies,
      diagnosisText,
    },
  });

  await recordAudit({
    userId: req.user?.id,
    prescriptionId: prescriptionId || session.prescription_id,
    action: 'CLINICAL_ASSISTANT_QUERIED',
    details: {
      sessionId: session.id,
      requestedProvider: metadata.requestedProvider,
      provider: message.provider,
      providerUsed: metadata.providerUsed,
      fallbackUsed: metadata.fallbackUsed,
      fallbackCode: metadata.fallbackCode,
      requiresHumanReview: metadata.requiresHumanReview,
      redactedPiiCategories: metadata.deidentification?.redactedCategories || [],
    },
    ...auditContextFromRequest(req),
  });

  res.status(201).json({ success: true, data: { sessionId: session.id, message, metadata } });
});

export const getSessionHistory = asyncHandler(async (req, res) => {
  const history = await assistant.getHistory(req.params.sessionId);
  await assertSessionAccess(req, history.session);
  res.json({ success: true, data: history });
});

export const getPrescriptionSessionHistory = asyncHandler(async (req, res) => {
  await assertPrescriptionAccess(req, req.params.id, 'clinical assistant history');
  const history = await assistant.getHistoryForPrescription(req.params.id);
  res.json({ success: true, data: history });
});
