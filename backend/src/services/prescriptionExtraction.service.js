// backend/src/services/prescriptionExtraction.service.js
//
// Evidence-based structured clinical field extraction and transparent
// High / Medium / Low confidence classification for prescription OCR text.
//
// Clinical safety rules enforced here:
//  - Extract ONLY information explicitly supported by the OCR text.
//  - Never infer missing values; represent absent data as null / 'unknown'.
//  - Never silently normalize uncertain/fuzzy medicine matches into confirmed
//    medicines — preserve rawMedicineText, matchType, and mark needsHumanReview.
//  - Never present overall 'high' confidence when any critical medicine or
//    field is uncertain or OCR quality is below threshold.
//  - Confidence measures extraction quality only, never clinical correctness.

import { findMedicinesInText } from './medicineLookup.service.js';

export const EXTRACTION_DISCLAIMER =
  'Extracted fields are machine-generated from OCR text and require verification by a qualified healthcare professional before any clinical use. Confidence indicates extraction quality only, not clinical correctness.';

const STRENGTH_RE = /(\d+(?:\.\d+)?)\s?(mg|mcg|ug|µg|g|ml|iu|units?|%|meq)\b/i;

const DOSAGE_INSTRUCTION_PATTERNS = [
  /\b(\d+(?:\.\d+)?(?:\/\d+)?)\s*(tab(?:let)?s?|cap(?:sule)?s?|tsp|tbsp|drops?|puffs?|sachets?|vials?|ampoules?|patches?|ml)\b/i,
  /\b(\d+\s*[-x]\s*\d+\s*[-x]\s*\d+(?:\s*[-x]\s*\d+)?)\b/i,
];

const FREQUENCY_PATTERNS = [
  { re: /\bonce\s*a?\s*day\b|\bonce\s*daily\b|\bOD\b/i, label: 'Once daily', code: 'OD' },
  { re: /\btwice\s*a?\s*day\b|\btwice\s*daily\b|\bBID\b|\bBD\b/i, label: 'Twice daily', code: 'BD' },
  { re: /\bthree\s*times\s*a?\s*day\b|\bthrice\s*daily\b|\bTID\b|\bTDS\b/i, label: 'Three times daily', code: 'TDS' },
  { re: /\bfour\s*times\s*a?\s*day\b|\bQID\b/i, label: 'Four times daily', code: 'QID' },
  { re: /\bat\s*bedtime\b|\bHS\b/i, label: 'At bedtime', code: 'HS' },
  { re: /\bas\s*needed\b|\bPRN\b|\bSOS\b/i, label: 'As needed', code: 'PRN' },
  { re: /\bevery\s*(\d+)\s*hours?\b|\bQ(\d+)H\b/i, label: null, code: 'QH' },
  { re: /\b(\d)\s*[-x]\s*(\d)\s*[-x]\s*(\d)\b/, label: null, code: 'PATTERN' },
];

const DURATION_RE = /(?:for\s*|x\s*|×\s*)?(\d+)\s*(day|days|d|week|weeks|wk|wks|month|months|mo)\b/i;

const ROUTE_PATTERNS = [
  { re: /\boral(ly)?\b|\bPO\b|\bby\s+mouth\b/i, label: 'Oral' },
  { re: /\btopical(ly)?\b|\bapply\s+locally\b/i, label: 'Topical' },
  { re: /\bIV\b|\bintravenous(ly)?\b/i, label: 'IV' },
  { re: /\bIM\b|\bintramuscular(ly)?\b/i, label: 'IM' },
  { re: /\bsubcutaneous(ly)?\b|\bSC\b|\bSQ\b/i, label: 'Subcutaneous' },
  { re: /\binhale[dr]?\b|\bnebuliz(e|ed|ation)\b/i, label: 'Inhaled' },
  { re: /\bsublingual\b|\bSL\b/i, label: 'Sublingual' },
  { re: /\bophthalmic\b|\beye\s+drops?\b/i, label: 'Ophthalmic' },
];

const QUANTITY_PATTERNS = [
  /\b(?:qty|quantity|disp(?:ense)?|total)\s*[:#\-]?\s*(\d+\s*(?:tab(?:let)?s?|cap(?:sule)?s?|strips?|bottles?|vials?|tubes?|sachets?|units?)?)/i,
  /#\s*(\d+)\b/,
  /\((\d+\s*(?:tab(?:let)?s?|cap(?:sule)?s?|strips?|bottles?))\)/i,
];

const DOSAGE_FORM_PATTERNS = [
  { re: /\b(?:tab(?:let)?s?\.?)\b/i, label: 'tablet' },
  { re: /\b(?:cap(?:sule)?s?\.?)\b/i, label: 'capsule' },
  { re: /\b(?:syr(?:up)?\.?)\b/i, label: 'syrup' },
  { re: /\b(?:susp(?:ension)?\.?)\b/i, label: 'suspension' },
  { re: /\b(?:inj(?:ection)?\.?)\b/i, label: 'injection' },
  { re: /\b(?:inhaler|mdi)\b/i, label: 'inhaler' },
  { re: /\b(?:nebuliz(?:er|ation)\s*solution)\b/i, label: 'nebulizer solution' },
  { re: /\b(?:sachets?)\b/i, label: 'sachet' },
  { re: /\b(?:cream)\b/i, label: 'cream' },
  { re: /\b(?:oint(?:ment)?\.?)\b/i, label: 'ointment' },
  { re: /\b(?:drops?)\b/i, label: 'drops' },
  { re: /\b(?:gel)\b/i, label: 'gel' },
  { re: /\b(?:patch(?:es)?)\b/i, label: 'patch' },
  { re: /\b(?:spray)\b/i, label: 'spray' },
  { re: /\bIV\b/, label: 'iv' },
];

const SPECIAL_INSTRUCTION_PATTERNS = [
  { re: /\bafter\s+(?:food|meals?)\b|\bpost[\s-]?prandial\b|\bPC\b/i, label: 'Take after food' },
  { re: /\bbefore\s+(?:food|meals?|breakfast)\b|\bAC\b/i, label: 'Take before meals' },
  { re: /\bwith\s+(?:food|meals?)\b/i, label: 'Take with food' },
  { re: /\bon\s+(?:an\s+)?empty\s+stomach\b/i, label: 'Take on an empty stomach' },
  { re: /\bwith\s+(?:plenty\s+of\s+)?water\b/i, label: 'Take with water' },
  { re: /\bcomplete\s+(?:the\s+)?full\s+course\b/i, label: 'Complete the full course' },
  { re: /\bdo\s+not\s+(?:crush|chew)\b/i, label: 'Do not crush or chew' },
  { re: /\bavoid\s+alcohol\b/i, label: 'Avoid alcohol' },
  { re: /\bshake\s+well\b/i, label: 'Shake well before use' },
  { re: /\bat\s+bedtime\b|\bHS\b/i, label: 'Take at bedtime' },
];

const MEDICINE_LINE_PREFIX_RE =
  /^(?:\d+[\.\)]\s*|[•\-*]\s*)?(?:rx[:\s]+)?(?:tab(?:let)?\.?|cap(?:sule)?\.?|syr(?:up)?\.?|inj(?:ection)?\.?|susp(?:ension)?\.?|drops?\.?|oint(?:ment)?\.?|cream\.?|gel\.?|inhaler\.?)\s+([A-Za-z][A-Za-z0-9\-\/\s]{2,45})/i;

const OCR_NOISE_RE = /[0O][1Il]|[1Il][0O]|[~`^|]{2,}|[^A-Za-z0-9\s.,:;()\/\-+#%µ]/;

const DOC_FIELD_PATTERNS = {
  patientName: [
    /patient\s*name\s*[:\-]\s*(.+)/i,
    /patient\s*[:\-]\s*(.+)/i,
    /\bpt\.?\s*name\s*[:\-]\s*(.+)/i,
  ],
  patientMrn: [
    /\b(?:mrn|uhid|patient\s*id|reg(?:istration)?\.?\s*no\.?)\s*[:#\-]\s*([A-Za-z0-9\-_/]{3,40})/i,
  ],
  patientAge: [
    /\bage\s*[:\-]\s*(\d{1,3}\s*(?:yrs?|years?|y|m|months?)?)/i,
    /\b(\d{1,3})\s*(?:yrs?|years?)\s*\/\s*(?:m|f|male|female|other)\b/i,
  ],
  patientGender: [
    /\b(?:sex|gender)\s*[:\-]\s*(male|female|other|m|f)\b/i,
    /\b\d{1,3}\s*(?:yrs?|years?)\s*\/\s*(male|female|other|m|f)\b/i,
  ],
  doctorName: [
    /(?:prescribed|treating|consulting)\s*by\s*[:\-]\s*(.+)/i,
    /physician\s*[:\-]\s*(.+)/i,
    /doctor\s*[:\-]\s*(.+)/i,
    /\bdr\.?\s*[:\-]\s*(.+)/i,
    /^(dr\.?\s+[a-z][a-z.\s]{2,45})$/i,
  ],
  doctorRegistration: [
    /\b(?:reg(?:istration)?\.?\s*no\.?|mci|nmc|license\s*no\.?)\s*[:#\-]\s*([A-Za-z0-9\-_/]{3,40})/i,
  ],
  hospitalClinic: [
    /(?:hospital|clinic|medical\s*cent(?:er|re)|healthcare|health\s*cent(?:er|re))\s*[:\-]\s*(.+)/i,
    /^([A-Za-z0-9\s&.'\-]{3,70}\b(?:Hospital|Clinic|Medical\s+Cent(?:er|re)|Healthcare|Polyclinic|Dispensary)\b[A-Za-z0-9\s&.'\-]{0,30})$/i,
  ],
  diagnosis: [
    /diagnosis\s*[:\-]\s*(.+)/i,
    /\bdx\.?\s*[:\-]\s*(.+)/i,
    /impression\s*[:\-]\s*(.+)/i,
    /provisional\s*diagnosis\s*[:\-]\s*(.+)/i,
  ],
  prescriptionDate: [
    /\b(?:date|rx\s*date|issued\s*on)\s*[:\-]\s*(\d{1,4}[\/\-.]\d{1,2}[\/\-.]\d{1,4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{2,4}|[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4})/i,
  ],
};

/**
 * Produces a clean, normalized copy of raw OCR text for deterministic parsing
 * while keeping rawOcrText completely untouched and verbatim.
 */
export function normalizeOcrText(rawText) {
  if (typeof rawText !== 'string') return '';
  return rawText
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function normalizeOcrConfidence(ocrConfidence) {
  if (ocrConfidence === null || ocrConfidence === undefined || Number.isNaN(Number(ocrConfidence))) {
    return null;
  }
  const n = Number(ocrConfidence);
  if (n > 1) return Math.max(0, Math.min(1, Number((n / 100).toFixed(3))));
  return Math.max(0, Math.min(1, Number(n.toFixed(3))));
}

export function scoreToConfidenceLevel(score) {
  if (score === null || score === undefined) return 'low';
  if (score >= 0.85) return 'high';
  if (score >= 0.65) return 'medium';
  return 'low';
}

function minConfidenceLevel(levels) {
  const rank = { low: 0, medium: 1, high: 2 };
  const valid = levels.filter((l) => l in rank);
  if (valid.length === 0) return 'low';
  return valid.reduce((lowest, cur) => (rank[cur] < rank[lowest] ? cur : lowest), 'high');
}

function makeFieldConfidence(score, reasons = []) {
  if (score === null || score === undefined) {
    return { level: 'missing', score: null, reasons };
  }
  const clamped = Math.max(0, Math.min(1, Number(score.toFixed(2))));
  return { level: scoreToConfidenceLevel(clamped), score: clamped, reasons };
}

function parseStrength(line) {
  const match = line.match(STRENGTH_RE);
  if (!match) return null;
  return {
    value: `${match[1]}${match[2].toLowerCase()}`,
    amount: Number(match[1]),
    unit: match[2].toLowerCase(),
  };
}

function parseDosage(line) {
  for (const re of DOSAGE_INSTRUCTION_PATTERNS) {
    const match = line.match(re);
    if (match) {
      return match[2] ? `${match[1]} ${match[2]}`.trim() : match[1].trim();
    }
  }
  return null;
}

function parseFrequency(line) {
  for (const pattern of FREQUENCY_PATTERNS) {
    const match = line.match(pattern.re);
    if (!match) continue;
    if (pattern.code === 'QH') {
      const hours = match[1] || match[2];
      return { label: `Every ${hours} hours`, code: `Q${hours}H` };
    }
    if (pattern.code === 'PATTERN') {
      const [, m, a, n] = match;
      const parts = [];
      if (m !== '0') parts.push('morning');
      if (a !== '0') parts.push('afternoon');
      if (n !== '0') parts.push('night');
      return { label: `${match[0]} (${parts.join(', ') || 'as scheduled'})`, code: match[0] };
    }
    return { label: pattern.label, code: pattern.code };
  }
  return null;
}

function parseDuration(line) {
  const match = line.match(DURATION_RE);
  if (!match) return null;
  const amount = Number(match[1]);
  const rawUnit = match[2].toLowerCase();
  const unit = rawUnit.startsWith('d')
    ? 'day'
    : rawUnit.startsWith('w')
    ? 'week'
    : 'month';
  const days = unit === 'day' ? amount : unit === 'week' ? amount * 7 : amount * 30;
  return { label: `${amount} ${unit}${amount > 1 ? 's' : ''}`, days };
}

function parseRoute(line) {
  for (const pattern of ROUTE_PATTERNS) {
    if (pattern.re.test(line)) return pattern.label;
  }
  return null;
}

function parseQuantity(line) {
  for (const re of QUANTITY_PATTERNS) {
    const match = line.match(re);
    if (match && match[1]) {
      return match[1].trim();
    }
  }
  return null;
}

function parseDosageForm(line) {
  for (const pattern of DOSAGE_FORM_PATTERNS) {
    if (pattern.re.test(line)) return pattern.label;
  }
  return null;
}

function parseSpecialInstructions(line) {
  const found = [];
  for (const pattern of SPECIAL_INSTRUCTION_PATTERNS) {
    if (pattern.re.test(line)) {
      found.push(pattern.label);
    }
  }
  return found.length > 0 ? [...new Set(found)].join('; ') : null;
}

function detectUnreadableSegments(lines = []) {
  const segments = [];
  lines.forEach((line, idx) => {
    const cleaned = line.trim();
    if (!cleaned) return;
    const nonAlphaNum = (cleaned.match(/[^A-Za-z0-9\s.,:;()\/\-+#%µ]/g) || []).length;
    const ratio = cleaned.length > 0 ? nonAlphaNum / cleaned.length : 0;
    const hasNoise = OCR_NOISE_RE.test(cleaned);
    const hasRepeatedGarbage = /(.)\1{4,}/.test(cleaned);
    if (ratio >= 0.25 || hasRepeatedGarbage || (hasNoise && cleaned.length >= 4 && /\?\?|\[\?\]|illegible|unreadable/i.test(cleaned))) {
      segments.push({
        lineNumber: idx + 1,
        text: cleaned,
        reason: hasRepeatedGarbage
          ? 'Repeated garbled characters detected'
          : ratio >= 0.25
          ? 'High proportion of non-alphanumeric OCR noise'
          : 'Potentially illegible or uncertain OCR text',
      });
    }
  });
  return segments;
}

function extractLabeledField(lines, patterns, ocrFactor) {
  for (const line of lines) {
    for (const pattern of patterns) {
      const match = line.match(pattern);
      if (match && match[1]) {
        const value = match[1].trim().replace(/[.,;]+$/, '');
        if (value.length >= 1 && value.length <= 120) {
          const base = 0.88;
          const noisy = OCR_NOISE_RE.test(value);
          let score = ocrFactor !== null ? base * (0.5 + 0.5 * ocrFactor) : Math.min(base, 0.8);
          const reasons = [];
          if (noisy) {
            score -= 0.2;
            reasons.push('Possible OCR noise detected in field text');
          }
          if (ocrFactor === null) {
            reasons.push('Document OCR confidence unavailable; capped below high');
          } else if (ocrFactor < 0.85) {
            reasons.push(`Document OCR quality (${Math.round(ocrFactor * 100)}%) below high threshold`);
          }
          const conf = makeFieldConfidence(score, reasons);
          return {
            value,
            status: 'extracted',
            confidence: conf.score,
            confidenceLevel: conf.level,
            reasons: conf.reasons,
            sourceLine: line,
          };
        }
      }
    }
  }
  return {
    value: null,
    status: 'unknown',
    confidence: null,
    confidenceLevel: 'missing',
    reasons: ['Not explicitly present in OCR text'],
    sourceLine: null,
  };
}

function buildMedicineEntry({
  line,
  rawMedicineText,
  medicineName,
  matchedGenericName,
  matchedBrandName = null,
  medicineId,
  matchType,
  matchScore,
  ocrFactor,
}) {
  const strength = parseStrength(line);
  const dosage = parseDosage(line);
  const dosageForm = parseDosageForm(line);
  const frequency = parseFrequency(line);
  const duration = parseDuration(line);
  const route = parseRoute(line);
  const quantity = parseQuantity(line);
  const specialInstructions = parseSpecialInstructions(line);

  const lineHasNoise = OCR_NOISE_RE.test(line);
  const ocrScale = ocrFactor !== null ? 0.45 + 0.55 * ocrFactor : 0.78;

  // Name confidence — never silently inflate fuzzy or unrecognized names to 'high'
  const nameReasons = [];
  let nameScore = matchScore * ocrScale;
  if (matchType === 'fuzzy') {
    nameScore = Math.min(nameScore, 0.74);
    nameReasons.push('Fuzzy medicine name match — verify exact drug name against original document');
  } else if (matchType === 'substring') {
    nameScore = Math.min(nameScore, 0.82);
    nameReasons.push('Substring medicine match — verify spelling against original document');
  } else if (matchType === 'unrecognized') {
    nameScore = Math.min(nameScore, 0.45);
    nameReasons.push('Medicine name not found in reference catalog — preserved verbatim for human verification');
  }
  if (lineHasNoise) {
    nameScore -= 0.15;
    nameReasons.push('Ambiguous OCR characters detected on line');
  }
  if (ocrFactor !== null && ocrFactor < 0.85) {
    nameReasons.push(`OCR confidence (${Math.round(ocrFactor * 100)}%) reduces certainty`);
  } else if (ocrFactor === null) {
    nameScore = Math.min(nameScore, 0.8);
    nameReasons.push('OCR engine confidence not provided');
  }
  const nameConfidence = makeFieldConfidence(nameScore, nameReasons);

  const makeDetailConf = (present, baseScore, label) => {
    if (!present) {
      return makeFieldConfidence(null, [`${label} not stated on line`]);
    }
    let s = baseScore * ocrScale;
    const reasons = [];
    if (lineHasNoise) {
      s -= 0.12;
      reasons.push('OCR noise on line');
    }
    if (ocrFactor === null) {
      s = Math.min(s, 0.8);
    }
    return makeFieldConfidence(s, reasons);
  };

  const fieldConfidence = {
    medicineName: nameConfidence,
    strength: makeDetailConf(Boolean(strength), 0.92, 'Strength'),
    dosageForm: makeDetailConf(Boolean(dosageForm), 0.91, 'Dosage form'),
    dosage: makeDetailConf(Boolean(dosage), 0.91, 'Dosage'),
    frequency: makeDetailConf(Boolean(frequency), 0.9, 'Frequency'),
    duration: makeDetailConf(Boolean(duration), 0.9, 'Duration'),
    route: makeDetailConf(Boolean(route), 0.9, 'Route'),
    quantity: makeDetailConf(Boolean(quantity), 0.88, 'Quantity'),
  };

  const reviewReasons = [...nameReasons];
  if (!strength && !dosage) {
    reviewReasons.push('Missing strength and dosage instructions');
  } else if (!strength) {
    reviewReasons.push('Medicine strength not explicitly stated');
  }
  if (!frequency) {
    reviewReasons.push('Dosing frequency not explicitly stated');
  }
  if (!duration) {
    reviewReasons.push('Treatment duration not explicitly stated');
  }

  // Overall entry confidence is capped by critical fields (medicineName + strength/dosage presence)
  const criticalLevels = [nameConfidence.level];
  if (strength) criticalLevels.push(fieldConfidence.strength.level);
  if (dosage) criticalLevels.push(fieldConfidence.dosage.level);
  if (frequency) criticalLevels.push(fieldConfidence.frequency.level);

  let entryLevel = minConfidenceLevel(criticalLevels);
  if (matchType !== 'exact') {
    entryLevel = minConfidenceLevel([entryLevel, 'medium']);
  }
  if (matchType === 'unrecognized' || (!strength && !dosage)) {
    entryLevel = 'low';
  }
  if (ocrFactor !== null && ocrFactor < 0.65) {
    entryLevel = 'low';
  } else if (ocrFactor !== null && ocrFactor < 0.85) {
    entryLevel = minConfidenceLevel([entryLevel, 'medium']);
  }

  const numericScores = Object.values(fieldConfidence)
    .map((f) => f.score)
    .filter((v) => typeof v === 'number');
  const rawAvg = numericScores.length
    ? numericScores.reduce((a, b) => a + b, 0) / numericScores.length
    : 0;
  const levelCap = entryLevel === 'low' ? 0.64 : entryLevel === 'medium' ? 0.84 : 1;
  const entryScore = Number(Math.min(rawAvg, levelCap).toFixed(2));

  const needsHumanReview =
    entryLevel !== 'high' ||
    matchType !== 'exact' ||
    !strength ||
    !frequency ||
    !duration ||
    lineHasNoise;

  return {
    medicineName,
    rawMedicineText,
    matchedGenericName,
    brandName: matchedBrandName,
    genericName: matchedGenericName,
    medicineId,
    matchType,
    strength: strength?.value || null,
    dosageForm: dosageForm || null,
    dosage: dosage || null,
    dose: dosage || null,
    frequency: frequency?.label || null,
    frequencyCode: frequency?.code || null,
    duration: duration?.label || null,
    durationDays: duration?.days ?? null,
    route: route || null,
    quantity: quantity || null,
    specialInstructions: specialInstructions || null,
    sourceLine: line,
    dataLayers: {
      ocrExtracted: {
        rawLine: line,
        rawMedicineText,
      },
      normalized: {
        medicineName,
        strength: strength?.value || null,
        dosageForm: dosageForm || null,
        dose: dosage || null,
        frequency: frequency?.label || null,
        duration: duration?.label || null,
        route: route || null,
        specialInstructions: specialInstructions || null,
      },
      catalogueMatch: null,
      pharmacistVerified: null,
    },
    fieldConfidence,
    confidence: entryScore,
    confidenceLevel: entryLevel,
    needsHumanReview,
    reviewReasons: [...new Set(reviewReasons)],
  };
}

/**
 * Extracts structured clinical fields and transparent High/Medium/Low
 * confidence assessments strictly from the OCR text.
 */
export function extractPrescriptionFields(rawText, { ocrConfidence = null, pages = null } = {}) {
  const preservedRawText = typeof rawText === 'string' ? rawText : '';
  const normalizedText = normalizeOcrText(preservedRawText);
  const ocrFactor = normalizeOcrConfidence(ocrConfidence);

  const lines = normalizedText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Document-level fields (strictly null / 'unknown' when absent)
  const patientName = extractLabeledField(lines, DOC_FIELD_PATTERNS.patientName, ocrFactor);
  const patientMrn = extractLabeledField(lines, DOC_FIELD_PATTERNS.patientMrn, ocrFactor);
  const patientAge = extractLabeledField(lines, DOC_FIELD_PATTERNS.patientAge, ocrFactor);
  const patientGender = extractLabeledField(lines, DOC_FIELD_PATTERNS.patientGender, ocrFactor);

  const doctorName = extractLabeledField(lines, DOC_FIELD_PATTERNS.doctorName, ocrFactor);
  const doctorRegistration = extractLabeledField(lines, DOC_FIELD_PATTERNS.doctorRegistration, ocrFactor);
  const hospitalClinic = extractLabeledField(lines, DOC_FIELD_PATTERNS.hospitalClinic, ocrFactor);

  const diagnosis = extractLabeledField(lines, DOC_FIELD_PATTERNS.diagnosis, ocrFactor);
  const prescriptionDate = extractLabeledField(lines, DOC_FIELD_PATTERNS.prescriptionDate, ocrFactor);
  const unreadableSegments = detectUnreadableSegments(lines);

  // Medicine line extraction
  const medicines = [];
  for (const line of lines) {
    const lineAlphaLower = line.toLowerCase().replace(/[^a-z\s]/g, ' ');
    const matches = findMedicinesInText(line);
    if (matches.length > 0) {
      for (const match of matches) {
        const matchedClean = String(match.matchedName || '').toLowerCase();
        const isVerbatimSubstring =
          match.confidence === 0.9 &&
          matchedClean.length >= 4 &&
          lineAlphaLower.includes(matchedClean);
        const matchType =
          match.confidence === 1
            ? 'exact'
            : isVerbatimSubstring
            ? 'substring'
            : 'fuzzy';
        // Preserve raw matched token for fuzzy matches instead of silently normalizing
        const displayName =
          matchType === 'exact' ? match.medicine.genericName : match.matchedName;
        const isBrandHit =
          matchType === 'exact' &&
          match.medicine.brandNames?.some((b) => b.toLowerCase() === matchedClean);

        medicines.push(
          buildMedicineEntry({
            line,
            rawMedicineText: match.matchedName,
            medicineName: displayName,
            matchedGenericName: matchType === 'exact' ? match.medicine.genericName : null,
            matchedBrandName: isBrandHit ? match.matchedName : null,
            medicineId: matchType === 'exact' ? match.medicine.id : null,
            matchType,
            matchScore: match.confidence,
            ocrFactor,
          })
        );
      }
      continue;
    }

    // Catch unrecognized prescription medicine lines (Tab./Cap./Syr./Inj./Rx...)
    // without fabricating a normalized catalog drug name.
    const prefixMatch = line.match(MEDICINE_LINE_PREFIX_RE);
    if (prefixMatch && prefixMatch[1]) {
      const candidateRaw = prefixMatch[1]
        .replace(STRENGTH_RE, '')
        .replace(DURATION_RE, '')
        .replace(/\b(OD|BD|BID|TDS|TID|QID|HS|PRN|SOS|PO|IV|IM|SC)\b.*/i, '')
        .trim();
      if (candidateRaw.length >= 2) {
        medicines.push(
          buildMedicineEntry({
            line,
            rawMedicineText: candidateRaw,
            medicineName: candidateRaw,
            matchedGenericName: null,
            matchedBrandName: null,
            medicineId: null,
            matchType: 'unrecognized',
            matchScore: 0.45,
            ocrFactor,
          })
        );
      }
    }
  }

  // Overall confidence calculation — explicitly capped by weak critical fields
  const overallReasons = [];
  let overallLevel;

  if (!preservedRawText.trim()) {
    overallLevel = 'low';
    overallReasons.push('No OCR text was extracted from the document');
  } else if (medicines.length === 0) {
    overallLevel = 'low';
    overallReasons.push('No medicine entries could be extracted from OCR text');
  } else {
    const medicineLevels = medicines.map((m) => m.confidenceLevel);
    overallLevel = minConfidenceLevel(medicineLevels);

    if (ocrFactor === null) {
      overallLevel = minConfidenceLevel([overallLevel, 'medium']);
      overallReasons.push('OCR engine confidence not reported; overall capped at medium');
    } else if (ocrFactor < 0.65) {
      overallLevel = 'low';
      overallReasons.push(`Low OCR quality (${Math.round(ocrFactor * 100)}%)`);
    } else if (ocrFactor < 0.85) {
      overallLevel = minConfidenceLevel([overallLevel, 'medium']);
      overallReasons.push(`Moderate OCR quality (${Math.round(ocrFactor * 100)}%)`);
    }

    const uncertainCount = medicines.filter((m) => m.needsHumanReview).length;
    if (uncertainCount > 0) {
      overallReasons.push(
        `${uncertainCount} of ${medicines.length} extracted medicine(s) flagged for human review`
      );
    }
  }

  const allScores = [
    ...medicines.map((m) => m.confidence),
    patientName.confidence,
    doctorName.confidence,
    diagnosis.confidence,
    prescriptionDate.confidence,
  ].filter((v) => typeof v === 'number');

  const rawOverallScore = allScores.length
    ? allScores.reduce((a, b) => a + b, 0) / allScores.length
    : 0;
  const overallCap = overallLevel === 'low' ? 0.64 : overallLevel === 'medium' ? 0.84 : 1;
  const overallScore = Number(Math.min(rawOverallScore, overallCap).toFixed(2));

  const uncertainFields = [];
  medicines.forEach((m, idx) => {
    if (m.needsHumanReview) {
      uncertainFields.push({
        path: `medicines[${idx}]`,
        label: m.medicineName || `Medicine #${idx + 1}`,
        confidenceLevel: m.confidenceLevel,
        reasons: m.reviewReasons,
      });
    }
  });
  for (const [key, field] of [
    ['patientIdentification.name', patientName],
    ['doctorIdentification.name', doctorName],
    ['hospitalClinic', hospitalClinic],
    ['diagnosis', diagnosis],
    ['prescriptionDate', prescriptionDate],
  ]) {
    if (field.status === 'extracted' && field.confidenceLevel !== 'high') {
      uncertainFields.push({
        path: key,
        label: key,
        confidenceLevel: field.confidenceLevel,
        reasons: field.reasons,
      });
    }
  }

  const extractionWarnings = [];
  if (!preservedRawText.trim()) {
    extractionWarnings.push('OCR produced empty text — verify uploaded image quality.');
  }
  if (medicines.length === 0 && preservedRawText.trim()) {
    extractionWarnings.push('No structured medication lines detected — manual pharmacist entry required.');
  }
  if (unreadableSegments.length > 0) {
    extractionWarnings.push(`${unreadableSegments.length} unreadable or noisy text segment(s) detected.`);
  }
  const missingStrength = medicines.filter((m) => !m.strength).length;
  const missingDuration = medicines.filter((m) => !m.duration).length;
  const missingFrequency = medicines.filter((m) => !m.frequency).length;
  if (missingStrength > 0) extractionWarnings.push(`${missingStrength} medicine(s) missing strength.`);
  if (missingFrequency > 0) extractionWarnings.push(`${missingFrequency} medicine(s) missing frequency.`);
  if (missingDuration > 0) extractionWarnings.push(`${missingDuration} medicine(s) missing duration.`);

  return {
    rawOcrText: preservedRawText,
    normalizedText,
    medicines,
    diagnosis,
    hospitalClinic,
    patientIdentification: {
      name: patientName,
      mrn: patientMrn,
      age: patientAge,
      gender: patientGender,
    },
    doctorIdentification: {
      name: doctorName,
      registrationNumber: doctorRegistration,
    },
    prescriptionDate,
    unreadableSegments,
    extractionWarnings,
    pages: Array.isArray(pages) ? pages : null,
    overallConfidence: {
      level: overallLevel,
      score: overallScore,
      ocrConfidence: ocrFactor,
      reasons: overallReasons,
    },
    requiresHumanVerification: true,
    hasUncertainFields: uncertainFields.length > 0 || overallLevel !== 'high' || unreadableSegments.length > 0,
    uncertainFields,
    disclaimer: EXTRACTION_DISCLAIMER,
  };
}
