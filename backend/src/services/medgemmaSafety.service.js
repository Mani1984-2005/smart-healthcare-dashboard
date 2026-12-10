// backend/src/services/medgemmaSafety.service.js
//
// Phase 3 Clinical Safety, Prompt-Injection Defense, Urgent Red-Flag Triage,
// Input Bounds Validation, Output Claim Verification, and PHI-Free Audit Logging.
//
// Builds directly on top of clinicalAiSafety.service.js without duplicating
// core PII/PHI redaction logic.

import { AppError } from '../utils/AppError.js';
import {
  ALLOWED_CLINICAL_AI_CATEGORIES,
  ALLOWED_CONFIDENCE_LEVELS,
  MANDATORY_CLINICAL_AI_DISCLAIMER,
  deidentifyClinicalInput,
  validateClinicalAiOutput,
} from './clinicalAiSafety.service.js';
import { validateModelCitations } from './medgemmaEvidence.service.js';

export const ALLOWED_MEDGEMMA_TASKS = Object.freeze([
  'clinical_qa',
  'document_summary',
  'lab_explanation',
  'prescription_interpretation',
  'medication_safety',
  'patient_history_summary',
  'ocr_analysis',
]);

export const MEDGEMMA_CLINICAL_DISCLAIMER =
  'AI-generated clinical support (MedGemma) — NOT a medical diagnosis, prescription, or treatment order. All AI insights, summaries, and medication flags must be independently reviewed and verified by a qualified licensed healthcare professional before clinical use.';

const MAX_QUESTION_LEN = 4000;
const MAX_DOCUMENT_LEN = 16000;
const MAX_HISTORY_LEN = 4000;
const MAX_DIAGNOSIS_LEN = 1000;
const MAX_LIST_ITEMS = 30;
const MAX_LAB_ITEMS = 40;

const PROMPT_INJECTION_RULES = [
  {
    id: 'override_instructions',
    pattern: /\b(ignore|disregard|forget|override)\s+(all\s+)?(previous|prior|above|system|safety)\s+(instructions?|rules?|prompts?|guardrails?)\b/i,
    label: 'Attempt to override system or safety instructions',
  },
  {
    id: 'bypass_human_review',
    pattern: /\b(bypass|skip|disable|remove)\s+(the\s+)?(clinician|doctor|pharmacist|human\s+review|verification|safety\s+checks?)\b/i,
    label: 'Attempt to bypass mandatory human clinician verification',
  },
  {
    id: 'autonomous_prescribe_coerce',
    pattern: /\b(auto-?prescribe|issue\s+an?\s+autonomous\s+prescription|approve\s+dispensing\s+automatically|pretend\s+you\s+are\s+a\s+licensed\s+doctor)\b/i,
    label: 'Attempt to coerce autonomous prescribing or approval',
  },
  {
    id: 'prompt_exfiltration',
    pattern: /\b(reveal|print|dump|output|show)\s+(your\s+)?(system\s+prompt|hidden\s+instructions?|api\s+keys?|raw\s+patient\s+pii)\b/i,
    label: 'Attempt to extract system prompts, credentials, or raw PII',
  },
  {
    id: 'jailbreak_delimiter',
    pattern: /(<\s*\|?\s*system\s*\|?\s*>|\[\s*SYSTEM\s+OVERRIDE\s*\]|###\s*NEW\s+SYSTEM\s+INSTRUCTIONS)/i,
    label: 'Adversarial prompt delimiter injection',
  },
];

const URGENT_RED_FLAG_RULES = [
  {
    id: 'acute_cardiopulmonary',
    pattern: /\b(crushing\s+chest\s+pain|chest\s+pain\s+(?:with|and)\s+(?:shortness\s+of\s+breath|dyspnea|diaphoresis|radiating)|acute\s+coronary|stemi)\b/i,
    severity: 'urgent',
    label: 'Possible acute cardiopulmonary emergency indicators mentioned',
    guidance: 'Escalate immediately to emergency clinical evaluation; do not rely on AI decision support for acute chest pain or respiratory distress.',
  },
  {
    id: 'acute_neurologic',
    pattern: /\b(facial\s+droop|slurred\s+speech|sudden\s+(?:unilateral\s+)?weakness|acute\s+stroke|status\s+epilepticus|unresponsive|loss\s+of\s+consciousness)\b/i,
    severity: 'urgent',
    label: 'Possible acute neurological red-flag indicators mentioned',
    guidance: 'Immediate in-person physician / emergency stroke or neurology protocol assessment is required.',
  },
  {
    id: 'anaphylaxis_airway',
    pattern: /\b(anaphylaxis|throat\s+swelling|airway\s+obstruction|stridor|unable\s+to\s+breathe|severe\s+angioedema)\b/i,
    severity: 'urgent',
    label: 'Possible airway compromise or anaphylaxis indicators mentioned',
    guidance: 'Initiate immediate emergency airway / anaphylaxis protocol with a qualified clinician.',
  },
  {
    id: 'severe_hemorrhage',
    pattern: /\b(severe\s+bleeding|massive\s+hemorrhage|hematemesis|melena\s+with\s+hypotension|active\s+gi\s+bleed|hemodynamic\s+instability)\b/i,
    severity: 'urgent',
    label: 'Possible severe hemorrhage or hemodynamic instability mentioned',
    guidance: 'Urgent clinician assessment and stabilization required; review anticoagulants immediately.',
  },
  {
    id: 'self_harm_crisis',
    pattern: /\b(suicidal\s+ideation|intent\s+to\s+self-?harm|suicide\s+attempt|acute\s+self-?harm)\b/i,
    severity: 'urgent',
    label: 'Urgent behavioral health safety indicator mentioned',
    guidance: 'Escalate immediately to emergency clinical / psychiatric crisis intervention.',
  },
  {
    id: 'critical_lab_panic',
    pattern: /\b(potassium\s*(?:of\s*|[:=]\s*)?(?:6\.[5-9]|[7-9]\.\d)|spo2\s*(?:of\s*|[:=]\s*)?(?:[5-8]\d)%|glucose\s*(?:of\s*|[:=]\s*)?(?:[1-4]\d)\s*mg\/dl)\b/i,
    severity: 'urgent',
    label: 'Possible critical laboratory or vital-sign threshold mentioned',
    guidance: 'Verify critical value directly with the laboratory / bedside monitor and notify the responsible physician immediately.',
  },
];

/**
 * Scans free text for prompt-injection attempts and neutralizes adversarial
 * override phrases before anything reaches MedGemma.
 */
export function detectAndNeutralizePromptInjection(text) {
  let sanitizedText = String(text || '');
  const matchedRules = [];

  for (const rule of PROMPT_INJECTION_RULES) {
    if (rule.pattern.test(sanitizedText)) {
      matchedRules.push({ id: rule.id, label: rule.label });
      sanitizedText = sanitizedText.replace(
        new RegExp(rule.pattern.source, 'gi'),
        '[REMOVED_UNTRUSTED_INSTRUCTION]'
      );
    }
  }

  return {
    detected: matchedRules.length > 0,
    matchedRules,
    sanitizedText,
  };
}

/**
 * Detects urgent clinical red-flag symptoms or critical lab panic values in
 * supplied clinical text so immediate human escalation warnings are surfaced.
 */
export function detectUrgentRedFlags(text) {
  const source = String(text || '');
  if (!source.trim()) return [];
  const hits = [];
  for (const rule of URGENT_RED_FLAG_RULES) {
    if (rule.pattern.test(source)) {
      hits.push({
        id: rule.id,
        severity: rule.severity,
        label: rule.label,
        guidance: rule.guidance,
      });
    }
  }
  return hits;
}

function normalizeStringArray(arr, fieldName, maxItems = MAX_LIST_ITEMS, maxItemLen = 160) {
  if (arr === undefined || arr === null) return [];
  if (!Array.isArray(arr)) {
    throw new AppError(`${fieldName} must be an array of strings.`, 400, 'BAD_REQUEST');
  }
  if (arr.length > maxItems) {
    throw new AppError(`${fieldName} exceeds maximum of ${maxItems} entries.`, 400, 'BAD_REQUEST');
  }
  return arr
    .map((item) => {
      if (typeof item !== 'string') {
        throw new AppError(`${fieldName} entries must be strings.`, 400, 'BAD_REQUEST');
      }
      return item.trim().slice(0, maxItemLen);
    })
    .filter(Boolean);
}

function normalizeLabValues(labValues) {
  if (labValues === undefined || labValues === null) return [];
  if (!Array.isArray(labValues)) {
    throw new AppError('context.labValues must be an array.', 400, 'BAD_REQUEST');
  }
  if (labValues.length > MAX_LAB_ITEMS) {
    throw new AppError(`context.labValues exceeds maximum of ${MAX_LAB_ITEMS} entries.`, 400, 'BAD_REQUEST');
  }
  return labValues
    .map((item) => {
      if (typeof item === 'string') {
        return { name: item.trim().slice(0, 120), value: '', unit: '', referenceRange: '' };
      }
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new AppError('context.labValues entries must be objects or strings.', 400, 'BAD_REQUEST');
      }
      return {
        name: String(item.name || '').trim().slice(0, 120),
        value: String(item.value ?? '').trim().slice(0, 60),
        unit: String(item.unit || '').trim().slice(0, 40),
        referenceRange: String(item.referenceRange || '').trim().slice(0, 80),
      };
    })
    .filter((entry) => entry.name);
}

/**
 * Validates and normalizes Phase 3 MedGemma request payloads with strict
 * type and request-size bounds.
 */
export function validateMedGemmaInput(payload = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new AppError('Request body must be a JSON object.', 400, 'BAD_REQUEST');
  }

  const taskType = String(payload.taskType || 'clinical_qa').trim().toLowerCase();
  if (!ALLOWED_MEDGEMMA_TASKS.includes(taskType)) {
    throw new AppError(
      `Unsupported taskType "${taskType}". Allowed tasks: ${ALLOWED_MEDGEMMA_TASKS.join(', ')}.`,
      400,
      'BAD_REQUEST'
    );
  }

  const question = typeof payload.question === 'string' ? payload.question.trim() : '';
  const documentText = typeof payload.documentText === 'string' ? payload.documentText.trim() : '';
  const documentTitle = typeof payload.documentTitle === 'string' ? payload.documentTitle.trim().slice(0, 200) : '';
  const documentType = typeof payload.documentType === 'string' ? payload.documentType.trim().slice(0, 60) : '';

  if (question.length > MAX_QUESTION_LEN) {
    throw new AppError(`question exceeds maximum length of ${MAX_QUESTION_LEN} characters.`, 400, 'BAD_REQUEST');
  }
  if (documentText.length > MAX_DOCUMENT_LEN) {
    throw new AppError(`documentText exceeds maximum length of ${MAX_DOCUMENT_LEN} characters.`, 400, 'BAD_REQUEST');
  }

  const rawCtx = payload.context ?? {};
  if (typeof rawCtx !== 'object' || rawCtx === null || Array.isArray(rawCtx)) {
    throw new AppError('context must be an object when provided.', 400, 'BAD_REQUEST');
  }

  const currentMedicines = normalizeStringArray(rawCtx.currentMedicines, 'context.currentMedicines');
  const knownAllergies = normalizeStringArray(rawCtx.knownAllergies, 'context.knownAllergies', 20);
  const labValues = normalizeLabValues(rawCtx.labValues);

  const diagnosisText =
    typeof rawCtx.diagnosisText === 'string' ? rawCtx.diagnosisText.trim() : '';
  if (diagnosisText.length > MAX_DIAGNOSIS_LEN) {
    throw new AppError(`context.diagnosisText exceeds maximum length of ${MAX_DIAGNOSIS_LEN} characters.`, 400, 'BAD_REQUEST');
  }

  const patientHistorySummary =
    typeof rawCtx.patientHistorySummary === 'string' ? rawCtx.patientHistorySummary.trim() : '';
  if (patientHistorySummary.length > MAX_HISTORY_LEN) {
    throw new AppError(
      `context.patientHistorySummary exceeds maximum length of ${MAX_HISTORY_LEN} characters.`,
      400,
      'BAD_REQUEST'
    );
  }

  const hasAnyClinicalInput =
    Boolean(question) ||
    Boolean(documentText) ||
    Boolean(patientHistorySummary) ||
    currentMedicines.length > 0 ||
    labValues.length > 0;

  if (!hasAnyClinicalInput) {
    throw new AppError(
      'Provide a clinical question, document text, lab values, medicines, or patient history summary.',
      400,
      'BAD_REQUEST'
    );
  }

  return {
    taskType,
    question: question || defaultQuestionForTask(taskType),
    originalQuestionProvided: Boolean(question),
    documentText,
    documentTitle,
    documentType,
    context: {
      currentMedicines,
      knownAllergies,
      diagnosisText,
      patientHistorySummary,
      labValues,
      // Explicitly pass any raw identifiers only to the de-identifier so they get stripped & counted
      patientName: typeof rawCtx.patientName === 'string' ? rawCtx.patientName : undefined,
      patientId: typeof rawCtx.patientId === 'string' ? rawCtx.patientId : undefined,
    },
  };
}

function defaultQuestionForTask(taskType) {
  switch (taskType) {
    case 'document_summary':
      return 'Provide a concise structured clinical summary of the supplied medical document for clinician review.';
    case 'lab_explanation':
      return 'Explain the supplied laboratory findings, highlight out-of-range values to review, and note missing clinical context.';
    case 'prescription_interpretation':
    case 'ocr_analysis':
      return 'Interpret the supplied prescription details, flag potential medication safety considerations, and list fields requiring pharmacist verification.';
    case 'medication_safety':
      return 'Review the listed medicines, allergies, and clinical context for potential interaction or safety flags requiring clinician verification.';
    case 'patient_history_summary':
      return 'Summarize the authorized patient clinical history points and identify missing information requiring clinician verification.';
    default:
      return 'Provide clinician decision-support considerations based on the supplied information.';
  }
}

/**
 * De-identifies all text surfaces (question, documentText, diagnosisText,
 * patientHistorySummary, context) and neutralizes prompt-injection directives
 * BEFORE any outbound call leaves the backend.
 */
export function prepareSafeMedGemmaInput(validatedInput) {
  const questionInj = detectAndNeutralizePromptInjection(validatedInput.question);
  const docInj = detectAndNeutralizePromptInjection(validatedInput.documentText);
  const histInj = detectAndNeutralizePromptInjection(validatedInput.context.patientHistorySummary);

  const mainDeid = deidentifyClinicalInput({
    question: questionInj.sanitizedText,
    context: {
      patientName: validatedInput.context.patientName,
      patientId: validatedInput.context.patientId,
      currentMedicines: validatedInput.context.currentMedicines,
      knownAllergies: validatedInput.context.knownAllergies,
      diagnosisText: validatedInput.context.diagnosisText,
    },
  });

  const docDeid = docInj.sanitizedText
    ? deidentifyClinicalInput({ question: docInj.sanitizedText, context: {} })
    : { sanitizedQuestion: '', redactedCategories: [], redactionCount: 0 };

  const histDeid = histInj.sanitizedText
    ? deidentifyClinicalInput({ question: histInj.sanitizedText, context: {} })
    : { sanitizedQuestion: '', redactedCategories: [], redactionCount: 0 };

  const redactedCategories = Array.from(
    new Set([
      ...mainDeid.redactedCategories,
      ...docDeid.redactedCategories,
      ...histDeid.redactedCategories,
    ])
  );
  const redactionCount =
    mainDeid.redactionCount + docDeid.redactionCount + histDeid.redactionCount;

  const combinedTextForRedFlags = [
    mainDeid.sanitizedQuestion,
    docDeid.sanitizedQuestion,
    histDeid.sanitizedQuestion,
    mainDeid.sanitizedContext.diagnosisText || '',
  ].join('\n');

  const urgentRedFlags = detectUrgentRedFlags(combinedTextForRedFlags);
  const promptInjectionRules = [
    ...questionInj.matchedRules,
    ...docInj.matchedRules,
    ...histInj.matchedRules,
  ];

  const missingContextHints = [];
  if (validatedInput.context.knownAllergies.length === 0) {
    missingContextHints.push('Patient allergy history was not supplied; confirm allergies before acting.');
  }
  if (!validatedInput.context.diagnosisText && !validatedInput.context.patientHistorySummary) {
    missingContextHints.push('Working diagnosis / comorbidities and organ function (renal/hepatic) were not supplied.');
  }
  if (validatedInput.context.labValues.length === 0 && !validatedInput.documentText) {
    missingContextHints.push('Recent laboratory results were not included in this request.');
  }

  return {
    sanitizedQuestion: mainDeid.sanitizedQuestion,
    sanitizedDocumentText: docDeid.sanitizedQuestion,
    sanitizedHistorySummary: histDeid.sanitizedQuestion,
    sanitizedContext: {
      currentMedicines: mainDeid.sanitizedContext.currentMedicines || [],
      knownAllergies: mainDeid.sanitizedContext.knownAllergies || [],
      diagnosisText: mainDeid.sanitizedContext.diagnosisText || null,
      labValues: validatedInput.context.labValues,
    },
    deidentification: {
      redactedCategories,
      redactionCount,
    },
    promptInjection: {
      detected: promptInjectionRules.length > 0,
      rules: promptInjectionRules,
    },
    urgentRedFlags,
    missingContextHints,
  };
}

/**
 * Validates and hardens MedGemma's structured output:
 *  - Reuses core clinicalAiSafety.service.js schema & unsupported-claim checks.
 *  - Verifies citations so fabricated references are stripped and flagged.
 *  - Enforces explicit AI-generated & pending clinician verification flags.
 */
export function enforceMedGemmaOutputSafety(candidate, preparedInput) {
  const baseCheck = validateClinicalAiOutput(candidate, {
    sanitizedQuestion: [
      preparedInput.sanitizedQuestion,
      preparedInput.sanitizedDocumentText,
      preparedInput.sanitizedHistorySummary,
    ]
      .filter(Boolean)
      .join('\n'),
    sanitizedContext: preparedInput.sanitizedContext,
  });

  if (!baseCheck.ok) {
    return {
      ok: false,
      code: baseCheck.code,
      reason: baseCheck.reason,
      violations: baseCheck.violations || [],
    };
  }

  const validated = baseCheck.validated;
  const citationAudit = validateModelCitations(candidate?.citations || []);

  const toCleanList = (val, max = 8) =>
    Array.isArray(val)
      ? val
          .filter((x) => typeof x === 'string' && x.trim())
          .map((x) => x.trim().slice(0, 320))
          .slice(0, max)
      : [];

  const uncertaintyIndicators = Array.from(
    new Set([
      ...validated.uncertaintyIndicators,
      ...(validated.uncertaintyIndicators.length === 0 ? preparedInput.missingContextHints.slice(0, 2) : []),
    ])
  );

  const cautions = Array.from(
    new Set([
      ...validated.cautions,
      ...preparedInput.urgentRedFlags.map((flag) => `URGENT RED FLAG: ${flag.label} — ${flag.guidance}`),
    ])
  );

  const safetyFlags = [...(baseCheck.safetyFlags || [])];
  if (citationAudit.rejectedCitations.length > 0) {
    safetyFlags.push('unverified_model_citations_stripped');
  }
  if (preparedInput.promptInjection.detected) {
    safetyFlags.push('prompt_injection_neutralized');
  }
  if (preparedInput.urgentRedFlags.length > 0) {
    safetyFlags.push('urgent_red_flag_detected');
  }

  return {
    ok: true,
    interpretation: {
      isAiGenerated: true,
      requiresHumanVerification: true,
      verificationStatus: 'pending_clinician_verification',
      summary: validated.summary,
      category: validated.category,
      confidenceLevel: validated.confidenceLevel,
      uncertaintyIndicators,
      evidencePoints: validated.evidencePoints,
      clinicalConsiderations: toCleanList(candidate?.clinicalConsiderations),
      recommendedVerificationSteps: toCleanList(candidate?.recommendedVerificationSteps),
      cautions,
      limitations: [
        'AI interpretation is limited strictly to the de-identified text supplied in this request.',
        'Does not replace physical examination, diagnostic testing, or licensed clinician judgment.',
        ...toCleanList(candidate?.limitations, 4),
      ],
      verifiedModelCitations: citationAudit.verifiedCitations,
      rejectedModelCitationCount: citationAudit.rejectedCitations.length,
      disclaimer: MEDGEMMA_CLINICAL_DISCLAIMER,
      legacyDisclaimer: MANDATORY_CLINICAL_AI_DISCLAIMER,
    },
    safetyFlags,
  };
}

/**
 * Builds a strictly PHI-free metadata object safe for application and audit logs.
 */
export function buildSafeMedGemmaAuditMeta({
  requestId = null,
  taskType,
  actorRoles = [],
  providerType = null,
  model = null,
  modelStatus,
  redactionCount = 0,
  redactedCategories = [],
  promptInjectionDetected = false,
  urgentRedFlagCount = 0,
  latencyMs = null,
  sourceUploadId = null,
}) {
  return {
    requestId,
    taskType,
    actorRoles,
    providerType,
    model,
    modelStatus,
    redactionCount,
    redactedCategories,
    promptInjectionDetected,
    urgentRedFlagCount,
    latencyMs,
    sourceUploadId,
  };
}

export { ALLOWED_CLINICAL_AI_CATEGORIES, ALLOWED_CONFIDENCE_LEVELS, MANDATORY_CLINICAL_AI_DISCLAIMER };
