// backend/src/services/confidenceEngine.service.js
//
// Transparent Confidence & Uncertainty Engine for Prescription OCR & Medicine Intelligence.
//
// Workflow triage thresholds (NOT clinically validated accuracy claims):
//  - High:   90–100%
//  - Medium: 70–89%
//  - Low:    <70%
//  - Missing / Unavailable: null (never invented or fabricated)
//
// Strictly separates:
//  1. OCR Engine Confidence (raw text recognition quality)
//  2. Catalogue Matching Confidence (medicine name + strength + dosage form match)
//  3. Per-field Extraction Confidence (medicineName, strength, dosageForm, frequency, duration)

export const CONFIDENCE_TIERS = Object.freeze({
  HIGH: 'high',
  MEDIUM: 'medium',
  LOW: 'low',
  UNAVAILABLE: 'unavailable',
});

export const WORKFLOW_THRESHOLD_NOTE =
  'Confidence bands (High: 90-100%, Medium: 70-89%, Low: <70%) are internal workflow triage indicators, not clinically validated accuracy guarantees. All prescriptions require pharmacist verification prior to dispensing.';

export function classifyPercentageTier(pct) {
  if (pct === null || pct === undefined || Number.isNaN(Number(pct))) {
    return CONFIDENCE_TIERS.UNAVAILABLE;
  }
  const n = Number(pct);
  if (n >= 90) return CONFIDENCE_TIERS.HIGH;
  if (n >= 70) return CONFIDENCE_TIERS.MEDIUM;
  return CONFIDENCE_TIERS.LOW;
}

function toPercentage(scoreOrPct) {
  if (scoreOrPct === null || scoreOrPct === undefined || Number.isNaN(Number(scoreOrPct))) {
    return null;
  }
  const n = Number(scoreOrPct);
  if (n <= 1 && n >= 0) {
    return Math.round(n * 100);
  }
  return Math.max(0, Math.min(100, Math.round(n)));
}

/**
 * Builds a complete, transparent confidence & escalation assessment combining
 * preprocessing quality, OCR confidence, structured extraction confidence, and
 * medicine catalogue matching confidence.
 */
export function evaluatePrescriptionConfidence({
  ocrConfidence = null,
  ocrEngine = null,
  ocrDiagnostics = null,
  preprocessingQuality = null,
  extraction = null,
  medicineMatching = null,
} = {}) {
  const ocrPct = toPercentage(ocrConfidence);
  const ocrTier = classifyPercentageTier(ocrPct);

  const escalationReasons = [];

  // 1. Preprocessing / image quality checks
  if (preprocessingQuality?.isBlank) {
    escalationReasons.push('Uploaded image appears blank or lacks readable contrast.');
  }
  if (preprocessingQuality?.isBlurry) {
    escalationReasons.push('Uploaded image appears blurry; verify drug names and strengths visually.');
  }
  if (preprocessingQuality?.isLowResolution) {
    escalationReasons.push('Low-resolution image uploaded; inspect original scan carefully.');
  }

  // 2. OCR engine confidence checks (never fabricate a score when null)
  if (ocrPct === null) {
    escalationReasons.push('OCR engine did not provide a numeric confidence score.');
  } else if (ocrTier === CONFIDENCE_TIERS.LOW) {
    escalationReasons.push(`Low OCR confidence (${ocrPct}% < 70%).`);
  } else if (ocrTier === CONFIDENCE_TIERS.MEDIUM) {
    escalationReasons.push(`Moderate OCR confidence (${ocrPct}%, 70-89%).`);
  }

  if (ocrDiagnostics?.suspectedHandwriting) {
    escalationReasons.push(
      'Irregular token confidence detected (possible handwriting or heavy noise); OCR is not reliable for handwriting.'
    );
  }

  // 3. Extraction & unreadable segment checks
  const extractedMeds = extraction?.medicines || [];
  if (extractedMeds.length === 0) {
    escalationReasons.push('No structured medicines were extracted from the prescription text.');
  }
  if (Array.isArray(extraction?.unreadableSegments) && extraction.unreadableSegments.length > 0) {
    escalationReasons.push(
      `${extraction.unreadableSegments.length} unreadable or noisy text segment(s) flagged for pharmacist review.`
    );
  }

  // 4. Per-medicine field-level confidence & catalogue matching confidence
  const matchItems = medicineMatching?.items || [];
  const perMedicine = extractedMeds.map((med, idx) => {
    const matchItem = matchItems[idx] || null;
    const fc = med.fieldConfidence || {};

    const fields = {
      medicineName: {
        percentage: toPercentage(fc.medicineName?.score),
        tier: classifyPercentageTier(toPercentage(fc.medicineName?.score)),
        present: Boolean(med.medicineName),
      },
      strength: {
        percentage: toPercentage(fc.strength?.score),
        tier: classifyPercentageTier(toPercentage(fc.strength?.score)),
        present: Boolean(med.strength),
      },
      dosageForm: {
        percentage: toPercentage(fc.dosageForm?.score),
        tier: classifyPercentageTier(toPercentage(fc.dosageForm?.score)),
        present: Boolean(med.dosageForm),
      },
      frequency: {
        percentage: toPercentage(fc.frequency?.score),
        tier: classifyPercentageTier(toPercentage(fc.frequency?.score)),
        present: Boolean(med.frequency),
      },
      duration: {
        percentage: toPercentage(fc.duration?.score),
        tier: classifyPercentageTier(toPercentage(fc.duration?.score)),
        present: Boolean(med.duration),
      },
      overallMatch: {
        percentage: matchItem ? matchItem.matchConfidence : null,
        tier: matchItem ? classifyPercentageTier(matchItem.matchConfidence) : CONFIDENCE_TIERS.UNAVAILABLE,
        status: matchItem?.matchStatus || 'UNMATCHED',
      },
    };

    const itemReasons = [];
    if (!med.strength) itemReasons.push('Missing strength');
    if (!med.dosage && !med.strength) itemReasons.push('Missing dosage');
    if (!med.frequency) itemReasons.push('Missing dosing frequency');
    if (!med.duration) itemReasons.push('Missing treatment duration');
    if (fields.medicineName.tier === CONFIDENCE_TIERS.LOW) itemReasons.push('Low medicine name confidence');
    if (matchItem?.matchStatus === 'UNMATCHED') itemReasons.push('Unmatched in medicine catalogue');
    if (matchItem?.topCandidate?.attributeExplanation?.strengthMatch === 'Different') {
      itemReasons.push('Strength differs from catalogue entry');
    }
    if (matchItem?.topCandidate?.attributeExplanation?.formMatch === 'Different') {
      itemReasons.push('Dosage form differs from catalogue entry');
    }
    if (matchItem?.isDuplicate) itemReasons.push('Duplicate medication in prescription');

    const requiresReview =
      itemReasons.length > 0 ||
      Boolean(med.needsHumanReview) ||
      Boolean(matchItem?.requiresPharmacistReview) ||
      fields.overallMatch.tier !== CONFIDENCE_TIERS.HIGH;

    return {
      index: idx,
      medicineName: med.medicineName || med.rawMedicineText || `Medicine #${idx + 1}`,
      fields,
      requiresReview,
      reasons: itemReasons,
    };
  });

  if (medicineMatching?.unmatchedCount > 0) {
    escalationReasons.push(`${medicineMatching.unmatchedCount} medicine(s) could not be matched to the catalogue.`);
  }
  if (medicineMatching?.reviewRequiredCount > 0) {
    escalationReasons.push(`${medicineMatching.reviewRequiredCount} medicine match(es) require pharmacist review.`);
  }
  if (medicineMatching?.duplicateCount > 0) {
    escalationReasons.push(`${medicineMatching.duplicateCount} duplicate medication alert(s) detected.`);
  }

  const missingDurationCount = extractedMeds.filter((m) => !m.duration).length;
  const missingDosageCount = extractedMeds.filter((m) => !m.strength && !m.dosage).length;
  if (missingDosageCount > 0) {
    escalationReasons.push(`${missingDosageCount} medicine(s) missing dosage/strength information.`);
  }
  if (missingDurationCount > 0) {
    escalationReasons.push(`${missingDurationCount} medicine(s) missing treatment duration.`);
  }

  // Compute aggregate catalogue matching confidence separately from OCR confidence
  const matchScores = matchItems
    .map((m) => m.matchConfidence)
    .filter((v) => typeof v === 'number');
  const matchingPct =
    matchScores.length > 0
      ? Math.round(matchScores.reduce((a, b) => a + b, 0) / matchScores.length)
      : null;
  const matchingTier = classifyPercentageTier(matchingPct);

  const hasLowConfidenceField =
    ocrTier === CONFIDENCE_TIERS.LOW ||
    matchingTier === CONFIDENCE_TIERS.LOW ||
    perMedicine.some(
      (m) =>
        m.fields.medicineName.tier === CONFIDENCE_TIERS.LOW ||
        m.fields.overallMatch.tier === CONFIDENCE_TIERS.LOW
    );

  // Clinical safety: EVERY OCR extraction requires pharmacist verification, and
  // any warning/uncertainty escalates to explicit review_required.
  const requiresPharmacistReview =
    true;
  const hasEscalations =
    escalationReasons.length > 0 ||
    hasLowConfidenceField ||
    perMedicine.some((m) => m.requiresReview);

  return {
    ocrConfidence: {
      percentage: ocrPct,
      tier: ocrTier,
      available: ocrPct !== null,
      engine: ocrEngine || null,
    },
    matchingConfidence: {
      percentage: matchingPct,
      tier: matchingTier,
      available: matchingPct !== null,
      exactMatchCount: medicineMatching?.exactMatchCount ?? 0,
      reviewRequiredCount: medicineMatching?.reviewRequiredCount ?? 0,
      unmatchedCount: medicineMatching?.unmatchedCount ?? 0,
    },
    perMedicine,
    hasLowConfidenceField,
    hasEscalations,
    requiresPharmacistReview,
    escalationReasons: [...new Set(escalationReasons)],
    thresholds: {
      high: '90-100%',
      medium: '70-89%',
      low: '<70%',
    },
    thresholdNote: WORKFLOW_THRESHOLD_NOTE,
  };
}
