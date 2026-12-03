import { asyncHandler } from '../utils/asyncHandler.js';
import { AppError } from '../utils/AppError.js';
import { recordAudit, auditContextFromRequest } from '../services/audit.service.js';
import * as assistant from '../services/clinicalAssistant.service.js';
import { getMedGemmaConfig } from '../services/medgemmaProvider.service.js';
import { MANDATORY_CLINICAL_AI_DISCLAIMER } from '../services/clinicalAiSafety.service.js';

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

  const { session, message, metadata } = await assistant.ask({
    sessionId,
    question,
    askedBy: req.user?.id,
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
  const roles = req.roles || [];
  const canInspectAny = roles.some((r) =>
    ['admin', 'hospital_admin', 'platform_admin', 'auditor', 'doctor', 'system'].includes(r)
  );
  const isOwner = Boolean(req.user?.id && history.session?.started_by === req.user.id);
  if (req.authMode === 'keycloak' && !canInspectAny && !isOwner) {
    throw new AppError('You do not have permission to access this clinical assistant session.', 403, 'FORBIDDEN');
  }
  res.json({ success: true, data: history });
});

export const getPrescriptionSessionHistory = asyncHandler(async (req, res) => {
  const history = await assistant.getHistoryForPrescription(req.params.id);
  res.json({ success: true, data: history });
});
