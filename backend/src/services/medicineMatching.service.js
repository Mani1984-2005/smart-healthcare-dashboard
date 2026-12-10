// backend/src/services/medicineMatching.service.js
//
// Dedicated multi-attribute Medicine Intelligence & Catalogue Matching service.
//
// Clinical safety rules enforced here:
//  - Case-insensitive, whitespace & punctuation normalized comparison.
//  - Only unambiguous, well-established pharmaceutical abbreviations are expanded.
//  - Different strength OR different dosage form is NEVER treated as an exact match.
//  - Unmatched medicines are explicitly marked 'UNMATCHED' — never guessed.
//  - Potential alternatives are advisory only; autonomous substitution is prohibited.
//  - Every candidate includes attribute-level explanations (Name, Strength, Form, Overall).

import { MEDICINE_DATABASE } from '../data/medicineDatabase.js';

const SAFE_ABBREVIATIONS = Object.freeze({
  pcm: 'paracetamol',
  apap: 'paracetamol',
  asa: 'aspirin',
  'amox-clav': 'amoxicillin-clavulanate',
  'amox clav': 'amoxicillin-clavulanate',
  'co-amoxiclav': 'amoxicillin-clavulanate',
  'vit d3': 'cholecalciferol (vitamin d3)',
  'vitamin d3': 'cholecalciferol (vitamin d3)',
});

const FORM_SYNONYMS = Object.freeze({
  tab: 'tablet',
  tabs: 'tablet',
  tablet: 'tablet',
  tablets: 'tablet',
  cap: 'capsule',
  caps: 'capsule',
  capsule: 'capsule',
  capsules: 'capsule',
  syr: 'syrup',
  syrup: 'syrup',
  susp: 'suspension',
  suspension: 'suspension',
  inj: 'injection',
  injection: 'injection',
  iv: 'iv',
  'i.v': 'iv',
  'i.v.': 'iv',
  inhaler: 'inhaler',
  mdi: 'inhaler',
  neb: 'nebulizer solution',
  nebulizer: 'nebulizer solution',
  'nebulizer solution': 'nebulizer solution',
  sachet: 'sachet',
  sachets: 'sachet',
  cream: 'cream',
  oint: 'ointment',
  ointment: 'ointment',
  drops: 'drops',
  drop: 'drops',
  gel: 'gel',
  patch: 'patch',
  spray: 'spray',
});

export function normalizeNameToken(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[.,;:()[\]{}'"`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeDosageForm(raw) {
  if (!raw) return null;
  const cleaned = normalizeNameToken(raw).replace(/\./g, '');
  if (!cleaned) return null;
  return FORM_SYNONYMS[cleaned] || cleaned;
}

/**
 * Normalizes a strength string to a comparable canonical value in base units
 * where applicable (e.g., "1 g" == "1000mg", "0.5g" == "500mg", "500 mg" == "500mg").
 */
export function parseCanonicalStrength(raw) {
  if (!raw) return null;
  const str = String(raw).toLowerCase().trim();
  const match = str.match(/(\d+(?:\.\d+)?)\s*(mg|mcg|ug|µg|g|ml|iu|units?|%|meq)/i);
  if (!match) return null;

  const amount = Number(match[1]);
  let unit = match[2].toLowerCase();
  if (unit === 'ug' || unit === 'µg') unit = 'mcg';
  if (unit === 'unit') unit = 'units';

  // Convert grams <-> milligrams & mcg <-> mg for apples-to-apples comparison
  if (unit === 'g') {
    return { canonicalAmount: Number((amount * 1000).toFixed(4)), canonicalUnit: 'mg', display: `${amount}g` };
  }
  if (unit === 'mg') {
    return { canonicalAmount: Number(amount.toFixed(4)), canonicalUnit: 'mg', display: `${amount}mg` };
  }
  return { canonicalAmount: Number(amount.toFixed(4)), canonicalUnit: unit, display: `${amount}${unit}` };
}

function strengthsEqual(strengthA, strengthB) {
  const a = parseCanonicalStrength(strengthA);
  const b = parseCanonicalStrength(strengthB);
  if (!a || !b) return false;
  return a.canonicalUnit === b.canonicalUnit && Math.abs(a.canonicalAmount - b.canonicalAmount) < 1e-6;
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = new Array(n + 1);
  const curr = new Array(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j += 1) prev[j] = curr[j];
  }
  return prev[n];
}

function normalizedSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 0;
  return Math.max(0, 1 - levenshtein(a, b) / maxLen);
}

/**
 * Merges the core backend formulary catalogue (`MEDICINE_DATABASE`) with any
 * optional pharmacy inventory items supplied by the caller without mutating
 * the base catalogue.
 */
function buildUnifiedCatalogue(extraCatalogue = []) {
  const base = MEDICINE_DATABASE.map((entry) => ({
    catalogueId: entry.id,
    genericName: entry.genericName,
    brandNames: Array.isArray(entry.brandNames) ? entry.brandNames : [],
    category: entry.category || 'General',
    dosageForms: (entry.dosageForms || []).map((f) => normalizeDosageForm(f)).filter(Boolean),
    commonDosages: Array.isArray(entry.commonDosages) ? entry.commonDosages : [],
    highRisk: Boolean(entry.highRisk),
    controlledSubstance: Boolean(entry.controlledSubstance),
    allergyClass: entry.allergyClass || null,
    source: 'formulary_catalogue',
  }));

  if (!Array.isArray(extraCatalogue) || extraCatalogue.length === 0) {
    return base;
  }

  const byGeneric = new Map(base.map((item) => [normalizeNameToken(item.genericName), item]));
  const result = base.map((item) => ({
    ...item,
    brandNames: [...item.brandNames],
    dosageForms: [...item.dosageForms],
    commonDosages: [...item.commonDosages],
  }));

  for (const extra of extraCatalogue) {
    if (!extra || (!extra.name && !extra.genericName)) continue;
    const gKey = normalizeNameToken(extra.genericName || extra.name);
    const existing = byGeneric.get(gKey);
    if (existing) {
      const target = result.find((r) => r.catalogueId === existing.catalogueId);
      if (extra.brand && !target.brandNames.some((b) => normalizeNameToken(b) === normalizeNameToken(extra.brand))) {
        target.brandNames.push(extra.brand);
      }
      if (extra.name && normalizeNameToken(extra.name) !== gKey && !target.brandNames.some((b) => normalizeNameToken(b) === normalizeNameToken(extra.name))) {
        target.brandNames.push(extra.name);
      }
      const normForm = normalizeDosageForm(extra.dosageForm);
      if (normForm && !target.dosageForms.includes(normForm)) {
        target.dosageForms.push(normForm);
      }
      if (extra.strength && !target.commonDosages.some((s) => strengthsEqual(s, extra.strength))) {
        target.commonDosages.push(extra.strength);
      }
    } else {
      result.push({
        catalogueId: extra.medicineId || `custom_${gKey.replace(/\s+/g, '_')}`,
        genericName: extra.genericName || extra.name,
        brandNames: extra.brand && normalizeNameToken(extra.brand) !== gKey ? [extra.brand] : [],
        category: extra.category || 'Pharmacy Inventory',
        dosageForms: extra.dosageForm ? [normalizeDosageForm(extra.dosageForm)].filter(Boolean) : [],
        commonDosages: extra.strength ? [extra.strength] : [],
        highRisk: false,
        controlledSubstance: false,
        allergyClass: null,
        source: 'pharmacy_inventory',
      });
    }
  }

  return result;
}

/**
 * Evaluates name similarity against a single catalogue item (generic, brand,
 * safe abbreviation, prefix/substring, or Levenshtein fuzzy).
 */
function scoreNameMatch(rawInput, item) {
  const normalized = normalizeNameToken(rawInput);
  if (!normalized || normalized.length < 2) {
    return { tier: 'None', score: 0, matchKind: 'none', matchedLabel: null, detail: 'Empty medicine name' };
  }

  const expanded = SAFE_ABBREVIATIONS[normalized] || normalized;
  const genericNorm = normalizeNameToken(item.genericName);
  const brandsNorm = item.brandNames.map((b) => ({ raw: b, norm: normalizeNameToken(b) }));

  // 1. Exact generic match
  if (expanded === genericNorm) {
    const usedAbbr = expanded !== normalized;
    return {
      tier: 'High',
      score: usedAbbr ? 0.94 : 1.0,
      matchKind: usedAbbr ? 'abbreviation' : 'exact_generic',
      matchedLabel: item.genericName,
      detail: usedAbbr
        ? `Matched safe abbreviation "${rawInput}" to generic "${item.genericName}"`
        : `Exact generic name match (${item.genericName})`,
    };
  }

  // 2. Exact brand match
  for (const b of brandsNorm) {
    if (expanded === b.norm || normalized === b.norm) {
      return {
        tier: 'High',
        score: 0.96,
        matchKind: 'exact_brand',
        matchedLabel: b.raw,
        detail: `Exact brand match ("${b.raw}" → generic ${item.genericName})`,
      };
    }
  }

  // 3. Token/prefix or substring match (never high — requires pharmacist review)
  if (
    expanded.length >= 4 &&
    (genericNorm.startsWith(expanded) || expanded.includes(genericNorm))
  ) {
    const ratio = Math.min(expanded.length, genericNorm.length) / Math.max(expanded.length, genericNorm.length);
    return {
      tier: 'Partial',
      score: Number((0.7 + ratio * 0.14).toFixed(2)),
      matchKind: 'partial_generic',
      matchedLabel: item.genericName,
      detail: `Partial generic match ("${rawInput}" vs "${item.genericName}") — verify exact spelling`,
    };
  }

  for (const b of brandsNorm) {
    if (b.norm.length >= 4 && expanded.length >= 4 && (b.norm.startsWith(expanded) || expanded.includes(b.norm))) {
      return {
        tier: 'Partial',
        score: 0.76,
        matchKind: 'partial_brand',
        matchedLabel: b.raw,
        detail: `Partial brand match ("${rawInput}" vs "${b.raw}" / ${item.genericName}) — verify spelling`,
      };
    }
  }

  // 4. Fuzzy Levenshtein similarity across generic & brand names
  let bestFuzzy = 0;
  let bestLabel = item.genericName;
  let bestKind = 'fuzzy_generic';

  const genericSim = normalizedSimilarity(expanded, genericNorm);
  if (genericSim > bestFuzzy) {
    bestFuzzy = genericSim;
    bestLabel = item.genericName;
    bestKind = 'fuzzy_generic';
  }

  for (const b of brandsNorm) {
    if (b.norm.length < 4) continue;
    const sim = normalizedSimilarity(expanded, b.norm);
    if (sim > bestFuzzy) {
      bestFuzzy = sim;
      bestLabel = b.raw;
      bestKind = 'fuzzy_brand';
    }
  }

  const dist = levenshtein(expanded, normalizeNameToken(bestLabel));
  const maxDist = expanded.length >= 7 ? 2 : 1;

  if (bestFuzzy >= 0.72 && dist <= maxDist) {
    return {
      tier: 'Partial',
      score: Number(Math.min(0.84, bestFuzzy * 0.88).toFixed(2)),
      matchKind: bestKind,
      matchedLabel: bestLabel,
      detail: `Similar name ("${rawInput}" ≈ "${bestLabel}", edit distance ${dist}) — pharmacist must confirm`,
    };
  }

  return { tier: 'None', score: 0, matchKind: 'none', matchedLabel: null, detail: 'No reliable name match' };
}

/**
 * Evaluates strength compatibility. A mismatch MUST never produce an exact/high match.
 */
function evaluateStrength(extractedStrength, item) {
  const catalogueStrengths = item.commonDosages || [];
  const parseableCatalogue = catalogueStrengths.filter((s) => parseCanonicalStrength(s) !== null);

  if (!extractedStrength) {
    return {
      status: 'Missing',
      compatible: false,
      detail:
        catalogueStrengths.length > 0
          ? `Strength missing in prescription; catalogue lists ${catalogueStrengths.join(', ')}`
          : 'Strength missing in prescription',
    };
  }

  if (parseableCatalogue.length === 0) {
    return {
      status: 'Unverified',
      compatible: false,
      detail: `Prescription states ${extractedStrength}; catalogue uses protocol/variable dosing`,
    };
  }

  const matched = parseableCatalogue.find((s) => strengthsEqual(extractedStrength, s));
  if (matched) {
    return {
      status: 'Exact',
      compatible: true,
      matchedValue: matched,
      detail: `Exact strength match (${matched})`,
    };
  }

  return {
    status: 'Different',
    compatible: false,
    detail: `Strength mismatch: prescription states ${extractedStrength}, catalogue carries ${catalogueStrengths.join(', ')}`,
  };
}

/**
 * Evaluates dosage form compatibility. A different dosage form MUST never produce an exact/high match.
 */
function evaluateDosageForm(extractedForm, item) {
  const normalizedForm = normalizeDosageForm(extractedForm);
  const catalogueForms = item.dosageForms || [];

  if (!normalizedForm) {
    return {
      status: 'Missing',
      compatible: false,
      detail:
        catalogueForms.length > 0
          ? `Dosage form not stated in prescription; catalogue lists ${catalogueForms.join(', ')}`
          : 'Dosage form not stated in prescription',
    };
  }

  if (catalogueForms.length === 0) {
    return {
      status: 'Unverified',
      compatible: false,
      detail: `Prescription states ${normalizedForm}; catalogue dosage forms unavailable`,
    };
  }

  if (catalogueForms.includes(normalizedForm)) {
    return {
      status: 'Exact',
      compatible: true,
      matchedValue: normalizedForm,
      detail: `Exact dosage form match (${normalizedForm})`,
    };
  }

  return {
    status: 'Different',
    compatible: false,
    detail: `Dosage form mismatch: prescription states ${normalizedForm}, catalogue carries ${catalogueForms.join(', ')}`,
  };
}

/**
 * Matches a single extracted medicine entry against the medicine catalogue and
 * produces ranked candidate matches with attribute-level explanations.
 */
export function matchSingleMedicine(extractedMed, { extraCatalogue = [], maxCandidates = 5 } = {}) {
  const catalogue = buildUnifiedCatalogue(extraCatalogue);
  const queryName = extractedMed?.rawMedicineText || extractedMed?.medicineName || '';
  const extractedStrength = extractedMed?.strength || null;
  const extractedForm = extractedMed?.dosageForm || null;

  const scoredCandidates = [];

  for (const item of catalogue) {
    const nameEval = scoreNameMatch(queryName, item);
    if (nameEval.tier === 'None') continue;

    const strengthEval = evaluateStrength(extractedStrength, item);
    const formEval = evaluateDosageForm(extractedForm, item);

    // Compute composite match score with strict clinical safety caps:
    //  - Different strength OR different dosage form caps score below 70%
    //    and forces overallMatch = 'Requires review'.
    let composite = nameEval.score;
    const mismatchReasons = [];

    if (strengthEval.status === 'Exact') {
      composite = composite * 0.65 + 0.25;
    } else if (strengthEval.status === 'Different') {
      composite = Math.min(composite * 0.65, 0.62);
      mismatchReasons.push(strengthEval.detail);
    } else {
      composite = Math.min(composite * 0.82, 0.78);
      mismatchReasons.push(strengthEval.detail);
    }

    if (formEval.status === 'Exact') {
      composite = Math.min(1, composite + 0.1);
    } else if (formEval.status === 'Different') {
      composite = Math.min(composite, 0.6);
      mismatchReasons.push(formEval.detail);
    } else if (formEval.status === 'Missing') {
      composite = Math.min(composite, 0.86);
      mismatchReasons.push(formEval.detail);
    }

    // Strict rule: exact overall match requires High name match + Exact strength + Exact form
    const isExactOverall =
      nameEval.tier === 'High' &&
      strengthEval.status === 'Exact' &&
      formEval.status === 'Exact';

    if (strengthEval.status === 'Different' || formEval.status === 'Different') {
      composite = Math.min(composite, 0.64);
    }

    if (nameEval.tier !== 'High') {
      composite = Math.min(composite, 0.79);
    }

    const matchPercentage = Math.max(0, Math.min(100, Math.round(composite * 100)));
    const overallMatch = isExactOverall ? 'High' : 'Requires review';

    let overallReason;
    if (isExactOverall) {
      overallReason = 'Exact name, strength, and dosage form match in formulary catalogue (pharmacist confirmation still required).';
    } else if (strengthEval.status === 'Different' || formEval.status === 'Different') {
      overallReason = `Attribute mismatch (${mismatchReasons.join('; ')}). Never treat as exact match.`;
    } else if (nameEval.tier !== 'High') {
      overallReason = `${nameEval.detail}. Confirm intended medication against original prescription.`;
    } else {
      overallReason = `Missing prescription attribute(s): ${mismatchReasons.join('; ')}. Verify before dispensing.`;
    }

    scoredCandidates.push({
      catalogueId: item.catalogueId,
      genericName: item.genericName,
      brandNames: item.brandNames,
      category: item.category,
      dosageForms: item.dosageForms,
      commonDosages: item.commonDosages,
      highRisk: item.highRisk,
      controlledSubstance: item.controlledSubstance,
      source: item.source,
      matchPercentage,
      matchKind: nameEval.matchKind,
      matchedLabel: nameEval.matchedLabel,
      attributeExplanation: {
        nameMatch: nameEval.tier,
        nameDetail: nameEval.detail,
        strengthMatch: strengthEval.status,
        strengthDetail: strengthEval.detail,
        formMatch: formEval.status,
        formDetail: formEval.detail,
        overallMatch,
        overallReason,
      },
    });
  }

  scoredCandidates.sort((a, b) => {
    if (b.matchPercentage !== a.matchPercentage) return b.matchPercentage - a.matchPercentage;
    // Prefer exact generic over brand/fuzzy on tie
    if (a.matchKind === 'exact_generic' && b.matchKind !== 'exact_generic') return -1;
    if (b.matchKind === 'exact_generic' && a.matchKind !== 'exact_generic') return 1;
    return a.genericName.localeCompare(b.genericName);
  });

  const topCandidates = scoredCandidates.slice(0, maxCandidates);
  const topMatch = topCandidates[0] || null;

  if (!topMatch) {
    return {
      extractedName: queryName || null,
      extractedStrength,
      extractedForm: normalizeDosageForm(extractedForm),
      matchStatus: 'UNMATCHED',
      overallMatch: 'Unmatched',
      matchConfidence: 0,
      requiresPharmacistReview: true,
      topCandidate: null,
      candidates: [],
      advisoryAlternatives: [],
      explanation:
        'No reliable match found in the medicine catalogue. Pharmacist must verify the prescription image and manually select or reject.',
    };
  }

  // Identify advisory potential alternatives (same therapeutic category, different drug)
  const advisoryAlternatives = catalogue
    .filter(
      (c) =>
        c.category === topMatch.category &&
        c.catalogueId !== topMatch.catalogueId
    )
    .slice(0, 3)
    .map((alt) => ({
      catalogueId: alt.catalogueId,
      genericName: alt.genericName,
      brandNames: alt.brandNames,
      category: alt.category,
      commonDosages: alt.commonDosages,
      dosageForms: alt.dosageForms,
      advisoryOnly: true,
      disclaimer:
        'Advisory therapeutic-class alternative only. Never auto-substitute without prescriber/pharmacist authorization.',
    }));

  const isExact = topMatch.attributeExplanation.overallMatch === 'High';

  return {
    extractedName: queryName || null,
    extractedStrength,
    extractedForm: normalizeDosageForm(extractedForm),
    matchStatus: isExact ? 'EXACT_MATCH' : 'REVIEW_REQUIRED',
    overallMatch: topMatch.attributeExplanation.overallMatch,
    matchConfidence: topMatch.matchPercentage,
    requiresPharmacistReview: !isExact || topMatch.highRisk || topMatch.controlledSubstance,
    topCandidate: topMatch,
    candidates: topCandidates,
    advisoryAlternatives,
    explanation: topMatch.attributeExplanation.overallReason,
  };
}

/**
 * Runs medicine catalogue matching across all extracted medicines, detects
 * duplicate medications (both by resolved generic catalogue ID and raw name),
 * and produces a structured summary for pharmacist verification.
 */
export function matchPrescriptionMedicines(extractedMedicines = [], options = {}) {
  const list = Array.isArray(extractedMedicines) ? extractedMedicines : [];
  const results = list.map((med, index) => ({
    index,
    ...matchSingleMedicine(med, options),
  }));

  // Duplicate detection across extracted prescription items
  const seenByCatalogue = new Map();
  const seenByNormalizedName = new Map();
  const duplicates = [];

  results.forEach((res) => {
    const catId = res.topCandidate?.catalogueId || null;
    const normName = normalizeNameToken(res.extractedName);

    if (catId) {
      if (seenByCatalogue.has(catId)) {
        const firstIdx = seenByCatalogue.get(catId);
        duplicates.push({
          type: 'same_generic',
          catalogueId: catId,
          genericName: res.topCandidate.genericName,
          indices: [firstIdx, res.index],
          message: `Duplicate medication detected: "${res.topCandidate.genericName}" appears multiple times (lines #${firstIdx + 1} and #${res.index + 1}).`,
        });
      } else {
        seenByCatalogue.set(catId, res.index);
      }
    } else if (normName) {
      if (seenByNormalizedName.has(normName)) {
        const firstIdx = seenByNormalizedName.get(normName);
        duplicates.push({
          type: 'same_raw_name',
          catalogueId: null,
          genericName: res.extractedName,
          indices: [firstIdx, res.index],
          message: `Duplicate medication entry detected: "${res.extractedName}" appears multiple times (lines #${firstIdx + 1} and #${res.index + 1}).`,
        });
      } else {
        seenByNormalizedName.set(normName, res.index);
      }
    }
  });

  // Mark duplicate items as requiring review
  const dupIndices = new Set(duplicates.flatMap((d) => d.indices));
  results.forEach((r) => {
    r.isDuplicate = dupIndices.has(r.index);
    if (r.isDuplicate) {
      r.requiresPharmacistReview = true;
    }
  });

  const exactMatchCount = results.filter((r) => r.matchStatus === 'EXACT_MATCH').length;
  const reviewRequiredCount = results.filter((r) => r.matchStatus === 'REVIEW_REQUIRED').length;
  const unmatchedCount = results.filter((r) => r.matchStatus === 'UNMATCHED').length;

  return {
    totalMedicines: results.length,
    exactMatchCount,
    reviewRequiredCount,
    unmatchedCount,
    duplicateCount: duplicates.length,
    duplicates,
    items: results,
    advisoryNote:
      'Catalogue matches are advisory suggestions derived from OCR text. Pharmacist must verify medicine name, strength, dosage form, and patient allergies before dispensing. No autonomous substitution is permitted.',
  };
}

/**
 * Read-only search over the medicine catalogue for manual pharmacist selection.
 */
export function searchMedicineCatalogue(query = '', { category = null, dosageForm = null, limit = 25, extraCatalogue = [] } = {}) {
  const catalogue = buildUnifiedCatalogue(extraCatalogue);
  const q = normalizeNameToken(query);
  const normForm = dosageForm ? normalizeDosageForm(dosageForm) : null;
  const catFilter = category ? normalizeNameToken(category) : null;

  const filtered = catalogue.filter((item) => {
    if (catFilter && !normalizeNameToken(item.category).includes(catFilter)) {
      return false;
    }
    if (normForm && !item.dosageForms.includes(normForm)) {
      return false;
    }
    if (!q) return true;
    const expanded = SAFE_ABBREVIATIONS[q] || q;
    if (normalizeNameToken(item.genericName).includes(expanded)) return true;
    if (item.brandNames.some((b) => normalizeNameToken(b).includes(expanded))) return true;
    if (normalizeNameToken(item.category).includes(expanded)) return true;
    return false;
  });

  return filtered.slice(0, Math.max(1, Math.min(100, Number(limit) || 25)));
}
