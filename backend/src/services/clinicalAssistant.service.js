import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';
import * as defaultSessionsRepo from '../repositories/clinicalAssistant.repository.js';
import { findMedicinesInText, listAllMedicineNames } from './medicineLookup.service.js';
import { detectInteractions, detectAllergyWarnings, detectContraindications } from './drugSafety.service.js';
import {
  MANDATORY_CLINICAL_AI_DISCLAIMER,
  validateClinicalAiInput,
} from './clinicalAiSafety.service.js';
import { createMedGemmaProvider } from './medgemmaProvider.service.js';

let sessionsRepo = defaultSessionsRepo;

/**
 * Test seam for substituting the PostgreSQL session repository in deterministic
 * unit/integration tests without requiring a live Postgres instance.
 */
export function __setSessionsRepoForTests(repo) {
  sessionsRepo = repo || defaultSessionsRepo;
}

/**
 * ClinicalAssistantProvider — the integration seam for a real AI clinical
 * decision-support system (MedGemma, HL7 CDS Hooks-compatible service, etc.).
 * Every provider implements `ask({ question, context }) -> { answer, groundingRefs, ... }`.
 * The active provider is chosen by CLINICAL_ASSISTANT_PROVIDER; new providers
 * register themselves below without touching the controller/routes/session layer.
 */
const providers = new Map();

export function registerClinicalAssistantProvider(name, provider) {
  providers.set(name, provider);
}

export function listClinicalAssistantProviders() {
  return [...providers.keys()];
}

/**
 * Default provider: deterministic, rule-based, and fully local. It reuses
 * the existing medicine-lookup and drug-safety engines so the assistant's
 * answers are grounded in the same data the rest of the app trusts, and
 * never fabricates a clinical claim. Also serves as the safe fallback when
 * MedGemma is unavailable, times out, or returns invalid/unsafe output.
 */
registerClinicalAssistantProvider('rule-based', {
  async ask({ question, context = {} }) {
    const combinedText = [question, ...(context.currentMedicines || [])].join(' ');
    const medicines = findMedicinesInText(combinedText).map((m) => ({
      medicineId: m.medicine.id,
      genericName: m.medicine.genericName,
      brandNames: m.medicine.brandNames,
      allergyClass: m.medicine.allergyClass,
      isHighRisk: m.medicine.isHighRisk,
      rawText: m.matchedName,
    }));

    const interactions = detectInteractions(medicines);
    const allergyWarnings = detectAllergyWarnings(medicines, context.knownAllergies || []);
    const contraindications = detectContraindications(medicines, context.diagnosisText || '');

    const parts = [];
    if (interactions.length) {
      parts.push(`Detected ${interactions.length} potential drug interaction(s) among the medicines discussed.`);
    }
    if (allergyWarnings.length) {
      parts.push(`${allergyWarnings.length} allergy warning(s) apply given the patient's known allergies.`);
    }
    if (contraindications.length) {
      parts.push(`${contraindications.length} contraindication flag(s) were found against the stated diagnosis.`);
    }
    if (!parts.length) {
      parts.push('No interaction, allergy, or contraindication flags were found for the medicines referenced in your question.');
    }
    parts.push('This is a rule-based safety check, not a diagnosis — a licensed clinician should confirm any clinical decision.');

    return {
      answer: parts.join(' '),
      groundingRefs: [
        { type: 'interactions', count: interactions.length },
        { type: 'allergyWarnings', count: allergyWarnings.length },
        { type: 'contraindications', count: contraindications.length },
        { type: 'knownMedicineCatalog', count: listAllMedicineNames().length },
        { type: 'requiresHumanReview', value: true },
      ],
      structuredAssessment: {
        summary: parts.join(' '),
        category: 'medication_safety',
        confidenceLevel: 'medium',
        uncertaintyIndicators: ['Deterministic rule-based catalog check; full clinical context requires clinician review.'],
        evidencePoints: [
          `Evaluated ${medicines.length} recognized medicine(s) against local drug safety catalog.`,
        ],
        cautions: [
          ...(interactions.length ? [`${interactions.length} potential drug interaction(s) flagged.`] : []),
          ...(allergyWarnings.length ? [`${allergyWarnings.length} allergy warning(s) flagged.`] : []),
          ...(contraindications.length ? [`${contraindications.length} contraindication flag(s) flagged.`] : []),
        ],
        requiresHumanReview: true,
        verificationStatus: 'unverified_suggestion',
        disclaimer: MANDATORY_CLINICAL_AI_DISCLAIMER,
      },
      safetyFlags: ['rule_based_safety_check'],
      requiresHumanReview: true,
      verificationStatus: 'unverified_suggestion',
      disclaimer: MANDATORY_CLINICAL_AI_DISCLAIMER,
    };
  },
});

// Register dedicated MedGemma clinical AI provider (explicitly activated only
// when CLINICAL_ASSISTANT_PROVIDER=medgemma and MEDGEMMA_API_URL is configured).
registerClinicalAssistantProvider('medgemma', createMedGemmaProvider());

function getProviderEntry() {
  const name = (process.env.CLINICAL_ASSISTANT_PROVIDER || 'rule-based').trim().toLowerCase();
  const provider = providers.get(name);
  if (!provider) {
    throw AppError.internal(`No clinical assistant provider registered as "${name}".`);
  }
  return { name, provider };
}

export async function startSession({ prescriptionId, patientId, startedBy, hospitalId = null }) {
  return sessionsRepo.createSession({ prescriptionId, patientId, startedBy, hospitalId });
}

export async function ask({ sessionId, question, context = {}, askedBy, hospitalId = null }) {
  const validated = validateClinicalAiInput({ question, context });

  let session = sessionId ? await sessionsRepo.findSession(sessionId) : null;
  if (!session) {
    session = await startSession({
      prescriptionId: validated.context.prescriptionId,
      patientId: validated.context.patientId,
      startedBy: askedBy,
      hospitalId,
    });
  }

  await sessionsRepo.insertMessage({
    sessionId: session.id,
    role: 'user',
    content: validated.question,
  });

  const { name: requestedProvider, provider } = getProviderEntry();
  let providerUsed = requestedProvider;
  let fallbackUsed = false;
  let fallbackCode = null;
  let fallbackReason = null;
  let result;

  try {
    result = await provider.ask({
      question: validated.question,
      context: validated.context,
    });
  } catch (err) {
    const errorCode = err?.code || 'PROVIDER_ERROR';
    logger.warn('Clinical assistant provider failed — evaluating safe fallback', {
      requestedProvider,
      errorCode,
      error: err.message,
    });

    // Safe fallback to deterministic local rule-based engine when MedGemma
    // fails, times out, or produces invalid/unsafe output — hospital workflows
    // remain available without silently invoking any unapproved AI provider.
    if (requestedProvider !== 'rule-based' && providers.has('rule-based')) {
      fallbackUsed = true;
      fallbackCode = errorCode;
      fallbackReason = err.message;
      providerUsed = 'rule-based';

      const fallbackProvider = providers.get('rule-based');
      result = await fallbackProvider.ask({
        question: validated.question,
        context: validated.context,
      });

      result = {
        ...result,
        groundingRefs: [
          ...(result.groundingRefs || []),
          { type: 'fallbackFrom', provider: requestedProvider, code: fallbackCode },
        ],
        safetyFlags: [
          ...(result.safetyFlags || []),
          'fallback_to_rule_based',
          `fallback_reason:${fallbackCode}`,
        ],
      };
    } else {
      logger.error('Clinical assistant provider failed with no fallback available', {
        requestedProvider,
        error: err.message,
      });
      throw AppError.internal('The clinical assistant provider is temporarily unavailable.');
    }
  }

  const persistedProviderLabel = fallbackUsed
    ? `${providerUsed} (fallback from ${requestedProvider})`
    : providerUsed;

  const message = await sessionsRepo.insertMessage({
    sessionId: session.id,
    role: 'assistant',
    content: result.answer,
    provider: persistedProviderLabel,
    groundingRefs: result.groundingRefs,
  });

  const metadata = {
    requestedProvider,
    providerUsed,
    fallbackUsed,
    fallbackCode,
    fallbackReason,
    requiresHumanReview: true,
    verificationStatus: 'unverified_suggestion',
    safetyDisclaimer: result.disclaimer || MANDATORY_CLINICAL_AI_DISCLAIMER,
    safetyFlags: result.safetyFlags || [],
    structuredAssessment: result.structuredAssessment || null,
    deidentification: result.deidentification || null,
    model: result.model || null,
  };

  return { session, message, metadata };
}

export async function getHistory(sessionId) {
  const session = await sessionsRepo.findSession(sessionId);
  if (!session) throw AppError.notFound('Clinical assistant session not found.');
  const messages = await sessionsRepo.listMessages(sessionId);
  return { session, messages };
}

export async function getHistoryForPrescription(prescriptionId) {
  const session = await sessionsRepo.findSessionByPrescription(prescriptionId);
  if (!session) return { session: null, messages: [] };
  const messages = await sessionsRepo.listMessages(session.id);
  return { session, messages };
}
