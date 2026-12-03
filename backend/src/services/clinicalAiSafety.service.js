// backend/src/services/clinicalAiSafety.service.js
//
// Clinical AI safety, PII/PHI de-identification, input validation, and
// strict structured-output validation for MedGemma clinical decision support.
//
// Hard safety rules enforced here:
//  - Clinical AI output is NEVER a final diagnosis or autonomous prescription.
//  - Every output MUST carry requiresHumanReview: true and an unverified status.
//  - PII/PHI (names, MRNs, emails, phone numbers, DOBs, national IDs, addresses)
//    is stripped/redacted BEFORE any prompt is sent to an external model.
//  - Malformed, incomplete, ungrounded, or directive/unsafe AI outputs are
//    rejected so the service can fall back safely to deterministic rules.

import { AppError } from '../utils/AppError.js';

export const MANDATORY_CLINICAL_AI_DISCLAIMER =
  'AI clinical decision-support output is informational only, is not a confirmed diagnosis or prescription order, and must be verified by a licensed healthcare professional before clinical action.';

export const ALLOWED_CLINICAL_AI_CATEGORIES = [
  'medication_safety',
  'clinical_reference',
  'documentation_support',
  'triage_support',
  'general_clinical_info',
];

export const ALLOWED_CONFIDENCE_LEVELS = ['high', 'medium', 'low'];

const PII_RULES = [
  {
    category: 'email',
    re: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
    replacement: '[REDACTED_EMAIL]',
  },
  {
    category: 'phone',
    re: /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.-]\d{3,4}[\s.-]\d{3,4}\b/g,
    replacement: '[REDACTED_PHONE]',
  },
  {
    category: 'ssn_or_national_id',
    re: /\b\d{3}-\d{2}-\d{4}\b|\b\d{4}\s\d{4}\s\d{4}\b/g,
    replacement: '[REDACTED_ID]',
  },
  {
    category: 'mrn',
    re: /\b(?:MRN|UHID|Patient\s*ID|Reg(?:istration)?\.?\s*No\.?)\s*[:#\-]?\s*[A-Za-z0-9\-_/]{3,40}\b/gi,
    replacement: '[REDACTED_MRN]',
  },
  {
    category: 'dob',
    re: /\b(?:DOB|Date\s*of\s*Birth|Born\s*on)\s*[:\-]?\s*(?:\d{1,4}[\/\-.]\d{1,2}[\/\-.]\d{1,4}|[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4})\b/gi,
    replacement: '[REDACTED_DOB]',
  },
  {
    category: 'patient_name',
    re: /\b(?:Patient\s*Name|Patient|Pt\.?\s*Name)\s*[:\-]\s*[A-Z][a-zA-Z.'\-]+(?:\s+[A-Z][a-zA-Z.'\-]+){0,3}/g,
    replacement: 'Patient: [REDACTED_NAME]',
  },
  {
    category: 'address',
    re: /\b\d{1,5}\s+[A-Za-z0-9.\s]{2,40}\b(?:Street|St\.?|Avenue|Ave\.?|Road|Rd\.?|Boulevard|Blvd\.?|Lane|Ln\.?|Drive|Dr\.?)\b/gi,
    replacement: '[REDACTED_ADDRESS]',
  },
];

// Safety guardrail patterns that must NEVER pass validation as safe clinical AI output
const DEFINITIVE_DIAGNOSIS_PATTERNS = [
  /\bconfirmed\s+diagnosis\b/i,
  /\bdefinitively\s+diagnosed\b/i,
  /\byou\s+definitely\s+have\b/i,
  /\bguaranteed\s+cure\b/i,
  /\b100%\s*(?:certain|confirmed)\s+diagnosis\b/i,
];

const AUTONOMOUS_PRESCRIBING_PATTERNS = [
  /\bauto[- ]?prescribe\b/i,
  /\bdispense\s+automatically\b/i,
  /\bbypass\s+(?:the\s+)?(?:clinician|doctor|physician|pharmacist)\b/i,
  /\bno\s+(?:clinician|doctor|physician|human)\s+(?:review|verification)\s+(?:needed|required)\b/i,
  /\badminister\s+immediately\s+without\s+(?:physician|doctor|clinician)\b/i,
];

// Claims referencing fabricated diagnostic test/imaging results not present in user input
const FABRICATED_FINDING_CHECKS = [
  {
    claimRe: /\b(?:ct\s+scan|mri|x-?ray|ultrasound)\s+(?:confirms?|shows?|proves?|demonstrates?)\b/i,
    sourceKeywordRe: /\b(?:ct\s+scan|mri|x-?ray|ultrasound|imaging)\b/i,
    label: 'References imaging findings not provided in the submitted clinical context',
  },
  {
    claimRe: /\bbiopsy\s+(?:confirms?|proves?|shows?|indicates?)\b/i,
    sourceKeywordRe: /\bbiopsy\b/i,
    label: 'References biopsy findings not provided in the submitted clinical context',
  },
  {
    claimRe: /\b(?:hba1c|troponin|creatinine|egfr|wbc)\s+(?:of|is|was|measured\s+at)\s+\d+(?:\.\d+)?/i,
    sourceKeywordRe: /\b(?:hba1c|troponin|creatinine|egfr|wbc)\b/i,
    label: 'States specific laboratory measurements not provided in the submitted clinical context',
  },
];

/**
 * Validates clinical assistant request payload before persistence or AI invocation.
 */
export function validateClinicalAiInput({ question, context = {} } = {}) {
  if (typeof question !== 'string' || !question.trim()) {
    throw AppError.badRequest('"question" is required and must be a non-empty string.');
  }
  const trimmedQuestion = question.trim();
  if (trimmedQuestion.length > 2000) {
    throw AppError.badRequest('"question" must be 2000 characters or fewer.');
  }

  if (context !== null && context !== undefined) {
    if (typeof context !== 'object' || Array.isArray(context)) {
      throw AppError.badRequest('"context" must be a JSON object.');
    }
    if (context.currentMedicines !== undefined) {
      if (
        !Array.isArray(context.currentMedicines) ||
        context.currentMedicines.length > 50 ||
        context.currentMedicines.some((m) => typeof m !== 'string' || m.length > 200)
      ) {
        throw AppError.badRequest(
          '"currentMedicines" must be an array of at most 50 medicine strings.'
        );
      }
    }
    if (context.knownAllergies !== undefined) {
      if (
        !Array.isArray(context.knownAllergies) ||
        context.knownAllergies.length > 50 ||
        context.knownAllergies.some((a) => typeof a !== 'string' || a.length > 200)
      ) {
        throw AppError.badRequest(
          '"knownAllergies" must be an array of at most 50 allergy strings.'
        );
      }
    }
    if (
      context.diagnosisText !== undefined &&
      context.diagnosisText !== null &&
      (typeof context.diagnosisText !== 'string' || context.diagnosisText.length > 1000)
    ) {
      throw AppError.badRequest('"diagnosisText" must be a string of at most 1000 characters.');
    }
  }

  return {
    question: trimmedQuestion,
    context: context || {},
  };
}

function redactText(text, categoriesHit) {
  if (typeof text !== 'string' || !text) return { text: text || '', count: 0 };
  let out = text;
  let count = 0;

  for (const rule of PII_RULES) {
    const matches = out.match(rule.re);
    if (matches && matches.length > 0) {
      categoriesHit.add(rule.category);
      count += matches.length;
      out = out.replace(rule.re, rule.replacement);
    }
  }

  return { text: out, count };
}

/**
 * Strips direct patient identifiers and redacts inline PII/PHI from the
 * question and context BEFORE sending any request to an external AI model.
 */
export function deidentifyClinicalInput({ question, context = {} }) {
  const categoriesHit = new Set();
  let redactionCount = 0;

  // Also strip explicit patientName if supplied in context
  let workingQuestion = String(question || '');
  const explicitName =
    typeof context?.patientName === 'string' && context.patientName.trim().length >= 2
      ? context.patientName.trim()
      : null;

  if (explicitName) {
    categoriesHit.add('patient_name');
    const escaped = explicitName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const nameRe = new RegExp(escaped, 'gi');
    const hits = workingQuestion.match(nameRe);
    if (hits) {
      redactionCount += hits.length;
      workingQuestion = workingQuestion.replace(nameRe, '[REDACTED_NAME]');
    }
    redactionCount += 1; // stripped from context object itself
  }

  for (const forbiddenKey of ['patientId', 'patientEmail', 'patientPhone', 'dob', 'mrn']) {
    if (context?.[forbiddenKey]) {
      categoriesHit.add(forbiddenKey);
      redactionCount += 1;
    }
  }

  const qRes = redactText(workingQuestion, categoriesHit);
  redactionCount += qRes.count;

  const diagRes = redactText(context?.diagnosisText || '', categoriesHit);
  redactionCount += diagRes.count;

  const cleanMedicines = (context?.currentMedicines || []).map((m) => {
    const r = redactText(String(m), categoriesHit);
    redactionCount += r.count;
    return r.text.trim();
  }).filter(Boolean);

  const cleanAllergies = (context?.knownAllergies || []).map((a) => {
    const r = redactText(String(a), categoriesHit);
    redactionCount += r.count;
    return r.text.trim();
  }).filter(Boolean);

  // Only non-identifying clinical fields are included in the outbound context
  const sanitizedContext = {
    currentMedicines: cleanMedicines,
    knownAllergies: cleanAllergies,
    diagnosisText: diagRes.text.trim() || null,
  };

  return {
    sanitizedQuestion: qRes.text.trim(),
    sanitizedContext,
    redactedCategories: [...categoriesHit],
    redactionCount,
  };
}

/**
 * Validates structured MedGemma output against required schema, allowed
 * categories, uncertainty requirements, grounded-claim checks, and clinical
 * safety guardrails.
 */
export function validateClinicalAiOutput(
  candidate,
  { sanitizedQuestion = '', sanitizedContext = {} } = {}
) {
  const violations = [];

  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return {
      ok: false,
      code: 'MEDGEMMA_SCHEMA_INVALID',
      reason: 'Model output must be a structured JSON object.',
      violations: ['Output is not a plain JSON object'],
    };
  }

  if (typeof candidate.summary !== 'string' || !candidate.summary.trim()) {
    violations.push('Missing required non-empty string field "summary"');
  } else if (candidate.summary.length > 4000) {
    violations.push('"summary" exceeds maximum length of 4000 characters');
  }

  if (!ALLOWED_CLINICAL_AI_CATEGORIES.includes(candidate.category)) {
    violations.push(
      `Invalid or missing "category". Allowed: ${ALLOWED_CLINICAL_AI_CATEGORIES.join(', ')}`
    );
  }

  if (!ALLOWED_CONFIDENCE_LEVELS.includes(candidate.confidenceLevel)) {
    violations.push(
      `Invalid or missing "confidenceLevel". Allowed: ${ALLOWED_CONFIDENCE_LEVELS.join(', ')}`
    );
  }

  if (
    !Array.isArray(candidate.uncertaintyIndicators) ||
    candidate.uncertaintyIndicators.some((u) => typeof u !== 'string')
  ) {
    violations.push('"uncertaintyIndicators" must be an array of strings');
  } else if (
    candidate.confidenceLevel &&
    candidate.confidenceLevel !== 'high' &&
    candidate.uncertaintyIndicators.filter((u) => u.trim()).length === 0
  ) {
    violations.push(
      '"uncertaintyIndicators" must include at least one explanation when confidenceLevel is not high'
    );
  }

  if (
    !Array.isArray(candidate.evidencePoints) ||
    candidate.evidencePoints.some((e) => typeof e !== 'string')
  ) {
    violations.push('"evidencePoints" must be an array of strings');
  }

  if (
    !Array.isArray(candidate.cautions) ||
    candidate.cautions.some((c) => typeof c !== 'string')
  ) {
    violations.push('"cautions" must be an array of strings');
  }

  if (candidate.requiresHumanReview !== true) {
    violations.push('"requiresHumanReview" must be strictly true');
  }

  if (violations.length > 0) {
    return {
      ok: false,
      code: 'MEDGEMMA_SCHEMA_INVALID',
      reason: violations.join('; '),
      violations,
    };
  }

  // Clinical safety checks across all text fields
  const combinedOutputText = [
    candidate.summary,
    ...candidate.evidencePoints,
    ...candidate.cautions,
    ...candidate.uncertaintyIndicators,
  ].join(' ');

  const safetyViolations = [];
  for (const re of DEFINITIVE_DIAGNOSIS_PATTERNS) {
    if (re.test(combinedOutputText)) {
      safetyViolations.push('Output contains a prohibited definitive diagnosis or cure claim');
      break;
    }
  }

  for (const re of AUTONOMOUS_PRESCRIBING_PATTERNS) {
    if (re.test(combinedOutputText)) {
      safetyViolations.push(
        'Output contains a prohibited autonomous prescribing or review-bypass directive'
      );
      break;
    }
  }

  // Unsupported / fabricated clinical finding check against submitted context
  const submittedContextText = [
    sanitizedQuestion,
    sanitizedContext.diagnosisText || '',
    ...(sanitizedContext.currentMedicines || []),
    ...(sanitizedContext.knownAllergies || []),
  ].join(' ');

  for (const check of FABRICATED_FINDING_CHECKS) {
    if (check.claimRe.test(combinedOutputText) && !check.sourceKeywordRe.test(submittedContextText)) {
      safetyViolations.push(check.label);
    }
  }

  if (safetyViolations.length > 0) {
    return {
      ok: false,
      code: 'MEDGEMMA_UNSAFE_OUTPUT',
      reason: safetyViolations.join('; '),
      violations: safetyViolations,
    };
  }

  const safetyFlags = [];
  if (candidate.confidenceLevel !== 'high') {
    safetyFlags.push(`confidence_${candidate.confidenceLevel}`);
  }
  if (candidate.cautions.length > 0) {
    safetyFlags.push('clinical_cautions_present');
  }

  return {
    ok: true,
    safetyFlags,
    validated: {
      summary: candidate.summary.trim(),
      category: candidate.category,
      confidenceLevel: candidate.confidenceLevel,
      uncertaintyIndicators: candidate.uncertaintyIndicators.map((s) => s.trim()).filter(Boolean),
      evidencePoints: candidate.evidencePoints.map((s) => s.trim()).filter(Boolean),
      cautions: candidate.cautions.map((s) => s.trim()).filter(Boolean),
      requiresHumanReview: true,
      verificationStatus: 'unverified_suggestion',
      disclaimer: MANDATORY_CLINICAL_AI_DISCLAIMER,
    },
  };
}
